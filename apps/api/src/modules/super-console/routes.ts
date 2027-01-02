import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { computeRevenueMetrics, normalizeBillingCycle, validateWorkspaceSlug } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { requireSuperAdmin } from '../../plugins/auth.js';
import { getOrgEntitlements } from '../../plugins/entitlements.js';
import { sendViaPlatformSmtp } from '../../providers/notifications.js';
import { getPaymentProvider } from '../../providers/payment.js';
import { storageProvider } from '../../providers/storage.js';
import { writeAuditLog } from '../../utils/audit.js';
import { decryptTempQrPayload, encryptTempQrPayload, hashSecret } from '../../utils/crypto.js';
import { generateTemporaryPassword, tempPasswordExpiryDate } from '../../utils/passwordPolicy.js';
import { validateUploadByMagicBytes } from '../../utils/uploads.js';

export function registerSuperConsoleRoutes(app: FastifyInstance): void {
  const preHandler = [requireSuperAdmin()];

  // Live portal URL slug availability + reserved words check
  app.get('/api/v1/super/slug-check/:slug', { preHandler }, async (req) => {
    const raw = String((req.params as { slug: string }).slug ?? '').trim().toLowerCase();
    const check = validateWorkspaceSlug(raw);
    if (!check.valid) return { slug: raw, available: false, reason: check.message };

    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const exists = await client.query(
        `SELECT 1 FROM tenants WHERE lower(slug) = $1
         UNION ALL
         SELECT 1 FROM tenant_slug_aliases WHERE lower(old_slug) = $1
         LIMIT 1`,
        [raw]
      );
      return {
        slug: raw,
        available: !exists.rowCount,
        reason: exists.rowCount ? `"${raw}" is already taken.` : undefined
      };
    });
  });

  // Super Admin KPIs (single-source-of-truth MRR, ARR, Trial Pipeline & Overdue metrics)
  app.get('/api/v1/super/kpis', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const [countsRes, revRowsRes] = await Promise.all([
        client.query(`
          SELECT
            (SELECT count(*)::int FROM tenants) AS total_organizations,
            (SELECT count(*)::int FROM tenants WHERE status = 'ACTIVE') AS active_organizations,
            (SELECT count(*)::int FROM tenants WHERE status = 'OVERDUE') AS overdue_organizations,
            (SELECT count(*)::int FROM tenants WHERE status = 'HOLD') AS held_organizations,
            (SELECT count(*)::int FROM tenants WHERE status = 'TRIAL') AS trial_organizations,
            (SELECT count(*)::int FROM (
              SELECT DISTINCT ON (s.tenant_id) s.tenant_id, s.status AS sub_status, t.status AS tenant_status
              FROM subscriptions s
              JOIN tenants t ON t.id = s.tenant_id
              ORDER BY s.tenant_id, s.created_at DESC
            ) latest WHERE latest.sub_status = 'ACTIVE' AND latest.tenant_status = 'ACTIVE') AS live_subscriptions,
            (SELECT count(*)::int FROM (
              SELECT DISTINCT ON (s.tenant_id) s.tenant_id, s.status AS sub_status, t.status AS tenant_status
              FROM subscriptions s
              JOIN tenants t ON t.id = s.tenant_id
              ORDER BY s.tenant_id, s.created_at DESC
            ) latest WHERE latest.sub_status = 'TRIAL' AND latest.tenant_status NOT IN ('HOLD', 'SUSPENDED', 'CANCELLED')) AS trial_subscriptions,
            (SELECT count(*)::int FROM (
              SELECT DISTINCT ON (s.tenant_id) s.tenant_id, s.status AS sub_status, t.status AS tenant_status
              FROM subscriptions s
              JOIN tenants t ON t.id = s.tenant_id
              ORDER BY s.tenant_id, s.created_at DESC
            ) latest WHERE latest.sub_status IN ('ACTIVE', 'TRIAL') AND latest.tenant_status NOT IN ('HOLD', 'SUSPENDED', 'CANCELLED')) AS total_live_subscriptions,
            (SELECT count(*)::int FROM super_notifications WHERE is_read = FALSE) AS unread_notifications,
            (SELECT count(*)::int FROM enquiries WHERE status = 'NEW') AS new_enquiries
        `),
        client.query(`
          SELECT
            t.status AS tenant_status,
            s.status AS sub_status,
            COALESCE(NULLIF(trim(s.billing_cycle), ''), p.billing_cycle) AS billing_cycle,
            p.validity_days,
            p.price_paise,
            s.starts_at,
            s.expires_at
          FROM tenants t
          LEFT JOIN LATERAL (
            SELECT * FROM subscriptions sub
            WHERE sub.tenant_id = t.id
            ORDER BY sub.created_at DESC
            LIMIT 1
          ) s ON TRUE
          LEFT JOIN plans p ON p.id = s.plan_id
        `)
      ]);

      const metrics = computeRevenueMetrics(
        revRowsRes.rows.map((r) => ({
          tenantStatus: r.tenant_status,
          subscriptionStatus: r.sub_status,
          billingCycle: r.billing_cycle,
          validityDays: r.validity_days,
          pricePaise: r.price_paise,
          startsAt: r.starts_at,
          expiresAt: r.expires_at
        }))
      );

      return {
        ...countsRes.rows[0],
        active_organizations: metrics.activeCount,
        overdue_organizations: metrics.overdueCount,
        trial_organizations: metrics.trialCount,
        est_monthly_revenue_paise: metrics.estMonthlyRevPaise,
        est_monthly_revenue_inr: metrics.estMonthlyRevInr,
        est_monthly_revenue_exact_inr: metrics.estMonthlyRevExactInr,
        est_annual_revenue_paise: metrics.estAnnualRevPaise,
        est_annual_revenue_inr: metrics.estAnnualRevInr,
        trial_pipeline_monthly_paise: metrics.trialPipelineMonthlyRevPaise,
        trial_pipeline_monthly_inr: metrics.trialPipelineMonthlyRevInr
      };
    });
  });

  // Server-side paginated, sorted, searchable & filterable Organizations table
  app.get('/api/v1/super/organizations', { preHandler }, async (req) => {
    const q = req.query as {
      search?: string;
      status?: string;
      plan?: string;
      module?: string;
      page?: string;
      limit?: string;
      sort?: string;
    };
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 20));
    const offset = (page - 1) * limit;

    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (q.search && q.search.trim()) {
        params.push(`%${q.search.trim().toLowerCase()}%`);
        const idx = params.length;
        conditions.push(
          `(lower(t.display_name) LIKE $${idx} OR lower(t.slug) LIKE $${idx} OR lower(t.primary_contact_email) LIKE $${idx}
            OR EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = t.id AND u.is_tenant_admin = TRUE AND lower(COALESCE(u.email,'')) LIKE $${idx}))`
        );
      }
      if (q.status && q.status !== 'ALL') {
        const st = q.status.toUpperCase();
        if (st === 'FREE_TRIAL') {
          conditions.push(
            `t.status = 'TRIAL' AND COALESCE((
              SELECT p.price_paise FROM subscriptions s JOIN plans p ON p.id = s.plan_id
              WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1
            ), 0) = 0 AND COALESCE(jsonb_array_length(t.selected_addons), 0) = 0`
          );
        } else if (st === 'PAYMENT_PENDING' || st === 'ONBOARDING') {
          conditions.push(
            `(t.status = 'ONBOARDING' OR (t.status = 'TRIAL' AND (
              COALESCE((
                SELECT p.price_paise FROM subscriptions s JOIN plans p ON p.id = s.plan_id
                WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1
              ), 0) > 0 OR COALESCE(jsonb_array_length(t.selected_addons), 0) > 0
            )))`
          );
        } else {
          params.push(st);
          conditions.push(`t.status = $${params.length}`);
        }
      }
      if (q.plan && q.plan !== 'ALL') {
        params.push(q.plan);
        conditions.push(
          `EXISTS (SELECT 1 FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = t.id AND p.code = $${params.length} ORDER BY s.created_at DESC LIMIT 1)`
        );
      }
      if (q.module === 'web') {
        conditions.push(`COALESCE((t.enabled_modules->>'web_app')::boolean, true) = true`);
      } else if (q.module === 'phone') {
        conditions.push(`COALESCE((t.enabled_modules->>'phone_app')::boolean, true) = true`);
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const orderBy =
        q.sort === 'name'
          ? 't.display_name ASC'
          : q.sort === 'status'
            ? 't.status ASC, t.created_at DESC'
            : 't.created_at DESC';

      const totalRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM tenants t ${where}`,
        params
      );

      params.push(limit, offset);
      const rowsRes = await client.query(
        `SELECT t.*,
           (SELECT count(*)::int FROM institutions i WHERE i.tenant_id = t.id) AS institution_count,
           (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) AS user_count,
           (SELECT u.email FROM users u WHERE u.tenant_id = t.id AND u.is_tenant_admin = TRUE ORDER BY u.created_at ASC LIMIT 1) AS admin_email,
           (SELECT json_build_object(
             'id', s.id, 'plan_id', s.plan_id, 'status', s.status,
             'starts_at', s.starts_at, 'expires_at', s.expires_at, 'grace_ends_at', s.grace_ends_at,
             'plan_name', p.name, 'plan_code', p.code,
             'billing_cycle', COALESCE(NULLIF(trim(s.billing_cycle), ''), p.billing_cycle),
             'plan_billing_cycle', p.billing_cycle,
             'validity_days', p.validity_days, 'price_paise', p.price_paise
           ) FROM subscriptions s JOIN plans p ON p.id = s.plan_id
             WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) AS active_subscription,
           (t.status = 'OVERDUE' OR EXISTS (
             SELECT 1 FROM subscriptions s
             WHERE s.tenant_id = t.id AND s.grace_ends_at < now() AND s.status IN ('ACTIVE','GRACE','EXPIRED')
           )) AS is_overdue_eligible,
           (SELECT b.logo_object_key FROM branding_configs b WHERE b.tenant_id = t.id ORDER BY b.updated_at DESC LIMIT 1) AS logo_object_key,
           (SELECT json_build_object(
             'id', inv.id, 'invoice_number', inv.invoice_number, 'status', inv.status,
             'amount_paise', inv.amount_paise, 'due_date', inv.due_date,
             'payment_link_token', inv.payment_link_token, 'notes', inv.notes
           ) FROM invoices inv WHERE inv.tenant_id = t.id ORDER BY inv.created_at DESC LIMIT 1) AS latest_invoice,
           (SELECT COALESCE(json_agg(f.key ORDER BY f.sort_order), '[]'::json)
            FROM subscriptions s
            JOIN plan_features pf ON pf.plan_id = s.plan_id AND pf.is_included = TRUE
            JOIN features f ON f.id = pf.feature_id
            WHERE s.tenant_id = t.id AND s.status IN ('ACTIVE','TRIAL','GRACE')) AS feature_keys
         FROM tenants t
         ${where}
         ORDER BY ${orderBy}
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      return {
        items: rowsRes.rows.map((row) => {
          const chosenAddons: any[] = Array.isArray(row.selected_addons) ? row.selected_addons : [];
          const basePaise = Number(row.active_subscription?.price_paise ?? 0);
          const addonsPaise = chosenAddons.reduce((sum, a) => sum + Number(a?.price_paise ?? 0), 0);
          const totalPaise = basePaise + addonsPaise;
          return {
            ...row,
            base_price_paise: basePaise,
            addons_total_paise: addonsPaise,
            total_amount_paise: totalPaise,
            active_subscription: row.active_subscription
              ? {
                  ...row.active_subscription,
                  addons_total_paise: addonsPaise,
                  total_amount_paise: totalPaise,
                  normalized_billing_cycle: normalizeBillingCycle(row.active_subscription.billing_cycle, {
                    validityDays: row.active_subscription.validity_days,
                    startsAt: row.active_subscription.starts_at,
                    expiresAt: row.active_subscription.expires_at
                  })
                }
              : null
          };
        }),
        pagination: {
          page,
          limit,
          total: totalRes.rows[0].total,
          totalPages: Math.max(1, Math.ceil(totalRes.rows[0].total / limit))
        }
      };
    });
  });

  // Bulk Apply Overdue Holds (supports optional orgIds selection, reason, and onlyOverdue safety filter)
  app.post('/api/v1/super/organizations/apply-overdue-holds', { preHandler }, async (req, reply) => {
    const u = req.authUser!;
    const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
    const body = z
      .object({
        orgIds: z.array(z.string().uuid()).min(1).max(200).optional(),
        reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(300).optional(),
        onlyOverdue: z.boolean().optional()
      })
      .parse(rawBody);

    const holdReason = body.reason?.trim() || 'Automatic overdue hold applied';
    const onlyOverdue = body.onlyOverdue ?? true;

    if (body.orgIds?.length && !onlyOverdue && (!body.reason || body.reason.trim().length < 3)) {
      return reply.code(400).send({
        error: 'REASON_REQUIRED',
        message: 'A hold reason (minimum 3 characters) is required when placing selected organizations on hold.'
      });
    }

    return withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      let skippedNonOverdue: { id: string; display_name: string; status: string }[] = [];
      let overdueRes: { rowCount: number | null; rows: { id: string; display_name: string }[] };

      if (body.orgIds?.length) {
        const checkRes = await client.query<{
          id: string;
          display_name: string;
          status: string;
          is_overdue_eligible: boolean;
        }>(
          `SELECT t.id, t.display_name, t.status,
             (t.status = 'OVERDUE' OR EXISTS (
               SELECT 1 FROM subscriptions s
               WHERE s.tenant_id = t.id AND s.grace_ends_at < now() AND s.status IN ('ACTIVE','GRACE','EXPIRED')
             )) AS is_overdue_eligible
           FROM tenants t
           WHERE t.id = ANY($1::uuid[])`,
          [body.orgIds]
        );

        const targetIds = checkRes.rows
          .filter((r) => r.status !== 'HOLD' && (!onlyOverdue || r.is_overdue_eligible))
          .map((r) => r.id);

        skippedNonOverdue = onlyOverdue
          ? checkRes.rows
              .filter((r) => r.status !== 'HOLD' && !r.is_overdue_eligible)
              .map((r) => ({ id: r.id, display_name: r.display_name, status: r.status }))
          : [];

        if (!targetIds.length) {
          return {
            ok: true,
            heldCount: 0,
            skippedNonOverdue,
            organizations: []
          };
        }

        overdueRes = await client.query<{ id: string; display_name: string }>(
          `UPDATE tenants t
           SET status = 'HOLD', hold_reason = $2, held_at = now()
           WHERE t.id = ANY($1::uuid[]) AND t.status <> 'HOLD'
           RETURNING id, display_name`,
          [targetIds, holdReason]
        );
      } else {
        overdueRes = await client.query<{ id: string; display_name: string }>(
          `UPDATE tenants t
           SET status = 'HOLD', hold_reason = $1, held_at = now()
           WHERE t.status <> 'HOLD'
             AND (
               t.status = 'OVERDUE'
               OR EXISTS (
                 SELECT 1 FROM subscriptions s
                 WHERE s.tenant_id = t.id AND s.grace_ends_at < now() AND s.status IN ('ACTIVE','GRACE','EXPIRED')
               )
             )
           RETURNING id, display_name`,
          [holdReason]
        );
      }

      if (overdueRes.rowCount) {
        await client.query(
          `INSERT INTO super_notifications (category, title, body)
           VALUES ('OVERDUE', $1, $2)`,
          [
            `Applied hold to ${overdueRes.rowCount} org(s)`,
            `${overdueRes.rows.map((r) => r.display_name).join(', ')} · Reason: ${holdReason}`
          ]
        );

        // Individual audit log per affected organization
        for (const org of overdueRes.rows) {
          await writeAuditLog(client, {
            tenantId: org.id,
            actorType: 'SUPER_ADMIN',
            actorId: u.id,
            actorLabel: u.name,
            action: 'ORGANIZATION_HELD',
            entityType: 'tenants',
            entityId: org.id,
            newValue: { status: 'HOLD', reason: holdReason, bulk: true, onlyOverdue },
            ipAddress: req.ip
          });
        }

        await writeAuditLog(client, {
          actorType: 'SUPER_ADMIN',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BULK_OVERDUE_HOLDS_APPLIED',
          entityType: 'tenants',
          newValue: {
            count: overdueRes.rowCount,
            reason: holdReason,
            onlyOverdue,
            orgs: overdueRes.rows.map((r) => r.display_name)
          },
          ipAddress: req.ip
        });
      }

      return {
        ok: true,
        heldCount: overdueRes.rowCount ?? 0,
        skippedNonOverdue,
        organizations: overdueRes.rows
      };
    });
  });

  // Hold / Resume single organization with reason & audit log
  app.post('/api/v1/super/organizations/:id/hold', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { reason } = z.object({ reason: z.string().trim().min(3, 'Reason is required').max(300) }).parse(req.body);
    const u = req.authUser!;
    const row = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE tenants SET status='HOLD', hold_reason=$1, held_at=now() WHERE id=$2 RETURNING *`,
        [reason, id]
      );
      if (!res.rowCount) return null;
      await client.query(
        `INSERT INTO super_notifications (category, title, body, tenant_id)
         VALUES ('STATUS_CHANGE', $1, $2, $3)`,
        [`Organization held: ${res.rows[0].display_name}`, `Reason: ${reason}`, id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ORGANIZATION_HELD',
        entityType: 'tenants',
        entityId: id,
        newValue: { status: 'HOLD', reason },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(row);
  });

  app.post('/api/v1/super/organizations/bulk-resume', { preHandler }, async (req) => {
    const u = req.authUser!;
    const { orgIds } = z.object({ orgIds: z.array(z.string().uuid()).min(1).max(200) }).parse(req.body ?? {});
    return withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query<{ id: string; display_name: string }>(
        `UPDATE tenants SET status='ACTIVE', hold_reason=NULL, held_at=NULL
         WHERE id = ANY($1::uuid[]) AND status IN ('HOLD', 'SUSPENDED')
         RETURNING id, display_name`,
        [orgIds]
      );
      if (res.rowCount) {
        await client.query(
          `INSERT INTO super_notifications (category, title, body)
           VALUES ('STATUS_CHANGE', $1, $2)`,
          [
            `Resumed ${res.rowCount} organization(s)`,
            `Reactivated by Super Admin: ${res.rows.map((r) => r.display_name).join(', ')}`
          ]
        );
        for (const org of res.rows) {
          await writeAuditLog(client, {
            tenantId: org.id,
            actorType: 'SUPER_ADMIN',
            actorId: u.id,
            actorLabel: u.name,
            action: 'ORGANIZATION_RESUMED',
            entityType: 'tenants',
            entityId: org.id,
            newValue: { status: 'ACTIVE', bulk: true },
            ipAddress: req.ip
          });
        }
      }
      return { ok: true, resumedCount: res.rowCount ?? 0, organizations: res.rows };
    });
  });

  app.post('/api/v1/super/organizations/:id/resume', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const row = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE tenants SET status='ACTIVE', hold_reason=NULL, held_at=NULL WHERE id=$1 RETURNING *`,
        [id]
      );
      if (!res.rowCount) return null;
      await client.query(
        `INSERT INTO super_notifications (category, title, body, tenant_id)
         VALUES ('STATUS_CHANGE', $1, $2, $3)`,
        [`Organization resumed: ${res.rows[0].display_name}`, 'Organization reactivated by Super Admin.', id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ORGANIZATION_RESUMED',
        entityType: 'tenants',
        entityId: id,
        newValue: { status: 'ACTIVE' },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(row);
  });

  // Snapshot & Usage & CSV Export
  app.get('/api/v1/super/organizations/:id/snapshot', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const t = await client.query('SELECT * FROM tenants WHERE id = $1', [id]);
      if (!t.rowCount) return null;
      const insts = await client.query('SELECT id, code, name, unit_type, is_active FROM institutions WHERE tenant_id = $1', [id]);
      const admins = await client.query(
        'SELECT id, full_name, username, email, must_change_password, last_login_at FROM users WHERE tenant_id = $1 AND is_tenant_admin = TRUE',
        [id]
      );
      const sub = await client.query(
        `SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.price_paise, p.billing_cycle
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1`,
        [id]
      );
      const inv = await client.query('SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 10', [id]);
      const entitlements = await getOrgEntitlements(id);
      return {
        organization: t.rows[0],
        institutions: insts.rows,
        admins: admins.rows,
        subscription: sub.rows[0] ?? null,
        recentInvoices: inv.rows,
        entitlements,
        generatedAt: new Date().toISOString()
      };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  app.get('/api/v1/super/organizations/:id/usage', { preHandler }, async (req) => {
    const { id } = req.params as { id: string };
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT
           (SELECT count(*)::int FROM users WHERE tenant_id = $1) AS total_users,
           (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND user_category = 'STUDENT') AS students,
           (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND user_category IN ('STAFF','ADMIN')) AS staff,
           (SELECT count(*)::int FROM institutions WHERE tenant_id = $1) AS institutions,
           (SELECT count(*)::int FROM devices WHERE tenant_id = $1) AS devices,
           (SELECT count(*)::int FROM notification_deliveries WHERE tenant_id = $1) AS notifications_sent,
           (SELECT COALESCE(SUM(size_bytes), 0)::bigint FROM org_documents WHERE tenant_id = $1) AS storage_bytes,
           (SELECT s.limits_snapshot FROM subscriptions s WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1) AS limits_snapshot,
           (SELECT p.name FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1) AS plan_name,
           (SELECT p.code FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1) AS plan_code,
           (SELECT s.expires_at FROM subscriptions s WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 1) AS expires_at`,
        [id]
      );
      const row = res.rows[0];
      const limits = row.limits_snapshot ?? {};
      const calcRemaining = (limit: number | undefined, used: number) =>
        typeof limit === 'number' ? Math.max(0, limit - used) : null;

      return {
        plan_name: row.plan_name ?? 'No Active Plan',
        plan_code: row.plan_code ?? '—',
        expires_at: row.expires_at ?? null,
        total_users: row.total_users,
        notifications_sent: row.notifications_sent,
        storage_bytes: Number(row.storage_bytes),
        scans_count: 0,
        metrics: [
          {
            key: 'students',
            label: 'Students',
            used: row.students,
            limit: limits.max_students ?? null,
            remaining: calcRemaining(limits.max_students, row.students)
          },
          {
            key: 'staff',
            label: 'Staff / Admins',
            used: row.staff,
            limit: limits.max_staff ?? null,
            remaining: calcRemaining(limits.max_staff, row.staff)
          },
          {
            key: 'institutions',
            label: 'Institutions / Units',
            used: row.institutions,
            limit: limits.max_institutions ?? null,
            remaining: calcRemaining(limits.max_institutions, row.institutions)
          },
          {
            key: 'devices',
            label: 'Scanner Devices',
            used: row.devices,
            limit: limits.max_devices ?? null,
            remaining: calcRemaining(limits.max_devices, row.devices)
          }
        ],
        note: 'Attendance scan counts populate once Module 3 (QR Scanner) is enabled.'
      };
    });
  });

  app.get('/api/v1/super/organizations/:id/export', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const data = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const t = await client.query('SELECT slug, display_name, legal_name, status, primary_contact_email, primary_contact_phone, created_at FROM tenants WHERE id = $1', [id]);
      if (!t.rowCount) return null;
      return t.rows[0];
    });
    if (!data) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    const headers = Object.keys(data).join(',');
    const vals = Object.values(data).map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
    reply.header('Content-Type', 'text/csv');
    reply.header('Content-Disposition', `attachment; filename="org-${data.slug}.csv"`);
    return reply.send(`${headers}\n${vals}\n`);
  });

  // Charge (Create Invoice / Razorpay Order) & Mark Paid (Manual Payment)
  app.post('/api/v1/super/organizations/:id/charge', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        amount_inr: z.number().positive(),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        notes: z.string().max(300).optional()
      })
      .parse(req.body);
    const u = req.authUser!;
    const provider = getPaymentProvider();
    const amountPaise = Math.round(body.amount_inr * 100);
    const invoiceNumber = `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const order = await provider.createOrder({
      amountPaise,
      currency: 'INR',
      receipt: invoiceNumber,
      notes: { tenantId: id }
    });

    const created = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const payToken = `pay_${crypto.randomBytes(12).toString('hex')}`;
      const res = await client.query(
        `INSERT INTO invoices (tenant_id, invoice_number, amount_paise, net_amount_paise, payment_link_token, status, due_date, notes, provider_order_id, created_by)
         VALUES ($1,$2,$3,$3,$4,'ISSUED',$5,$6,$7,$8) RETURNING *`,
        [id, invoiceNumber, amountPaise, payToken, body.due_date, body.notes ?? null, order.providerOrderId, u.id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'INVOICE_CHARGED',
        entityType: 'invoices',
        entityId: res.rows[0].id,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return { ...res.rows[0], payment_url: `/pay?token=${payToken}` };
    });
    return reply.code(201).send(created);
  });

  // Mint or return a shareable Payment Link for an org's latest unpaid invoice (or generate one from their current plan + add-ons)
  app.post('/api/v1/super/organizations/:id/payment-link', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const existing = await client.query(
        `SELECT * FROM invoices
         WHERE tenant_id = $1 AND status IN ('ISSUED', 'OVERDUE', 'DRAFT')
         ORDER BY created_at DESC LIMIT 1`,
        [id]
      );
      if (existing.rowCount) {
        const inv = existing.rows[0];
        let token = inv.payment_link_token;
        if (!token) {
          token = `pay_${crypto.randomBytes(12).toString('hex')}`;
          await client.query(
            `UPDATE invoices SET payment_link_token = $1, net_amount_paise = COALESCE(net_amount_paise, amount_paise) WHERE id = $2`,
            [token, inv.id]
          );
        }
        return { ...inv, payment_link_token: token, payment_url: `/pay?token=${token}` };
      }
      const subRes = await client.query(
        `SELECT t.slug, t.selected_addons, s.id AS sub_id, s.billing_cycle, p.name AS plan_name, p.price_paise, p.currency
         FROM tenants t
         LEFT JOIN subscriptions s ON s.tenant_id = t.id
         LEFT JOIN plans p ON p.id = s.plan_id
         WHERE t.id = $1
         ORDER BY s.created_at DESC NULLS LAST LIMIT 1`,
        [id]
      );
      if (!subRes.rowCount) return null;
      const row = subRes.rows[0];
      const basePaise = Number(row.price_paise ?? 0);
      const addons: any[] = Array.isArray(row.selected_addons) ? row.selected_addons : [];
      const addonsPaise = addons.reduce((acc, a) => acc + Number(a?.price_paise ?? 0), 0);
      const totalPaise = basePaise + addonsPaise;
      const token = `pay_${crypto.randomBytes(12).toString('hex')}`;
      const invNum = `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const due = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const notes = [
        row.plan_name ? `Plan: ${row.plan_name} (${row.billing_cycle || 'CUSTOM'}) — ₹${(basePaise / 100).toLocaleString('en-IN')}` : 'Subscription Invoice',
        ...addons.map((a) => `Add-On: ${a.name} — ₹${(Number(a.price_paise ?? 0) / 100).toLocaleString('en-IN')}`),
        `Total Net Payable: ₹${(totalPaise / 100).toLocaleString('en-IN')}`
      ].join('\n');
      const ins = await client.query(
        `INSERT INTO invoices (tenant_id, subscription_id, invoice_number, amount_paise, net_amount_paise, payment_link_token, currency, status, due_date, notes, created_by)
         VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8::date,$9,$10) RETURNING *`,
        [id, row.sub_id ?? null, invNum, totalPaise, token, row.currency || 'INR', totalPaise === 0 ? 'PAID' : 'ISSUED', due, notes, u.id]
      );
      return { ...ins.rows[0], payment_url: `/pay?token=${token}` };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  app.post('/api/v1/super/organizations/:id/mark-paid', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        amount_inr: z.number().positive(),
        reference_number: z.string().trim().min(2).max(120),
        payment_method: z.enum(['BANK_TRANSFER', 'UPI', 'CHEQUE', 'CASH', 'CARD', 'RAZORPAY']).default('BANK_TRANSFER'),
        paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        notes: z.string().max(300).optional()
      })
      .parse(req.body);
    const u = req.authUser!;
    const amountPaise = Math.round(body.amount_inr * 100);

    const payment = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `INSERT INTO manual_payments (tenant_id, amount_paise, reference_number, payment_method, paid_on, notes, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [id, amountPaise, body.reference_number, body.payment_method, body.paid_on, body.notes ?? null, u.id]
      );
      await client.query(`UPDATE tenants SET status='ACTIVE', hold_reason=NULL, held_at=NULL WHERE id=$1`, [id]);
      await client.query(
        `UPDATE invoices SET status='PAID', paid_at=now() WHERE id = (SELECT id FROM invoices WHERE tenant_id=$1 AND status IN ('ISSUED','OVERDUE') ORDER BY created_at DESC LIMIT 1)`,
        [id]
      );
      await client.query(
        `INSERT INTO super_notifications (category, title, body, tenant_id)
         VALUES ('PAYMENT', $1, $2, $3)`,
        [`Payment recorded: Rs. ${body.amount_inr}`, `Ref: ${body.reference_number} (${body.payment_method})`, id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'MANUAL_PAYMENT_RECORDED',
        entityType: 'manual_payments',
        entityId: res.rows[0].id,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    return reply.code(201).send(payment);
  });

  // Regenerate one-time 72h temporary password for Organization Admin
  app.post('/api/v1/super/organizations/:id/regenerate-admin-password', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const tempPassword = generateTemporaryPassword(12);
    const hash = await hashSecret(tempPassword);
    const expiresAt = tempPasswordExpiryDate(72);

    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query<{ id: string; email: string; username: string }>(
        `UPDATE users
         SET password_hash=$1, must_change_password=TRUE, temp_password_expires_at=$2, failed_login_attempts=0, locked_until=NULL
         WHERE id = (SELECT id FROM users WHERE tenant_id=$3 AND is_tenant_admin=TRUE ORDER BY created_at ASC LIMIT 1)
         RETURNING id, email, username`,
        [hash, expiresAt.toISOString(), id]
      );
      if (!res.rowCount) return null;
      await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
        res.rows[0].id
      ]);
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ORG_ADMIN_TEMP_PASSWORD_REGENERATED',
        entityType: 'users',
        entityId: res.rows[0].id,
        newValue: { expiresAt: expiresAt.toISOString() },
        ipAddress: req.ip
      });
      return { admin: res.rows[0], temporaryPassword: tempPassword, expiresAt: expiresAt.toISOString() };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization admin not found' });
    return reply.send(out);
  });

  // Per-org feature entitlements & overrides
  app.get('/api/v1/super/organizations/:id/entitlements', { preHandler }, async (req) => {
    const { id } = req.params as { id: string };
    return { items: await getOrgEntitlements(id) };
  });

  app.put('/api/v1/super/organizations/:id/entitlements', { preHandler }, async (req) => {
    const { id } = req.params as { id: string };
    const { overrides } = z
      .object({
        overrides: z.array(
          z.object({
            feature_key: z.string(),
            is_enabled: z.boolean(),
            limit_value: z.number().int().nullable().optional(),
            reason: z.string().max(200).optional()
          })
        )
      })
      .parse(req.body);
    const u = req.authUser!;

    return withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      for (const ov of overrides) {
        const fRes = await client.query<{ id: string }>('SELECT id FROM features WHERE key = $1', [ov.feature_key]);
        if (!fRes.rowCount) continue;
        await client.query(
          `INSERT INTO org_feature_overrides (tenant_id, feature_id, is_enabled, limit_value, reason, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,now())
           ON CONFLICT (tenant_id, feature_id)
           DO UPDATE SET is_enabled=EXCLUDED.is_enabled, limit_value=EXCLUDED.limit_value, reason=EXCLUDED.reason, updated_by=EXCLUDED.updated_by, updated_at=now()`,
          [id, fRes.rows[0].id, ov.is_enabled, ov.limit_value ?? null, ov.reason ?? null, u.id]
        );
      }
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ORG_ENTITLEMENTS_UPDATED',
        entityType: 'org_feature_overrides',
        entityId: id,
        newValue: overrides,
        ipAddress: req.ip
      });
      return { ok: true };
    });
  });

  // Super Admin Notification Bell
  app.get('/api/v1/super/notifications', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        'SELECT * FROM super_notifications ORDER BY created_at DESC LIMIT 50'
      );
      const unread = res.rows.filter((r) => !r.is_read).length;
      return { items: res.rows, unreadCount: unread };
    });
  });

  app.post('/api/v1/super/notifications/mark-read', { preHandler }, async (req) => {
    const { id } = (req.body ?? {}) as { id?: string };
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      if (id) {
        await client.query('UPDATE super_notifications SET is_read = TRUE, read_at = now() WHERE id = $1', [id]);
      } else {
        await client.query('UPDATE super_notifications SET is_read = TRUE, read_at = now() WHERE is_read = FALSE');
      }
      return { ok: true };
    });
  });

  // Enquiries & Demo Requests Inbox
  app.get('/api/v1/super/enquiries', { preHandler }, async (req) => {
    const { status, search } = req.query as { status?: string; search?: string };
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const conds: string[] = [];
      const params: unknown[] = [];
      if (status && status !== 'ALL') {
        params.push(status);
        conds.push(`status = $${params.length}`);
      }
      if (search && search.trim()) {
        params.push(`%${search.trim().toLowerCase()}%`);
        const idx = params.length;
        conds.push(`(lower(name) LIKE $${idx} OR lower(email) LIKE $${idx} OR lower(organization_name) LIKE $${idx} OR lower(phone) LIKE $${idx})`);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const res = await client.query(`SELECT * FROM enquiries ${where} ORDER BY created_at DESC LIMIT 200`, params);
      return { items: res.rows };
    });
  });

  app.patch('/api/v1/super/enquiries/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        status: z.enum(['NEW', 'CONTACTED', 'ONBOARD', 'NOT_INTERESTED']),
        internal_notes: z.string().max(1000).optional()
      })
      .parse(req.body);
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        'UPDATE enquiries SET status=$1, internal_notes=COALESCE($2, internal_notes), updated_at=now() WHERE id=$3 RETURNING *',
        [body.status, body.internal_notes ?? null, id]
      );
      return res.rows[0] ?? null;
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Enquiry not found' });
    return reply.send(out);
  });

  app.get('/api/v1/super/demos', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM demo_requests ORDER BY created_at DESC LIMIT 200');
      return { items: res.rows };
    });
  });

  app.patch('/api/v1/super/demos/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { status } = z
      .object({
        status: z.enum(['NEW', 'SCHEDULED', 'COMPLETED', 'ACCEPTED', 'DECLINED', 'ONBOARD'])
      })
      .parse(req.body);
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        'UPDATE demo_requests SET status=$1, updated_at=now() WHERE id=$2 RETURNING *',
        [status, id]
      );
      return res.rows[0] ?? null;
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Demo request not found' });
    return reply.send(out);
  });

  // Enquiry Form Fields Builder (unique key check + auto-append sort_order + SELECT options)
  app.get('/api/v1/super/enquiry-fields', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM enquiry_form_fields ORDER BY sort_order ASC, id ASC');
      return { items: res.rows };
    });
  });

  app.post('/api/v1/super/enquiry-fields', { preHandler }, async (req, reply) => {
    const body = z
      .object({
        field_key: z.string().trim().min(2).max(60).regex(/^[a-z][a-z0-9_]*$/, 'Key must be snake_case (lowercase letters, numbers, underscores)'),
        label: z.string().trim().min(1).max(120),
        field_type: z.enum(['TEXT', 'EMAIL', 'PHONE', 'TEXTAREA', 'SELECT', 'NUMBER', 'DATE']).default('TEXT'),
        placeholder: z.string().max(150).default(''),
        options: z.array(z.string().trim().min(1).max(100)).optional().default([]),
        sort_order: z.number().int().min(0).optional(),
        is_required: z.boolean().default(false),
        is_active: z.boolean().default(true)
      })
      .parse(req.body);
    try {
      const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const dup = await client.query('SELECT 1 FROM enquiry_form_fields WHERE lower(field_key) = lower($1) LIMIT 1', [body.field_key]);
        if (dup.rowCount) {
          throw Object.assign(new Error(`Field key "${body.field_key}" already exists. Choose a unique key.`), { statusCode: 409 });
        }
        let sortOrder = body.sort_order;
        if (sortOrder === undefined || sortOrder <= 0) {
          const mx = await client.query<{ next_order: number }>('SELECT COALESCE(MAX(sort_order), 0)::int + 1 AS next_order FROM enquiry_form_fields');
          sortOrder = mx.rows[0].next_order;
        }
        const res = await client.query(
          `INSERT INTO enquiry_form_fields (field_key, label, field_type, placeholder, options, sort_order, is_required, is_active)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING *`,
          [body.field_key, body.label, body.field_type, body.placeholder, JSON.stringify(body.options ?? []), sortOrder, body.is_required, body.is_active]
        );
        return res.rows[0];
      });
      return reply.code(201).send(row);
    } catch (e: any) {
      if (e?.code === '23505') {
        return reply.code(409).send({ error: 'DUPLICATE_KEY', message: `Field key "${body.field_key}" already exists.` });
      }
      throw e;
    }
  });

  app.patch('/api/v1/super/enquiry-fields/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = z
      .object({
        label: z.string().trim().min(1).max(120).optional(),
        field_type: z.enum(['TEXT', 'EMAIL', 'PHONE', 'TEXTAREA', 'SELECT', 'NUMBER', 'DATE']).optional(),
        placeholder: z.string().max(150).optional(),
        options: z.array(z.string().trim().min(1).max(100)).optional(),
        sort_order: z.number().int().min(0).optional(),
        is_required: z.boolean().optional(),
        is_active: z.boolean().optional()
      })
      .parse(req.body);
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const oldRes = await client.query('SELECT * FROM enquiry_form_fields WHERE id = $1', [id]);
      if (!oldRes.rowCount) return null;
      const m = { ...oldRes.rows[0], ...patch };
      const res = await client.query(
        `UPDATE enquiry_form_fields SET label=$1, field_type=$2, placeholder=$3, options=$4::jsonb, sort_order=$5, is_required=$6, is_active=$7, updated_at=now()
         WHERE id=$8 RETURNING *`,
        [m.label, m.field_type, m.placeholder, JSON.stringify(m.options ?? []), m.sort_order, m.is_required, m.is_active, id]
      );
      return res.rows[0];
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field not found' });
    return reply.send(row);
  });

  app.delete('/api/v1/super/enquiry-fields/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const r = await client.query('DELETE FROM enquiry_form_fields WHERE id = $1', [id]);
      return (r.rowCount ?? 0) > 0;
    });
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field not found' });
    return reply.send({ ok: true });
  });

  // Public site contact settings (with custom_fields JSONB array)
  const BUILTIN_SITE_KEYS = new Set([
    'brand_name', 'tagline', 'contact_email', 'contact_phone', 'contact_address', 'address', 'support_hours', 'hero_cta_label'
  ]);
  const sanitizeSiteVal = (v: string): string => {
    const trimmed = v.trim();
    if (/^\s*javascript:/i.test(trimmed) || /^\s*data:/i.test(trimmed)) {
      return '';
    }
    return trimmed;
  };

  app.get('/api/v1/super/site-settings', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM site_settings WHERE id = 1');
      const row = res.rows[0] ?? null;
      if (!row) return null;
      return {
        ...row,
        custom_fields: Array.isArray(row.custom_fields)
          ? [...row.custom_fields].sort((a: any, b: any) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
          : []
      };
    });
  });

  app.put('/api/v1/super/site-settings', { preHandler }, async (req, reply) => {
    const body = z
      .object({
        brand_name: z.string().trim().min(2).max(120),
        tagline: z.string().trim().max(300),
        contact_email: z.string().trim().email(),
        contact_phone: z.string().trim().min(4).max(30),
        contact_address: z.string().trim().max(300),
        support_hours: z.string().trim().max(120),
        hero_cta_label: z.string().trim().min(2).max(60),
        custom_fields: z
          .array(
            z.object({
              key: z.string().trim().min(2).max(60).regex(/^[a-z][a-z0-9_]*$/, 'Custom field key must be snake_case'),
              label: z.string().trim().min(1).max(120),
              value: z.string().max(400),
              placement: z.enum(['HEADER', 'HERO', 'FOOTER', 'CONTACT']).default('CONTACT'),
              sort_order: z.number().int().min(0).default(1),
              is_active: z.boolean().default(true)
            })
          )
          .max(40)
          .optional()
      })
      .parse(req.body);

    const seenKeys = new Set<string>();
    const cleanedCustom = (body.custom_fields ?? []).map((cf, idx) => {
      const k = cf.key.toLowerCase();
      if (BUILTIN_SITE_KEYS.has(k)) {
        throw Object.assign(new Error(`Custom key "${k}" conflicts with a built-in site setting key.`), { statusCode: 400 });
      }
      if (seenKeys.has(k)) {
        throw Object.assign(new Error(`Duplicate custom field key "${k}". Keys must be unique.`), { statusCode: 400 });
      }
      seenKeys.add(k);
      return {
        key: k,
        label: cf.label.trim(),
        value: sanitizeSiteVal(cf.value),
        placement: cf.placement,
        sort_order: cf.sort_order > 0 ? cf.sort_order : idx + 1,
        is_active: cf.is_active
      };
    });

    const u = req.authUser!;
    return withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE site_settings
         SET brand_name=$1, tagline=$2, contact_email=$3, contact_phone=$4, contact_address=$5,
             support_hours=$6, hero_cta_label=$7, custom_fields=$8::jsonb, updated_by=$9, updated_at=now()
         WHERE id=1 RETURNING *`,
        [
          body.brand_name,
          body.tagline,
          body.contact_email,
          body.contact_phone,
          body.contact_address,
          body.support_hours,
          body.hero_cta_label,
          JSON.stringify(cleanedCustom),
          u.id
        ]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SITE_SETTINGS_UPDATED',
        entityType: 'site_settings',
        entityId: '1',
        newValue: { custom_fields_count: cleanedCustom.length },
        ipAddress: req.ip
      });
      return reply.send(res.rows[0]);
    });
  });

  // ===== SUPER ADMIN NOTIFICATION CHANNELS (SMTP PRIMARY + OPTIONAL WHATSAPP / SMS) =====
  app.get('/api/v1/super/notification-channels', { preHandler }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT channel, enabled, config_json, (secret_encrypted IS NOT NULL) AS has_secret,
                last_tested_at, last_test_status, last_test_error, updated_at
         FROM platform_notification_channels
         ORDER BY CASE channel WHEN 'SMTP' THEN 1 WHEN 'WHATSAPP' THEN 2 ELSE 3 END`
      );
      return { items: res.rows };
    });
  });

  app.put('/api/v1/super/notification-channels/:channel', { preHandler }, async (req, reply) => {
    const channel = String((req.params as { channel: string }).channel || '').toUpperCase();
    if (!['SMTP', 'WHATSAPP', 'SMS'].includes(channel)) {
      return reply.code(400).send({ error: 'INVALID_CHANNEL', message: 'Channel must be SMTP, WHATSAPP, or SMS.' });
    }
    const body = z
      .object({
        enabled: z.boolean(),
        config_json: z.record(z.any()),
        secret: z.string().optional() // blank keeps existing encrypted secret
      })
      .parse(req.body);
    const u = req.authUser!;

    const cfg = body.config_json ?? {};
    const rawSecret = body.secret ? body.secret.trim() : '';
    const hostStr = String(cfg.host ?? '').trim();
    const cleanSecret = channel === 'SMTP' && /gmail/i.test(hostStr) && rawSecret ? rawSecret.replace(/\s+/g, '') : rawSecret;

    if (body.enabled) {
      if (channel === 'SMTP') {
        if (!hostStr) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter SMTP Host (e.g. smtp.gmail.com).' });
        if (!String(cfg.username ?? '').trim()) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter SMTP Username / Email.' });
        const fromEmail = String(cfg.from_email ?? '').trim();
        if (!fromEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) {
          return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter a valid From Email address.' });
        }
        const replyTo = String(cfg.reply_to ?? '').trim();
        if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) {
          return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Reply-To must be a valid email address.' });
        }
        if (/gmail/i.test(hostStr) && cleanSecret && cleanSecret.length !== 16) {
          return reply.code(400).send({
            error: 'VALIDATION_ERROR',
            message: 'Gmail SMTP requires a 16-character Google App Password (without spaces).'
          });
        }
      } else if (channel === 'WHATSAPP') {
        if (!String(cfg.provider ?? '').trim()) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter WhatsApp Provider.' });
        if (!String(cfg.phone_number_id ?? '').trim()) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter Phone Number ID.' });
      } else if (channel === 'SMS') {
        if (!String(cfg.gateway ?? '').trim()) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter SMS Gateway.' });
        if (!String(cfg.sender_id ?? '').trim()) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter DLT Sender ID.' });
      }
    }

    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM platform_notification_channels WHERE channel = $1', [channel]);
      const oldRow = oldRes.rows[0];
      if (body.enabled && !cleanSecret && !oldRow?.secret_encrypted) {
        throw Object.assign(
          new Error(
            channel === 'SMTP'
              ? 'Required (*): Enter your 16-character App Password / SMTP Key.'
              : `Required (*): Enter your ${channel} API Token / Key.`
          ),
          { statusCode: 400 }
        );
      }
      const nextSecret = cleanSecret.length > 0 ? encryptTempQrPayload(cleanSecret) : oldRow?.secret_encrypted ?? null;
      const configChanged = JSON.stringify(oldRow?.config_json ?? {}) !== JSON.stringify(cfg) || Boolean(cleanSecret);

      const res = await client.query(
        `UPDATE platform_notification_channels
         SET enabled = $1,
             config_json = $2::jsonb,
             secret_encrypted = $3,
             last_test_status = CASE WHEN $4 THEN NULL ELSE last_test_status END,
             last_test_error = CASE WHEN $4 THEN NULL ELSE last_test_error END,
             updated_by = $5,
             updated_at = now()
         WHERE channel = $6
         RETURNING channel, enabled, config_json, (secret_encrypted IS NOT NULL) AS has_secret,
                   last_tested_at, last_test_status, last_test_error, updated_at`,
        [body.enabled, JSON.stringify(body.config_json ?? {}), nextSecret, configChanged, u.id, channel]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: `NOTIFICATION_CHANNEL_UPDATED_${channel}`,
        entityType: 'platform_notification_channels',
        newValue: { channel, enabled: body.enabled, secret_updated: Boolean(body.secret?.trim()), reset_test: configChanged },
        ipAddress: req.ip
      });
      return res.rows[0];
    });

    return reply.send(updated);
  });

  app.post('/api/v1/super/notification-channels/:channel/test', { preHandler }, async (req, reply) => {
    const channel = String((req.params as { channel: string }).channel || '').toUpperCase();
    if (!['SMTP', 'WHATSAPP', 'SMS'].includes(channel)) {
      return reply.code(400).send({ error: 'INVALID_CHANNEL', message: 'Channel must be SMTP, WHATSAPP, or SMS.' });
    }
    const body = z
      .object({
        test_recipient: z.string().trim().min(3, 'Enter a test recipient email or phone number')
      })
      .parse(req.body ?? {});
    const u = req.authUser!;

    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const r = await client.query('SELECT * FROM platform_notification_channels WHERE channel = $1', [channel]);
      return r.rows[0] ?? null;
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Channel not found' });

    const cfg = (row.config_json ?? {}) as Record<string, any>;
    const secret = decryptTempQrPayload(row.secret_encrypted) ?? '';

    let passed = false;
    let errorMsg: string | null = null;

    if (channel === 'SMTP') {
      if (!cfg.host || !cfg.username || !secret) {
        errorMsg = 'SMTP host, username, and password/API key are required before testing.';
      } else {
        const res = await sendViaPlatformSmtp(
          body.test_recipient,
          'Smart QR Attendance — SMTP Test Email',
          `This is a test email from Smart QR Attendance confirming your SMTP channel is working.\nSent at: ${new Date().toISOString()}`,
          `<div style="font-family:Arial,sans-serif;padding:20px;border:1px solid #CBD5E1;border-radius:10px;">
            <h2 style="color:#0F2747;margin-top:0;">SMTP Connection Test Passed ✓</h2>
            <p>Your Smart QR Attendance platform email channel is verified and ready for OTP &amp; onboarding delivery.</p>
          </div>`,
          { overrideConfig: cfg, overrideSecret: secret }
        );
        passed = res.delivered;
        errorMsg = res.delivered ? null : res.error ?? 'SMTP send failed';
      }
    } else if (channel === 'WHATSAPP') {
      if (!cfg.phone_number_id || !cfg.template_name || !secret) {
        errorMsg = 'WhatsApp Phone Number ID, Template Name, and API Token are required before testing.';
      } else {
        // Explicit verification fails honestly until live gateway API endpoint is configured
        errorMsg = 'WhatsApp gateway credentials saved, but live external WhatsApp API webhook is not connected in this environment.';
      }
    } else if (channel === 'SMS') {
      if (!cfg.sender_id || !cfg.dlt_template_id || !secret) {
        errorMsg = 'SMS Sender ID, DLT Template ID, and API Key are required before testing.';
      } else {
        errorMsg = 'SMS gateway credentials saved, but live external SMS API webhook is not connected in this environment.';
      }
    }

    const saved = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const r = await client.query(
        `UPDATE platform_notification_channels
         SET last_tested_at = now(), last_test_status = $1, last_test_error = $2, updated_at = now()
         WHERE channel = $3
         RETURNING channel, enabled, config_json, (secret_encrypted IS NOT NULL) AS has_secret,
                   last_tested_at, last_test_status, last_test_error, updated_at`,
        [passed ? 'PASSED' : 'FAILED', errorMsg, channel]
      );
      await writeAuditLog(client, {
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: `NOTIFICATION_CHANNEL_TESTED_${channel}`,
        entityType: 'platform_notification_channels',
        newValue: { channel, status: passed ? 'PASSED' : 'FAILED', recipient: body.test_recipient, error: errorMsg },
        ipAddress: req.ip
      });
      return r.rows[0];
    });

    if (!passed) {
      return reply.code(400).send({ error: 'TEST_FAILED', message: errorMsg, channel: saved });
    }
    return reply.send({ ok: true, message: `${channel} test passed and sent to ${body.test_recipient}!`, channel: saved });
  });

  // ==========================================
  // SUPER ADMIN BRANDING & LIVE PREVIEW (CONFIGURE ANY ORG ON THEIR BEHALF)
  // ==========================================
  app.get('/api/v1/super/organizations/:id/branding', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const tRes = await client.query(
        'SELECT id, slug, display_name, short_name, tagline FROM tenants WHERE id = $1',
        [id]
      );
      if (!tRes.rowCount) return null;
      const bRes = await client.query(
        `SELECT * FROM branding_configs WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [id]
      );
      const instRes = await client.query(
        'SELECT id, name, code, unit_type FROM institutions WHERE tenant_id = $1 ORDER BY created_at ASC',
        [id]
      );
      return {
        organization: tRes.rows[0],
        branding: bRes.rows[0] ?? null,
        institutions: instRes.rows
      };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  app.put('/api/v1/super/organizations/:id/branding', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        primary_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        surface_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        text_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
        layout_mode: z.enum(['CARD', 'COMPACT']).default('CARD'),
        show_logo_in_header: z.boolean().default(true),
        show_name_in_header: z.boolean().default(true),
        background_opacity: z.number().min(0.05).max(1).optional(),
        card_header_style: z.record(z.any()).optional()
      })
      .parse(req.body);
    const u = req.authUser!;

    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE branding_configs
         SET primary_color=$1, accent_color=$2, surface_color=$3, text_color=$4,
             layout_mode=$5, show_logo_in_header=$6, show_name_in_header=$7,
             background_opacity=COALESCE($8, background_opacity),
             card_header_style=$9::jsonb, updated_at=now()
         WHERE tenant_id=$10
         RETURNING *`,
        [
          body.primary_color,
          body.accent_color,
          body.surface_color,
          body.text_color,
          body.layout_mode,
          body.show_logo_in_header,
          body.show_name_in_header,
          body.background_opacity ?? null,
          JSON.stringify(body.card_header_style ?? {}),
          id
        ]
      );
      if (!res.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SUPER_ADMIN_BRANDING_UPDATED',
        entityType: 'branding_configs',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Branding config not found' });
    return reply.send(updated);
  });

  app.post('/api/v1/super/organizations/:id/branding/logo', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Logo file is required' });
    const rawBuffer = await file.toBuffer();
    const validated = validateUploadByMagicBytes('logo', rawBuffer);
    const saved = await storageProvider.saveObject(`logos/${id}/org`, `logo${validated.extension}`, validated.buffer, validated.mimeType);
    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE branding_configs SET logo_object_key=$1, updated_at=now() WHERE tenant_id=$2 RETURNING *`,
        [saved.objectKey, id]
      );
      if (!res.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SUPER_ADMIN_LOGO_UPLOADED',
        entityType: 'branding_configs',
        entityId: id,
        newValue: { logo_object_key: saved.objectKey },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(updated);
  });

  app.post('/api/v1/super/organizations/:id/branding/favicon', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Favicon file is required' });
    const rawBuffer = await file.toBuffer();
    const validated = validateUploadByMagicBytes('favicon', rawBuffer);
    const saved = await storageProvider.saveObject(`favicons/${id}/org`, `favicon${validated.extension}`, validated.buffer, validated.mimeType);
    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE branding_configs SET favicon_object_key=$1, updated_at=now() WHERE tenant_id=$2 RETURNING *`,
        [saved.objectKey, id]
      );
      return res.rows[0] ?? null;
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(updated);
  });

  // PDF-only document upload by Super Admin for any organization (agreements, invoices)
  app.post('/api/v1/super/organizations/:id/documents', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'PDF file is required' });
    const rawBuffer = await file.toBuffer();
    const validated = validateUploadByMagicBytes('document', rawBuffer);
    const saved = await storageProvider.saveObject(
      `documents/${id}`,
      `doc${validated.extension}`,
      validated.buffer,
      validated.mimeType
    );
    const doc = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `INSERT INTO org_documents (tenant_id, doc_type, title, object_key, mime_type, size_bytes, uploaded_by)
         VALUES ($1,'OTHER',$2,$3,$4,$5,$6) RETURNING *`,
        [id, file.filename || 'document.pdf', saved.objectKey, validated.mimeType, validated.buffer.length, u.id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SUPER_ADMIN_DOCUMENT_UPLOADED',
        entityType: 'org_documents',
        entityId: res.rows[0].id,
        newValue: { title: res.rows[0].title, sizeBytes: validated.buffer.length },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    return reply.code(201).send(doc);
  });
}
