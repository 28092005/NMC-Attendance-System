import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { extractIndianPhoneDigits, isValidIndianPhone10 } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { captchaProvider } from '../../providers/captcha.js';
import { notificationProvider } from '../../providers/notifications.js';

const selectedAddonSchema = z.object({
  code: z.string().max(40),
  name: z.string().max(120),
  price_paise: z.number().min(0),
  billing_cycle: z.string().max(20).optional()
});

const dynamicEnquirySchema = z
  .object({
    name: z.string().trim().max(120).optional(),
    contact_name: z.string().trim().max(120).optional(),
    organization_name: z.string().trim().max(180).optional(),
    role_title: z.string().trim().max(100).optional(),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    plan_interest_code: z.string().trim().max(60).optional().nullable(),
    selected_addons: z.array(selectedAddonSchema).optional().default([]),
    base_price_paise: z.number().min(0).optional().nullable(),
    addons_total_paise: z.number().min(0).optional().nullable(),
    final_total_paise: z.number().min(0).optional().nullable(),
    onboarding_mode: z.string().trim().max(30).optional().default('TRIAL'),
    message: z.string().trim().max(2000).optional(),
    values: z.record(z.any()).optional(),
    extra_fields: z.record(z.any()).optional().default({}),
    website: z.string().optional(), // honeypot — must be empty
    captcha_token: z.string().optional()
  })
  .passthrough();

const demoSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(120),
  organization_name: z.string().trim().min(2, 'Organization name is required').max(180),
  email: z.string().trim().email('Valid email is required'),
  phone: z
    .string()
    .trim()
    .refine((v) => isValidIndianPhone10(v), 'Phone number must be exactly 10 digits (excluding +91).'),
  preferred_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Preferred date must be YYYY-MM-DD'),
  preferred_time: z.string().trim().min(2, 'Preferred time is required').max(30),
  plan_interest_code: z.string().trim().max(60).optional().nullable(),
  selected_addons: z.array(selectedAddonSchema).optional().default([]),
  base_price_paise: z.number().min(0).optional().nullable(),
  addons_total_paise: z.number().min(0).optional().nullable(),
  final_total_paise: z.number().min(0).optional().nullable(),
  onboarding_mode: z.string().trim().max(30).optional().default('TRIAL'),
  notes: z.string().trim().max(1500).optional().default(''),
  website: z.string().optional(), // honeypot — must be empty
  captcha_token: z.string().optional()
});

/**
 * Public website APIs (NO self-signup / organization registration exists!).
 * Organizations are created ONLY by the Super Admin.
 */
export function registerPublicRoutes(app: FastifyInstance): void {
  app.get('/api/v1/public/site', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM site_settings WHERE id = 1');
      const row = res.rows[0] ?? null;
      if (!row) return { site: null };
      const allCustom: any[] = Array.isArray(row.custom_fields) ? row.custom_fields : [];
      const activeCustom = allCustom
        .filter((f) => f && f.is_active !== false)
        .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
      return {
        site: {
          ...row,
          custom_fields: activeCustom
        }
      };
    });
  });

  // Public plans with full included & excluded feature list
  app.get('/api/v1/public/plans', async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const plansRes = await client.query(
        `SELECT id, code, name, description, price_paise, currency, billing_cycle, validity_days,
                grace_period_days, max_students, max_staff, max_devices, max_institutions, highlight_label
         FROM plans
         WHERE is_active = TRUE AND is_public = TRUE
         ORDER BY price_paise ASC`
      );
      const featRes = await client.query<{
        plan_id: string;
        key: string;
        name: string;
        description: string;
        category: string;
        is_included: boolean;
        limit_value: number | null;
      }>(
        `SELECT p.id AS plan_id, f.key, f.name, f.description, f.category,
                COALESCE(pf.is_included, FALSE) AS is_included,
                pf.limit_value
         FROM plans p
         CROSS JOIN features f
         LEFT JOIN plan_features pf ON pf.plan_id = p.id AND pf.feature_id = f.id
         WHERE p.is_active = TRUE AND p.is_public = TRUE
         ORDER BY f.sort_order ASC`
      );

      const byPlan = new Map<string, any[]>();
      for (const f of featRes.rows) {
        const list = byPlan.get(f.plan_id) ?? [];
        list.push({
          key: f.key,
          name: f.name,
          description: f.description,
          category: f.category,
          is_included: f.is_included,
          limit_value: f.limit_value
        });
        byPlan.set(f.plan_id, list);
      }

      return {
        items: plansRes.rows.map((p) => ({
          ...p,
          features: byPlan.get(p.id) ?? []
        }))
      };
    });
  });

  // Dynamic enquiry form builder fields — strictly active fields ordered by sort_order ASC, id ASC
  app.get('/api/v1/public/enquiry-fields', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT id, field_key, field_key AS key, label, field_type, placeholder, options, sort_order,
                is_required, is_required AS required, is_active, is_active AS active
         FROM enquiry_form_fields
         WHERE is_active = TRUE
         ORDER BY sort_order ASC, id ASC`
      );
      return { items: res.rows };
    });
  });

  // Public org branding lookup for org-scoped login page & browser tab
  app.get('/api/v1/public/org-branding/:slug', async (req, reply) => {
    const slug = String((req.params as { slug: string }).slug).trim().toLowerCase();
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const tRes = await client.query<{
        id: string;
        slug: string;
        display_name: string;
        short_name: string | null;
        tagline: string | null;
        status: string;
        require_access_code: boolean;
      }>(
        `SELECT id, slug, display_name, short_name, tagline, status,
                (require_access_code = TRUE AND access_code_unlocked_at IS NULL) AS require_access_code
         FROM tenants WHERE lower(slug) = $1 LIMIT 1`,
        [slug]
      );
      if (!tRes.rowCount) return null;
      const tenant = tRes.rows[0];
      const bRes = await client.query(
        `SELECT primary_color, accent_color, surface_color, text_color, logo_object_key, favicon_object_key,
                touch_icon_object_key, background_image_key, background_opacity,
                layout_mode, show_logo_in_header, show_name_in_header
         FROM branding_configs WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [tenant.id]
      );
      const uRes = await client.query(
        `SELECT id, code, name, unit_type FROM institutions WHERE tenant_id = $1 AND is_active = TRUE ORDER BY created_at ASC`,
        [tenant.id]
      );
      return { organization: tenant, branding: bRes.rows[0] ?? null, institutions: uRes.rows };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  // Submit Enquiry — dynamically validates required flags from active enquiry_form_fields config
  app.post(
    '/api/v1/public/enquiries',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const body = dynamicEnquirySchema.parse(req.body);
      if (body.website && body.website.trim().length > 0) {
        return reply.code(200).send({ ok: true, message: 'Thank you. Our team will contact you shortly.' });
      }
      const cap = await captchaProvider.verify(body.captcha_token, req.ip);
      if (!cap.ok) {
        return reply.code(400).send({ error: 'CAPTCHA_FAILED', message: cap.message ?? 'CAPTCHA failed' });
      }

      // Build unified lookup map preserving backward compatibility
      const valuesMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.extra_fields ?? {})) {
        if (v !== undefined && v !== null) valuesMap[k] = String(v).trim();
      }
      for (const [k, v] of Object.entries(body.values ?? {})) {
        if (v !== undefined && v !== null) valuesMap[k] = String(v).trim();
      }
      if (body.name) valuesMap.name = body.name;
      if (body.contact_name) valuesMap.contact_name = body.contact_name;
      if (body.organization_name) valuesMap.organization_name = body.organization_name;
      if (body.role_title) valuesMap.role_title = body.role_title;
      if (body.email) valuesMap.email = body.email;
      if (body.phone) valuesMap.phone = body.phone;
      if (body.message) valuesMap.message = body.message;
      if (body.plan_interest_code) valuesMap.plan_interest = body.plan_interest_code;

      const resolvedName = valuesMap.contact_name || valuesMap.name || '';
      const resolvedOrg = valuesMap.organization_name || '';
      const resolvedEmail = valuesMap.email || '';
      const resolvedPhone = valuesMap.phone || '';
      const resolvedRole = valuesMap.role_title || '';
      const resolvedMessage = valuesMap.message || '';
      const resolvedPlan = body.plan_interest_code || valuesMap.plan_interest || null;

      const saved = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const cfgRes = await client.query<{
          field_key: string;
          label: string;
          field_type: string;
          is_required: boolean;
        }>(
          `SELECT field_key, label, field_type, is_required
           FROM enquiry_form_fields WHERE is_active = TRUE ORDER BY sort_order ASC, id ASC`
        );

        const fieldErrors: Record<string, string> = {};
        for (const f of cfgRes.rows) {
          const val =
            f.field_key === 'contact_name'
              ? valuesMap.contact_name || valuesMap.name || ''
              : f.field_key === 'name'
                ? valuesMap.name || valuesMap.contact_name || ''
                : valuesMap[f.field_key] ?? '';
          if (f.is_required && !val) {
            fieldErrors[f.field_key] = `${f.label} is required.`;
          } else if (val && f.field_type === 'EMAIL' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
            fieldErrors[f.field_key] = `Enter a valid email address for ${f.label}.`;
          } else if (val && f.field_type === 'PHONE' && !isValidIndianPhone10(val)) {
            fieldErrors[f.field_key] = `${f.label} must be exactly 10 digits (excluding +91).`;
          }
        }
        if (Object.keys(fieldErrors).length > 0) {
          throw Object.assign(new Error(Object.values(fieldErrors)[0]), {
            statusCode: 400,
            fieldErrors
          });
        }

        // Preserve all dynamic key/value entries inside extra_fields
        const storedExtra: Record<string, string> = { ...(body.extra_fields ?? {}) };
        const CORE_COLS = new Set(['contact_name', 'name', 'organization_name', 'role_title', 'email', 'phone', 'message', 'plan_interest']);
        for (const [k, v] of Object.entries(valuesMap)) {
          if (!CORE_COLS.has(k) && v !== '') storedExtra[k] = v;
        }
        const cleanPhone = resolvedPhone ? `+91-${extractIndianPhoneDigits(resolvedPhone)}` : '—';

        const res = await client.query(
          `INSERT INTO enquiries (
             name, organization_name, role_title, email, phone, plan_interest_code, message, extra_fields,
             selected_addons, base_price_paise, addons_total_paise, final_total_paise, onboarding_mode,
             status, ip_address
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,'NEW',$14) RETURNING *`,
          [
            resolvedName || 'Visitor',
            resolvedOrg || '—',
            resolvedRole || null,
            resolvedEmail || '—',
            cleanPhone,
            resolvedPlan,
            resolvedMessage || null,
            JSON.stringify(storedExtra),
            JSON.stringify(body.selected_addons ?? []),
            body.base_price_paise ?? null,
            body.addons_total_paise ?? null,
            body.final_total_paise ?? null,
            body.onboarding_mode ?? 'TRIAL',
            req.ip
          ]
        );
        const enq = res.rows[0];
        await client.query(
          `INSERT INTO super_notifications (category, title, body, entity_type, entity_id)
           VALUES ('ENQUIRY', $1, $2, 'enquiries', $3)`,
          [
            `New enquiry: ${resolvedOrg || resolvedName}`,
            `${resolvedName} (${resolvedEmail})${resolvedPlan ? ` · Plan: ${resolvedPlan}` : ''}`,
            enq.id
          ]
        );
        const ownerRes = await client.query<{ email: string }>('SELECT email FROM platform_users ORDER BY created_at ASC LIMIT 1');
        const ownerEmail = ownerRes.rows[0]?.email;
        if (ownerEmail) {
          const delivery = await notificationProvider.send({
            channel: 'EMAIL',
            recipient: ownerEmail,
            subject: `New Enquiry from ${resolvedOrg || resolvedName}`,
            body: `${resolvedName} (${resolvedPhone}) enquired about ${resolvedPlan ?? 'Smart QR Attendance'}.`
          });
          await client.query(
            `INSERT INTO notification_deliveries (channel, recipient, subject, payload, status, attempts, last_error, sent_at)
             VALUES ('EMAIL', $1, $2, $3::jsonb, $4, 1, $5, now())`,
            [
              ownerEmail,
              `New Enquiry from ${resolvedOrg || resolvedName}`,
              JSON.stringify({ enquiryId: enq.id }),
              delivery.delivered ? 'SENT' : 'RETRYING',
              delivery.error ?? null
            ]
          );
        }
        return enq;
      });

      return reply.code(201).send({
        ok: true,
        id: saved.id,
        message: 'Thank you! Your enquiry has been received. Our team will reach out shortly.'
      });
    }
  );

  // Submit Demo Request
  app.post(
    '/api/v1/public/demos',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const body = demoSchema.parse(req.body);
      if (body.website && body.website.trim().length > 0) {
        return reply.code(200).send({ ok: true, message: 'Demo request received.' });
      }
      const cap = await captchaProvider.verify(body.captcha_token, req.ip);
      if (!cap.ok) {
        return reply.code(400).send({ error: 'CAPTCHA_FAILED', message: cap.message ?? 'CAPTCHA failed' });
      }

      const saved = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const cleanPhone = `+91-${extractIndianPhoneDigits(body.phone)}`;
        const res = await client.query(
          `INSERT INTO demo_requests (
             name, organization_name, email, phone, preferred_date, preferred_time, plan_interest_code,
             selected_addons, base_price_paise, addons_total_paise, final_total_paise, onboarding_mode,
             notes, status, ip_address
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,'NEW',$14) RETURNING *`,
          [
            body.name,
            body.organization_name,
            body.email,
            cleanPhone,
            body.preferred_date,
            body.preferred_time,
            body.plan_interest_code ?? null,
            JSON.stringify(body.selected_addons ?? []),
            body.base_price_paise ?? null,
            body.addons_total_paise ?? null,
            body.final_total_paise ?? null,
            body.onboarding_mode ?? 'TRIAL',
            body.notes || null,
            req.ip
          ]
        );
        const demo = res.rows[0];
        await client.query(
          `INSERT INTO super_notifications (category, title, body, entity_type, entity_id)
           VALUES ('DEMO', $1, $2, 'demo_requests', $3)`,
          [
            `Demo requested: ${body.organization_name}`,
            `${body.name} requested a demo on ${body.preferred_date} at ${body.preferred_time}`,
            demo.id
          ]
        );
        return demo;
      });

      return reply.code(201).send({
        ok: true,
        id: saved.id,
        message: 'Demo request confirmed! Our team will send a calendar invite shortly.'
      });
    }
  );
}
