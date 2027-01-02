import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  brandingUpdateSchema,
  createInstitutionSchema,
  DEFAULT_INSTITUTION_SETTINGS,
  FIXED_SCAN_COLORS
} from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requirePermission } from '../../plugins/auth.js';
import { storageProvider } from '../../providers/storage.js';
import { writeAuditLog } from '../../utils/audit.js';
import { validateUploadByMagicBytes } from '../../utils/uploads.js';

export function registerInstitutionRoutes(app: FastifyInstance): void {
  app.get(
    '/api/v1/institutions',
    { preHandler: [authenticate] },
    async (req, reply) => {
      const u = req.authUser!;
      if (!u.tenantId) {
        return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant workspace required' });
      }
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const params: unknown[] = [u.tenantId];
        let unitFilter = '';
        if (u.allowedInstitutionIds !== null) {
          params.push(u.allowedInstitutionIds);
          unitFilter = 'AND i.id = ANY($2::uuid[])';
        }
        const res = await client.query(
          `SELECT i.*,
            (SELECT json_build_object(
              'primary_color', b.primary_color,
              'accent_color', b.accent_color,
              'surface_color', b.surface_color,
              'text_color', b.text_color,
              'logo_object_key', b.logo_object_key,
              'favicon_object_key', b.favicon_object_key
            ) FROM branding_configs b WHERE b.institution_id = i.id LIMIT 1) AS branding
           FROM institutions i
           WHERE i.tenant_id = $1 ${unitFilter}
           ORDER BY i.created_at ASC`,
          params
        );
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/institutions',
    { preHandler: [requirePermission('institutions', 'create')] },
    async (req, reply) => {
      const body = createInstitutionSchema.parse(req.body);
      const u = req.authUser!;
      const created = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        // Check plan limit (do not crash if no subscription row exists)
        const subRes = await client.query<{ limits_snapshot: { max_institutions?: number } }>(
          `SELECT limits_snapshot FROM subscriptions WHERE tenant_id = $1 AND status IN ('ACTIVE','GRACE') ORDER BY created_at DESC LIMIT 1`,
          [u.tenantId]
        );
        const maxInst = subRes.rows[0]?.limits_snapshot?.max_institutions;
        if (maxInst) {
          const cntRes = await client.query<{ cnt: number }>(
            'SELECT count(*)::int AS cnt FROM institutions WHERE tenant_id = $1 AND is_active = TRUE',
            [u.tenantId]
          );
          if (cntRes.rows[0].cnt >= maxInst) {
            throw Object.assign(
              new Error(`Plan limit reached: maximum ${maxInst} institution(s) allowed. Upgrade plan to add more.`),
              { statusCode: 409 }
            );
          }
        }

        const customUnitType = body.unit_type === 'OTHER' ? (body.custom_unit_type?.trim() || null) : null;
        const iRes = await client.query(
          `INSERT INTO institutions (tenant_id, code, name, unit_type, custom_unit_type, address, geo_lat, geo_lng, geo_radius_m, campus_ip_cidrs)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::text[])
           RETURNING *`,
          [
            u.tenantId,
            body.code,
            body.name,
            body.unit_type,
            customUnitType,
            JSON.stringify(body.address ?? {}),
            body.geo_lat ?? null,
            body.geo_lng ?? null,
            body.geo_radius_m ?? null,
            body.campus_ip_cidrs ?? []
          ]
        );
        const inst = iRes.rows[0];

        await client.query(
          `INSERT INTO branding_configs (tenant_id, institution_id, updated_by) VALUES ($1,$2,$3)`,
          [u.tenantId, inst.id, u.id]
        );
        await client.query(
          `INSERT INTO institution_settings (
            tenant_id, institution_id, version, school_timings, gate_pass_rules,
            faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules,
            security_rules, change_summary, updated_by, updated_by_name
          ) VALUES ($1,$2,1,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,'Initial defaults',$10,$11)`,
          [
            u.tenantId,
            inst.id,
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.school_timings),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.gate_pass_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.faculty_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.attendance_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.mwallet_mess_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.transport_rules),
            JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.security_rules),
            u.id,
            u.name
          ]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: inst.id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'INSTITUTION_CREATED',
          entityType: 'institutions',
          entityId: inst.id,
          newValue: inst,
          ipAddress: req.ip
        });

        return inst;
      });
      return reply.code(201).send(created);
    }
  );

  app.delete(
    '/api/v1/institutions/:id',
    { preHandler: [authenticate] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { force } = z.object({ force: z.enum(['true', 'false']).optional() }).parse(req.query ?? {});
      const allowForce = force === 'true';
      const u = req.authUser!;
      if (!u.isSuperAdmin && !u.isTenantAdmin && !u.permissions.has('institutions.delete') && !u.permissions.has('institutions.create')) {
        return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to delete campus unit.' });
      }
      if (!u.tenantId && !u.isSuperAdmin) {
        return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant workspace required.' });
      }

      const out = await withDbContext(u.isSuperAdmin ? { isSuperAdmin: true } : { tenantId: u.tenantId, userId: u.id }, async (client) => {
        const instRes = await client.query<{ id: string; tenant_id: string; name: string; code: string }>(
          'SELECT id, tenant_id, name, code FROM institutions WHERE id = $1 LIMIT 1',
          [id]
        );
        if (!instRes.rowCount) return { code: 404 as const, message: 'Unit not found.' };
        const inst = instRes.rows[0];
        if (!u.isSuperAdmin && inst.tenant_id !== u.tenantId) {
          return { code: 403 as const, message: 'You cannot delete a unit from another organization.' };
        }

        const totalRes = await client.query<{ cnt: number }>(
          'SELECT count(*)::int AS cnt FROM institutions WHERE tenant_id = $1',
          [inst.tenant_id]
        );
        if (totalRes.rows[0].cnt <= 1) {
          return { code: 409 as const, message: 'Cannot delete the last remaining unit of an organization.' };
        }

        // Prevent deleting the signed-in user's own home unit (FK ON DELETE CASCADE on users.institution_id)
        const selfRes = await client.query<{ cnt: number }>(
          'SELECT count(*)::int AS cnt FROM users WHERE institution_id = $1',
          [id]
        );
        const userCount = selfRes.rows[0].cnt;
        if (userCount > 0) {
          return {
            code: 409 as const,
            message: `This unit has ${userCount} login account(s) assigned to it. Reassign or remove those logins before deleting this unit.`
          };
        }

        const peopleRes = await client.query<{ cnt: number }>(
          'SELECT count(*)::int AS cnt FROM people WHERE institution_id = $1',
          [id]
        );
        const peopleCount = peopleRes.rows[0].cnt;
        if (peopleCount > 0 && !allowForce) {
          return {
            code: 409 as const,
            message: `This unit contains ${peopleCount} student/staff record(s). Confirm force delete to permanently remove this unit and its records.`,
            requiresForce: true,
            peopleCount
          };
        }

        await client.query('DELETE FROM institutions WHERE id = $1 AND tenant_id = $2', [id, inst.tenant_id]);

        // Log audit entry against another remaining unit of the tenant (or null)
        const fallbackRes = await client.query<{ id: string }>(
          'SELECT id FROM institutions WHERE tenant_id = $1 ORDER BY created_at ASC LIMIT 1',
          [inst.tenant_id]
        );
        await writeAuditLog(client, {
          tenantId: inst.tenant_id,
          institutionId: fallbackRes.rows[0]?.id ?? null,
          actorType: u.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'INSTITUTION_DELETED',
          entityType: 'institutions',
          entityId: inst.id,
          oldValue: { name: inst.name, code: inst.code, people_count: peopleCount },
          ipAddress: req.ip
        });

        return { code: 200 as const, deleted: inst };
      });

      if (out.code !== 200) {
        return reply.code(out.code).send({
          error: 'DELETE_UNIT_BLOCKED',
          message: out.message,
          ...('requiresForce' in out ? { requiresForce: out.requiresForce, peopleCount: out.peopleCount } : {})
        });
      }
      return reply.send({ ok: true, deleted: out.deleted });
    }
  );

  app.get(
    '/api/v1/institutions/:id/branding',
    { preHandler: [requirePermission('branding', 'read')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT * FROM branding_configs WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, id]
        );
        return res.rows[0] ?? null;
      });
      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Branding not found' });
      return reply.send({ ...out, fixed_scan_colors: FIXED_SCAN_COLORS });
    }
  );

  app.put(
    '/api/v1/institutions/:id/branding',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = brandingUpdateSchema.parse(req.body);
      const u = req.authUser!;
      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const oldRes = await client.query(
          `SELECT * FROM branding_configs WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, id]
        );
        if (!oldRes.rowCount) return null;
        const res = await client.query(
          `UPDATE branding_configs
           SET primary_color=$1, accent_color=$2, surface_color=$3, text_color=$4,
               layout_mode=$5, show_logo_in_header=$6, show_name_in_header=$7,
               background_opacity=COALESCE($8, background_opacity),
               card_header_style=$9::jsonb, updated_by=$10, updated_at=now()
           WHERE tenant_id=$11 AND institution_id=$12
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
            u.id,
            u.tenantId,
            id
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_UPDATED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          oldValue: oldRes.rows[0],
          newValue: res.rows[0],
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution branding not found' });
      return reply.send({ ...out, fixed_scan_colors: FIXED_SCAN_COLORS });
    }
  );

  app.post(
    '/api/v1/institutions/:id/branding/logo',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Logo file is required' });
      const rawBuffer = await file.toBuffer();
      const validated = validateUploadByMagicBytes('logo', rawBuffer);
      const saved = await storageProvider.saveObject(
        `logos/${u.tenantId}/${id}`,
        `logo${validated.extension}`,
        validated.buffer,
        validated.mimeType
      );
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET logo_object_key=$1, updated_by=$2, updated_at=now()
           WHERE tenant_id=$3 AND institution_id=$4 RETURNING *`,
          [saved.objectKey, u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_LOGO_UPLOADED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          newValue: { logo_object_key: saved.objectKey, mime: validated.mimeType, sizeBytes: validated.buffer.length },
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  // Favicon upload (PNG or ICO only, max 256 KB, magic-byte checked — PDF strictly rejected)
  app.post(
    '/api/v1/institutions/:id/branding/favicon',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Favicon file is required' });
      const rawBuffer = await file.toBuffer();
      const validated = validateUploadByMagicBytes('favicon', rawBuffer);
      const saved = await storageProvider.saveObject(
        `favicons/${u.tenantId}/${id}`,
        `favicon${validated.extension}`,
        validated.buffer,
        validated.mimeType
      );
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET favicon_object_key=$1, updated_by=$2, updated_at=now()
           WHERE tenant_id=$3 AND institution_id=$4 RETURNING *`,
          [saved.objectKey, u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  // Background image upload & remove (PNG/JPG/WebP, magic-byte checked)
  app.post(
    '/api/v1/institutions/:id/branding/background',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Background image file is required' });
      const rawBuffer = await file.toBuffer();
      const validated = validateUploadByMagicBytes('logo', rawBuffer);
      const saved = await storageProvider.saveObject(
        `backgrounds/${u.tenantId}/${id}`,
        `bg${validated.extension}`,
        validated.buffer,
        validated.mimeType
      );
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET background_image_key=$1, updated_by=$2, updated_at=now()
           WHERE tenant_id=$3 AND institution_id=$4 RETURNING *`,
          [saved.objectKey, u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_BACKGROUND_UPLOADED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          newValue: { background_image_key: saved.objectKey, mime: validated.mimeType, sizeBytes: validated.buffer.length },
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  app.delete(
    '/api/v1/institutions/:id/branding/background',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET background_image_key=NULL, updated_by=$1, updated_at=now()
           WHERE tenant_id=$2 AND institution_id=$3 RETURNING *`,
          [u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_BACKGROUND_REMOVED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  // Separate REMOVE endpoints for Logo, Favicon, and PDF Documents
  app.delete(
    '/api/v1/institutions/:id/branding/logo',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET logo_object_key=NULL, updated_by=$1, updated_at=now()
           WHERE tenant_id=$2 AND institution_id=$3 RETURNING *`,
          [u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_LOGO_REMOVED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  app.delete(
    '/api/v1/institutions/:id/branding/favicon',
    { preHandler: [requirePermission('branding', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE branding_configs SET favicon_object_key=NULL, updated_by=$1, updated_at=now()
           WHERE tenant_id=$2 AND institution_id=$3 RETURNING *`,
          [u.id, u.tenantId, id]
        );
        if (!res.rowCount) return null;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BRANDING_FAVICON_REMOVED',
          entityType: 'branding_configs',
          entityId: res.rows[0].id,
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(updated);
    }
  );

  // List & delete PDF documents
  app.get(
    '/api/v1/documents',
    { preHandler: [requirePermission('institutions', 'read')] },
    async (req) => {
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT id, title, doc_type, mime_type, size_bytes, created_at
           FROM org_documents WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50`,
          [u.tenantId]
        );
        return { items: res.rows };
      });
    }
  );

  app.delete(
    '/api/v1/documents/:docId',
    { preHandler: [requirePermission('institutions', 'update')] },
    async (req, reply) => {
      const { docId } = req.params as { docId: string };
      const u = req.authUser!;
      const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const r = await client.query(
          'DELETE FROM org_documents WHERE id=$1 AND tenant_id=$2 RETURNING id, title',
          [docId, u.tenantId]
        );
        if (!r.rowCount) return false;
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'DOCUMENT_REMOVED',
          entityType: 'org_documents',
          entityId: docId,
          oldValue: r.rows[0],
          ipAddress: req.ip
        });
        return true;
      });
      if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Document not found' });
      return reply.send({ ok: true });
    }
  );

  // PDF-only document upload (agreements, invoices, payment proofs)
  app.post(
    '/api/v1/documents',
    { preHandler: [requirePermission('institutions', 'update')] },
    async (req, reply) => {
      const u = req.authUser!;
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'PDF file is required' });
      const rawBuffer = await file.toBuffer();
      const validated = validateUploadByMagicBytes('document', rawBuffer);
      const saved = await storageProvider.saveObject(
        `documents/${u.tenantId}`,
        `doc${validated.extension}`,
        validated.buffer,
        validated.mimeType
      );
      const doc = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `INSERT INTO org_documents (tenant_id, doc_type, title, object_key, mime_type, size_bytes, uploaded_by)
           VALUES ($1,'OTHER',$2,$3,$4,$5,$6) RETURNING *`,
          [u.tenantId, file.filename || 'document.pdf', saved.objectKey, validated.mimeType, validated.buffer.length, u.id]
        );
        return res.rows[0];
      });
      return reply.code(201).send(doc);
    }
  );

  // Serve uploaded branding image assets safely (logos & favicons only; rejects traversal)
  app.get('/api/v1/branding/asset', async (req, reply) => {
    const key = String((req.query as { key?: string }).key ?? '').trim();
    if (
      !key ||
      !(
        key.startsWith('logos/') ||
        key.startsWith('favicons/') ||
        key.startsWith('cards/') ||
        key.startsWith('backgrounds/') ||
        key.startsWith('platform/background/')
      ) ||
      key.includes('..')
    ) {
      return reply.code(400).send({ error: 'INVALID_ASSET_KEY', message: 'Invalid asset key' });
    }
    const { content, exists } = await storageProvider.readObject(key);
    if (!exists) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Asset not found' });
    const mime = key.endsWith('.png')
      ? 'image/png'
      : key.endsWith('.jpg') || key.endsWith('.jpeg')
        ? 'image/jpeg'
        : key.endsWith('.webp')
          ? 'image/webp'
          : key.endsWith('.svg')
            ? 'image/svg+xml'
            : key.endsWith('.ico')
              ? 'image/x-icon'
              : 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    reply.header('Cache-Control', 'public, max-age=60, must-revalidate');
    return reply.send(content);
  });

  // Persist Principal-selected Roles / Active Views shown on the main dashboard
  app.put('/api/v1/institutions/:id/dashboard-roles', { preHandler: [requirePermission('institutions', 'update')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { role_keys } = z.object({ role_keys: z.array(z.string().trim().min(1)).max(20) }).parse(req.body);
    const u = req.authUser!;
    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const r = await client.query(
        `UPDATE institutions SET dashboard_selected_roles = $1::jsonb
         WHERE id = $2 AND tenant_id = $3
         RETURNING id, name, dashboard_selected_roles`,
        [JSON.stringify(role_keys), id, u.tenantId]
      );
      if (!r.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'DASHBOARD_SELECTED_ROLES_UPDATED',
        entityType: 'institutions',
        entityId: id,
        newValue: { role_keys },
        ipAddress: req.ip
      });
      return r.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
    return reply.send(updated);
  });

  // Update Institution / Unit details or soft-deactivate / reactivate a unit
  app.patch('/api/v1/institutions/:id', { preHandler: [requirePermission('institutions', 'update')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        code: z.string().trim().min(2).max(30).optional(),
        unit_type: z.enum(['SCHOOL', 'PU_COLLEGE', 'HOSTEL_DAY', 'HOSTEL_RESIDENTIAL', 'MESS', 'CANTEEN', 'OTHER']).optional(),
        custom_unit_type: z.string().trim().max(60).optional().nullable(),
        is_active: z.boolean().optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM institutions WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return { code: 404 as const, message: 'Unit not found' };
      const old = oldRes.rows[0];
      const nextCode = body.code ? body.code.toUpperCase() : old.code;
      const nextName = body.name ?? old.name;
      const nextType = body.unit_type ?? old.unit_type;
      const nextCustomType = nextType === 'OTHER' ? (body.custom_unit_type !== undefined ? (body.custom_unit_type?.trim() || null) : old.custom_unit_type) : null;
      const nextActive = body.is_active !== undefined ? body.is_active : old.is_active;

      const upd = await client.query(
        `UPDATE institutions
         SET code = $1, name = $2, unit_type = $3, custom_unit_type = $4, is_active = $5, updated_at = now()
         WHERE id = $6 AND tenant_id = $7
         RETURNING *`,
        [nextCode, nextName, nextType, nextCustomType, nextActive, id, u.tenantId]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'INSTITUTION_UPDATED',
        entityType: 'institutions',
        entityId: id,
        oldValue: { code: old.code, name: old.name, unit_type: old.unit_type, is_active: old.is_active },
        newValue: { code: nextCode, name: nextName, unit_type: nextType, is_active: nextActive },
        ipAddress: req.ip
      });
      return { code: 200 as const, item: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'INSTITUTION_ERROR', message: out.message });
    return reply.send({ institution: out.item });
  });
}
