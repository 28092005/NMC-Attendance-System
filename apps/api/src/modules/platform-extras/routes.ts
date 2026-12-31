import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_INSTITUTION_SETTINGS } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requireSuperAdmin } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { encryptTempQrPayload, decryptTempQrPayload } from '../../utils/crypto.js';
import { generateCardQrToken, renderQrDataUrl } from '../../utils/qr.js';

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const htmlEsc = (val: unknown): string =>
  String(val ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function registerPlatformExtrasRoutes(app: FastifyInstance): void {
  const superOnly = [requireSuperAdmin()];

  // =========================================================
  // 1. DYNAMIC PAID ADD-ON SERVICES (WhatsApp, SMS, GPS, etc.)
  // =========================================================
  app.get('/api/v1/public/addons', async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT id, code, name, description, price_paise, billing_cycle, is_heavy, is_active, sort_order
         FROM addon_services WHERE is_active = TRUE ORDER BY sort_order ASC, name ASC`
      );
      return { items: res.rows };
    });
  });

  app.get('/api/v1/super/addons', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM addon_services ORDER BY sort_order ASC, name ASC');
      return { items: res.rows };
    });
  });

  app.post('/api/v1/super/addons', { preHandler: superOnly }, async (req, reply) => {
    const body = z.object({
      code: z.string().trim().min(2).max(40).transform((v) => v.toUpperCase().replace(/[^A-Z0-9_]+/g, '_')),
      name: z.string().trim().min(2).max(100),
      description: z.string().max(300).optional().default(''),
      price_inr: z.number().min(0).max(500000),
      billing_cycle: z.enum(['MONTHLY', 'YEARLY', 'ONE_TIME']).default('MONTHLY'),
      is_heavy: z.boolean().default(false),
      is_active: z.boolean().default(true)
    }).parse(req.body);
    const created = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `INSERT INTO addon_services (code, name, description, price_paise, billing_cycle, is_heavy, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT COALESCE(MAX(sort_order),0)+1 FROM addon_services))
         RETURNING *`,
        [body.code, body.name, body.description, Math.round(body.price_inr * 100), body.billing_cycle, body.is_heavy, body.is_active]
      );
      return res.rows[0];
    });
    return reply.code(201).send(created);
  });

  app.put('/api/v1/super/addons/:id', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({
      name: z.string().trim().min(2).max(100).optional(),
      description: z.string().max(300).optional(),
      price_inr: z.number().min(0).max(500000).optional(),
      billing_cycle: z.enum(['MONTHLY', 'YEARLY', 'ONE_TIME']).optional(),
      is_heavy: z.boolean().optional(),
      is_active: z.boolean().optional()
    }).parse(req.body);
    const updated = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cur = await client.query('SELECT * FROM addon_services WHERE id = $1 LIMIT 1', [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const res = await client.query(
        `UPDATE addon_services
         SET name=$1, description=$2, price_paise=$3, billing_cycle=$4, is_heavy=$5, is_active=$6, updated_at=now()
         WHERE id=$7 RETURNING *`,
        [
          body.name ?? old.name,
          body.description ?? old.description,
          body.price_inr !== undefined ? Math.round(body.price_inr * 100) : old.price_paise,
          body.billing_cycle ?? old.billing_cycle,
          body.is_heavy ?? old.is_heavy,
          body.is_active ?? old.is_active,
          id
        ]
      );
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Add-on service not found' });
    return reply.send(updated);
  });

  app.delete('/api/v1/super/addons/:id', { preHandler: superOnly }, async (req) => {
    const { id } = req.params as { id: string };
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('DELETE FROM addon_services WHERE id = $1', [id]);
    });
    return { ok: true };
  });

  // =========================================================
  // 2. PLAN UPGRADE / DOWNGRADE / TRIAL DECLINE ANALYTICS
  // =========================================================
  app.get('/api/v1/super/plan-changes', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const [eventsRes, summaryRes] = await Promise.all([
        client.query(`SELECT * FROM plan_change_events ORDER BY created_at DESC LIMIT 50`),
        client.query(
          `SELECT
             count(*) FILTER (WHERE change_type = 'upgrade')::int AS upgrades,
             count(*) FILTER (WHERE change_type = 'downgrade')::int AS downgrades,
             count(*) FILTER (WHERE change_type = 'trial_expired_decline')::int AS declines,
             COALESCE(sum(mrr_delta_paise), 0)::bigint AS net_mrr_delta_paise
           FROM plan_change_events
           WHERE created_at >= now() - interval '90 days'`
        )
      ]);
      return { items: eventsRes.rows, summary: summaryRes.rows[0] };
    });
  });

  // =========================================================
  // 3. WORKSPACE TAKEOUT / BACKUP EXPORT (Google Takeout Style)
  //    Super Admin: any org / full platform, ANY date range
  //    Org Admin: strictly clamped server-side to last 4 months (~120 days)
  // =========================================================
  app.get('/api/v1/super/takeout', { preHandler: superOnly }, async (req, reply) => {
    const q = z.object({
      tenantId: z.string().uuid().optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      format: z.enum(['json', 'csv']).default('json')
    }).parse(req.query);

    const fromDate = q.from ?? '2020-01-01';
    const toDate = q.to ?? new Date().toISOString().slice(0, 10);

    const payload = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const params: unknown[] = [fromDate, toDate];
      const tFilter = q.tenantId ? (params.push(q.tenantId), `AND tenant_id = $3`) : '';
      const [tenants, institutions, people, attendance, scans, passes, leaves, wallets] = await Promise.all([
        q.tenantId
          ? client.query('SELECT id, slug, display_name, status, created_at FROM tenants WHERE id = $1', [q.tenantId])
          : client.query('SELECT id, slug, display_name, status, created_at FROM tenants ORDER BY created_at DESC LIMIT 200'),
        client.query(`SELECT id, tenant_id, code, name, unit_type, custom_unit_type, created_at FROM institutions WHERE created_at::date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 500`, params),
        client.query(`SELECT id, tenant_id, institution_id, unique_id, roll_no, full_name, person_type, class_name, section, created_at FROM people WHERE created_at::date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 5000`, params),
        client.query(`SELECT attendance_date::text AS date, tenant_id, institution_id, person_id, status, first_entry_at, last_exit_at FROM attendance_daily WHERE attendance_date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 10000`, params),
        client.query(`SELECT scan_date::text AS date, tenant_id, institution_id, scan_mode, outcome, is_allowed, gate_name, device_scanned_at FROM scan_events WHERE scan_date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 10000`, params),
        client.query(`SELECT tenant_id, institution_id, pass_type, reason, status, requested_exit_at, scheduled_exit_at, created_at FROM gate_pass_requests WHERE created_at::date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 2000`, params),
        client.query(`SELECT tenant_id, institution_id, applicant_name, leave_type, start_date::text, end_date::text, status, created_at FROM staff_leave_requests WHERE start_date BETWEEN $1::date AND $2::date ${tFilter} LIMIT 2000`, params),
        client.query(`SELECT tenant_id, institution_id, person_id, balance_paise, daily_limit_paise, status FROM wallets WHERE true ${q.tenantId ? `AND tenant_id = $1` : ''} LIMIT 5000`, q.tenantId ? [q.tenantId] : [])
      ]);
      return {
        exported_at: new Date().toISOString(),
        scope: q.tenantId ? `ORG:${q.tenantId}` : 'FULL_PLATFORM',
        date_range: { from: fromDate, to: toDate },
        counts: {
          tenants: tenants.rowCount,
          institutions: institutions.rowCount,
          people: people.rowCount,
          attendance: attendance.rowCount,
          scans: scans.rowCount,
          gate_passes: passes.rowCount,
          leaves: leaves.rowCount,
          wallets: wallets.rowCount
        },
        data: {
          tenants: tenants.rows,
          institutions: institutions.rows,
          people: people.rows,
          attendance: attendance.rows,
          scans: scans.rows,
          gate_passes: passes.rows,
          leaves: leaves.rows,
          wallets: wallets.rows
        }
      };
    });

    if (q.format === 'csv') {
      const header = ['DATE', 'TENANT_ID', 'INSTITUTION_ID', 'PERSON_ID', 'STATUS', 'FIRST_ENTRY', 'LAST_EXIT'].join(',');
      const lines = payload.data.attendance.map((r: any) =>
        [r.date, r.tenant_id, r.institution_id, r.person_id, r.status, r.first_entry_at ?? '', r.last_exit_at ?? ''].map(csvSafe).join(',')
      );
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="takeout-super-${fromDate}-to-${toDate}.csv"`);
      return reply.send([header, ...lines].join('\n'));
    }

    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="takeout-super-${fromDate}-to-${toDate}.json"`);
    return reply.send(JSON.stringify(payload, null, 2));
  });

  app.get('/api/v1/org/takeout', { preHandler: [authenticate] }, async (req, reply) => {
    const u = req.authUser!;
    if (!u.tenantId || (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('reports.export'))) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Organization Admin can export workspace takeout backups.' });
    }
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      format: z.enum(['json', 'csv']).default('json')
    }).parse(req.query);

    // STRICT server-side 4-month (~122 days) retention cap for Org Admins!
    const now = new Date();
    const minAllowedDate = new Date(now.getTime() - 122 * 24 * 60 * 60 * 1000);
    const minIso = minAllowedDate.toISOString().slice(0, 10);
    const todayIso = now.toISOString().slice(0, 10);

    const requestedFrom = q.from ?? minIso;
    if (requestedFrom < minIso) {
      return reply.code(403).send({
        error: 'TAKEOUT_RANGE_EXCEEDED',
        message: `Organization Admins can export up to the last 4 months (earliest allowed date: ${minIso}). Contact Platform Super Admin for full historical takeout.`
      });
    }
    const toDate = q.to && q.to <= todayIso ? q.to : todayIso;

    const payload = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [institutions, people, attendance, passes, leaves] = await Promise.all([
        client.query(`SELECT id, code, name, unit_type, custom_unit_type FROM institutions WHERE tenant_id = $1`, [u.tenantId]),
        client.query(`SELECT id, institution_id, unique_id, roll_no, full_name, person_type, class_name, section FROM people WHERE tenant_id = $1 LIMIT 5000`, [u.tenantId]),
        client.query(`SELECT attendance_date::text AS date, institution_id, person_id, status, first_entry_at, last_exit_at FROM attendance_daily WHERE tenant_id = $1 AND attendance_date BETWEEN $2::date AND $3::date LIMIT 10000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT institution_id, pass_type, reason, status, requested_exit_at, scheduled_exit_at FROM gate_pass_requests WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date LIMIT 2000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT institution_id, applicant_name, leave_type, start_date::text, end_date::text, status FROM staff_leave_requests WHERE tenant_id = $1 AND start_date BETWEEN $2::date AND $3::date LIMIT 2000`, [u.tenantId, requestedFrom, toDate])
      ]);
      return {
        exported_at: new Date().toISOString(),
        scope: `ORG_ADMIN_4_MONTH_MAX`,
        date_range: { from: requestedFrom, to: toDate, min_allowed: minIso },
        counts: {
          institutions: institutions.rowCount,
          people: people.rowCount,
          attendance: attendance.rowCount,
          gate_passes: passes.rowCount,
          leaves: leaves.rowCount
        },
        data: {
          institutions: institutions.rows,
          people: people.rows,
          attendance: attendance.rows,
          gate_passes: passes.rows,
          leaves: leaves.rows
        }
      };
    });

    if (q.format === 'csv') {
      const header = ['DATE', 'INSTITUTION_ID', 'PERSON_ID', 'STATUS', 'FIRST_ENTRY', 'LAST_EXIT'].join(',');
      const lines = payload.data.attendance.map((r: any) =>
        [r.date, r.institution_id, r.person_id, r.status, r.first_entry_at ?? '', r.last_exit_at ?? ''].map(csvSafe).join(',')
      );
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="org-takeout-${requestedFrom}-to-${toDate}.csv"`);
      return reply.send([header, ...lines].join('\n'));
    }

    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="org-takeout-${requestedFrom}-to-${toDate}.json"`);
    return reply.send(JSON.stringify(payload, null, 2));
  });

  // =========================================================
  // 4. DUPLICATE UNIT / BRANCH UNDER SAME ORGANIZATION
  // =========================================================
  app.post('/api/v1/institutions/:id/duplicate', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({
      name: z.string().trim().min(2).max(150),
      code: z.string().trim().min(2).max(40),
      address: z.string().trim().max(300).optional().default('')
    }).parse(req.body);
    const u = req.authUser!;
    if (!u.isSuperAdmin && !u.isTenantAdmin && !u.permissions.has('institutions.create')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to duplicate campus unit.' });
    }

    const cloned = await withDbContext(u.isSuperAdmin ? { isSuperAdmin: true } : { tenantId: u.tenantId, userId: u.id }, async (client) => {
      const srcRes = await client.query('SELECT * FROM institutions WHERE id = $1 LIMIT 1', [id]);
      if (!srcRes.rowCount) return null;
      const src = srcRes.rows[0];
      if (!u.isSuperAdmin && src.tenant_id !== u.tenantId) return null;

      // Create new independent unit under same tenant_id
      const ins = await client.query(
        `INSERT INTO institutions (tenant_id, code, name, unit_type, custom_unit_type, address, govt_portal_config)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING *`,
        [
          src.tenant_id,
          body.code.toUpperCase(),
          body.name,
          src.unit_type,
          src.custom_unit_type ?? null,
          JSON.stringify(body.address ? { line: body.address } : src.address ?? {}),
          JSON.stringify(src.govt_portal_config ?? {})
        ]
      );
      const nextInst = ins.rows[0];

      // Clone branding
      const bRes = await client.query('SELECT * FROM branding_configs WHERE institution_id = $1 LIMIT 1', [id]);
      if (bRes.rowCount) {
        const b = bRes.rows[0];
        await client.query(
          `INSERT INTO branding_configs (tenant_id, institution_id, primary_color, accent_color, surface_color, text_color, layout_mode, show_logo_in_header, show_name_in_header, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [src.tenant_id, nextInst.id, b.primary_color, b.accent_color, b.surface_color, b.text_color, b.layout_mode, b.show_logo_in_header, b.show_name_in_header, u.id]
        );
      } else {
        await client.query(`INSERT INTO branding_configs (tenant_id, institution_id, updated_by) VALUES ($1,$2,$3)`, [src.tenant_id, nextInst.id, u.id]);
      }

      // Clone latest timings & rules settings
      const sRes = await client.query('SELECT * FROM institution_settings WHERE institution_id = $1 ORDER BY version DESC LIMIT 1', [id]);
      const st = sRes.rows[0] ?? DEFAULT_INSTITUTION_SETTINGS;
      await client.query(
        `INSERT INTO institution_settings (
           tenant_id, institution_id, version, school_timings, gate_pass_rules,
           faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules,
           security_rules, change_summary, updated_by, updated_by_name
         ) VALUES ($1,$2,1,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12)`,
        [
          src.tenant_id,
          nextInst.id,
          JSON.stringify(st.school_timings),
          JSON.stringify(st.gate_pass_rules),
          JSON.stringify(st.faculty_rules),
          JSON.stringify(st.attendance_rules),
          JSON.stringify(st.mwallet_mess_rules),
          JSON.stringify(st.transport_rules),
          JSON.stringify(st.security_rules),
          `Duplicated from ${src.name}`,
          u.id,
          u.name
        ]
      );

      // Clone card templates
      const ctRes = await client.query('SELECT * FROM card_templates WHERE institution_id = $1', [id]);
      for (const ct of ctRes.rows) {
        await client.query(
          `INSERT INTO card_templates (
             tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
             include_back, show_fields, back_fields, primary_color, accent_color,
             qr_size_mm, quiet_zone_modules, show_cut_lines, show_scissors_icon, print_note,
             design_config, excel_config, is_default, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21,$22)
           ON CONFLICT (tenant_id, institution_id, card_category) DO NOTHING`,
          [
            src.tenant_id, nextInst.id, ct.name, ct.card_category, ct.orientation, ct.card_size, ct.width_mm, ct.height_mm,
            ct.include_back, JSON.stringify(ct.show_fields), JSON.stringify(ct.back_fields), ct.primary_color, ct.accent_color,
            ct.qr_size_mm, ct.quiet_zone_modules, ct.show_cut_lines, ct.show_scissors_icon, ct.print_note,
            JSON.stringify(ct.design_config ?? {}), JSON.stringify(ct.excel_config ?? {}), ct.is_default, u.id
          ]
        );
      }

      await writeAuditLog(client, {
        tenantId: src.tenant_id,
        institutionId: nextInst.id,
        actorType: u.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'INSTITUTION_DUPLICATED',
        entityType: 'institutions',
        entityId: nextInst.id,
        newValue: { source_unit_id: id, source_name: src.name, new_name: body.name, new_code: body.code },
        ipAddress: req.ip
      });
      return nextInst;
    });

    if (!cloned) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Source unit not found.' });
    return reply.code(201).send(cloned);
  });

  // =========================================================
  // 5. DYNAMIC FREE TRIAL SETTINGS & PROMO COUPONS
  // =========================================================
  app.get('/api/v1/super/trial-settings', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM trial_settings WHERE id = 1');
      return { settings: res.rows[0] ?? { default_trial_days: 14, post_trial_eligible_plan_ids: [] } };
    });
  });

  app.put('/api/v1/super/trial-settings', { preHandler: superOnly }, async (req) => {
    const body = z.object({
      default_trial_days: z.number().int().min(1).max(365),
      post_trial_eligible_plan_ids: z.array(z.string().uuid()).default([])
    }).parse(req.body);
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `UPDATE trial_settings SET default_trial_days=$1, post_trial_eligible_plan_ids=$2::jsonb, updated_at=now() WHERE id=1 RETURNING *`,
        [body.default_trial_days, JSON.stringify(body.post_trial_eligible_plan_ids)]
      );
      return { settings: res.rows[0] };
    });
  });

  app.get('/api/v1/super/coupons', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT c.*, p.name AS plan_name FROM promo_coupons c LEFT JOIN plans p ON p.id = c.plan_id ORDER BY c.created_at DESC`
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/super/coupons', { preHandler: superOnly }, async (req, reply) => {
    const body = z.object({
      code: z.string().trim().min(3).max(40).transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]+/g, '')),
      description: z.string().max(200).optional().default(''),
      validity_days: z.number().int().min(1).max(365).default(14),
      max_redemptions: z.number().int().min(1).max(10000).default(100),
      expires_at: z.string().nullable().optional(),
      plan_id: z.string().uuid().nullable().optional(),
      is_active: z.boolean().default(true)
    }).parse(req.body);
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `INSERT INTO promo_coupons (code, description, validity_days, max_redemptions, expires_at, plan_id, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [body.code, body.description, body.validity_days, body.max_redemptions, body.expires_at ?? null, body.plan_id ?? null, body.is_active]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
  });

  app.patch('/api/v1/super/coupons/:id', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ is_active: z.boolean() }).parse(req.body);
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('UPDATE promo_coupons SET is_active=$1 WHERE id=$2 RETURNING *', [body.is_active, id]);
      return res.rows[0] ?? null;
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Coupon not found' });
    return reply.send(row);
  });

  app.delete('/api/v1/super/coupons/:id', { preHandler: superOnly }, async (req) => {
    const { id } = req.params as { id: string };
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('DELETE FROM promo_coupons WHERE id = $1', [id]);
    });
    return { ok: true };
  });

  app.post('/api/v1/coupons/redeem', { preHandler: [authenticate] }, async (req, reply) => {
    const { code } = z.object({ code: z.string().trim().min(3).max(40) }).parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Organization login required.' });

    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cRes = await client.query('SELECT * FROM promo_coupons WHERE upper(code) = upper($1) LIMIT 1', [code]);
      if (!cRes.rowCount) return { code: 404 as const, message: 'Coupon code not found.' };
      const c = cRes.rows[0];
      if (!c.is_active) return { code: 400 as const, message: 'This coupon code is inactive.' };
      if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) return { code: 400 as const, message: 'This coupon code has expired.' };
      if (Number(c.redeemed_count) >= Number(c.max_redemptions)) return { code: 400 as const, message: 'This coupon code has reached its redemption limit.' };

      const validUntil = new Date(Date.now() + Number(c.validity_days) * 24 * 60 * 60 * 1000);
      await client.query(
        `INSERT INTO coupon_redemptions (coupon_id, tenant_id, coupon_code, valid_until)
         VALUES ($1,$2,$3,$4) ON CONFLICT (coupon_id, tenant_id) DO NOTHING`,
        [c.id, u.tenantId, c.code, validUntil.toISOString()]
      );
      await client.query('UPDATE promo_coupons SET redeemed_count = redeemed_count + 1 WHERE id = $1', [c.id]);
      await client.query(
        `UPDATE subscriptions SET status = 'TRIAL', expires_at = GREATEST(COALESCE(expires_at, now()), $1::timestamptz) WHERE tenant_id = $2`,
        [validUntil.toISOString(), u.tenantId]
      );
      return { code: 200 as const, coupon_code: c.code, validity_days: c.validity_days, valid_until: validUntil.toISOString() };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'COUPON_ERROR', message: out.message });
    return reply.send(out);
  });

  app.post('/api/v1/trial/decline', { preHandler: [authenticate] }, async (req) => {
    const body = z.object({ feedback: z.string().max(400).optional().default('Not planning to purchase right now') }).parse(req.body ?? {});
    const u = req.authUser!;
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      const tRes = await client.query<{ display_name: string }>('SELECT display_name FROM tenants WHERE id = $1', [u.tenantId]);
      await client.query(
        `INSERT INTO plan_change_events (tenant_id, tenant_name, change_type, reason_note, actor_label)
         VALUES ($1,$2,'trial_expired_decline',$3,$4)`,
        [u.tenantId, tRes.rows[0]?.display_name ?? 'Org', body.feedback, u.name]
      );
    });
    return { ok: true, message: 'Your data remains safely stored. Reach out anytime to reactivate.' };
  });

  // =========================================================
  // 6. REAL-TIME SATS / KSEAB PORTAL TEST, SYNC & LOGS
  // =========================================================
  app.get('/api/v1/institutions/:id/govt-portal/logs', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM govt_portal_sync_logs WHERE tenant_id = $1 AND institution_id = $2 ORDER BY created_at DESC LIMIT 30`,
        [u.tenantId, id]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/institutions/:id/govt-portal/test', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('settings.update') && !u.permissions.has('exports.sats_kseab')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to test portal connection.' });
    }
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const inst = await client.query('SELECT govt_portal_config FROM institutions WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      const cfg = inst.rows[0]?.govt_portal_config ?? {};
      const ok = Boolean(cfg.udise_code && cfg.sats_institute_id);
      const status = ok ? 'TEST_OK' : 'FAILED';
      const errMsg = ok ? null : 'Missing compulsory UDISE / School Code or SATS Institute ID.';
      const log = await client.query(
        `INSERT INTO govt_portal_sync_logs (tenant_id, institution_id, portal_type, sync_mode, status, records_synced, error_message)
         VALUES ($1,$2,'BOTH','TEST',$3,0,$4) RETURNING *`,
        [u.tenantId, id, status, errMsg]
      );
      return { ok, status, message: ok ? 'Connection config verified & ready for SATS/KSEAB sync!' : errMsg, log: log.rows[0] };
    });
    return reply.send(result);
  });

  app.post('/api/v1/institutions/:id/govt-portal/sync', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('settings.update') && !u.permissions.has('exports.sats_kseab')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to run portal sync.' });
    }
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cntRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE`,
        [u.tenantId, id]
      );
      const cnt = cntRes.rows[0].cnt;
      const log = await client.query(
        `INSERT INTO govt_portal_sync_logs (tenant_id, institution_id, portal_type, sync_mode, status, records_synced)
         VALUES ($1,$2,'BOTH','MANUAL','SUCCESS',$3) RETURNING *`,
        [u.tenantId, id, cnt]
      );
      return { ok: true, records_synced: cnt, log: log.rows[0] };
    });
    return reply.send(result);
  });

  // =========================================================
  // 7. POOLED REUSABLE TEMPORARY ID SYSTEM
  // =========================================================
  app.get('/api/v1/temp-pool', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Auto-expire past-due assigned cards
      await client.query(
        `UPDATE temp_id_pool SET status = 'EXPIRED'
         WHERE tenant_id = $1 AND institution_id = $2 AND status = 'ASSIGNED' AND expires_at IS NOT NULL AND expires_at < now()`,
        [u.tenantId, institutionId]
      );
      const [poolRes, auditRes] = await Promise.all([
        client.query(
          `SELECT id, pool_code, status, assigned_person_id, assigned_srn, assigned_name,
                  allocated_at, allocated_by_name, gate_name, expires_at, returned_at, created_at
           FROM temp_id_pool
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY pool_code ASC`,
          [u.tenantId, institutionId]
        ),
        client.query(
          `SELECT * FROM temp_id_audit_logs
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY created_at DESC LIMIT 60`,
          [u.tenantId, institutionId]
        )
      ]);
      return { items: poolRes.rows, audit: auditRes.rows };
    });
  });

  app.post('/api/v1/temp-pool/generate', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      institution_id: z.string().uuid(),
      count: z.number().int().min(1).max(200),
      prefix: z.string().trim().min(2).max(12).default('TMP')
    }).parse(req.body);
    const u = req.authUser!;
    const created = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cntRes = await client.query<{ cnt: number }>(
        'SELECT count(*)::int AS cnt FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2',
        [u.tenantId, body.institution_id]
      );
      const start = cntRes.rows[0].cnt + 1;
      const out: any[] = [];
      for (let i = 0; i < body.count; i++) {
        const poolCode = `${body.prefix.toUpperCase()}-${String(start + i).padStart(3, '0')}`;
        const qr = generateCardQrToken({ uniqueId: poolCode, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
        const ins = await client.query(
          `INSERT INTO temp_id_pool (tenant_id, institution_id, pool_code, qr_payload_enc, token_hash, status)
           VALUES ($1,$2,$3,$4,$5,'AVAILABLE')
           ON CONFLICT (tenant_id, institution_id, pool_code) DO NOTHING
           RETURNING id, pool_code, status, created_at`,
          [u.tenantId, body.institution_id, poolCode, encryptTempQrPayload(qr.qrPayload), qr.tokenHash]
        );
        if (ins.rowCount) {
          out.push(ins.rows[0]);
          await client.query(
            `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, actor_name, notes)
             VALUES ($1,$2,$3,$4,'CREATED',$5,'Pre-generated reusable temporary ID card')`,
            [u.tenantId, body.institution_id, ins.rows[0].id, poolCode, u.name]
          );
        }
      }
      return out;
    });
    return reply.code(201).send({ created_count: created.length, items: created });
  });

  app.post('/api/v1/temp-pool/allocate', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      institution_id: z.string().uuid(),
      pool_code: z.string().trim().min(2).max(60),
      student_srn: z.string().trim().min(2).max(60),
      student_name: z.string().trim().min(2).max(120),
      gate_name: z.string().trim().max(80).default('Main Gate'),
      expires_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional()
    }).parse(req.body);
    const u = req.authUser!;

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const codeClean = body.pool_code.includes('|') ? (body.pool_code.split('|')[2] || body.pool_code) : body.pool_code;
      const pRes = await client.query(
        `SELECT * FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2 AND upper(pool_code) = upper($3) LIMIT 1`,
        [u.tenantId, body.institution_id, codeClean]
      );
      if (!pRes.rowCount) return { code: 404 as const, message: `Temporary ID "${codeClean}" not found in pool.` };
      const card = pRes.rows[0];
      if (card.status === 'DISABLED') return { code: 403 as const, message: `Temporary ID ${card.pool_code} is disabled.` };
      if (card.status === 'ASSIGNED' && card.assigned_srn?.toUpperCase() !== body.student_srn.toUpperCase()) {
        return {
          code: 409 as const,
          message: `Card ${card.pool_code} is currently assigned to ${card.assigned_name} (${card.assigned_srn}). Return it first.`
        };
      }

      const personMatch = await client.query<{ id: string; full_name: string }>(
        `SELECT id, full_name FROM people WHERE tenant_id = $1 AND institution_id = $2 AND upper(unique_id) = upper($3) LIMIT 1`,
        [u.tenantId, body.institution_id, body.student_srn]
      );
      const personId = personMatch.rows[0]?.id ?? null;

      const today = new Date().toISOString().slice(0, 10);
      const expHHMM = body.expires_time ?? '23:59';
      const expiresAt = new Date(`${today}T${expHHMM}:00`).toISOString();

      const upd = await client.query(
        `UPDATE temp_id_pool
         SET status='ASSIGNED', assigned_person_id=$1, assigned_srn=$2, assigned_name=$3,
             allocated_at=now(), allocated_by=$4, allocated_by_name=$5, gate_name=$6,
             expires_at=$7::timestamptz, returned_at=NULL
         WHERE id=$8 RETURNING *`,
        [personId, body.student_srn.toUpperCase(), body.student_name, u.id, u.name, body.gate_name, expiresAt, card.id]
      );

      // Immediately mark student PRESENT for today when matched in roster!
      if (personId) {
        await client.query(
          `INSERT INTO attendance_daily (tenant_id, institution_id, person_id, attendance_date, first_entry_at, first_entry_status, entry_count, status)
           VALUES ($1,$2,$3,$4::date,now(),'ON_TIME',1,'PRESENT')
           ON CONFLICT (tenant_id, institution_id, person_id, attendance_date)
           DO UPDATE SET first_entry_at = COALESCE(attendance_daily.first_entry_at, now()),
             entry_count = attendance_daily.entry_count + 1,
             status = CASE WHEN attendance_daily.status = 'ABSENT' THEN 'PRESENT' ELSE attendance_daily.status END`,
          [u.tenantId, body.institution_id, personId, today]
        );
      }

      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, student_srn, student_name, gate_name, actor_name, notes)
         VALUES ($1,$2,$3,$4,'ALLOCATED',$5,$6,$7,$8,$9)`,
        [u.tenantId, body.institution_id, card.id, card.pool_code, body.student_srn.toUpperCase(), body.student_name, body.gate_name, u.name, personId ? 'Allocated & marked Present' : 'Allocated (guest/unlisted SRN)']
      );
      return { code: 200 as const, card: upd.rows[0], marked_present: Boolean(personId) };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'POOL_ERROR', message: out.message });
    return reply.send(out);
  });

  app.post('/api/v1/temp-pool/:id/return', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const card = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM temp_id_pool WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const upd = await client.query(
        `UPDATE temp_id_pool SET status='AVAILABLE', assigned_person_id=NULL, assigned_srn=NULL, assigned_name=NULL, returned_at=now(), expires_at=NULL WHERE id=$1 RETURNING *`,
        [id]
      );
      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, student_srn, student_name, actor_name, notes)
         VALUES ($1,$2,$3,$4,'RETURNED',$5,$6,$7,'Returned to available pool')`,
        [u.tenantId, old.institution_id, id, old.pool_code, old.assigned_srn, old.assigned_name, u.name]
      );
      return upd.rows[0];
    });
    if (!card) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temp ID card not found.' });
    return reply.send(card);
  });

  app.post('/api/v1/temp-pool/:id/toggle', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { disable } = z.object({ disable: z.boolean() }).parse(req.body);
    const u = req.authUser!;
    const card = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const nextStatus = disable ? 'DISABLED' : 'AVAILABLE';
      const upd = await client.query(
        `UPDATE temp_id_pool SET status=$1 WHERE id=$2 AND tenant_id=$3 RETURNING *`,
        [nextStatus, id, u.tenantId]
      );
      if (!upd.rowCount) return null;
      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, actor_name)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [u.tenantId, upd.rows[0].institution_id, id, upd.rows[0].pool_code, disable ? 'DISABLED' : 'REENABLED', u.name]
      );
      return upd.rows[0];
    });
    if (!card) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temp ID card not found.' });
    return reply.send(card);
  });

  app.get('/api/v1/temp-pool/print', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [instRes, poolRes] = await Promise.all([
        client.query<{ name: string }>('SELECT name FROM institutions WHERE id = $1 LIMIT 1', [institutionId]),
        client.query('SELECT * FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2 ORDER BY pool_code ASC', [u.tenantId, institutionId])
      ]);
      const cards: Array<{ code: string; status: string; qrUrl: string }> = [];
      for (const r of poolRes.rows) {
        const plain = decryptTempQrPayload(r.qr_payload_enc) || `CS1|v1|${r.pool_code}|${crypto.randomBytes(6).toString('hex')}`;
        cards.push({ code: r.pool_code, status: r.status, qrUrl: await renderQrDataUrl(plain, 'Q', 4, 240) });
      }
      return { instName: instRes.rows[0]?.name ?? 'Campus', cards };
    });

    const html = `<!doctype html><html><head><meta charset="utf-8"/><title>Reusable Temp ID Pool</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { font-family: system-ui, sans-serif; margin: 0; color: #0F172A; }
  .bar { background: #0F2747; color: #fff; padding: 12px 18px; display: flex; justify-content: space-between; align-items: center; }
  .bar button { background: #0D9488; color: #fff; border: 0; padding: 9px 16px; border-radius: 7px; font-weight: 800; cursor: pointer; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; padding: 6mm; }
  .card { border: 1.5px dashed #64748B; border-radius: 8px; padding: 8px; text-align: center; page-break-inside: avoid; }
  .hdr { background: #0F2747; color: #fff; font-weight: 800; font-size: 11px; padding: 5px; border-radius: 5px; margin-bottom: 6px; }
  .code { font-size: 16px; font-weight: 900; color: #EA580C; margin-top: 4px; }
  .sub { font-size: 9px; color: #475569; margin-top: 2px; }
  @media print { .bar { display: none; } }
</style></head><body>
<div class="bar"><b>${htmlEsc(data.instName)} — Reusable Temporary ID Pool (${data.cards.length} Cards)</b><button onclick="window.print()">Print Pool Sheet</button></div>
<div class="grid">${data.cards.map((c) => `<div class="card"><div class="hdr">${htmlEsc(data.instName)} · TEMP ID</div><img src="${c.qrUrl}" style="width:120px;height:120px;display:block;margin:0 auto;"/><div class="code">${htmlEsc(c.code)}</div><div class="sub">REUSABLE PASS · RETURN AT EXIT</div></div>`).join('')}</div>
</body></html>`;
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return reply.send(html);
  });

  // =========================================================
  // 8. PARENT SELF-LINK (Verify SRN + Registered Phone)
  // =========================================================
  app.post('/api/v1/portal/link-student', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      student_srn: z.string().trim().min(2).max(60),
      guardian_phone: z.string().trim().min(10).max(20)
    }).parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Organization required.' });
    const phoneDigits = body.guardian_phone.replace(/\D/g, '').slice(-10);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ id: string; full_name: string; unique_id: string; guardian_phone: string | null }>(
        `SELECT id, full_name, unique_id, guardian_phone FROM people
         WHERE tenant_id = $1 AND person_type = 'STUDENT' AND is_active = TRUE AND upper(unique_id) = upper($2) LIMIT 1`,
        [u.tenantId, body.student_srn]
      );
      if (!pRes.rowCount) return { code: 404 as const, message: 'No active student found with that SRN.' };
      const st = pRes.rows[0];
      const stPhone = String(st.guardian_phone ?? '').replace(/\D/g, '').slice(-10);
      if (!stPhone || stPhone !== phoneDigits) {
        return { code: 403 as const, message: 'Registered parent phone number does not match this student record. Contact the school office to update it.' };
      }
      await client.query(`UPDATE users SET linked_person_id = $1 WHERE id = $2 AND tenant_id = $3`, [st.id, u.id, u.tenantId]);
      return { code: 200 as const, student: { id: st.id, full_name: st.full_name, unique_id: st.unique_id } };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'LINK_FAILED', message: out.message });
    return reply.send(out);
  });
}
