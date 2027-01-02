import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ALL_SCREENS,
  PERMISSION_CATALOG,
  alertRouteItemSchema,
  approvalRouteItemSchema,
  composeFullName,
  createRoleSchema,
  createUserSchema,
  formatIndianPhone,
  splitFullNameParts,
  updateUserSchema
} from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { requirePermission } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { hashSecret } from '../../utils/crypto.js';
import { validatePasswordStrength } from '../../utils/passwordPolicy.js';

let catalogSynced = false;
async function ensurePermissionCatalog(): Promise<void> {
  if (catalogSynced) return;
  await withDbContext({ isSuperAdmin: true }, async (client) => {
    for (const p of PERMISSION_CATALOG) {
      await client.query(
        `INSERT INTO permissions (module, action, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (module, action) DO UPDATE SET description = EXCLUDED.description`,
        [p.module, p.action, p.description]
      );
    }
  });
  catalogSynced = true;
}

export function registerRbacRoutes(app: FastifyInstance): void {
  // Permission catalog + screens list for the Role Builder UI
  app.get('/api/v1/permissions', { preHandler: [requirePermission('roles', 'read')] }, async () => {
    await ensurePermissionCatalog();
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM permissions ORDER BY module, action');
      return { items: res.rows, screens: ALL_SCREENS };
    });
  });

  app.get('/api/v1/roles', { preHandler: [requirePermission('roles', 'read')] }, async (req) => {
    const { institutionId } = req.query as { institutionId?: string };
    const u = req.authUser!;
    await ensurePermissionCatalog();
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Ensure UNIT_ADMIN and BUS_DRIVER default roles exist cleanly for every tenant
      const hasUa = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE tenant_id = $1 AND upper(code) = 'UNIT_ADMIN' LIMIT 1`,
        [u.tenantId]
      );
      if (!hasUa.rowCount) {
        const insUa = await client.query<{ id: string }>(
          `INSERT INTO roles (
             tenant_id, institution_id, code, name, description, default_screen,
             is_active, is_template_seed, allowed_platforms, allowed_screens, allowed_menus
           ) VALUES (
             $1, NULL, 'UNIT_ADMIN', 'Unit Admin',
             'Full Admin capabilities (edit/manage everything) scoped strictly to assigned unit(s) only.',
             'admin.dashboard', TRUE, TRUE, ARRAY['WEB', 'MOBILE']::text[],
             '["admin.dashboard","principal.home","teacher.home","admin.settings.timings_rules","admin.settings.events","admin.settings.payment","admin.branding","admin.roles","admin.users","admin.admissions","admin.routing","admin.custom_fields","admin.audit","scanner.main","cards.designer","passes.manage","attendance.roll","leave.manage","wallet.manage","transport.home","reports.hub"]'::jsonb,
             '[]'::jsonb
           ) ON CONFLICT DO NOTHING RETURNING id`,
          [u.tenantId]
        );
        if (insUa.rowCount) {
          await client.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
             SELECT $1, $2, p.id FROM permissions p
             WHERE NOT (p.module = 'institutions' AND p.action IN ('create', 'delete'))
               AND NOT (p.module = 'billing' AND p.action = 'upgrade')
             ON CONFLICT DO NOTHING`,
            [u.tenantId, insUa.rows[0].id]
          );
        }
      }

      const hasDriver = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE tenant_id = $1 AND upper(code) = 'BUS_DRIVER' LIMIT 1`,
        [u.tenantId]
      );
      if (!hasDriver.rowCount) {
        const insDrv = await client.query<{ id: string }>(
          `INSERT INTO roles (
             tenant_id, institution_id, code, name, description, default_screen,
             is_active, is_template_seed, allowed_platforms, allowed_screens, allowed_menus
           ) VALUES (
             $1, NULL, 'BUS_DRIVER', 'Bus Driver',
             'Dedicated Bus Driver login: streams GPS & scans Pickup/Drop ONLY for assigned bus route.',
             'transport.home', TRUE, TRUE, ARRAY['MOBILE', 'WEB']::text[],
             '["transport.home"]'::jsonb,
             '["transport.home"]'::jsonb
           ) ON CONFLICT DO NOTHING RETURNING id`,
          [u.tenantId]
        );
        if (insDrv.rowCount) {
          await client.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
             SELECT $1, $2, p.id FROM permissions p
             WHERE (p.module || '.' || p.action) IN ('transport.read', 'transport.operate', 'scanner.bus')
             ON CONFLICT DO NOTHING`,
            [u.tenantId, insDrv.rows[0].id]
          );
        }
      }

      const params: unknown[] = [u.tenantId];
      let instFilter = '';
      if (institutionId) {
        params.push(institutionId);
        instFilter = 'AND (r.institution_id = $2 OR r.institution_id IS NULL)';
      }
      const res = await client.query(
        `SELECT r.*,
           COALESCE(
             (SELECT json_agg(p.module || '.' || p.action ORDER BY p.module, p.action)
              FROM role_permissions rp
              JOIN permissions p ON p.id = rp.permission_id
              WHERE rp.role_id = r.id AND rp.tenant_id = r.tenant_id),
             '[]'::json
           ) AS permission_keys,
           (SELECT count(*)::int FROM user_roles ur WHERE ur.role_id = r.id AND ur.tenant_id = r.tenant_id) AS member_count
         FROM roles r
         WHERE r.tenant_id = $1 ${instFilter}
         ORDER BY r.is_template_seed DESC, r.name ASC`,
        params
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/roles', { preHandler: [requirePermission('roles', 'manage')] }, async (req, reply) => {
    const body = createRoleSchema.parse(req.body);
    const u = req.authUser!;
    await ensurePermissionCatalog();
    const created = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rRes = await client.query(
        `INSERT INTO roles (tenant_id, institution_id, code, name, description, default_screen, is_active, is_template_seed, allowed_platforms, allowed_screens, allowed_menus)
         VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,$8::text[],$9::jsonb,$10::jsonb)
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id ?? null,
          body.code,
          body.name,
          body.description ?? '',
          body.default_screen ?? null,
          body.is_active ?? true,
          body.allowed_platforms,
          JSON.stringify(body.allowed_screens),
          JSON.stringify(body.allowed_menus)
        ]
      );
      const role = rRes.rows[0];

      if (body.permission_keys.length) {
        const pRes = await client.query<{ id: string }>(
          `SELECT id FROM permissions WHERE (module || '.' || action) = ANY($1::text[])`,
          [body.permission_keys]
        );
        for (const p of pRes.rows) {
          await client.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [u.tenantId, role.id, p.id]
          );
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ROLE_CREATED',
        entityType: 'roles',
        entityId: role.id,
        newValue: body,
        ipAddress: req.ip
      });
      return { ...role, permission_keys: body.permission_keys };
    });
    return reply.code(201).send(created);
  });

  app.put('/api/v1/roles/:id', { preHandler: [requirePermission('roles', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = createRoleSchema.partial().parse(req.body);
    const u = req.authUser!;
    await ensurePermissionCatalog();
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM roles WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!oldRes.rowCount) return null;
      const oldRow = oldRes.rows[0];

      const res = await client.query(
        `UPDATE roles
         SET name=$1, description=$2, default_screen=$3, is_active=$4, allowed_platforms=$5::text[], allowed_screens=$6::jsonb, allowed_menus=$7::jsonb
         WHERE id=$8 AND tenant_id=$9 RETURNING *`,
        [
          body.name ?? oldRow.name,
          body.description ?? oldRow.description,
          body.default_screen !== undefined ? body.default_screen : oldRow.default_screen,
          body.is_active !== undefined ? body.is_active : oldRow.is_active,
          body.allowed_platforms ?? oldRow.allowed_platforms,
          JSON.stringify(body.allowed_screens ?? oldRow.allowed_screens),
          JSON.stringify(body.allowed_menus ?? oldRow.allowed_menus),
          id,
          u.tenantId
        ]
      );

      if (body.permission_keys) {
        await client.query('DELETE FROM role_permissions WHERE role_id = $1 AND tenant_id = $2', [id, u.tenantId]);
        if (body.permission_keys.length) {
          const pRes = await client.query<{ id: string }>(
            `SELECT id FROM permissions WHERE (module || '.' || action) = ANY($1::text[])`,
            [body.permission_keys]
          );
          for (const p of pRes.rows) {
            await client.query(
              `INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1,$2,$3)`,
              [u.tenantId, id, p.id]
            );
          }
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ROLE_UPDATED',
        entityType: 'roles',
        entityId: id,
        oldValue: oldRow,
        newValue: body,
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Role not found' });
    return reply.send(out);
  });

  app.delete('/api/v1/roles/:id', { preHandler: [requirePermission('roles', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM roles WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!oldRes.rowCount) return false;
      await client.query('DELETE FROM roles WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ROLE_DELETED',
        entityType: 'roles',
        entityId: id,
        oldValue: oldRes.rows[0],
        ipAddress: req.ip
      });
      return true;
    });
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Role not found' });
    return reply.send({ ok: true });
  });

  // Users CRUD & Role Assignment (scoped to active institution when institutionId query param is provided)
  app.get('/api/v1/users', { preHandler: [requirePermission('users', 'read')] }, async (req) => {
    const { institutionId } = req.query as { institutionId?: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId];
      let instFilter = '';
      if (institutionId) {
        params.push(institutionId);
        if (u.allowedInstitutionIds !== null) {
          instFilter = 'AND u.is_tenant_admin = FALSE AND (u.institution_id = $2 OR $2 = ANY(u.unit_admin_institution_ids))';
        } else {
          // Show users assigned to this specific unit, plus tenant-wide root admins
          instFilter = 'AND (u.institution_id = $2 OR $2 = ANY(u.unit_admin_institution_ids) OR u.is_tenant_admin = TRUE)';
        }
      } else if (u.allowedInstitutionIds !== null) {
        params.push(u.allowedInstitutionIds);
        instFilter = 'AND u.is_tenant_admin = FALSE AND (u.institution_id = ANY($2::uuid[]) OR u.unit_admin_institution_ids && $2::uuid[])';
      }
      const res = await client.query(
        `SELECT u.id, u.institution_id, u.unit_admin_institution_ids, u.username, u.email, u.phone, u.full_name, u.first_name, u.middle_name, u.last_name, u.user_category,
                u.is_tenant_admin, u.is_active, u.must_change_password, u.linked_person_id,
                u.teacher_scope, u.assigned_classes, u.view_classes,
                u.is_unavailable, u.last_login_at, u.created_at,
                (SELECT json_build_object('id', p.id, 'full_name', p.full_name, 'unique_id', p.unique_id, 'class_name', p.class_name, 'section', p.section)
                 FROM people p WHERE p.id = u.linked_person_id AND p.tenant_id = u.tenant_id) AS linked_person,
                COALESCE(
                  (SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'code', r.code, 'allowed_platforms', r.allowed_platforms))
                   FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                   WHERE ur.user_id = u.id AND ur.tenant_id = u.tenant_id),
                  '[]'::json
                ) AS roles
         FROM users u
         WHERE u.tenant_id = $1 ${instFilter}
         ORDER BY u.created_at DESC`,
        params
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/users', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const body = createUserSchema.parse(req.body);
    const pwCheck = validatePasswordStrength(body.password);
    if (!pwCheck.ok) {
      return reply.code(400).send({ error: 'WEAK_PASSWORD', message: pwCheck.message });
    }
    const u = req.authUser!;
    const cleanPhone = body.phone?.trim() ? formatIndianPhone(body.phone) : null;
    const cleanClasses = Array.from(new Set(body.assigned_classes.map((c) => c.trim()).filter(Boolean)));
    const cleanViewClasses = Array.from(new Set((body.view_classes ?? []).map((c) => c.trim()).filter(Boolean)));
    if (!body.is_tenant_admin && body.teacher_scope === 'CLASS_TEACHER' && cleanClasses.length === 0) {
      return reply.code(400).send({
        error: 'CLASS_REQUIRED',
        message: 'Class Teacher account requires at least one assigned class/section (or choose Non-Class Teacher — View All).'
      });
    }
    const cleanUnitIds = Array.from(
      new Set([...(body.unit_admin_institution_ids ?? []), ...(body.institution_id ? [body.institution_id] : [])].filter(Boolean))
    );
    if (u.allowedInstitutionIds !== null) {
      const allowedSet = new Set(u.allowedInstitutionIds);
      if (cleanUnitIds.some((uid) => !allowedSet.has(uid)) || body.is_tenant_admin) {
        return reply.code(403).send({
          error: 'UNIT_FORBIDDEN',
          message: 'Unit Admins can only create accounts within their assigned unit(s).'
        });
      }
    }
    const pwHash = await hashSecret(body.password);
    const created = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (body.role_ids.length) {
        const uaCheck = await client.query<{ code: string }>(
          `SELECT code FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [u.tenantId, body.role_ids]
        );
        if (uaCheck.rows.some((r) => r.code.toUpperCase() === 'UNIT_ADMIN') && cleanUnitIds.length === 0) {
          throw Object.assign(new Error('Unit Admin account must have at least one assigned unit.'), { statusCode: 400 });
        }
      }
      const tRes = await client.query<{ require_first_login_pw_change: boolean }>(
        'SELECT require_first_login_pw_change FROM tenants WHERE id = $1 LIMIT 1',
        [u.tenantId]
      );
      const mustChange = tRes.rows[0]?.require_first_login_pw_change ?? true;
      const composedFull =
        composeFullName(body.first_name, body.middle_name, body.last_name) || (body.full_name ?? '').trim();
      const nameParts = body.first_name
        ? { first: body.first_name.trim(), middle: String(body.middle_name ?? '').trim(), last: String(body.last_name ?? '').trim() }
        : splitFullNameParts(composedFull, 'three');
      const res = await client.query(
        `INSERT INTO users (tenant_id, institution_id, unit_admin_institution_ids, email, phone, username, password_hash, full_name, first_name, middle_name, last_name, is_tenant_admin, user_category, linked_person_id, teacher_scope, assigned_classes, view_classes, must_change_password)
         VALUES ($1,$2,$3::uuid[],$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::text[],$17::text[],$18)
         RETURNING id, institution_id, unit_admin_institution_ids, username, email, phone, full_name, first_name, middle_name, last_name, is_tenant_admin, is_active, linked_person_id, teacher_scope, assigned_classes, view_classes, must_change_password, created_at`,
        [
          u.tenantId,
          body.is_tenant_admin ? null : (body.institution_id ?? cleanUnitIds[0] ?? null),
          body.is_tenant_admin ? [] : cleanUnitIds,
          body.email ?? null,
          cleanPhone,
          body.username,
          pwHash,
          composedFull,
          nameParts.first || null,
          nameParts.middle || null,
          nameParts.last || null,
          body.is_tenant_admin,
          body.is_tenant_admin ? 'ADMIN' : 'STAFF',
          body.linked_person_id ?? null,
          body.is_tenant_admin ? 'ALL_CLASSES' : body.teacher_scope,
          body.is_tenant_admin ? [] : cleanClasses,
          body.is_tenant_admin ? [] : cleanViewClasses,
          mustChange
        ]
      );
      const user = res.rows[0];
      for (const roleId of body.role_ids) {
        await client.query(
          `INSERT INTO user_roles (tenant_id, user_id, role_id, institution_id, granted_by)
           VALUES ($1,$2,$3,$4,$5)`,
          [u.tenantId, user.id, roleId, body.institution_id ?? null, u.id]
        );
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'USER_CREATED',
        entityType: 'users',
        entityId: user.id,
        newValue: { username: user.username, role_ids: body.role_ids, teacher_scope: user.teacher_scope, assigned_classes: user.assigned_classes },
        ipAddress: req.ip
      });
      return user;
    });
    return reply.code(201).send(created);
  });

  app.put('/api/v1/users/:id', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = updateUserSchema.parse(req.body);
    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM users WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!oldRes.rowCount) return { code: 404 as const, message: 'User not found' };
      const cur = oldRes.rows[0];

      const nextScope = cur.is_tenant_admin ? 'ALL_CLASSES' : (body.teacher_scope ?? cur.teacher_scope ?? 'ALL_CLASSES');
      const nextClasses = cur.is_tenant_admin
        ? []
        : Array.from(new Set((body.assigned_classes ?? cur.assigned_classes ?? []).map((c: string) => c.trim()).filter(Boolean)));
      const nextViewClasses = cur.is_tenant_admin
        ? []
        : Array.from(new Set((body.view_classes ?? cur.view_classes ?? []).map((c: string) => c.trim()).filter(Boolean)));

      if (!cur.is_tenant_admin && nextScope === 'CLASS_TEACHER' && nextClasses.length === 0) {
        return {
          code: 400 as const,
          message: 'Class Teacher account requires at least one assigned class/section (or choose Non-Class Teacher — View All).'
        };
      }

      const nextPhone =
        body.phone !== undefined ? (body.phone?.trim() ? formatIndianPhone(body.phone) : null) : cur.phone;

      if (cur.is_tenant_admin && u.allowedInstitutionIds !== null) {
        return { code: 403 as const, message: 'Unit Admins cannot modify the root Organization Admin account.' };
      }
      const nextUnitAdminIds =
        cur.is_tenant_admin
          ? []
          : body.unit_admin_institution_ids !== undefined
            ? Array.from(new Set(body.unit_admin_institution_ids.filter(Boolean)))
            : Array.isArray(cur.unit_admin_institution_ids)
              ? cur.unit_admin_institution_ids
              : [];

      const nextFullName =
        body.first_name !== undefined || body.middle_name !== undefined || body.last_name !== undefined
          ? composeFullName(
              body.first_name ?? cur.first_name,
              body.middle_name !== undefined ? body.middle_name : cur.middle_name,
              body.last_name ?? cur.last_name
            ) || cur.full_name
          : (body.full_name ?? cur.full_name);
      const nextParts =
        body.first_name !== undefined || body.middle_name !== undefined || body.last_name !== undefined
          ? {
              first: String(body.first_name ?? cur.first_name ?? '').trim(),
              middle: String(body.middle_name !== undefined ? (body.middle_name ?? '') : (cur.middle_name ?? '')).trim(),
              last: String(body.last_name ?? cur.last_name ?? '').trim()
            }
          : splitFullNameParts(nextFullName, 'three');

      const upd = await client.query(
        `UPDATE users
         SET full_name = $1,
             first_name = $2,
             middle_name = $3,
             last_name = $4,
             email = $5,
             phone = $6,
             is_active = $7,
             linked_person_id = $8,
             teacher_scope = $9,
             assigned_classes = $10::text[],
             view_classes = $11::text[],
             unit_admin_institution_ids = $12::uuid[]
         WHERE id = $13 AND tenant_id = $14
         RETURNING id, institution_id, unit_admin_institution_ids, username, email, phone, full_name, first_name, middle_name, last_name, is_tenant_admin, is_active, linked_person_id, teacher_scope, assigned_classes, view_classes`,
        [
          nextFullName,
          nextParts.first || null,
          nextParts.middle || null,
          nextParts.last || null,
          body.email !== undefined ? body.email : cur.email,
          nextPhone,
          body.is_active !== undefined ? body.is_active : cur.is_active,
          body.linked_person_id !== undefined ? body.linked_person_id : cur.linked_person_id,
          nextScope,
          nextClasses,
          nextViewClasses,
          nextUnitAdminIds,
          id,
          u.tenantId
        ]
      );

      if (body.is_active === false) {
        await client.query('DELETE FROM refresh_tokens WHERE user_id = $1', [id]);
      }

      if (body.role_ids) {
        await client.query('DELETE FROM user_roles WHERE tenant_id = $1 AND user_id = $2', [u.tenantId, id]);
        for (const rid of body.role_ids) {
          await client.query(
            'INSERT INTO user_roles (tenant_id, user_id, role_id, institution_id, granted_by) VALUES ($1,$2,$3,$4,$5)',
            [u.tenantId, id, rid, body.institution_id ?? cur.institution_id ?? null, u.id]
          );
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'USER_UPDATED',
        entityType: 'users',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return { code: 200 as const, user: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: out.code === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', message: out.message });
    return reply.send(out.user);
  });

  // Soft Deactivate / Reactivate staff or parent/student user login account
  app.patch('/api/v1/users/:id/status', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { is_active } = z.object({ is_active: z.boolean() }).parse(req.body ?? {});
    const u = req.authUser!;
    if (id === u.id && !is_active) {
      return reply.code(400).send({ error: 'SELF_DEACTIVATE', message: 'You cannot deactivate your own active account.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT id, username, full_name, is_tenant_admin, is_active FROM users WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!oldRes.rowCount) return { code: 404 as const, message: 'User not found' };
      const cur = oldRes.rows[0];
      if (cur.is_tenant_admin && !is_active) {
        return { code: 400 as const, message: 'The primary Organization Admin account cannot be deactivated here.' };
      }
      if (cur.is_tenant_admin && u.allowedInstitutionIds !== null) {
        return { code: 403 as const, message: 'Unit Admins cannot modify the root Organization Admin account.' };
      }
      const upd = await client.query(
        'UPDATE users SET is_active = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id, username, full_name, is_active',
        [is_active, id, u.tenantId]
      );
      if (!is_active) {
        await client.query('DELETE FROM refresh_tokens WHERE user_id = $1', [id]);
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: is_active ? 'ACCOUNT_REACTIVATED' : 'ACCOUNT_DEACTIVATED',
        entityType: 'users',
        entityId: id,
        oldValue: { is_active: cur.is_active },
        newValue: { is_active },
        ipAddress: req.ip
      });
      return { code: 200 as const, user: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'USER_STATUS_ERROR', message: out.message });
    return reply.send(out.user);
  });

  app.put('/api/v1/users/:id/roles', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { role_ids, institution_id } = z
      .object({ role_ids: z.array(z.string().uuid()), institution_id: z.string().uuid().nullable().optional() })
      .parse(req.body);
    const u = req.authUser!;
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query('DELETE FROM user_roles WHERE tenant_id = $1 AND user_id = $2', [u.tenantId, id]);
      for (const rid of role_ids) {
        await client.query(
          'INSERT INTO user_roles (tenant_id, user_id, role_id, institution_id, granted_by) VALUES ($1,$2,$3,$4,$5)',
          [u.tenantId, id, rid, institution_id ?? null, u.id]
        );
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'USER_ROLES_UPDATED',
        entityType: 'users',
        entityId: id,
        newValue: { role_ids },
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true });
  });

  app.put('/api/v1/users/:id/link-person', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { linked_person_id } = z
      .object({ linked_person_id: z.string().uuid().nullable() })
      .parse(req.body);
    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        'UPDATE users SET linked_person_id = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id, linked_person_id',
        [linked_person_id, id, u.tenantId]
      );
      return res.rows[0] ?? null;
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
    return reply.send(out);
  });

  app.delete('/api/v1/users/:id', { preHandler: [requirePermission('users', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (id === u.id) {
      return reply.code(400).send({ error: 'SELF_DELETE', message: 'You cannot delete your own active account.' });
    }
    const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query(
        'SELECT id, username, email, full_name, is_tenant_admin FROM users WHERE id = $1 AND tenant_id = $2',
        [id, u.tenantId]
      );
      if (!oldRes.rowCount) return false;
      await client.query('DELETE FROM users WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'USER_DELETED',
        entityType: 'users',
        entityId: id,
        oldValue: oldRes.rows[0],
        ipAddress: req.ip
      });
      return true;
    });
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
    return reply.send({ ok: true });
  });

  // Approval & Alert Routing Matrices
  app.get(
    '/api/v1/institutions/:id/approval-routes',
    { preHandler: [requirePermission('routing', 'read')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          'SELECT * FROM approval_routes WHERE tenant_id = $1 AND institution_id = $2 ORDER BY workflow_type, step_order',
          [u.tenantId, id]
        );
        return { items: res.rows };
      });
    }
  );

  app.put(
    '/api/v1/institutions/:id/approval-routes',
    { preHandler: [requirePermission('routing', 'manage')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const parsedBody = z
        .object({
          items: z.array(approvalRouteItemSchema).optional(),
          routes: z.array(approvalRouteItemSchema).optional()
        })
        .refine((d) => Array.isArray(d.items) || Array.isArray(d.routes), {
          message: 'Provide items array of approval routes.'
        })
        .parse(req.body ?? {});
      const items = parsedBody.items ?? parsedBody.routes ?? [];
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        await client.query('DELETE FROM approval_routes WHERE tenant_id = $1 AND institution_id = $2', [
          u.tenantId,
          id
        ]);
        const inserted = [];
        for (const item of items) {
          const r = await client.query(
            `INSERT INTO approval_routes (tenant_id, institution_id, workflow_type, step_order, approver_mode,
               approver_user_id, approver_role_id, backup_user_id, backup_role_id, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
            [
              u.tenantId,
              id,
              item.workflow_type,
              item.step_order,
              item.approver_mode,
              item.approver_user_id ?? null,
              item.approver_role_id ?? null,
              item.backup_user_id ?? null,
              item.backup_role_id ?? null,
              item.is_active
            ]
          );
          inserted.push(r.rows[0]);
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'APPROVAL_ROUTES_UPDATED',
          entityType: 'approval_routes',
          entityId: id,
          newValue: items,
          ipAddress: req.ip
        });
        return { items: inserted };
      });
    }
  );

  app.get(
    '/api/v1/institutions/:id/alert-routes',
    { preHandler: [requirePermission('routing', 'read')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          'SELECT * FROM alert_routes WHERE tenant_id = $1 AND institution_id = $2 ORDER BY alert_type',
          [u.tenantId, id]
        );
        return { items: res.rows };
      });
    }
  );

  app.put(
    '/api/v1/institutions/:id/alert-routes',
    { preHandler: [requirePermission('routing', 'manage')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const { items } = z.object({ items: z.array(alertRouteItemSchema) }).parse(req.body);
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        await client.query('DELETE FROM alert_routes WHERE tenant_id = $1 AND institution_id = $2', [
          u.tenantId,
          id
        ]);
        const inserted = [];
        for (const item of items) {
          const r = await client.query(
            `INSERT INTO alert_routes (tenant_id, institution_id, alert_type, recipient_user_id, recipient_role_id, backup_user_id, channels, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7::text[],$8) RETURNING *`,
            [
              u.tenantId,
              id,
              item.alert_type,
              item.recipient_user_id ?? null,
              item.recipient_role_id ?? null,
              item.backup_user_id ?? null,
              item.channels,
              item.is_active
            ]
          );
          inserted.push(r.rows[0]);
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'ALERT_ROUTES_UPDATED',
          entityType: 'alert_routes',
          entityId: id,
          newValue: items,
          ipAddress: req.ip
        });
        return { items: inserted };
      });
    }
  );
}
