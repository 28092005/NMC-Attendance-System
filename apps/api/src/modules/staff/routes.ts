import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  DEFAULT_DESIGNATION_SEEDS,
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
import { verifyActingAdminPassword } from '../../utils/admin-verify.js';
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
  class_name: z.string().trim().max(80).optional().nullable(),
  section: z.string().trim().max(40).optional().nullable(),
  department: z.string().trim().max(80).optional().nullable(),
  designation: z.string().trim().max(80).optional().nullable(),
  subject_name: z.string().trim().max(150).optional().nullable(),
  education_details: z.string().trim().max(300).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  photo_url: z.string().trim().max(500_000).optional().nullable(),
  is_active: z.boolean().optional()
});

const staffUpdateSchema = staffWriteSchema.omit({ institution_id: true }).partial();

async function ensureSeededDesignations(client: PoolClient, tenantId: string, institutionId: string, actorId: string | null) {
  const cntRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM staff_designations WHERE tenant_id = $1 AND institution_id = $2`,
    [tenantId, institutionId]
  );
  if (cntRes.rows[0].cnt === 0) {
    for (const d of DEFAULT_DESIGNATION_SEEDS) {
      await client.query(
        `INSERT INTO staff_designations (tenant_id, institution_id, name, staff_category, sort_order, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,TRUE,$6)
         ON CONFLICT (tenant_id, institution_id, lower(name)) DO NOTHING`,
        [tenantId, institutionId, d.name, d.staff_category, d.sort_order, actorId]
      );
    }
  }
}

async function computeNextSequentialStaffId(client: PoolClient, tenantId: string, institutionId: string): Promise<{ prefix: string; nextNumber: number; nextId: string }> {
  const cfgRes = await client.query<{ excel_config: any }>(
    `SELECT excel_config FROM card_templates WHERE tenant_id = $1 AND institution_id = $2 AND card_category = 'STAFF' LIMIT 1`,
    [tenantId, institutionId]
  );
  const admCfgRes = await client.query<{ staff_id_prefix: string }>(
    `SELECT staff_id_prefix FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1`,
    [tenantId, institutionId]
  );
  const prefix = String(
    admCfgRes.rows[0]?.staff_id_prefix || cfgRes.rows[0]?.excel_config?.staff_id_prefix || `EMP${new Date().getFullYear()}`
  ).toUpperCase();
  const idsRes = await client.query<{ unique_id: string }>(
    `SELECT unique_id FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STAFF'`,
    [tenantId, institutionId]
  );
  let maxN = 100;
  const used = new Set<string>(idsRes.rows.map((r) => String(r.unique_id ?? '').toUpperCase()));
  for (const existing of used) {
    if (existing.startsWith(prefix)) {
      const tail = existing.slice(prefix.length).replace(/^\D+/, '');
      if (/^\d+$/.test(tail)) {
        const val = Number(tail);
        if (val > maxN && val < 900000) maxN = val;
      }
    }
  }
  let candidate = maxN + 1;
  while (used.has(`${prefix}${String(candidate).padStart(3, '0')}`)) candidate++;
  return { prefix, nextNumber: candidate, nextId: `${prefix}${String(candidate).padStart(3, '0')}` };
}

export function registerStaffRoutes(app: FastifyInstance): void {
  // Admin-configurable Staff Designations (Add / Edit / Enable / Disable — no permanent delete)
  app.get('/api/v1/institutions/:id/designations', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { includeDisabled } = z.object({ includeDisabled: z.enum(['true', 'false']).optional() }).parse(req.query ?? {});
    const u = req.authUser!;
    if (!canReadStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to view designations.' });
    }
    if (u.allowedInstitutionIds && !u.allowedInstitutionIds.includes(id)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Not authorized for this institution unit.' });
    }
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await ensureSeededDesignations(client, u.tenantId!, id, u.id);
      const res = await client.query(
        `SELECT id, institution_id, name, staff_category, sort_order, is_active, created_at, updated_at
         FROM staff_designations
         WHERE tenant_id = $1 AND institution_id = $2 ${includeDisabled === 'true' ? '' : 'AND is_active = TRUE'}
         ORDER BY sort_order ASC, name ASC`,
        [u.tenantId, id]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/institutions/:id/designations', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        name: z.string().trim().min(2, 'Designation name must be at least 2 characters').max(80),
        staff_category: z.enum(['ALL', 'TEACHING', 'NON_TEACHING']).optional().default('ALL'),
        sort_order: z.number().int().min(0).max(999).optional().default(50)
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to manage designations.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await ensureSeededDesignations(client, u.tenantId!, id, u.id);
      const dup = await client.query(
        `SELECT id FROM staff_designations WHERE tenant_id = $1 AND institution_id = $2 AND lower(name) = lower($3) LIMIT 1`,
        [u.tenantId, id, body.name]
      );
      if (dup.rowCount) {
        return { duplicate: `Designation "${body.name}" already exists.` };
      }
      const res = await client.query(
        `INSERT INTO staff_designations (tenant_id, institution_id, name, staff_category, sort_order, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,TRUE,$6)
         RETURNING id, institution_id, name, staff_category, sort_order, is_active, created_at, updated_at`,
        [u.tenantId, id, body.name.trim(), body.staff_category, body.sort_order, u.id]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'DESIGNATION_CREATED',
        entityType: 'staff_designations',
        entityId: res.rows[0].id,
        newValue: res.rows[0],
        ipAddress: req.ip
      });
      return { item: res.rows[0] };
    });
    if ('duplicate' in out) return reply.code(409).send({ error: 'DUPLICATE_DESIGNATION', message: out.duplicate });
    return reply.code(201).send(out);
  });

  app.patch('/api/v1/institutions/:id/designations/:desigId', { preHandler: [authenticate] }, async (req, reply) => {
    const { id, desigId } = req.params as { id: string; desigId: string };
    const body = z
      .object({
        name: z.string().trim().min(2).max(80).optional(),
        staff_category: z.enum(['ALL', 'TEACHING', 'NON_TEACHING']).optional(),
        sort_order: z.number().int().min(0).max(999).optional(),
        is_active: z.boolean().optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to update designations.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query(
        `SELECT * FROM staff_designations WHERE id = $1 AND tenant_id = $2 AND institution_id = $3 LIMIT 1`,
        [desigId, u.tenantId, id]
      );
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      if (body.name && body.name.toLowerCase() !== old.name.toLowerCase()) {
        const dup = await client.query(
          `SELECT id FROM staff_designations WHERE tenant_id = $1 AND institution_id = $2 AND lower(name) = lower($3) AND id <> $4 LIMIT 1`,
          [u.tenantId, id, body.name, desigId]
        );
        if (dup.rowCount) return { duplicate: `Designation "${body.name}" already exists.` };
      }
      const nextName = body.name?.trim() || old.name;
      const upd = await client.query(
        `UPDATE staff_designations
         SET name = $1, staff_category = $2, sort_order = $3, is_active = $4, updated_at = now()
         WHERE id = $5 AND tenant_id = $6 AND institution_id = $7
         RETURNING id, institution_id, name, staff_category, sort_order, is_active, created_at, updated_at`,
        [
          nextName,
          body.staff_category ?? old.staff_category,
          body.sort_order ?? old.sort_order,
          body.is_active ?? old.is_active,
          desigId,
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
        action: 'DESIGNATION_UPDATED',
        entityType: 'staff_designations',
        entityId: desigId,
        oldValue: { name: old.name, is_active: old.is_active },
        newValue: upd.rows[0],
        ipAddress: req.ip
      });
      return { item: upd.rows[0] };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Designation not found' });
    if ('duplicate' in out) return reply.code(409).send({ error: 'DUPLICATE_DESIGNATION', message: out.duplicate });
    return reply.send(out);
  });

  // Preview next sequential Staff ID for an institution
  app.get('/api/v1/staff/next-id', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!canReadStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to view staff IDs.' });
    }
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      return computeNextSequentialStaffId(client, u.tenantId!, institutionId);
    });
  });

  // List Teaching & Non-Teaching Staff for a unit (merges complete profile details + linked portal assignments)
  app.get('/api/v1/staff', { preHandler: [authenticate] }, async (req, reply) => {
      const q = z
        .object({
          institutionId: z.string().uuid(),
          category: z.enum(['ALL', 'TEACHING', 'NON_TEACHING']).optional().default('ALL'),
          className: z.string().trim().optional(),
          section: z.string().trim().optional(),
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
      if (q.className && q.className !== 'ALL') {
        params.push(q.className.toLowerCase());
        conds.push(`lower(COALESCE(p.class_name,'')) = $${params.length}`);
      }
      if (q.section && q.section !== 'ALL') {
        params.push(q.section.toLowerCase());
        conds.push(`lower(COALESCE(p.section,'')) = $${params.length}`);
      }
      if (q.search) {
        params.push(`%${q.search}%`);
        const idx = params.length;
        conds.push(
          `(p.full_name ILIKE $${idx} OR p.unique_id ILIKE $${idx} OR COALESCE(p.subject_name,'') ILIKE $${idx} OR COALESCE(p.education_details,'') ILIKE $${idx} OR COALESCE(p.designation,'') ILIKE $${idx} OR COALESCE(p.class_name,'') ILIKE $${idx} OR COALESCE(p.section,'') ILIKE $${idx} OR COALESCE(p.phone,'') ILIKE $${idx})`
        );
      }

      const res = await client.query(
        `SELECT p.id, p.institution_id, p.unique_id, p.first_name, p.middle_name, p.last_name, p.full_name,
                p.staff_category, p.class_name, p.section, p.class_name AS department, p.designation, p.subject_name, p.education_details,
                p.phone, p.email, p.gender, p.date_of_birth, p.blood_group, p.joining_date, p.address,
                p.photo_url, p.is_active, p.deactivation_reason, p.deactivation_notes, p.deactivated_at, p.created_at, p.updated_at,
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
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`staff_seq:${u.tenantId}:${body.institution_id}`]);
      let uniqueId = (body.unique_id ?? '').trim().toUpperCase();
      if (!uniqueId) {
        uniqueId = (await computeNextSequentialStaffId(client, u.tenantId!, body.institution_id)).nextId;
      } else {
        const dup = await client.query(
          `SELECT id, full_name FROM people WHERE tenant_id = $1 AND institution_id = $2 AND upper(unique_id) = $3 LIMIT 1`,
          [u.tenantId, body.institution_id, uniqueId]
        );
        if (dup.rowCount) {
          return { duplicate: `Staff ID "${uniqueId}" is already assigned to ${dup.rows[0].full_name}.` };
        }
      }

      const resolvedClass = body.class_name?.trim() || body.department?.trim() || null;
      const resolvedDivision = body.section?.trim() || null;

      const res = await client.query(
        `INSERT INTO people (
           tenant_id, institution_id, unique_id, person_type, staff_category,
           first_name, middle_name, last_name, full_name,
           class_name, section, designation, subject_name, education_details,
           phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url,
           is_active, created_by
         ) VALUES ($1,$2,$3,'STAFF',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::date,$18,$19::date,$20,$21,TRUE,$22)
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name, section, class_name AS department, designation, subject_name, education_details,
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
          resolvedClass,
          resolvedDivision,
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
      if (body.unique_id !== undefined && body.unique_id?.trim() && body.unique_id.trim().toUpperCase() !== String(old.unique_id ?? '').toUpperCase()) {
        return 'ID_IMMUTABLE' as const;
      }
      const nextUnique = old.unique_id;
      const nextClassName =
        body.class_name !== undefined
          ? (body.class_name?.trim() || null)
          : body.department !== undefined
            ? (body.department?.trim() || null)
            : old.class_name;
      const nextSection = body.section !== undefined ? (body.section?.trim() || null) : old.section;

      const upd = await client.query(
        `UPDATE people
         SET unique_id = $1,
             staff_category = $2,
             first_name = $3,
             middle_name = $4,
             last_name = $5,
             full_name = $6,
             class_name = $7,
             section = $8,
             designation = $9,
             subject_name = $10,
             education_details = $11,
             phone = $12,
             email = $13,
             gender = $14,
             date_of_birth = $15::date,
             blood_group = $16,
             joining_date = $17::date,
             address = $18,
             photo_url = $19,
             is_active = $20
         WHERE id = $21 AND tenant_id = $22
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name, section, class_name AS department, designation, subject_name, education_details,
                   phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url, is_active, updated_at`,
        [
          nextUnique,
          body.staff_category ?? old.staff_category ?? 'TEACHING',
          nextFirst || null,
          nextMiddle,
          nextLast || null,
          nextFull,
          nextClassName,
          nextSection,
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
    if (out === 'ID_IMMUTABLE') return reply.code(400).send({ error: 'ID_IMMUTABLE', message: 'Existing Staff ID is locked and cannot be changed.' });
    return reply.send({ item: out });
  });

  app.delete('/api/v1/staff/:id', { preHandler: [authenticate] }, async (_req, reply) => {
    return reply.code(403).send({
      error: 'PERMANENT_DELETE_DISABLED',
      message: 'Permanent deletion of staff records is disabled to protect historical logs. Use Deactivate instead.'
    });
  });

  // Soft Deactivate / Reactivate Staff profile + any linked portal login (deactivation requires reason + Admin password)
  app.patch('/api/v1/staff/:id/status', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        is_active: z.boolean(),
        reason: z.string().trim().max(240).optional(),
        notes: z.string().trim().max(500).optional().nullable(),
        admin_password: z.string().optional()
      })
      .parse(req.body ?? {});
    const { is_active } = body;
    const u = req.authUser!;
    if (!canManageStaff(u)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to change staff status.' });
    }
    if (!is_active && (!body.reason || body.reason.trim().length < 2)) {
      return reply.code(400).send({ error: 'REASON_REQUIRED', message: 'Deactivation reason is required.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query(
        `SELECT id, institution_id, full_name, is_active FROM people WHERE id = $1 AND tenant_id = $2 AND person_type = 'STAFF' LIMIT 1`,
        [id, u.tenantId]
      );
      if (!oldRes.rowCount) return { code: 404 as const, message: 'Staff member not found' };
      const old = oldRes.rows[0];
      if (!is_active) {
        const pwCheck = await verifyActingAdminPassword(client, u, body.admin_password, req.ip);
        if (!pwCheck.ok) return { code: pwCheck.statusCode as 400 | 401, message: pwCheck.message };
      }
      const upd = await client.query(
        `UPDATE people
         SET is_active = $1,
             deactivation_reason = CASE WHEN $1 = FALSE THEN $4 ELSE NULL END,
             deactivation_notes = CASE WHEN $1 = FALSE THEN $5 ELSE NULL END,
             deactivated_at = CASE WHEN $1 = FALSE THEN now() ELSE NULL END,
             deactivated_by = CASE WHEN $1 = FALSE THEN $6::uuid ELSE NULL END,
             updated_at = now()
         WHERE id = $2 AND tenant_id = $3
         RETURNING id, institution_id, unique_id, first_name, middle_name, last_name, full_name,
                   staff_category, class_name, section, class_name AS department, designation, subject_name, education_details,
                   phone, email, gender, date_of_birth, blood_group, joining_date, address, photo_url, is_active,
                   deactivation_reason, deactivation_notes, deactivated_at, updated_at`,
        [is_active, id, u.tenantId, body.reason?.trim() || null, body.notes?.trim() || null, u.id]
      );
      const linkedUsers = await client.query<{ id: string }>(
        'UPDATE users SET is_active = $1, deactivation_reason = CASE WHEN $1 = FALSE THEN $4 ELSE NULL END, deactivation_notes = CASE WHEN $1 = FALSE THEN $5 ELSE NULL END, deactivated_at = CASE WHEN $1 = FALSE THEN now() ELSE NULL END, deactivated_by = CASE WHEN $1 = FALSE THEN $6::uuid ELSE NULL END WHERE tenant_id = $2 AND linked_person_id = $3 RETURNING id',
        [is_active, u.tenantId, id, body.reason?.trim() || null, body.notes?.trim() || null, u.id]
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
        newValue: {
          is_active,
          ...(is_active ? {} : { reason: body.reason?.trim(), notes: body.notes?.trim() || null, acting_admin: u.name })
        },
        ipAddress: req.ip
      });
      return { code: 200 as const, item: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'STAFF_STATUS_ERROR', message: out.message });
    return reply.send({ item: out.item });
  });
}
