import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createPlanSchema,
  DEFAULT_ADDON_PACKS,
  DEFAULT_INSTITUTION_SETTINGS,
  DEFAULT_REMINDER_DAYS,
  enforceSkuModules,
  normalizeBillingCycle,
  onboardTenantSchema,
  platformFieldRuleUpdateSchema,
  platformOwnerChangePasswordSchema,
  platformOwnerUpdateProfileSchema,
  updateTenantDetailsSchema,
  updateTenantSubscriptionSchema
} from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { requireSuperAdmin } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { hashSecret, sha256Hex, verifySecret } from '../../utils/crypto.js';
import { generateTemporaryPassword, tempPasswordExpiryDate, validatePasswordStrength } from '../../utils/passwordPolicy.js';

export function registerSuperAdminRoutes(app: FastifyInstance): void {
  const preHandler = [requireSuperAdmin()];

  // ==========================================
  // SINGLE PLATFORM OWNER (SUPER_ADMIN) — NO ADDITIONAL SUPER ADMINS ALLOWED
  // ==========================================
  app.get('/api/v1/super/owners', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT id, email, phone, full_name, is_active, last_login_at, created_at
         FROM platform_users ORDER BY created_at ASC LIMIT 1`
      );
      return { items: res.rows };
    });
  });

  app.patch('/api/v1/super/owners/me', { preHandler }, async (req, reply) => {
    const body = platformOwnerUpdateProfileSchema.parse(req.body ?? {});
    const u = req.authUser!;
    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query(`SELECT id, email, phone, full_name FROM platform_users WHERE id = $1 LIMIT 1`, [u.id]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const nextEmail = body.email ? body.email.trim().toLowerCase() : old.email;
      const nextPhone = body.phone !== undefined ? (body.phone ? body.phone.trim() : null) : old.phone;
      const nextName = body.full_name ? body.full_name.trim() : old.full_name;
      const res = await client.query(
        `UPDATE platform_users SET email = $1, phone = $2, full_name = $3 WHERE id = $4
         RETURNING id, email, phone, full_name, is_active, last_login_at, created_at`,
        [nextEmail, nextPhone, nextName, u.id]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: nextEmail,
        action: 'PLATFORM_OWNER_PROFILE_UPDATED',
        entityType: 'platform_users',
        entityId: u.id,
        oldValue: old,
        newValue: { email: nextEmail, phone: nextPhone, full_name: nextName }
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Platform owner not found' });
    return reply.send({ ok: true, owner: updated });
  });

  app.post('/api/v1/super/owners/me/change-password', { preHandler }, async (req, reply) => {
    const body = platformOwnerChangePasswordSchema.parse(req.body);
    const strength = validatePasswordStrength(body.newPassword, { currentPassword: body.currentPassword });
    if (!strength.ok) {
      return reply.code(400).send({ error: 'WEAK_PASSWORD', message: strength.message });
    }
    const u = req.authUser!;

    const ok = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query<{ password_hash: string; email: string }>(
        'SELECT password_hash, email FROM platform_users WHERE id = $1',
        [u.id]
      );
      if (!res.rowCount || !(await verifySecret(res.rows[0].password_hash, body.currentPassword))) {
        return false;
      }
      const nextHash = await hashSecret(body.newPassword);
      await client.query('UPDATE platform_users SET password_hash = $1 WHERE id = $2', [nextHash, u.id]);
      await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE platform_user_id = $1 AND revoked_at IS NULL', [
        u.id
      ]);
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: res.rows[0].email,
        action: 'PLATFORM_OWNER_PASSWORD_CHANGED',
        entityType: 'platform_users',
        entityId: u.id,
        ipAddress: req.ip
      });
      return true;
    });

    if (!ok) return reply.code(400).send({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect' });
    return reply.send({ ok: true, message: 'Password updated successfully' });
  });

  // ==========================================
  // SUPER ADMIN CONFIGURABLE COMPULSORY (*) FIELDS (UNIFIED FOR ALL ORG FORMS)
  // ==========================================
  app.get('/api/v1/super/field-rules', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT * FROM platform_field_rules
         WHERE form_scope = 'UNIFIED'
         ORDER BY sort_order ASC, label ASC`
      );
      return { items: res.rows };
    });
  });

  app.put('/api/v1/super/field-rules', { preHandler }, async (req) => {
    const { items } = z.object({ items: z.array(platformFieldRuleUpdateSchema) }).parse(req.body);
    const u = req.authUser!;
    return withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const updated = [];
      for (const item of items) {
        const res = await client.query(
          `UPDATE platform_field_rules
           SET is_required = $1, is_visible = $2, label = COALESCE($3, label), updated_by = $4, updated_at = now()
           WHERE form_scope = 'UNIFIED' AND field_key = $5
           RETURNING *`,
          [item.is_required, item.is_visible, item.label ?? null, u.id, item.field_key]
        );
        if (res.rowCount) updated.push(res.rows[0]);
      }
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLATFORM_FIELD_RULES_UPDATED',
        entityType: 'platform_field_rules',
        newValue: items,
        ipAddress: req.ip
      });
      return { items: updated };
    });
  });

  app.post('/api/v1/super/field-rules', { preHandler }, async (req, reply) => {
    const body = z
      .object({
        field_key: z
          .string()
          .trim()
          .min(2)
          .max(60)
          .regex(/^[a-z][a-z0-9_]*$/, 'Field key must start with a letter and use lowercase/numbers/underscores'),
        label: z.string().trim().min(1).max(120),
        is_required: z.boolean().default(false),
        is_visible: z.boolean().default(true)
      })
      .parse(req.body);
    const u = req.authUser!;

    const created = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const sortRes = await client.query<{ next_order: number }>(
        `SELECT COALESCE(MAX(sort_order), 0)::int + 1 AS next_order FROM platform_field_rules WHERE form_scope = 'UNIFIED'`
      );
      const res = await client.query(
        `INSERT INTO platform_field_rules (form_scope, field_key, label, is_required, is_visible, sort_order, updated_by)
         VALUES ('UNIFIED',$1,$2,$3,$4,$5,$6) RETURNING *`,
        [body.field_key, body.label, body.is_required, body.is_visible, sortRes.rows[0].next_order, u.id]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLATFORM_FIELD_RULE_CREATED',
        entityType: 'platform_field_rules',
        entityId: res.rows[0].id,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    return reply.code(201).send(created);
  });

  app.patch('/api/v1/super/field-rules/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = z
      .object({
        label: z.string().trim().min(1).max(120).optional(),
        is_required: z.boolean().optional(),
        is_visible: z.boolean().optional()
      })
      .parse(req.body);
    const u = req.authUser!;

    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM platform_field_rules WHERE id = $1', [id]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const merged = { ...old, ...patch };
      const res = await client.query(
        `UPDATE platform_field_rules
         SET label=$1, is_required=$2, is_visible=$3, updated_by=$4, updated_at=now()
         WHERE id=$5 RETURNING *`,
        [merged.label, merged.is_required, merged.is_visible, u.id, id]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLATFORM_FIELD_RULE_MODIFIED',
        entityType: 'platform_field_rules',
        entityId: id,
        oldValue: old,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field rule not found' });
    return reply.send(updated);
  });

  app.delete('/api/v1/super/field-rules/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;

    const ok = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM platform_field_rules WHERE id = $1', [id]);
      if (!oldRes.rowCount) return false;
      await client.query('DELETE FROM platform_field_rules WHERE id = $1', [id]);
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLATFORM_FIELD_RULE_DELETED',
        entityType: 'platform_field_rules',
        entityId: id,
        oldValue: oldRes.rows[0],
        ipAddress: req.ip
      });
      return true;
    });
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field rule not found' });
    return reply.send({ ok: true });
  });

  // ==========================================
  // PLANS / PACKAGES (LIST WITH FEATURES, CREATE, EDIT, FEATURE TOGGLES)
  // ==========================================
  app.get('/api/v1/super/plans', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(`
        SELECT p.*,
          COALESCE((
            SELECT json_agg(json_build_object(
              'id', f.id,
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
        ORDER BY p.price_paise ASC
      `);
      return { items: res.rows };
    });
  });

  // Create a new dynamic plan feature from Super Admin console (+ Add Feature button)
  app.post('/api/v1/super/features', { preHandler }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(2).max(120),
        key: z.string().trim().min(2).max(80).regex(/^[a-z0-9_]+$/).optional(),
        description: z.string().max(300).optional().default(''),
        category: z.enum(['core', 'module', 'dashboard', 'addon']).default('addon'),
        plan_id: z.string().uuid().optional().nullable(),
        is_included: z.boolean().optional().default(true)
      })
      .parse(req.body);
    const u = req.authUser!;
    const cleanKey =
      body.key ||
      body.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (cleanKey.length < 2) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Feature key must be at least 2 characters.' });
    }
    const created = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const fRes = await client.query(
        `INSERT INTO features (key, name, description, category, sort_order)
         VALUES ($1, $2, $3, $4, (SELECT COALESCE(max(sort_order), 0) + 1 FROM features))
         ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, category = EXCLUDED.category
         RETURNING *`,
        [cleanKey, body.name, body.description, body.category]
      );
      const feat = fRes.rows[0];
      // Ensure every existing plan has a row for the new feature
      const allPlans = await client.query<{ id: string }>('SELECT id FROM plans');
      for (const p of allPlans.rows) {
        const inc = body.plan_id ? (p.id === body.plan_id ? body.is_included : false) : false;
        await client.query(
          `INSERT INTO plan_features (plan_id, feature_id, is_included)
           VALUES ($1, $2, $3)
           ON CONFLICT (plan_id, feature_id)
           DO UPDATE SET is_included = CASE WHEN $4 THEN EXCLUDED.is_included ELSE plan_features.is_included END`,
          [p.id, feat.id, inc, Boolean(body.plan_id && p.id === body.plan_id)]
        );
      }
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'FEATURE_CREATED',
        entityType: 'features',
        entityId: feat.id,
        newValue: { key: cleanKey, name: body.name, category: body.category, plan_id: body.plan_id ?? null },
        ipAddress: req.ip
      });
      return feat;
    });
    return reply.code(201).send(created);
  });

  app.put('/api/v1/super/plans/:id/features', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { features } = z
      .object({
        features: z.array(
          z.object({
            key: z.string().min(1),
            is_included: z.boolean()
          })
        )
      })
      .parse(req.body);
    const u = req.authUser!;

    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const planRes = await client.query('SELECT id, code, name FROM plans WHERE id = $1', [id]);
      if (!planRes.rowCount) return null;
      const enabledKeys: string[] = [];
      for (const item of features) {
        const fRes = await client.query<{ id: string }>('SELECT id FROM features WHERE key = $1', [item.key]);
        if (!fRes.rowCount) continue;
        await client.query(
          `INSERT INTO plan_features (plan_id, feature_id, is_included)
           VALUES ($1, $2, $3)
           ON CONFLICT (plan_id, feature_id)
           DO UPDATE SET is_included = EXCLUDED.is_included`,
          [id, fRes.rows[0].id, item.is_included]
        );
        if (item.is_included) enabledKeys.push(item.key);
      }
      await client.query('UPDATE plans SET enabled_modules = $1::jsonb WHERE id = $2', [
        JSON.stringify(enabledKeys),
        id
      ]);
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLAN_FEATURES_UPDATED',
        entityType: 'plan_features',
        entityId: id,
        newValue: { plan: planRes.rows[0].code, enabledKeys },
        ipAddress: req.ip
      });
      return { ok: true, enabledKeys };
    });

    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Plan not found' });
    return reply.send(out);
  });

  app.post('/api/v1/super/plans', { preHandler }, async (req, reply) => {
    const body = createPlanSchema.parse(req.body);
    const u = req.authUser!;
    const created = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const normalizedCycle = normalizeBillingCycle(undefined, { validityDays: body.validity_days });
      const resolvedCycle = normalizedCycle === 'UNKNOWN' ? 'MONTHLY' : normalizedCycle;
      const res = await client.query(
        `INSERT INTO plans (code, name, price_paise, currency, billing_cycle, validity_days, grace_period_days,
           warning_days_before_expiry, max_students, max_staff, max_devices, max_institutions,
           enabled_modules, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
         RETURNING *`,
        [
          body.code,
          body.name,
          body.price_paise,
          body.currency,
          resolvedCycle,
          body.validity_days,
          body.grace_period_days,
          body.warning_days_before_expiry,
          body.max_students,
          body.max_staff,
          body.max_devices,
          body.max_institutions,
          JSON.stringify(body.enabled_modules),
          body.is_active
        ]
      );
      await client.query(
        `INSERT INTO plan_features (plan_id, feature_id, is_included)
         SELECT $1, f.id, TRUE FROM features f
         ON CONFLICT (plan_id, feature_id) DO NOTHING`,
        [res.rows[0].id]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLAN_CREATED',
        entityType: 'plans',
        entityId: res.rows[0].id,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    return reply.code(201).send(created);
  });

  app.patch('/api/v1/super/plans/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = createPlanSchema.partial().parse(req.body);
    const u = req.authUser!;

    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM plans WHERE id = $1', [id]);
      if (!oldRes.rowCount) return null;
      const oldRow = oldRes.rows[0];
      const merged = { ...oldRow, ...patch };
      const normalizedCycle = normalizeBillingCycle(merged.billing_cycle, { validityDays: merged.validity_days });
      const resolvedCycle = normalizedCycle === 'UNKNOWN' ? 'MONTHLY' : normalizedCycle;
      const res = await client.query(
        `UPDATE plans SET name=$1, price_paise=$2, billing_cycle=$3, validity_days=$4, grace_period_days=$5,
           max_students=$6, max_staff=$7, max_devices=$8, max_institutions=$9,
           enabled_modules=$10::jsonb, is_active=$11
         WHERE id=$12 RETURNING *`,
        [
          merged.name,
          merged.price_paise,
          resolvedCycle,
          merged.validity_days,
          merged.grace_period_days,
          merged.max_students,
          merged.max_staff,
          merged.max_devices,
          merged.max_institutions,
          JSON.stringify(merged.enabled_modules),
          merged.is_active,
          id
        ]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PLAN_UPDATED',
        entityType: 'plans',
        entityId: id,
        oldValue: oldRow,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Plan not found' });
    return reply.send(updated);
  });

  // ==========================================
  // TENANTS / ORGANIZATIONS (VIEW, EDIT, CONTROL, ONBOARD)
  // ==========================================
  app.get('/api/v1/super/tenants', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(`
        SELECT t.*,
          (SELECT count(*)::int FROM institutions i WHERE i.tenant_id = t.id) AS institution_count,
          (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS user_count,
          (SELECT json_build_object(
            'id', s.id,
            'plan_id', s.plan_id,
            'status', s.status,
            'expires_at', s.expires_at,
            'grace_ends_at', s.grace_ends_at,
            'plan_name', p.name,
            'plan_code', p.code
          ) FROM subscriptions s JOIN plans p ON p.id = s.plan_id
            WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) AS active_subscription
        FROM tenants t
        ORDER BY t.created_at DESC
      `);
      return { items: res.rows };
    });
  });

  app.get('/api/v1/super/tenants/:slugOrId', { preHandler }, async (req, reply) => {
    const raw = String((req.params as { slugOrId: string }).slugOrId).trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const q = `
        SELECT t.*,
          (SELECT count(*)::int FROM institutions i WHERE i.tenant_id = t.id) AS institution_count,
          (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS user_count,
          (SELECT json_build_object(
            'id', s.id, 'plan_id', s.plan_id, 'status', s.status,
            'billing_cycle', s.billing_cycle, 'coupon_code', s.coupon_code,
            'starts_at', s.starts_at, 'expires_at', s.expires_at, 'grace_ends_at', s.grace_ends_at,
            'reminder_days', s.reminder_days, 'reminder_daily_from_13', s.reminder_daily_from_13,
            'plan_name', p.name, 'plan_code', p.code
          ) FROM subscriptions s JOIN plans p ON p.id = s.plan_id
            WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) AS active_subscription,
          (SELECT json_build_object(
            'id', u.id, 'full_name', u.full_name, 'email', u.email, 'username', u.username
          ) FROM users u WHERE u.tenant_id = t.id AND (u.is_tenant_admin = TRUE OR u.user_category = 'ADMIN')
            ORDER BY u.is_tenant_admin DESC, u.created_at ASC LIMIT 1) AS primary_admin,
          COALESCE((SELECT json_agg(a.old_slug ORDER BY a.created_at DESC) FROM tenant_slug_aliases a WHERE a.tenant_id = t.id), '[]'::json) AS slug_aliases
        FROM tenants t
        WHERE ${isUuid ? 't.id = $1' : 'lower(t.slug) = lower($1)'}
        LIMIT 1`;
      const res = await client.query(q, [raw]);
      if (res.rowCount) return { tenant: res.rows[0], redirectToSlug: null };

      if (!isUuid) {
        const aliasRes = await client.query<{ slug: string }>(
          `SELECT t.slug FROM tenant_slug_aliases a JOIN tenants t ON t.id = a.tenant_id WHERE lower(a.old_slug) = lower($1) LIMIT 1`,
          [raw]
        );
        if (aliasRes.rowCount) {
          const canon = await client.query(
            `SELECT t.*,
               (SELECT count(*)::int FROM institutions i WHERE i.tenant_id = t.id) AS institution_count,
               (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS user_count,
               (SELECT json_build_object(
                 'id', s.id, 'plan_id', s.plan_id, 'status', s.status,
                 'billing_cycle', s.billing_cycle, 'coupon_code', s.coupon_code,
                 'starts_at', s.starts_at, 'expires_at', s.expires_at, 'grace_ends_at', s.grace_ends_at,
                 'reminder_days', s.reminder_days, 'reminder_daily_from_13', s.reminder_daily_from_13,
                 'plan_name', p.name, 'plan_code', p.code
               ) FROM subscriptions s JOIN plans p ON p.id = s.plan_id
                 WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) AS active_subscription
             FROM tenants t WHERE lower(t.slug) = lower($1) LIMIT 1`,
            [aliasRes.rows[0].slug]
          );
          if (canon.rowCount) return { tenant: canon.rows[0], redirectToSlug: aliasRes.rows[0].slug };
        }
      }
      return null;
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  app.post('/api/v1/super/tenants/onboard', { preHandler }, async (req, reply) => {
    const body = onboardTenantSchema.parse(req.body);
    if (body.admin_password?.trim()) {
      const pwCheck = validatePasswordStrength(body.admin_password.trim());
      if (!pwCheck.ok) {
        return reply.code(400).send({ error: 'WEAK_PASSWORD', message: pwCheck.message });
      }
    }
    const u = req.authUser!;
    const tempPassword = body.admin_password?.trim() || generateTemporaryPassword(12);
    const tempExpiresAt = tempPasswordExpiryDate(72);
    const adminPasswordHash = await hashSecret(tempPassword);

    const created = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      // Enforce dynamic compulsory (*) field rules set by Super Admin (both built-in AND custom fields!)
      const rulesRes = await client.query<{ field_key: string; label: string; is_required: boolean; is_visible: boolean }>(
        `SELECT field_key, label, is_required, is_visible FROM platform_field_rules WHERE form_scope = 'UNIFIED'`
      );
      const customFieldsObj: Record<string, unknown> = { ...(body.custom_fields ?? {}) };
      for (const r of rulesRes.rows) {
        if (!r.is_visible || !r.is_required) continue;
        const val =
          (body as Record<string, unknown>)[r.field_key] !== undefined && (body as Record<string, unknown>)[r.field_key] !== ''
            ? (body as Record<string, unknown>)[r.field_key]
            : customFieldsObj[r.field_key];
        if (val === undefined || val === null || String(val).trim() === '') {
          throw Object.assign(new Error(`${r.label} is required (*)`), { statusCode: 400 });
        }
      }

      const planRes = await client.query('SELECT * FROM plans WHERE id = $1', [body.plan_id]);
      if (!planRes.rowCount) {
        throw Object.assign(new Error('Plan not found'), { statusCode: 404 });
      }
      const plan = planRes.rows[0];

      // Resolve requested units (supports multi-unit onboarding strictly bounded by plan.max_institutions)
      const requestedUnits =
        body.units && body.units.length > 0
          ? body.units
          : [
              {
                name: body.institution_name,
                code: body.institution_code,
                unit_type: body.institution_unit_type
              }
            ];
      const maxInstitutions = Math.max(1, Number(plan.max_institutions ?? 1));
      if (requestedUnits.length > maxInstitutions) {
        throw Object.assign(
          new Error(
            `Plan "${plan.name}" allows a maximum of ${maxInstitutions} unit(s). Remove ${requestedUnits.length - maxInstitutions} unit(s) or choose a higher plan.`
          ),
          { statusCode: 400 }
        );
      }

      const normalizedUnits = requestedUnits.map((unit, idx) => ({
        name: unit.name.trim(),
        code: (
          unit.code?.trim() ||
          (idx === 0 ? `${body.slug}-MAIN` : `${body.slug}-U${idx + 1}`)
        ).toUpperCase(),
        unit_type: unit.unit_type
      }));
      const seenCodes = new Set<string>();
      for (const unit of normalizedUnits) {
        if (seenCodes.has(unit.code)) {
          throw Object.assign(new Error(`Duplicate unit code "${unit.code}" in onboarding form.`), {
            statusCode: 400
          });
        }
        seenCodes.add(unit.code);
      }

      const sku = body.product_sku ?? 'FULL_CAMPUS';
      const addons = { ...DEFAULT_ADDON_PACKS, ...(body.addon_packs ?? {}) };
      const enforcedPages = enforceSkuModules(sku, body.enabled_modules?.pages ?? []);
      // Authoritative backend pricing recalculation: Base plan + active DB add-on services
      const requestedAddonCodes = Array.from(new Set((body.selected_addon_codes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean)));
      let resolvedAddons: Array<{ code: string; name: string; price_paise: number; billing_unit: string; billing_cycle: string }> = [];
      if (requestedAddonCodes.length > 0) {
        const addonRes = await client.query<{
          code: string;
          name: string;
          price_paise: number;
          billing_unit: string;
          billing_cycle: string;
        }>(
          `SELECT code, name, price_paise, billing_unit, billing_cycle
           FROM addon_services
           WHERE is_active = TRUE AND upper(code) = ANY($1::text[])
           ORDER BY sort_order ASC, name ASC`,
          [requestedAddonCodes]
        );
        resolvedAddons = addonRes.rows.map((a) => ({
          code: a.code,
          name: a.name,
          price_paise: Number(a.price_paise ?? 0),
          billing_unit: a.billing_unit,
          billing_cycle: a.billing_cycle
        }));
      }
      const basePaise = Number(plan.price_paise ?? 0);
      const addonsPaise = resolvedAddons.reduce((sum, a) => sum + a.price_paise, 0);
      const totalPaise = basePaise + addonsPaise;

      const subCfg = body.subscription;
      // Paid packages stay in ONBOARDING (Payment Pending) until the client completes payment or Admin marks Paid upfront.
      // ₹0 Free Trial starts in TRIAL with a one-time first-login Access Code!
      const isZeroCostTrial = totalPaise === 0;
      const isMarkedPaidUpfront = subCfg?.status === 'ACTIVE' && !isZeroCostTrial;
      const subStatus = isZeroCostTrial ? 'TRIAL' : isMarkedPaidUpfront ? 'ACTIVE' : 'PENDING';
      const tenantInitialStatus = isZeroCostTrial ? 'TRIAL' : isMarkedPaidUpfront ? 'ACTIVE' : 'ONBOARDING';

      const rawCycle = String(subCfg?.billing_cycle || plan.billing_cycle || 'MONTHLY').trim().toUpperCase();
      const billingCycle = ['MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM'].includes(rawCycle) ? rawCycle : String(plan.billing_cycle || 'MONTHLY').toUpperCase();
      const reminderDays = subCfg?.reminder_days ?? [...DEFAULT_REMINDER_DAYS];
      const reminderDaily = subCfg?.reminder_daily_from_13 ?? true;

      const tRes = await client.query(
        `INSERT INTO tenants (slug, legal_name, display_name, short_name, tagline, status, primary_contact_email, primary_contact_phone, onboarded_at, product_sku, addon_packs, selected_addons, enabled_modules, custom_fields, auth_delivery_mode, require_first_login_pw_change)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15)
         RETURNING *`,
        [
          body.slug,
          body.legal_name || body.display_name,
          body.display_name,
          body.short_name || null,
          body.tagline || null,
          tenantInitialStatus,
          body.primary_contact_email || body.admin_email || `${body.admin_username}@${body.slug}.local`,
          body.primary_contact_phone || '',
          sku,
          JSON.stringify(addons),
          JSON.stringify(resolvedAddons),
          JSON.stringify({
            web_app: body.enabled_modules?.web_app ?? true,
            phone_app: body.enabled_modules?.phone_app ?? true,
            dashboards: body.enabled_modules?.dashboards ?? ['dash_admin', 'dash_attendance', 'dash_reports'],
            pages: enforcedPages
          }),
          JSON.stringify(customFieldsObj),
          body.auth_delivery_mode ?? 'INHERIT_PLATFORM',
          body.require_first_login_pw_change ?? true
        ]
      );
      const tenant = tRes.rows[0];

      // Auto-issue a one-time First-Login Access Code for ₹0 Free Trial workspaces
      let firstTimeAccessCode: string | null = null;
      if (isZeroCostTrial) {
        firstTimeAccessCode = `OSID-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        await client.query(
          `UPDATE tenants
           SET require_access_code = TRUE, access_code_hash = $1, access_code_hint = $2,
               access_code_issued_at = now(), access_code_unlocked_at = NULL
           WHERE id = $3`,
          [sha256Hex(`${tenant.id}:${firstTimeAccessCode}`), `••••-${firstTimeAccessCode.slice(-4)}`, tenant.id]
        );
      }

      const startsAt = subCfg?.start_date ? new Date(`${subCfg.start_date}T00:00:00.000Z`) : new Date();
      const expiresAt = subCfg?.end_date
        ? new Date(`${subCfg.end_date}T23:59:59.000Z`)
        : new Date(startsAt.getTime() + Number(plan.validity_days || 30) * 86_400_000);
      const graceEndsAt = new Date(expiresAt.getTime() + Number(plan.grace_period_days || 7) * 86_400_000);
      const subInsertRes = await client.query(
        `INSERT INTO subscriptions (
           tenant_id, plan_id, status, billing_cycle, coupon_code,
           starts_at, expires_at, grace_ends_at, reminder_days, reminder_daily_from_13,
           limits_snapshot, modules_snapshot
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::int[],$10,$11::jsonb,$12::jsonb)
         RETURNING id`,
        [
          tenant.id,
          plan.id,
          subStatus,
          billingCycle,
          subCfg?.coupon_code?.trim() || null,
          startsAt.toISOString(),
          expiresAt.toISOString(),
          graceEndsAt.toISOString(),
          reminderDays,
          reminderDaily,
          JSON.stringify({
            max_students: plan.max_students,
            max_staff: plan.max_staff,
            max_devices: plan.max_devices,
            max_institutions: plan.max_institutions
          }),
          JSON.stringify(enforcedPages)
        ]
      );

      // Generate onboarding invoice including base plan + enabled add-on services
      const invNum = `INV-${tenant.slug.slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')}-${Date.now().toString().slice(-6)}`;
      const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const breakdownLines = [
        `Plan: ${plan.name} (${billingCycle}) — ₹${(basePaise / 100).toLocaleString('en-IN')}`,
        ...resolvedAddons.map((a) => `Add-On: ${a.name} (${a.billing_unit}) — ₹${(a.price_paise / 100).toLocaleString('en-IN')}`),
        `Total: ₹${(totalPaise / 100).toLocaleString('en-IN')}`
      ];
      const payToken = totalPaise > 0 ? `pay_${crypto.randomBytes(12).toString('hex')}` : null;
      const invRes = await client.query(
        `INSERT INTO invoices (tenant_id, subscription_id, invoice_number, amount_paise, net_amount_paise, payment_link_token, currency, status, due_date, notes, paid_at)
         VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8::date,$9,$10)
         RETURNING id, invoice_number, amount_paise, net_amount_paise, payment_link_token, status, due_date`,
        [
          tenant.id,
          subInsertRes.rows[0].id,
          invNum,
          totalPaise,
          payToken,
          plan.currency || 'INR',
          totalPaise === 0 ? 'PAID' : 'ISSUED',
          dueDate,
          breakdownLines.join('\n'),
          totalPaise === 0 ? new Date().toISOString() : null
        ]
      );
      const invoice = {
        ...invRes.rows[0],
        payment_url: payToken ? `/pay?token=${payToken}` : null
      };

      const createdInstitutions: any[] = [];
      for (const unit of normalizedUnits) {
        const instRes = await client.query(
          `INSERT INTO institutions (tenant_id, code, name, unit_type)
           VALUES ($1,$2,$3,$4) RETURNING *`,
          [tenant.id, unit.code, unit.name, unit.unit_type]
        );
        createdInstitutions.push(instRes.rows[0]);
      }
      const inst = createdInstitutions[0];

      const adminRes = await client.query(
        `INSERT INTO users (tenant_id, email, phone, username, password_hash, full_name, user_category, is_tenant_admin, must_change_password, temp_password_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,'ADMIN',TRUE,$7,$8) RETURNING id, username, email, full_name`,
        [
          tenant.id,
          body.admin_email ? body.admin_email.trim().toLowerCase() : null,
          body.primary_contact_phone || null,
          body.admin_username.trim().toLowerCase(),
          adminPasswordHash,
          body.admin_full_name,
          body.require_first_login_pw_change ?? true,
          tempExpiresAt.toISOString()
        ]
      );

      await client.query(
        `INSERT INTO branding_configs (tenant_id, institution_id, updated_by) VALUES ($1,$2,$3)`,
        [tenant.id, inst.id, adminRes.rows[0].id]
      );

      // Seed default UNIT_ADMIN role for every newly onboarded tenant
      const uaRoleRes = await client.query<{ id: string }>(
        `INSERT INTO roles (
           tenant_id, institution_id, code, name, description, default_screen,
           is_active, is_template_seed, allowed_platforms, allowed_screens, allowed_menus
         ) VALUES (
           $1, NULL, 'UNIT_ADMIN', 'Unit Admin',
           'Full Admin capabilities (edit/manage everything) scoped strictly to assigned unit(s) only.',
           'admin.dashboard', TRUE, TRUE, ARRAY['WEB', 'MOBILE']::text[],
           '["admin.dashboard","principal.home","teacher.home","admin.settings.timings_rules","admin.branding","admin.roles","admin.users","admin.admissions","admin.routing","admin.custom_fields","admin.audit","scanner.main","cards.designer","passes.manage","attendance.roll","leave.manage","wallet.manage","transport.home","reports.hub"]'::jsonb,
           '[]'::jsonb
         ) RETURNING id`,
        [tenant.id]
      );
      if (uaRoleRes.rowCount) {
        await client.query(
          `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
           SELECT $1, $2, p.id FROM permissions p
           WHERE NOT (p.module = 'institutions' AND p.action IN ('create', 'delete'))
             AND NOT (p.module = 'billing' AND p.action = 'upgrade')
           ON CONFLICT DO NOTHING`,
          [tenant.id, uaRoleRes.rows[0].id]
        );
      }

      for (const createdInst of createdInstitutions) {
        await client.query(
          `INSERT INTO institution_settings (
            tenant_id, institution_id, version, school_timings, gate_pass_rules,
            faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules,
            security_rules, change_summary, updated_by, updated_by_name
          ) VALUES ($1,$2,1,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,'Initial onboarding defaults',$10,$11)`,
          [
            tenant.id,
            createdInst.id,
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.school_timings),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.gate_pass_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.faculty_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.attendance_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.mwallet_mess_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.transport_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.security_rules),
            adminRes.rows[0].id,
            body.admin_full_name
          ]
        );
      }

      await writeAuditLog(client, {
        tenantId: tenant.id,
        institutionId: inst.id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_ONBOARDED',
        entityType: 'tenants',
        entityId: tenant.id,
        newValue: {
          slug: tenant.slug,
          plan: plan.code,
          max_institutions: maxInstitutions,
          institutions: createdInstitutions.map((i) => ({ name: i.name, code: i.code, unit_type: i.unit_type })),
          admin: adminRes.rows[0].username
        },
        ipAddress: req.ip
      });

      return {
        tenant,
        institution: inst,
        institutions: createdInstitutions,
        adminUser: adminRes.rows[0],
        temporaryPassword: tempPassword,
        tempPasswordExpiresAt: tempExpiresAt.toISOString(),
        firstTimeAccessCode,
        requiresPaymentBeforeLogin: tenantInitialStatus === 'ONBOARDING',
        pricing: {
          base_price_paise: basePaise,
          addons_total_paise: addonsPaise,
          total_amount_paise: totalPaise,
          selected_addons: resolvedAddons,
          invoice
        }
      };
    });

    return reply.code(201).send(created);
  });

  app.patch('/api/v1/super/tenants/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = updateTenantDetailsSchema.parse(req.body);
    const u = req.authUser!;

    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM tenants WHERE id = $1', [id]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      let nextSlug = old.slug;
      if (patch.slug && patch.slug !== old.slug) {
        if (!patch.confirmSlugChange) {
          throw Object.assign(
            new Error('Workspace slug is immutable by default. Set confirmSlugChange: true to rename and preserve an alias redirect.'),
            { statusCode: 400 }
          );
        }
        nextSlug = patch.slug;
        await client.query(
          `INSERT INTO tenant_slug_aliases (old_slug, tenant_id) VALUES ($1, $2) ON CONFLICT (old_slug) DO NOTHING`,
          [old.slug, id]
        );
      }
      const merged = { ...old, ...patch, slug: nextSlug };
      const mergedCustom = {
        ...(old.custom_fields && typeof old.custom_fields === 'object' ? old.custom_fields : {}),
        ...(patch.custom_fields && typeof patch.custom_fields === 'object' ? patch.custom_fields : {})
      };
      const res = await client.query(
        `UPDATE tenants SET slug=$1, legal_name=$2, display_name=$3, short_name=$4, tagline=$5, primary_contact_email=$6, primary_contact_phone=$7, status=$8, hold_reason=$9, custom_fields=$10::jsonb, auth_delivery_mode=$11, require_first_login_pw_change=$12
         WHERE id=$13 RETURNING *`,
        [
          merged.slug,
          merged.legal_name,
          merged.display_name,
          merged.short_name ?? null,
          merged.tagline ?? null,
          merged.primary_contact_email,
          merged.primary_contact_phone,
          merged.status,
          merged.hold_reason ?? null,
          JSON.stringify(mergedCustom),
          merged.auth_delivery_mode ?? 'INHERIT_PLATFORM',
          merged.require_first_login_pw_change ?? true,
          id
        ]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_UPDATED',
        entityType: 'tenants',
        entityId: id,
        oldValue: old,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      if (patch.primary_admin && (patch.primary_admin.full_name || patch.primary_admin.email || patch.primary_admin.username)) {
        const admCur = await client.query(
          `SELECT id, full_name, email, username FROM users WHERE tenant_id = $1 AND (is_tenant_admin = TRUE OR user_category = 'ADMIN') ORDER BY is_tenant_admin DESC, created_at ASC LIMIT 1`,
          [id]
        );
        if (admCur.rowCount) {
          const adm = admCur.rows[0];
          const nextName = patch.primary_admin.full_name?.trim() || adm.full_name;
          const nextEmail = patch.primary_admin.email?.trim() || adm.email;
          const nextUsername = patch.primary_admin.username?.trim().toLowerCase() || adm.username;
          await client.query(
            `UPDATE users SET full_name = $1, email = $2, username = $3 WHERE id = $4`,
            [nextName, nextEmail, nextUsername, adm.id]
          );
          await writeAuditLog(client, {
            tenantId: id,
            actorType: 'SUPER_ADMIN',
            actorId: u.id,
            actorLabel: u.name,
            action: 'ORG_PRIMARY_ADMIN_UPDATED',
            entityType: 'users',
            entityId: adm.id,
            oldValue: adm,
            newValue: { full_name: nextName, email: nextEmail, username: nextUsername },
            ipAddress: req.ip
          });
        }
      }
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(updated);
  });

  app.patch('/api/v1/super/tenants/:id/status', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { status } = req.body as { status: string };
    if (!['ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED', 'SUSPENDED'].includes(status)) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Invalid tenant status' });
    }
    const u = req.authUser!;
    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM tenants WHERE id = $1', [id]);
      if (!oldRes.rowCount) return null;
      const res = await client.query('UPDATE tenants SET status = $1 WHERE id = $2 RETURNING *', [status, id]);
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_STATUS_CHANGED',
        entityType: 'tenants',
        entityId: id,
        oldValue: { status: oldRes.rows[0].status },
        newValue: { status },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Tenant not found' });
    return reply.send(out);
  });

  app.patch('/api/v1/super/tenants/:id/subscription', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = updateTenantSubscriptionSchema.parse(req.body);
    const u = req.authUser!;

    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const planRes = await client.query('SELECT * FROM plans WHERE id = $1', [body.plan_id]);
      if (!planRes.rowCount) return null;
      const plan = planRes.rows[0];
      const tenantRes = await client.query('SELECT product_sku, addon_packs, enabled_modules FROM tenants WHERE id = $1', [id]);
      if (!tenantRes.rowCount) return null;
      const curTenant = tenantRes.rows[0];

      const startsAt = body.start_date ? new Date(`${body.start_date}T00:00:00.000Z`) : new Date();
      const days = body.extend_days && body.extend_days > 0 ? body.extend_days : plan.validity_days;
      const expiresAt = body.end_date
        ? new Date(`${body.end_date}T23:59:59.000Z`)
        : new Date(startsAt.getTime() + days * 86_400_000);
      const graceEndsAt = new Date(expiresAt.getTime() + plan.grace_period_days * 86_400_000);
      const billingCycle = (body.billing_cycle ?? plan.billing_cycle ?? 'MONTHLY').toUpperCase();
      const reminderDays = body.reminder_days ?? [...DEFAULT_REMINDER_DAYS];
      const reminderDaily = body.reminder_daily_from_13 ?? true;
      const nextSku = body.product_sku ?? curTenant.product_sku ?? 'FULL_CAMPUS';
      const nextAddons = { ...DEFAULT_ADDON_PACKS, ...(curTenant.addon_packs ?? {}), ...(body.addon_packs ?? {}) };
      let nextSelectedAddonsJson: string | null = null;
      if (body.selected_addon_codes !== undefined) {
        const codes = Array.from(new Set(body.selected_addon_codes.map((c) => c.trim().toUpperCase()).filter(Boolean)));
        if (codes.length === 0) {
          nextSelectedAddonsJson = '[]';
        } else {
          const addonRes = await client.query<{
            code: string;
            name: string;
            price_paise: number;
            billing_unit: string;
            billing_cycle: string;
          }>(
            `SELECT code, name, price_paise, billing_unit, billing_cycle
             FROM addon_services WHERE is_active = TRUE AND upper(code) = ANY($1::text[])
             ORDER BY sort_order ASC, name ASC`,
            [codes]
          );
          nextSelectedAddonsJson = JSON.stringify(
            addonRes.rows.map((a) => ({
              code: a.code,
              name: a.name,
              price_paise: Number(a.price_paise ?? 0),
              billing_unit: a.billing_unit,
              billing_cycle: a.billing_cycle
            }))
          );
        }
      }
      const existingMod = curTenant.enabled_modules ?? {};
      const nextPages = enforceSkuModules(nextSku, body.enabled_modules?.pages ?? existingMod.pages ?? []);
      const nextEnabledModules = {
        web_app: body.enabled_modules?.web_app ?? existingMod.web_app ?? true,
        phone_app: body.enabled_modules?.phone_app ?? existingMod.phone_app ?? true,
        dashboards: body.enabled_modules?.dashboards ?? existingMod.dashboards ?? ['dash_admin', 'dash_attendance', 'dash_reports'],
        pages: nextPages
      };

      const prevSubRes = await client.query<{ plan_id: string; plan_name: string; price_paise: number }>(
        `SELECT s.plan_id, p.name AS plan_name, p.price_paise
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id
         WHERE s.tenant_id = $1 AND s.status IN ('TRIAL','ACTIVE','GRACE','EXPIRED')
         ORDER BY s.created_at DESC LIMIT 1`,
        [id]
      );
      const prevSub = prevSubRes.rows[0] ?? null;
      await client.query(`UPDATE subscriptions SET status = 'SUPERSEDED' WHERE tenant_id = $1 AND status IN ('TRIAL','ACTIVE','GRACE','EXPIRED')`, [id]);
      if (prevSub && prevSub.plan_id !== plan.id) {
        const tenantNameRes = await client.query<{ display_name: string }>('SELECT display_name FROM tenants WHERE id = $1', [id]);
        const deltaPaise = Number(plan.price_paise ?? 0) - Number(prevSub.price_paise ?? 0);
        const changeType = deltaPaise >= 0 ? 'upgrade' : 'downgrade';
        await client.query(
          `INSERT INTO plan_change_events (tenant_id, tenant_name, from_plan_name, to_plan_name, change_type, mrr_delta_paise, actor_label)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, tenantNameRes.rows[0]?.display_name ?? 'Org', prevSub.plan_name, plan.name, changeType, Math.round(deltaPaise / 12), u.name]
        );
      }
      const subRes = await client.query(
        `INSERT INTO subscriptions (
           tenant_id, plan_id, status, billing_cycle, coupon_code,
           starts_at, expires_at, grace_ends_at, reminder_days, reminder_daily_from_13,
           limits_snapshot, modules_snapshot
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::int[],$10,$11::jsonb,$12::jsonb) RETURNING *`,
        [
          id,
          plan.id,
          body.status,
          billingCycle,
          body.coupon_code?.trim() || null,
          startsAt.toISOString(),
          expiresAt.toISOString(),
          graceEndsAt.toISOString(),
          reminderDays,
          reminderDaily,
          JSON.stringify({
            max_students: plan.max_students,
            max_staff: plan.max_staff,
            max_devices: plan.max_devices,
            max_institutions: plan.max_institutions
          }),
          JSON.stringify(nextPages)
        ]
      );
      const nextTenantStatus =
        body.status === 'TRIAL'
          ? 'TRIAL'
          : body.status === 'ACTIVE'
            ? 'ACTIVE'
            : body.status === 'GRACE'
              ? 'GRACE'
              : body.status === 'EXPIRED'
                ? 'EXPIRED'
                : 'SUSPENDED';
      if (nextSelectedAddonsJson !== null) {
        await client.query(
          `UPDATE tenants SET status = $1, product_sku = $2, addon_packs = $3::jsonb, selected_addons = $4::jsonb, enabled_modules = $5::jsonb WHERE id = $6`,
          [nextTenantStatus, nextSku, JSON.stringify(nextAddons), nextSelectedAddonsJson, JSON.stringify(nextEnabledModules), id]
        );
      } else {
        await client.query(
          `UPDATE tenants SET status = $1, product_sku = $2, addon_packs = $3::jsonb, enabled_modules = $4::jsonb WHERE id = $5`,
          [nextTenantStatus, nextSku, JSON.stringify(nextAddons), JSON.stringify(nextEnabledModules), id]
        );
      }
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_SUBSCRIPTION_ASSIGNED',
        entityType: 'subscriptions',
        entityId: subRes.rows[0].id,
        newValue: { plan: plan.code, billingCycle, status: body.status, sku: nextSku, addons: nextAddons, pages: nextPages },
        ipAddress: req.ip
      });
      return subRes.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Plan or tenant not found' });
    return reply.send(out);
  });

  // Permanently delete a demo / test organization & all its data (requires exact slug confirmation)
  app.delete('/api/v1/super/tenants/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ confirm_slug: z.string().trim().min(1) }).parse(req.body ?? {});
    const u = req.authUser!;

    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const tRes = await client.query(`SELECT id, slug, display_name FROM tenants WHERE id = $1 LIMIT 1`, [id]);
      if (!tRes.rowCount) return null;
      const t = tRes.rows[0];
      if (t.slug.toLowerCase() !== body.confirm_slug.toLowerCase()) {
        return { error: 'SLUG_MISMATCH' as const, expected: t.slug };
      }
      await client.query(`SET LOCAL app.allow_tenant_purge = 'on'`);
      await client.query(`DELETE FROM super_notifications WHERE tenant_id = $1`, [id]);
      await client.query(`DELETE FROM payment_transactions WHERE tenant_id = $1`, [id]);
      await client.query(`DELETE FROM invoices WHERE tenant_id = $1`, [id]);
      await client.query(`DELETE FROM tenants WHERE id = $1`, [id]);
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_DELETED_PERMANENTLY',
        entityType: 'tenants',
        entityId: id,
        oldValue: t
      });
      return { deleted: true, id, slug: t.slug, display_name: t.display_name };
    });

    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    if ('error' in out) {
      return reply.code(400).send({ error: 'CONFIRMATION_MISMATCH', message: `Type exact slug "${out.expected}" to permanently delete.` });
    }
    return reply.send({ ok: true, ...out });
  });

  app.get('/api/v1/super/audit-logs', { preHandler }, async (req) => {
    const { limit = '150', tenantId, action } = req.query as { limit?: string; tenantId?: string; action?: string };
    const maxRows = Math.min(Math.max(Number(limit) || 150, 1), 500);
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const params: unknown[] = [maxRows];
      const conds: string[] = [];
      if (tenantId) {
        params.push(tenantId);
        conds.push(`al.tenant_id = $${params.length}`);
      }
      if (action?.trim()) {
        params.push(`%${action.trim().toLowerCase()}%`);
        conds.push(`(lower(al.action) LIKE $${params.length} OR lower(COALESCE(al.actor_label,'')) LIKE $${params.length} OR lower(COALESCE(al.ip_address,'')) LIKE $${params.length} OR lower(COALESCE(al.device_summary,'')) LIKE $${params.length})`);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT al.*, t.display_name AS tenant_name, t.slug AS tenant_slug
         FROM audit_logs al
         LEFT JOIN tenants t ON t.id = al.tenant_id
         ${where}
         ORDER BY al.created_at DESC LIMIT $1`,
        params
      );
      return { items: res.rows };
    });
  });
}
