import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { computeGatewayFeeBreakdown } from '@campus/shared';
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
             (SELECT count(*)::int FROM people WHERE tenant_id = $1 AND person_type = 'STUDENT' AND is_active = TRUE) AS students,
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

  // ===== SHAREABLE PUBLIC PAYMENT LINK CHECKOUT (MULTI-GATEWAY + GROSS-UP FEE CALCULATION) =====
  app.get('/api/v1/public/pay/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const cleanToken = String(token ?? '').trim();
    if (!cleanToken) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Missing payment link token' });

    const data = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const invRes = await client.query(
        `SELECT inv.*, t.display_name AS org_name, t.slug AS org_slug, t.status AS org_status, t.primary_contact_email
         FROM invoices inv
         JOIN tenants t ON t.id = inv.tenant_id
         WHERE inv.payment_link_token = $1
         LIMIT 1`,
        [cleanToken]
      );
      if (!invRes.rowCount) return null;
      const inv = invRes.rows[0];
      const netPaise = Number(inv.net_amount_paise ?? inv.amount_paise ?? 0);

      const gwRes = await client.query(
        `SELECT provider, display_name, is_active, mode, public_key, routing_note,
                COALESCE(platform_fee_percent, 0)::float AS platform_fee_percent,
                COALESCE(gateway_fee_percent, 0)::float AS gateway_fee_percent,
                COALESCE(gateway_fixed_paise, 0)::int AS gateway_fixed_paise,
                COALESCE(pass_fee_to_payer, TRUE) AS pass_fee_to_payer
         FROM payment_gateway_configs
         WHERE is_active = TRUE
         ORDER BY sort_order ASC`
      );

      const gateways = gwRes.rows.map((gw: any) => {
        const calc = computeGatewayFeeBreakdown(netPaise, {
          platformFeePercent: Number(gw.platform_fee_percent),
          gatewayFeePercent: Number(gw.gateway_fee_percent),
          gatewayFixedPaise: Number(gw.gateway_fixed_paise),
          passFeeToPayer: Boolean(gw.pass_fee_to_payer)
        });
        return {
          provider: gw.provider,
          display_name: gw.display_name,
          mode: gw.mode,
          public_key: gw.public_key ?? null,
          routing_note: gw.routing_note,
          platform_fee_percent: Number(gw.platform_fee_percent),
          gateway_fee_percent: Number(gw.gateway_fee_percent),
          gateway_fixed_paise: Number(gw.gateway_fixed_paise),
          pass_fee_to_payer: Boolean(gw.pass_fee_to_payer),
          ...calc
        };
      });

      return {
        invoice: {
          id: inv.id,
          invoice_number: inv.invoice_number,
          status: inv.status,
          due_date: inv.due_date,
          paid_at: inv.paid_at,
          notes: inv.notes,
          currency: inv.currency || 'INR',
          net_amount_paise: netPaise,
          fee_amount_paise: Number(inv.fee_amount_paise ?? 0),
          paid_gateway: inv.paid_gateway ?? null,
          paid_reference: inv.paid_reference ?? null
        },
        organization: {
          display_name: inv.org_name,
          slug: inv.org_slug,
          status: inv.org_status
        },
        gateways
      };
    });

    if (!data) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Payment link not found or expired.' });
    return reply.send(data);
  });

  app.post('/api/v1/public/pay/:token/initiate', async (req, reply) => {
    const { token } = req.params as { token: string };
    const { provider } = z.object({ provider: z.string().trim().min(2).max(40) }).parse(req.body ?? {});
    const cleanToken = String(token ?? '').trim();
    const provCode = provider.toUpperCase();
    const checkoutProvider = getPaymentProvider();

    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const invRes = await client.query(
        `SELECT inv.*, t.slug AS org_slug FROM invoices inv JOIN tenants t ON t.id = inv.tenant_id WHERE inv.payment_link_token = $1 LIMIT 1`,
        [cleanToken]
      );
      if (!invRes.rowCount) return { error: 404 as const, message: 'Payment link not found.' };
      const inv = invRes.rows[0];
      if (inv.status === 'PAID') return { error: 409 as const, message: 'Invoice is already paid.' };
      if (inv.status === 'CANCELLED') return { error: 409 as const, message: 'Invoice is cancelled.' };

      const gwRes = await client.query(
        `SELECT * FROM payment_gateway_configs WHERE provider = $1 AND is_active = TRUE LIMIT 1`,
        [provCode]
      );
      if (!gwRes.rowCount) return { error: 400 as const, message: `Payment method ${provCode} is not enabled.` };
      const gw = gwRes.rows[0];

      const netPaise = Number(inv.net_amount_paise ?? inv.amount_paise ?? 0);
      const breakdown = computeGatewayFeeBreakdown(netPaise, {
        platformFeePercent: Number(gw.platform_fee_percent ?? 0),
        gatewayFeePercent: Number(gw.gateway_fee_percent ?? 0),
        gatewayFixedPaise: Number(gw.gateway_fixed_paise ?? 0),
        passFeeToPayer: Boolean(gw.pass_fee_to_payer ?? true)
      });

      const order = await checkoutProvider.createOrder({
        amountPaise: breakdown.grossPaise,
        currency: inv.currency || 'INR',
        receipt: inv.invoice_number,
        notes: {
          tenantId: inv.tenant_id,
          invoiceId: inv.id,
          provider: provCode,
          netPaise: String(breakdown.netPaise),
          feePaise: String(breakdown.feePaise)
        }
      });

      const idemp = `pl_${inv.id}_${provCode}_${crypto.randomBytes(6).toString('hex')}`;
      let resolvedSubId: string | null = inv.subscription_id ?? null;
      if (!resolvedSubId) {
        const latestSub = await client.query<{ id: string }>(
          `SELECT id FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [inv.tenant_id]
        );
        resolvedSubId = latestSub.rows[0]?.id ?? null;
      }
      await client.query(
        `INSERT INTO payment_transactions (tenant_id, subscription_id, provider, provider_order_id, amount_paise, currency, status, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,'CREATED',$7)`,
        [inv.tenant_id, resolvedSubId, provCode, order.providerOrderId, breakdown.grossPaise, inv.currency || 'INR', idemp]
      );

      return {
        ok: true as const,
        order,
        breakdown,
        gateway: {
          provider: gw.provider,
          display_name: gw.display_name,
          mode: gw.mode,
          public_key: gw.public_key ?? order.keyId
        }
      };
    });

    if ('error' in out && out.error) {
      return reply.code(out.error).send({ error: 'PAYMENT_ERROR', message: out.message });
    }
    return reply.status(201).send(out);
  });

  app.post('/api/v1/public/pay/:token/confirm', async (req, reply) => {
    const { token } = req.params as { token: string };
    const body = z
      .object({
        provider: z.string().trim().min(2).max(40),
        order_id: z.string().trim().max(120).optional(),
        reference_number: z.string().trim().min(2).max(120)
      })
      .parse(req.body ?? {});
    const cleanToken = String(token ?? '').trim();
    const provCode = body.provider.toUpperCase();

    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const invRes = await client.query(
        `SELECT inv.*, t.display_name AS org_name FROM invoices inv JOIN tenants t ON t.id = inv.tenant_id WHERE inv.payment_link_token = $1 LIMIT 1`,
        [cleanToken]
      );
      if (!invRes.rowCount) return { error: 404 as const, message: 'Payment link not found.' };
      const inv = invRes.rows[0];
      if (inv.status === 'PAID') {
        return { ok: true as const, alreadyPaid: true, invoice: inv };
      }
      if (inv.status === 'CANCELLED') {
        return { error: 409 as const, message: 'Invoice is cancelled.' };
      }

      const gwRes = await client.query(`SELECT * FROM payment_gateway_configs WHERE provider = $1 LIMIT 1`, [provCode]);
      const gw = gwRes.rows[0];
      const netPaise = Number(inv.net_amount_paise ?? inv.amount_paise ?? 0);
      const breakdown = gw
        ? computeGatewayFeeBreakdown(netPaise, {
            platformFeePercent: Number(gw.platform_fee_percent ?? 0),
            gatewayFeePercent: Number(gw.gateway_fee_percent ?? 0),
            gatewayFixedPaise: Number(gw.gateway_fixed_paise ?? 0),
            passFeeToPayer: Boolean(gw.pass_fee_to_payer ?? true)
          })
        : { netPaise, feePaise: 0, grossPaise: netPaise, totalFeePercent: 0, isZeroFee: true };

      const updInv = await client.query(
        `UPDATE invoices
         SET status = 'PAID', paid_at = now(), updated_at = now(),
             fee_amount_paise = $1, paid_gateway = $2, paid_reference = $3,
             provider_order_id = COALESCE(provider_order_id, $4)
         WHERE id = $5 RETURNING *`,
        [breakdown.feePaise, provCode, body.reference_number, body.order_id ?? null, inv.id]
      );

      if (body.order_id) {
        await client.query(
          `UPDATE payment_transactions
           SET status = 'PAID', provider_payment_id = $1, updated_at = now()
           WHERE provider_order_id = $2`,
          [body.reference_number, body.order_id]
        );
      }

      const methodMap: Record<string, string> = {
        UPI: 'UPI',
        BANK_TRANSFER: 'BANK_TRANSFER',
        RAZORPAY: 'RAZORPAY',
        STRIPE: 'CARD'
      };
      const manualMethod = methodMap[provCode] ?? 'BANK_TRANSFER';
      await client.query(
        `INSERT INTO manual_payments (tenant_id, invoice_id, subscription_id, amount_paise, reference_number, payment_method, paid_on, notes)
         VALUES ($1,$2,$3,$4,$5,$6,CURRENT_DATE,$7)`,
        [
          inv.tenant_id,
          inv.id,
          inv.subscription_id ?? null,
          breakdown.netPaise,
          body.reference_number,
          manualMethod,
          `Paid via ${provCode} (Payer total ₹${(breakdown.grossPaise / 100).toLocaleString('en-IN')}, Fee ₹${(breakdown.feePaise / 100).toLocaleString('en-IN')}, Platform Net ₹${(breakdown.netPaise / 100).toLocaleString('en-IN')})`
        ]
      );

      if (inv.subscription_id) {
        await client.query(`UPDATE subscriptions SET status='ACTIVE' WHERE id=$1`, [inv.subscription_id]);
      }
      await client.query(`UPDATE tenants SET status='ACTIVE', hold_reason=NULL, held_at=NULL WHERE id=$1`, [inv.tenant_id]);

      await client.query(
        `INSERT INTO super_notifications (category, title, body, tenant_id)
         VALUES ('PAYMENT', $1, $2, $3)`,
        [
          `Payment Link Settled: ₹${(breakdown.netPaise / 100).toLocaleString('en-IN')} (${inv.org_name})`,
          `Invoice ${inv.invoice_number} paid via ${provCode} · Ref: ${body.reference_number} · Gross paid: ₹${(breakdown.grossPaise / 100).toLocaleString('en-IN')} · Fee: ₹${(breakdown.feePaise / 100).toLocaleString('en-IN')}`,
          inv.tenant_id
        ]
      );

      await writeAuditLog(client, {
        tenantId: inv.tenant_id,
        actorType: 'USER',
        actorLabel: `${inv.org_name} (Payment Link)`,
        action: 'PAYMENT_LINK_PAID',
        entityType: 'invoices',
        entityId: inv.id,
        newValue: { provider: provCode, reference: body.reference_number, ...breakdown },
        ipAddress: req.ip
      });

      return { ok: true as const, alreadyPaid: false, invoice: updInv.rows[0], breakdown };
    });

    if ('error' in out && out.error) {
      return reply.code(out.error).send({ error: 'PAYMENT_ERROR', message: out.message });
    }
    return reply.send(out);
  });
}
