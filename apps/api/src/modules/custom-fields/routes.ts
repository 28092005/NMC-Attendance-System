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

  // Read-only append-only audit log viewer (tenant scoped by RLS)
  app.get('/api/v1/audit-logs', { preHandler: [requirePermission('audit', 'read')] }, async (req) => {
    const { limit = '100', entityType } = req.query as { limit?: string; entityType?: string };
    const maxRows = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, maxRows];
      let where = 'WHERE tenant_id = $1';
      if (entityType) {
        params.push(entityType);
        where += ' AND entity_type = $3';
      }
      const res = await client.query(
        `SELECT * FROM audit_logs ${where} ORDER BY created_at DESC LIMIT $2`,
        params
      );
      return { items: res.rows };
    });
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
