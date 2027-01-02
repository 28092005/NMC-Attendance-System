import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  STAFF_CATEGORIES,
  composeFullName,
  formatIndianPhone,
  isValidIndianPhone10,
  normalizeBloodGroup,
  normalizeDobToIso,
  splitFullNameParts
} from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';

function canReadStaff(u: any): boolean {
  return Boolean(
    u.isSuperAdmin ||
      u.isTenantAdmin ||
      u.isUnitAdmin ||
      u.permissions?.has('*') ||
      u.permissions?.has('users.read') ||
      u.permissions?.has('users.manage') ||
      u.permissions?.has('admissions.read') ||
      u.permissions?.has('admissions.create') ||
      u.permissions?.has('attendance.read') ||
      u.permissions?.has('leave.read') ||
      u.permissions?.has('cards.read')
  );
}

function canManageStaff(u: any): boolean {
  return Boolean(
    u.isSuperAdmin ||
      u.isTenantAdmin ||
      u.isUnitAdmin ||
      u.permissions?.has('*') ||
      u.permissions?.has('users.manage') ||
      u.permissions?.has('admissions.create') ||
      u.permissions?.has('admissions.edit') ||
      u.permissions?.has('cards.issue')
  );
}

const staffWriteSchema = z.object({
  institution_id: z.string().uuid(),
  unique_id: z.string().trim().max(50).optional().nullable(),
  staff_category: z.enum(STAFF_CATEGORIES).default('TEACHING'),
  first_name: z.string().trim().min(1, 'First Name is required').max(60),
  middle_name: z.string().trim().max(60).optional().nullable(),
  last_name: z.string().trim().min(1, 'Last Name is required').max(60),
  phone: z
    .string()
    .trim()
    .max(24)
    .optional()
    .nullable()
    .refine((v) => !v || isValidIndianPhone10(v), {
      message: 'Phone number must be exactly 10 digits (excluding +91).'
    }),
  email: z.string().trim().email('Enter a valid email address').optional().nullable().or(z.literal('')),
  blood_group: z.string().trim().max(15).optional().nullable(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
  date_of_birth: z.string().trim().optional().nullable(),
  joining_date: z.string().trim().optional().nullable(),
  department: z.string().trim().max(80).optional().nullable(),
  designation: z.string().trim().max(80).optional().nullable(),
  subject_name: z.string().trim().max(150).optional().nullable(),
  education_details: z.string().trim().max(300).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  photo_url: z.string().trim().max(500_000).optional().nullable(),
  is_active: z.boolean().optional()
});

const staffUpdateSchema = staffWriteSchema.omit({ institution_id: true }).partial();

export function registerStaffRoutes(app: FastifyInstance): void {
  // List Teaching & Non-Teaching Staff for a unit (merges complete profile details + linked portal assignments)
  app.get('/api/v1/staff', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        category: z.enum(['ALL', 'TEACHING', 'NON_TEACHING']).optional().default('ALL'),
        search: z.string().trim().max(100).optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!canReadStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to view staff directory.' });
    }
    if (u.allowedInstitutionIds && !u.allowedInstitutionIds.includes(q.institutionId)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Not authorized for this institution unit.' });
    }

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      const conds = [`p.tenant_id = $1`, `p.institution_id = $2`, `p.person_type = 'STAFF'`];
      if (q.category !== 'ALL') {
        params.push(q.category);
        conds.push(`p.staff_category = $${params.length}`);
      }
      if (q.search) {
        params.push(`%${q.search}%`);
        const idx = params.length;
        conds.push(
          `(p.full_name ILIKE $${idx} OR p.unique_id ILIKE $${idx} OR COALESCE(p.subject_name,'') ILIKE $${idx} OR COALESCE(p.education_details,'') ILIKE $${idx} OR COALESCE(p.designation,'') ILIKE $${idx} OR COALESCE(p.phone,'') ILIKE $${idx})`
        );
      }

      const res = await client.query(
        `SELECT p.id, p.institution_id, p.unique_id, p.first_name, p.middle_name, p.last_name, p.full_name,
                p.staff_category, p.class_name AS department, p.designation, p.subject_name, p.education_details,
                p.phone, p.email, p.gender, p.date_of_birth, p.blood_group, p.joining_date, p.address,
                p.photo_url, p.is_active, p.created_at, p.updated_at,
                lu.id AS linked_user_id, lu.username AS linked_username,
                lu.teacher_scope, lu.assigned_classes, lu.view_classes
         FROM people p
         LEFT JOIN LATERAL (
           SELECT u2.id, u2.username, u2.teacher_scope, u2.assigned_classes, u2.view_classes
           FROM users u2
           WHERE u2.tenant_id = p.tenant_id
             AND (u2.linked_person_id = p.id OR lower(u2.full_name) = lower(p.full_name))
           ORDER BY (u2.linked_person_id = p.id) DESC, u2.created_at ASC
           LIMIT 1
         ) lu ON TRUE
         WHERE ${conds.join(' AND ')}
         ORDER BY p.staff_category ASC, p.full_name ASC`,
        params
      );

      const items = res.rows.map((row) => {
        const split = splitFullNameParts(row.full_name, 'three');
        return {
          ...row,
          first_name: row.first_name || split.first,
          middle_name: row.middle_name ?? (split.middle || null),
          last_name: row.last_name || split.last
        };
      });
      return { items };
    });
  });

  // Create Teaching / Non-Teaching Staff record
  app.post('/api/v1/staff', { preHandler: [authenticate] }, async (req, reply) => {
    const body = staffWriteSchema.parse(req.body);
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to add staff.' });
    }
    if (u.allowedInstitutionIds && !u.allowedInstitutionIds.includes(body.institution_id)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Not authorized for this institution unit.' });
    }

    const dobCheck = normalizeDobToIso(body.date_of_birth);
    if (dobCheck.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: dobCheck.error });
    }
    const joinCheck = normalizeDobToIso(body.joining_date);
    if (joinCheck.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: `Joining Date: ${joinCheck.error}` });
    }

    const fullName = composeFullName(body.first_name, body.middle_name, body.last_name);
    const cleanPhone = body.phone ? formatIndianPhone(body.phone) : null;
    const cleanEmail = body.email && body.email.trim() ? body.email.trim().toLowerCase() : null;
    const cleanBlood = normalizeBloodGroup(body.blood_group);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      let uniqueId = (body.unique_id ?? '').trim().toUpperCase();
      if (!uniqueId) {
        const cfgRes = await client.query<{ excel_config: any }>(
          `SELECT excel_config FROM card_templates WHERE tenant_id = $1 AND institution_id = $2 AND card_category = 'STAFF' LIMIT 1`,
          [u.tenantId, body.institution_id]
        );
        const prefix = String(cfgRes.rows[0]?.excel_config?.staff_id_prefix || `EMP${new Date().getFullYear()}`).toUpperCase();
        const cntRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STAFF'`,
          [u.tenantId, body.institution_id]
        );
        let n = Number(cntRes.rows[0]?.cnt ?? 0) + 101;
        for (let attempt = 0; attempt < 25; attempt++) {
          const cand = `${prefix}${n}`;
          const dup = await client.query(
            `SELECT 1 FROM people WHERE tenant_id = $1 AND institution_id = $2 AND upper(unique_id) = $3 LIMIT 1`,
            [u.tenantId, body.institution_id, cand]
          );
          if (!dup.rowCount) {
            uniqueId = cand;
            break;
          }
          n++;
        }
        if (!uniqueId) uniqueId = `${prefix}${Date.now().toString().slice(-5)}`;
      } else {
        const dup = await client.query(
          `SELECT id, full_name FROM people WHERE tenant_id = $1 AND institution_id = $2 AND upper(unique_id) = $3 LIMIT 1`,
          [u.tenantId, body.institution_id, uniqueId]
        );
        if (dup.rowCount) {
          return { duplicate: `Staff ID "${uniqueId}" is already assigned to ${dup.rows[0].full_name}.` };
        }
      }

      const res = await client.query(
        `INSERT INTO people (
           tenant_id, institution_id, unique_id, person_type, staff_category,
           first_name, middle_name, last_name, full_name,
           class_name, designation, subject_name, education_details,
           phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url,
           is_active, created_by
         ) VALUES ($1,$2,$3,'STAFF',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::date,$17,$18::date,$19,$20,TRUE,$21)
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name AS department, designation, subject_name, education_details,
                   phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url, is_active, created_at`,
        [
          u.tenantId,
          body.institution_id,
          uniqueId,
          body.staff_category,
          body.first_name.trim(),
          body.middle_name?.trim() || null,
          body.last_name.trim(),
          fullName,
          body.department?.trim() || null,
          body.designation?.trim() || null,
          body.subject_name?.trim() || null,
          body.education_details?.trim() || null,
          cleanPhone,
          cleanEmail,
          body.gender ?? null,
          dobCheck.iso,
          cleanBlood,
          joinCheck.iso,
          body.address?.trim() || null,
          body.photo_url || null,
          u.id
        ]
      );

      const item = res.rows[0];
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'STAFF_CREATED',
        entityType: 'people',
        entityId: item.id,
        newValue: { unique_id: item.unique_id, full_name: item.full_name, staff_category: item.staff_category },
        ipAddress: req.ip
      });
      return { item };
    });

    if ('duplicate' in out) {
      return reply.code(409).send({ error: 'DUPLICATE_ID', message: out.duplicate });
    }
    return reply.code(201).send(out);
  });

  // Update Staff profile details
  app.patch('/api/v1/staff/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = staffUpdateSchema.parse(req.body ?? {});
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to edit staff.' });
    }

    const dobCheck = body.date_of_birth !== undefined ? normalizeDobToIso(body.date_of_birth) : null;
    if (dobCheck?.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: dobCheck.error });
    }
    const joinCheck = body.joining_date !== undefined ? normalizeDobToIso(body.joining_date) : null;
    if (joinCheck?.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: `Joining Date: ${joinCheck.error}` });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query(
        `SELECT * FROM people WHERE id = $1 AND tenant_id = $2 AND person_type = 'STAFF'`,
        [id, u.tenantId]
      );
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      if (u.allowedInstitutionIds && !u.allowedInstitutionIds.includes(old.institution_id)) {
        return 'FORBIDDEN' as const;
      }

      const nextFirst = body.first_name !== undefined ? body.first_name.trim() : (old.first_name ?? '');
      const nextMiddle = body.middle_name !== undefined ? (body.middle_name?.trim() || null) : (old.middle_name ?? null);
      const nextLast = body.last_name !== undefined ? body.last_name.trim() : (old.last_name ?? '');
      const nextFull = composeFullName(nextFirst, nextMiddle, nextLast) || old.full_name;
      const nextUnique = body.unique_id !== undefined && body.unique_id?.trim() ? body.unique_id.trim().toUpperCase() : old.unique_id;

      const upd = await client.query(
        `UPDATE people
         SET unique_id = $1,
             staff_category = $2,
             first_name = $3,
             middle_name = $4,
             last_name = $5,
             full_name = $6,
             class_name = $7,
             designation = $8,
             subject_name = $9,
             education_details = $10,
             phone = $11,
             email = $12,
             gender = $13,
             date_of_birth = $14::date,
             blood_group = $15,
             joining_date = $16::date,
             address = $17,
             photo_url = $18,
             is_active = $19
         WHERE id = $20 AND tenant_id = $21
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name AS department, designation, subject_name, education_details,
                   phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url, is_active, updated_at`,
        [
          nextUnique,
          body.staff_category ?? old.staff_category ?? 'TEACHING',
          nextFirst || null,
          nextMiddle,
          nextLast || null,
          nextFull,
          body.department !== undefined ? (body.department?.trim() || null) : old.class_name,
          body.designation !== undefined ? (body.designation?.trim() || null) : old.designation,
          body.subject_name !== undefined ? (body.subject_name?.trim() || null) : old.subject_name,
          body.education_details !== undefined ? (body.education_details?.trim() || null) : old.education_details,
          body.phone !== undefined ? (body.phone ? formatIndianPhone(body.phone) : null) : old.phone,
          body.email !== undefined ? (body.email?.trim() ? body.email.trim().toLowerCase() : null) : old.email,
          body.gender !== undefined ? body.gender : old.gender,
          dobCheck !== null ? dobCheck.iso : old.date_of_birth,
          body.blood_group !== undefined ? normalizeBloodGroup(body.blood_group) : old.blood_group,
          joinCheck !== null ? joinCheck.iso : old.joining_date,
          body.address !== undefined ? (body.address?.trim() || null) : old.address,
          body.photo_url !== undefined ? (body.photo_url || null) : old.photo_url,
          body.is_active !== undefined ? body.is_active : old.is_active,
          id,
          u.tenantId
        ]
      );

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: old.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: body.is_active !== undefined && body.is_active !== old.is_active
          ? (body.is_active ? 'STAFF_REACTIVATED' : 'STAFF_DEACTIVATED')
          : 'STAFF_UPDATED',
        entityType: 'people',
        entityId: id,
        newValue: { full_name: nextFull, staff_category: body.staff_category ?? old.staff_category, is_active: body.is_active ?? old.is_active },
        ipAddress: req.ip
      });
      if (body.is_active !== undefined && body.is_active !== old.is_active) {
        const linkedUsers = await client.query<{ id: string }>(
          'UPDATE users SET is_active = $1 WHERE tenant_id = $2 AND linked_person_id = $3 RETURNING id',
          [body.is_active, u.tenantId, id]
        );
        if (!body.is_active && linkedUsers.rowCount) {
          await client.query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [linkedUsers.rows.map((r) => r.id)]);
        }
      }
      return upd.rows[0];
    });

    if (out === null) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Staff member not found' });
    if (out === 'FORBIDDEN') return reply.code(403).send({ error: 'FORBIDDEN', message: 'Not authorized for this unit.' });
    return reply.send({ item: out });
  });

  // Delete Staff record
  app.delete('/api/v1/staff/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to delete staff.' });
    }
    const deleted = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `DELETE FROM people WHERE id = $1 AND tenant_id = $2 AND person_type = 'STAFF' RETURNING id, institution_id, full_name, unique_id`,
        [id, u.tenantId]
      );
      if (!res.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: res.rows[0].institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'STAFF_DELETED',
        entityType: 'people',
        entityId: id,
        oldValue: res.rows[0],
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!deleted) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Staff member not found' });
    return reply.send({ ok: true });
  });

  // Soft Deactivate / Reactivate Staff profile + any linked portal login
  app.patch('/api/v1/staff/:id/status', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { is_active } = z.object({ is_active: z.boolean() }).parse(req.body ?? {});
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to change staff status.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query(
        `SELECT id, institution_id, full_name, is_active FROM people WHERE id = $1 AND tenant_id = $2 AND person_type = 'STAFF' LIMIT 1`,
        [id, u.tenantId]
      );
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const upd = await client.query(
        `UPDATE people SET is_active = $1, updated_at = now()
         WHERE id = $2 AND tenant_id = $3
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name AS department, designation, subject_name, education_details,
                   phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url, is_active, updated_at`,
        [is_active, id, u.tenantId]
      );
      const linkedUsers = await client.query<{ id: string }>(
        'UPDATE users SET is_active = $1 WHERE tenant_id = $2 AND linked_person_id = $3 RETURNING id',
        [is_active, u.tenantId, id]
      );
      if (!is_active && linkedUsers.rowCount) {
        await client.query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [linkedUsers.rows.map((r) => r.id)]);
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: old.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: is_active ? 'STAFF_REACTIVATED' : 'STAFF_DEACTIVATED',
        entityType: 'people',
        entityId: id,
        oldValue: { is_active: old.is_active },
        newValue: { is_active },
        ipAddress: req.ip
      });
      return upd.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Staff member not found' });
    return reply.send({ item: out });
  });
}
