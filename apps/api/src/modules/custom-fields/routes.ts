import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { customFieldSchema } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { requirePermission } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';

export function registerCustomFieldAndAuditRoutes(app: FastifyInstance): void {
  // Configurable student/staff/guardian personal-detail fields
  app.get(
    '/api/v1/custom-fields',
    { preHandler: [requirePermission('custom_fields', 'read')] },
    async (req) => {
      const { targetEntity } = req.query as { targetEntity?: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const params: unknown[] = [u.tenantId];
        let where = 'WHERE tenant_id = $1';
        if (targetEntity) {
          params.push(targetEntity);
          where += ' AND target_entity = $2';
        }
        const res = await client.query(
          `SELECT * FROM custom_field_definitions ${where} ORDER BY target_entity, sort_order ASC`,
          params
        );
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/custom-fields',
    { preHandler: [requirePermission('custom_fields', 'manage')] },
    async (req, reply) => {
      const body = customFieldSchema.parse(req.body);
      const u = req.authUser!;
      const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const defaultAppearsIn =
          body.appears_in && body.appears_in.length > 0
            ? body.appears_in
            : body.target_entity === 'STAFF'
              ? ['STAFF_FORM', 'ID_CARD', 'EXCEL']
              : body.target_entity === 'GUARDIAN'
                ? ['PARENT_PORTAL', 'EXCEL']
                : ['ADD_STUDENT', 'ADMISSION_FORM', 'ID_CARD', 'EXCEL'];
        const res = await client.query(
          `INSERT INTO custom_field_definitions (tenant_id, institution_id, target_entity, field_key, label, data_type, options, is_required, is_sensitive_pii, include_in_export, is_visible, appears_in, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12::jsonb,$13) RETURNING *`,
          [
            u.tenantId,
            body.institution_id ?? null,
            body.target_entity,
            body.field_key,
            body.label,
            body.data_type,
            body.options ? JSON.stringify(body.options) : null,
            body.is_required,
            body.is_sensitive_pii,
            body.include_in_export,
            body.is_visible ?? true,
            JSON.stringify(defaultAppearsIn),
            body.sort_order
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'CUSTOM_FIELD_CREATED',
          entityType: 'custom_field_definitions',
          entityId: res.rows[0].id,
          newValue: res.rows[0],
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      return reply.code(201).send(row);
    }
  );

  app.patch(
    '/api/v1/custom-fields/:id',
    { preHandler: [requirePermission('custom_fields', 'manage')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const patch = z
        .object({
          label: z.string().min(1).max(120).optional(),
          is_required: z.boolean().optional(),
          is_sensitive_pii: z.boolean().optional(),
          include_in_export: z.boolean().optional(),
          is_visible: z.boolean().optional(),
          appears_in: z.array(z.string()).optional()
        })
        .parse(req.body);
      const u = req.authUser!;
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const oldRes = await client.query('SELECT * FROM custom_field_definitions WHERE id=$1 AND tenant_id=$2', [
          id,
          u.tenantId
        ]);
        if (!oldRes.rowCount) return null;
        const old = oldRes.rows[0];
        const merged = { ...old, ...patch };
        const res = await client.query(
          `UPDATE custom_field_definitions
           SET label=$1, is_required=$2, is_sensitive_pii=$3, include_in_export=$4, is_visible=$5, appears_in=$6::jsonb
           WHERE id=$7 AND tenant_id=$8 RETURNING *`,
          [
            merged.label,
            merged.is_required,
            merged.is_sensitive_pii,
            merged.include_in_export,
            merged.is_visible !== false,
            JSON.stringify(Array.isArray(merged.appears_in) ? merged.appears_in : []),
            id,
            u.tenantId
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'CUSTOM_FIELD_UPDATED',
          entityType: 'custom_field_definitions',
          entityId: id,
          oldValue: old,
          newValue: res.rows[0],
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field not found' });
      return reply.send(updated);
    }
  );

  app.delete(
    '/api/v1/custom-fields/:id',
    { preHandler: [requirePermission('custom_fields', 'manage')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const r = await client.query('DELETE FROM custom_field_definitions WHERE id=$1 AND tenant_id=$2', [
          id,
          u.tenantId
        ]);
        return (r.rowCount ?? 0) > 0;
      });
      if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Field not found' });
      return reply.send({ ok: true });
    }
  );

  // DPDP Act consent ledger
  app.get('/api/v1/consents', { preHandler: [requirePermission('consents', 'read')] }, async (req) => {
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        'SELECT * FROM user_consents WHERE tenant_id = $1 ORDER BY granted_at DESC LIMIT 200',
        [u.tenantId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/consents', { preHandler: [requirePermission('consents', 'manage')] }, async (req, reply) => {
    const body = z
      .object({
        subject_user_id: z.string().uuid(),
        guardian_name: z.string().optional().nullable(),
        guardian_relation: z.string().optional().nullable(),
        consent_type: z.string().min(2).max(100),
        policy_version: z.string().min(1).max(30)
      })
      .parse(req.body);
    const u = req.authUser!;
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `INSERT INTO user_consents (tenant_id, subject_user_id, guardian_name, guardian_relation, consent_type, policy_version)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [
          u.tenantId,
          body.subject_user_id,
          body.guardian_name ?? null,
          body.guardian_relation ?? null,
          body.consent_type,
          body.policy_version
        ]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
  });

  // Read-only append-only audit log viewer (tenant scoped by RLS, with search & date/action/entity filters)
  app.get('/api/v1/audit-logs', { preHandler: [requirePermission('audit', 'read')] }, async (req) => {
    const { limit = '150', entityType, action, search, from, to } = req.query as {
      limit?: string;
      entityType?: string;
      action?: string;
      search?: string;
      from?: string;
      to?: string;
    };
    const maxRows = Math.min(Math.max(Number(limit) || 150, 1), 1000);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId];
      const conds = ['tenant_id = $1'];
      if (entityType && entityType !== 'ALL') {
        params.push(entityType);
        conds.push(`entity_type = $${params.length}`);
      }
      if (action && action !== 'ALL') {
        params.push(`%${action}%`);
        conds.push(`action ILIKE $${params.length}`);
      }
      if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
        params.push(from);
        conds.push(`created_at::date >= $${params.length}::date`);
      }
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        params.push(to);
        conds.push(`created_at::date <= $${params.length}::date`);
      }
      if (search?.trim()) {
        params.push(`%${search.trim()}%`);
        const idx = params.length;
        conds.push(
          `(action ILIKE $${idx} OR COALESCE(actor_label,'') ILIKE $${idx} OR COALESCE(entity_type,'') ILIKE $${idx} OR COALESCE(entity_id::text,'') ILIKE $${idx} OR COALESCE(new_value::text,'') ILIKE $${idx})`
        );
      }
      params.push(maxRows);
      const res = await client.query(
        `SELECT * FROM audit_logs WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
        params
      );
      return { items: res.rows };
    });
  });

  // Filtered CSV Export for Tenant Audit Logs (actor, action, target ID, reason, timestamp)
  app.get('/api/v1/audit-logs/export', { preHandler: [requirePermission('audit', 'read')] }, async (req, reply) => {
    const { entityType, action, search, from, to } = req.query as {
      entityType?: string;
      action?: string;
      search?: string;
      from?: string;
      to?: string;
    };
    const u = req.authUser!;
    const csv = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId];
      const conds = ['tenant_id = $1'];
      if (entityType && entityType !== 'ALL') {
        params.push(entityType);
        conds.push(`entity_type = $${params.length}`);
      }
      if (action && action !== 'ALL') {
        params.push(`%${action}%`);
        conds.push(`action ILIKE $${params.length}`);
      }
      if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
        params.push(from);
        conds.push(`created_at::date >= $${params.length}::date`);
      }
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        params.push(to);
        conds.push(`created_at::date <= $${params.length}::date`);
      }
      if (search?.trim()) {
        params.push(`%${search.trim()}%`);
        const idx = params.length;
        conds.push(
          `(action ILIKE $${idx} OR COALESCE(actor_label,'') ILIKE $${idx} OR COALESCE(entity_type,'') ILIKE $${idx} OR COALESCE(entity_id::text,'') ILIKE $${idx} OR COALESCE(new_value::text,'') ILIKE $${idx})`
        );
      }
      const res = await client.query(
        `SELECT * FROM audit_logs WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 5000`,
        params
      );
      const csvCell = (val: unknown): string => {
        let s = String(val ?? '');
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return `"${s.replace(/"/g, '""')}"`;
      };
      const header = ['TIMESTAMP', 'ACTOR', 'ACTOR_TYPE', 'ACTION', 'ENTITY_TYPE', 'TARGET_ID', 'REASON', 'DEVICE', 'IP_ADDRESS', 'DETAILS'];
      const lines = res.rows.map((l: any) => {
        const nv = l.new_value && typeof l.new_value === 'object' ? l.new_value : {};
        const reason = nv.reason || nv.deactivation_reason || nv.notes || '';
        const details = l.new_value ? JSON.stringify(l.new_value) : '';
        return [
          l.created_at instanceof Date ? l.created_at.toISOString() : String(l.created_at ?? ''),
          l.actor_label ?? l.actor_type ?? '',
          l.actor_type ?? '',
          l.action ?? '',
          l.entity_type ?? '',
          l.entity_id ?? '',
          reason,
          l.device_summary ?? '',
          l.ip_address ?? '',
          details
        ]
          .map(csvCell)
          .join(',');
      });
      return [header.join(','), ...lines].join('\n');
    });

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="audit-logs-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send(csv);
  });

  // Registered devices (for settings age visibility & future kiosk remote unlock)
  app.get('/api/v1/devices', { preHandler: [requirePermission('devices', 'read')] }, async (req) => {
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        'SELECT id, institution_id, device_name, platform, kiosk_locked, last_settings_version, last_settings_synced_at, last_seen_at, is_active FROM devices WHERE tenant_id = $1 ORDER BY created_at DESC',
        [u.tenantId]
      );
      return { items: res.rows };
    });
  });
}
