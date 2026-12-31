import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { withDbContext } from '../../db/pool.js';
import { requirePermission } from '../../plugins/auth.js';
import { getPaymentProvider } from '../../providers/payment.js';
import { writeAuditLog } from '../../utils/audit.js';

export function registerBillingRoutes(app: FastifyInstance): void {
  app.get(
    '/api/v1/billing/current',
    { preHandler: [requirePermission('billing', 'read')] },
    async (req) => {
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const subRes = await client.query(
          `SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.price_paise, p.currency,
                  p.validity_days, p.grace_period_days, p.warning_days_before_expiry,
                  COALESCE((
                    SELECT json_agg(json_build_object(
                      'key', f.key,
                      'name', f.name,
                      'description', f.description,
                      'category', f.category,
                      'is_included', COALESCE(ov.is_enabled, pf.is_included, FALSE)
                    ) ORDER BY f.sort_order ASC, f.name ASC)
                    FROM features f
                    LEFT JOIN plan_features pf ON pf.feature_id = f.id AND pf.plan_id = p.id
                    LEFT JOIN org_feature_overrides ov ON ov.feature_id = f.id AND ov.tenant_id = $1
                  ), '[]'::json) AS features
           FROM subscriptions s
           JOIN plans p ON p.id = s.plan_id
           WHERE s.tenant_id = $1
           ORDER BY s.created_at DESC LIMIT 1`,
          [u.tenantId]
        );
        const tenantRes = await client.query(
          `SELECT t.id, t.slug, t.display_name, t.short_name, t.tagline, t.status,
                  t.product_sku, t.addon_packs, t.enabled_modules,
                  (SELECT b.logo_object_key FROM branding_configs b WHERE b.tenant_id = t.id ORDER BY b.updated_at DESC LIMIT 1) AS logo_object_key,
                  (SELECT b.favicon_object_key FROM branding_configs b WHERE b.tenant_id = t.id ORDER BY b.updated_at DESC LIMIT 1) AS favicon_object_key
           FROM tenants t WHERE t.id = $1`,
          [u.tenantId]
        );
        const usageRes = await client.query<{
          students: number;
          staff: number;
          devices: number;
          institutions: number;
        }>(
          `SELECT
             (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND user_category = 'STUDENT' AND is_active = TRUE) AS students,
             (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND user_category IN ('STAFF','ADMIN') AND is_active = TRUE) AS staff,
             (SELECT count(*)::int FROM devices WHERE tenant_id = $1 AND is_active = TRUE) AS devices,
             (SELECT count(*)::int FROM institutions WHERE tenant_id = $1 AND is_active = TRUE) AS institutions`,
          [u.tenantId]
        );

        const sub = subRes.rows[0] ?? null;
        let daysRemaining: number | null = null;
        let expiryWarning = false;
        let inGracePeriod = false;
        let dataRetentionNote = 'Offline scans and historical campus data are never deleted on plan expiry.';

        if (sub) {
          const msLeft = new Date(sub.expires_at).getTime() - Date.now();
          daysRemaining = Math.ceil(msLeft / 86_400_000);
          const warnDays: number[] = sub.warning_days_before_expiry ?? [30, 14, 7, 1];
          const maxWarn = Math.max(...warnDays, 0);
          expiryWarning = daysRemaining <= maxWarn;
          inGracePeriod = msLeft < 0 && new Date(sub.grace_ends_at).getTime() > Date.now();
        }

        return {
          tenant: tenantRes.rows[0] ?? null,
          subscription: sub,
          usage: usageRes.rows[0],
          daysRemaining,
          expiryWarning,
          inGracePeriod,
          dataRetentionNote
        };
      });
    }
  );

  app.get(
    '/api/v1/billing/plans',
    { preHandler: [requirePermission('billing', 'read')] },
    async () => {
      return withDbContext({ isSuperAdmin: true }, async (client) => {
        const res = await client.query(`
          SELECT p.*,
            COALESCE((
              SELECT json_agg(json_build_object(
                'key', f.key,
                'name', f.name,
                'description', f.description,
                'category', f.category,
                'is_included', COALESCE(pf.is_included, FALSE)
              ) ORDER BY f.sort_order ASC, f.name ASC)
              FROM features f
              LEFT JOIN plan_features pf ON pf.feature_id = f.id AND pf.plan_id = p.id
            ), '[]'::json) AS features
          FROM plans p
          WHERE p.is_active = TRUE
          ORDER BY p.price_paise ASC
        `);
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/billing/checkout',
    { preHandler: [requirePermission('billing', 'upgrade')] },
    async (req, reply) => {
      const { planId } = (req.body ?? {}) as { planId?: string };
      if (!planId) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'planId required' });
      const u = req.authUser!;
      const provider = getPaymentProvider();

      const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const pRes = await client.query('SELECT * FROM plans WHERE id = $1 AND is_active = TRUE', [planId]);
        if (!pRes.rowCount) return null;
        const plan = pRes.rows[0];

        const expiresAt = new Date(Date.now() + plan.validity_days * 86_400_000);
        const graceEndsAt = new Date(expiresAt.getTime() + plan.grace_period_days * 86_400_000);

        const subRes = await client.query(
          `INSERT INTO subscriptions (tenant_id, plan_id, status, starts_at, expires_at, grace_ends_at, limits_snapshot, modules_snapshot)
           VALUES ($1,$2,'PENDING',now(),$3,$4,$5::jsonb,$6::jsonb) RETURNING *`,
          [
            u.tenantId,
            plan.id,
            expiresAt.toISOString(),
            graceEndsAt.toISOString(),
            JSON.stringify({
              max_students: plan.max_students,
              max_staff: plan.max_staff,
              max_devices: plan.max_devices,
              max_institutions: plan.max_institutions
            }),
            JSON.stringify(plan.enabled_modules)
          ]
        );
        const sub = subRes.rows[0];
        const order = await provider.createOrder({
          amountPaise: Number(plan.price_paise),
          currency: plan.currency,
          receipt: `sub_${sub.id.slice(0, 8)}`,
          notes: { tenantId: u.tenantId!, planCode: plan.code }
        });
        const idempotencyKey = `chk_${crypto.randomUUID()}`;
        await client.query(
          `INSERT INTO payment_transactions (tenant_id, subscription_id, provider, provider_order_id, amount_paise, currency, status, idempotency_key)
           VALUES ($1,$2,$3,$4,$5,$6,'CREATED',$7)`,
          [u.tenantId, sub.id, order.provider, order.providerOrderId, order.amountPaise, order.currency, idempotencyKey]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'PLAN_CHECKOUT_INITIATED',
          entityType: 'subscriptions',
          entityId: sub.id,
          newValue: { planCode: plan.code, orderId: order.providerOrderId, mode: order.mode },
          ipAddress: req.ip
        });

        return { subscription: sub, order, idempotencyKey };
      });

      if (!result) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Plan not found' });
      return reply.code(201).send(result);
    }
  );

  // Webhook endpoint (idempotent, HMAC signature verified)
  app.post('/api/v1/billing/webhooks/:provider', async (req, reply) => {
    const provider = getPaymentProvider();
    const sig = String(req.headers['x-razorpay-signature'] ?? '');
    const raw = JSON.stringify(req.body ?? {});
    if (!provider.verifyWebhookSignature(raw, sig)) {
      return reply.code(401).send({ error: 'INVALID_SIGNATURE', message: 'Webhook signature mismatch' });
    }
    const payload = req.body as {
      orderId?: string;
      paymentId?: string;
      status?: 'PAID' | 'FAILED';
    };
    if (!payload.orderId) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'orderId missing' });

    await withDbContext({ isSuperAdmin: true }, async (client) => {
      const txRes = await client.query(
        'SELECT * FROM payment_transactions WHERE provider_order_id = $1',
        [payload.orderId]
      );
      if (!txRes.rowCount) return;
      const tx = txRes.rows[0];
      if (tx.status === 'PAID') return; // idempotent

      const nextStatus = payload.status === 'FAILED' ? 'FAILED' : 'PAID';
      await client.query(
        'UPDATE payment_transactions SET status=$1, provider_payment_id=$2, raw_webhook=$3::jsonb, updated_at=now() WHERE id=$4',
        [nextStatus, payload.paymentId ?? null, raw, tx.id]
      );
      if (nextStatus === 'PAID') {
        await client.query(
          `UPDATE subscriptions SET status='SUPERSEDED' WHERE tenant_id=$1 AND status IN ('ACTIVE','GRACE','EXPIRED')`,
          [tx.tenant_id]
        );
        await client.query(`UPDATE subscriptions SET status='ACTIVE' WHERE id=$1`, [tx.subscription_id]);
        await client.query(`UPDATE tenants SET status='ACTIVE' WHERE id=$1`, [tx.tenant_id]);
      }
    });

    return reply.send({ ok: true });
  });
}
