import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { computeGatewayFeeBreakdown } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { requirePermission } from '../../plugins/auth.js';
import { getPaymentProvider } from '../../providers/payment.js';
import { sendWithTenantOrPlatformSmtp } from '../../providers/notifications.js';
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
        const [plansRes, addonsRes] = await Promise.all([
          client.query(`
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
          `),
          client.query(`SELECT * FROM addon_services WHERE is_active = TRUE ORDER BY price_paise ASC, code ASC`)
        ]);
        return {
          items: plansRes.rows,
          addons: addonsRes.rows,
          defaultFreeSmtp: true
        };
      });
    }
  );

  app.post(
    '/api/v1/billing/checkout',
    { preHandler: [requirePermission('billing', 'upgrade')] },
    async (req, reply) => {
      const body = z
        .object({
          planId: z.string().uuid().optional(),
          billingCycle: z.enum(['MONTHLY', 'YEARLY']).optional(),
          selectedAddonCodes: z.array(z.string().trim().max(40)).optional().default([]),
          couponCode: z.string().trim().max(40).optional().nullable(),
          action: z.enum(['BUY', 'UPGRADE', 'RENEW', 'ADDONS']).optional().default('UPGRADE')
        })
        .parse(req.body ?? {});
      const u = req.authUser!;

      const result = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
        const curSubRes = await client.query(
          `SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.price_paise AS cur_price_paise, p.billing_cycle AS cur_billing_cycle
           FROM subscriptions s JOIN plans p ON p.id = s.plan_id
           WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1`,
          [u.tenantId]
        );
        const curSub = curSubRes.rows[0] ?? null;

        const targetPlanId = body.planId || curSub?.plan_id;
        if (!targetPlanId) return { error: 'NO_PLAN' as const };
        const pRes = await client.query('SELECT * FROM plans WHERE id = $1 AND is_active = TRUE LIMIT 1', [targetPlanId]);
        if (!pRes.rowCount) return null;
        const plan = pRes.rows[0];

        const tenantRes = await client.query(
          `SELECT id, slug, display_name, primary_contact_email, addon_packs, selected_addons FROM tenants WHERE id = $1 LIMIT 1`,
          [u.tenantId]
        );
        const tenantRow = tenantRes.rows[0];

        const chosenCycle = body.billingCycle ?? (plan.billing_cycle === 'YEARLY' ? 'YEARLY' : 'MONTHLY');
        let basePaise = 0;
        if (body.action !== 'ADDONS') {
          const planPrice = Number(plan.price_paise ?? 0);
          if (chosenCycle === 'YEARLY' && plan.billing_cycle !== 'YEARLY' && Number(plan.validity_days) <= 31) {
            basePaise = planPrice * 12;
          } else {
            basePaise = planPrice;
          }
        }

        const cleanCodes = Array.from(new Set((body.selectedAddonCodes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean)));
        let addonPaise = 0;
        const resolvedAddons: any[] = [];
        if (cleanCodes.length > 0) {
          const aRes = await client.query(
            `SELECT code, name, price_paise, billing_cycle, billing_unit FROM addon_services WHERE is_active = TRUE AND upper(code) = ANY($1::text[])`,
            [cleanCodes]
          );
          for (const a of aRes.rows) {
            const p = Number(a.price_paise ?? 0);
            const eff = chosenCycle === 'YEARLY' && a.billing_cycle === 'MONTHLY' ? p * 12 : p;
            addonPaise += eff;
            resolvedAddons.push({ ...a, effective_paise: eff });
          }
        }

        const subtotalPaise = basePaise + addonPaise;
        let discountPaise = 0;
        let appliedCoupon: string | null = null;
        if (body.couponCode?.trim()) {
          const cRes = await client.query(
            `SELECT * FROM promo_coupons WHERE upper(code) = upper($1) AND is_active = TRUE LIMIT 1`,
            [body.couponCode.trim()]
          );
          const c = cRes.rows[0];
          if (!c) return { error: 'COUPON_INVALID' as const, message: 'Promo coupon not found or inactive.' };
          if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) {
            return { error: 'COUPON_INVALID' as const, message: 'Promo coupon has expired.' };
          }
          if (Number(c.redeemed_count) >= Number(c.max_redemptions)) {
            return { error: 'COUPON_INVALID' as const, message: 'Promo coupon redemption limit reached.' };
          }
          if (c.coupon_kind === 'DISCOUNT' || Number(c.discount_percent) > 0 || Number(c.discount_paise) > 0) {
            if (c.is_discount_enabled === false) {
              return { error: 'COUPON_DISABLED' as const, message: 'Discount redemption for this coupon is currently paused by Super Admin.' };
            }
            const assigned: string[] = Array.isArray(c.assigned_tenant_ids) ? c.assigned_tenant_ids : [];
            if (assigned.length > 0 && !assigned.includes(u.tenantId!)) {
              return { error: 'COUPON_NOT_ASSIGNED' as const, message: 'This coupon code is not linked to your organization.' };
            }
            if (Number(c.discount_percent) > 0) {
              discountPaise = Math.round((subtotalPaise * Number(c.discount_percent)) / 100);
            } else {
              discountPaise = Number(c.discount_paise ?? 0);
            }
            discountPaise = Math.min(subtotalPaise, Math.max(0, discountPaise));
            appliedCoupon = c.code;
          } else {
            return { error: 'COUPON_WRONG_TYPE' as const, message: `"${c.code}" is a Trial Extension coupon — redeem it in the Coupon section instead.` };
          }
        }

        const totalPaise = Math.max(0, subtotalPaise - discountPaise);
        const validityDays = chosenCycle === 'YEARLY' ? Math.max(365, Number(plan.validity_days)) : Number(plan.validity_days || 30);
        const expiresAt = new Date(Date.now() + validityDays * 86_400_000);
        const graceEndsAt = new Date(expiresAt.getTime() + Number(plan.grace_period_days || 7) * 86_400_000);

        // Only insert a PENDING subscription for BUY/UPGRADE/RENEW; keep current active workspace untouched until PAID!
        let targetSubId: string | null = curSub?.id ?? null;
        if (body.action !== 'ADDONS') {
          const subRes = await client.query(
            `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, starts_at, expires_at, grace_ends_at, limits_snapshot, modules_snapshot)
             VALUES ($1,$2,$3,$4,now(),$5,$6,$7::jsonb,$8::jsonb) RETURNING *`,
            [
              u.tenantId,
              plan.id,
              totalPaise === 0 ? 'ACTIVE' : 'PENDING',
              chosenCycle,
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
          targetSubId = subRes.rows[0].id;
        }

        const invNum = `INV-${String(tenantRow?.slug || 'ORG').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)}-${String(Date.now()).slice(-6)}`;
        const payToken = `pay_${crypto.randomBytes(12).toString('hex')}`;
        const lines = [
          body.action === 'ADDONS' ? `Add-On Service Purchase (${chosenCycle})` : `Plan: ${plan.name} (${chosenCycle}) — ₹${Math.round(basePaise / 100).toLocaleString('en-IN')}`,
          ...resolvedAddons.map((a) => `Add-On: ${a.name} (${a.code}) — ₹${Math.round(a.effective_paise / 100).toLocaleString('en-IN')}`),
          'Built-In Email / SMTP Sharing — ₹0 (Included Free)',
          appliedCoupon ? `Discount Coupon (${appliedCoupon}) — -₹${Math.round(discountPaise / 100).toLocaleString('en-IN')}` : null,
          `Net Bill Total: ₹${Math.round(totalPaise / 100).toLocaleString('en-IN')}`
        ].filter(Boolean);

        const checkoutMeta = {
          action_type: body.action,
          plan_id: plan.id,
          plan_code: plan.code,
          plan_name: plan.name,
          billing_cycle: chosenCycle,
          selected_addon_codes: cleanCodes,
          selected_addons: resolvedAddons,
          coupon_code: appliedCoupon,
          discount_paise: discountPaise,
          base_paise: basePaise,
          addon_paise: addonPaise
        };

        const invRes = await client.query(
          `INSERT INTO invoices (
             tenant_id, subscription_id, invoice_number, amount_paise, net_amount_paise, currency,
             status, due_date, notes, created_by, payment_link_token, paid_at, checkout_metadata
           ) VALUES ($1,$2,$3,$4,$5,'INR',$6,(CURRENT_DATE + INTERVAL '7 days')::date,$7,$8,$9,$10,$11::jsonb)
           RETURNING *`,
          [
            u.tenantId,
            targetSubId,
            invNum,
            totalPaise,
            totalPaise,
            totalPaise === 0 ? 'PAID' : 'ISSUED',
            lines.join('\n'),
            u.id,
            payToken,
            totalPaise === 0 ? new Date().toISOString() : null,
            JSON.stringify(checkoutMeta)
          ]
        );
        const invoice = invRes.rows[0];

        if (totalPaise === 0) {
          if (body.action !== 'ADDONS' && targetSubId) {
            await client.query(
              `UPDATE subscriptions SET status='SUPERSEDED' WHERE tenant_id=$1 AND id <> $2 AND status IN ('ACTIVE','TRIAL','GRACE','EXPIRED')`,
              [u.tenantId, targetSubId]
            );
          }
          const nextPacks = { ...(tenantRow?.addon_packs ?? {}), email_smtp: true };
          for (const code of cleanCodes) {
            if (code === 'SMS') nextPacks.sms = true;
            if (code === 'WHATSAPP') nextPacks.whatsapp = true;
          }
          await client.query(
            `UPDATE tenants SET status='ACTIVE', hold_reason=NULL, held_at=NULL, addon_packs=$1::jsonb, selected_addons=$2::jsonb WHERE id=$3`,
            [JSON.stringify(nextPacks), JSON.stringify(resolvedAddons), u.tenantId]
          );
          if (appliedCoupon) {
            await client.query(`UPDATE promo_coupons SET redeemed_count = redeemed_count + 1 WHERE upper(code) = upper($1)`, [appliedCoupon]);
          }
        }

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: totalPaise === 0 ? 'PLAN_OR_ADDON_ACTIVATED_FREE' : 'PLAN_CHECKOUT_INVOICE_CREATED',
          entityType: 'invoices',
          entityId: invoice.id,
          newValue: { ...checkoutMeta, invoice_number: invNum, total_paise: totalPaise },
          ipAddress: req.ip
        });

        return {
          ok: true as const,
          activatedImmediately: totalPaise === 0,
          invoice,
          paymentUrl: `/pay?token=${payToken}`,
          pricingBreakdown: checkoutMeta
        };
      });

      if (!result) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Plan not found' });
      if ('error' in result) {
        return reply.code(400).send({ error: result.error, message: (result as any).message || 'Invalid checkout selection.' });
      }
      return reply.code(201).send(result);
    }
  );

  // Informational GET handler (opening webhook URL in a browser won't throw 404)
  app.get('/api/v1/billing/webhooks/:provider', async (req) => {
    const { provider } = req.params as { provider: string };
    return {
      ok: true,
      provider: String(provider).toUpperCase(),
      method: 'POST required for signed gateway callbacks',
      status: 'Webhook listener active & ready'
    };
  });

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

      const prevSubRes = await client.query(
        `SELECT s.plan_id, p.name AS plan_name, p.price_paise
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id
         WHERE s.tenant_id = $1 AND s.id IS DISTINCT FROM $2
         ORDER BY s.created_at DESC LIMIT 1`,
        [inv.tenant_id, inv.subscription_id ?? null]
      );
      if (inv.subscription_id) {
        await client.query(
          `UPDATE subscriptions SET status='SUPERSEDED' WHERE tenant_id=$1 AND id <> $2 AND status IN ('ACTIVE','TRIAL','GRACE','EXPIRED','PENDING')`,
          [inv.tenant_id, inv.subscription_id]
        );
        await client.query(`UPDATE subscriptions SET status='ACTIVE' WHERE id=$1`, [inv.subscription_id]);
      }

      // Apply purchased add-ons + coupon usage from checkout_metadata
      const meta = (inv.checkout_metadata && typeof inv.checkout_metadata === 'object' ? inv.checkout_metadata : {}) as any;
      if (meta.plan_id && meta.action_type !== 'ADDONS') {
        const oldPlan = prevSubRes.rows[0] ?? null;
        const newPlanRes = await client.query(`SELECT id, name, price_paise FROM plans WHERE id=$1 LIMIT 1`, [meta.plan_id]);
        const newPlan = newPlanRes.rows[0] ?? null;
        if (newPlan) {
          const oldPaise = Number(oldPlan?.price_paise ?? 0);
          const newPaise = Number(newPlan.price_paise ?? 0);
          const changeType =
            oldPlan && oldPlan.plan_id === newPlan.id
              ? 'renewal'
              : newPaise >= oldPaise
                ? 'upgrade'
                : 'downgrade';
          await client.query(
            `INSERT INTO plan_change_events (tenant_id, tenant_name, from_plan_id, from_plan_name, to_plan_id, to_plan_name, change_type, mrr_delta_paise)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
              inv.tenant_id,
              inv.org_name,
              oldPlan?.plan_id ?? null,
              oldPlan?.plan_name ?? null,
              newPlan.id,
              newPlan.name,
              changeType,
              newPaise - oldPaise
            ]
          );
        }
      }
      if (Array.isArray(meta.selected_addon_codes) && meta.selected_addon_codes.length > 0) {
        const curT = await client.query('SELECT addon_packs, selected_addons FROM tenants WHERE id=$1', [inv.tenant_id]);
        const oldPacks = curT.rows[0]?.addon_packs ?? {};
        const nextPacks = { ...oldPacks, email_smtp: true };
        for (const c of meta.selected_addon_codes) {
          const uc = String(c).toUpperCase();
          if (uc === 'SMS') nextPacks.sms = true;
          if (uc === 'WHATSAPP') nextPacks.whatsapp = true;
        }
        const existingAddons: any[] = Array.isArray(curT.rows[0]?.selected_addons) ? curT.rows[0].selected_addons : [];
        const newAddons: any[] = Array.isArray(meta.selected_addons) ? meta.selected_addons : [];
        const mergedByCode = new Map<string, any>();
        for (const a of [...existingAddons, ...newAddons]) {
          const code = String(typeof a === 'string' ? a : a?.code ?? '').toUpperCase();
          if (code) mergedByCode.set(code, typeof a === 'string' ? { code } : a);
        }
        await client.query(
          `UPDATE tenants SET addon_packs=$1::jsonb, selected_addons=$2::jsonb WHERE id=$3`,
          [JSON.stringify(nextPacks), JSON.stringify(Array.from(mergedByCode.values())), inv.tenant_id]
        );
      }
      if (meta.coupon_code) {
        await client.query(`UPDATE promo_coupons SET redeemed_count = redeemed_count + 1 WHERE upper(code) = upper($1)`, [meta.coupon_code]);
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

      const recipientEmail = (await client.query<{ primary_contact_email: string | null }>('SELECT primary_contact_email FROM tenants WHERE id=$1', [inv.tenant_id])).rows[0]?.primary_contact_email;
      if (recipientEmail) {
        void sendWithTenantOrPlatformSmtp(
          inv.tenant_id,
          recipientEmail,
          `${inv.org_name} — Payment Confirmed (${inv.invoice_number})`,
          `Payment of ₹${(breakdown.grossPaise / 100).toLocaleString('en-IN')} via ${provCode} (Ref: ${body.reference_number}) is confirmed for ${inv.org_name}.\n\nYour One Smart ID QR workspace & selected plan/add-ons are now ACTIVE.`
        );
      }

      return { ok: true as const, alreadyPaid: false, invoice: updInv.rows[0], breakdown };
    });

    if ('error' in out && out.error) {
      return reply.code(out.error).send({ error: 'PAYMENT_ERROR', message: out.message });
    }
    return reply.send(out);
  });
}
