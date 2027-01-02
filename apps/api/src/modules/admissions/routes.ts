import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { composeFullName, normalizeClassKey, normalizeDobToIso, splitFullNameParts } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate, canApproveWorkflow, isUnrestrictedClassUser, canViewClass } from '../../plugins/auth.js';
import { verifyActingAdminPassword } from '../../utils/admin-verify.js';
import { writeAuditLog } from '../../utils/audit.js';
import { generateCardQrToken } from '../../utils/qr.js';

const DEFAULT_ADMISSION_COLS = [
  'unique_id',
  'roll_no',
  'full_name',
  'class_name',
  'section',
  'date_of_birth',
  'gender',
  'blood_group',
  'guardian_name',
  'guardian_phone',
  'phone'
];

const DEFAULT_REQUIRED_COLS = ['unique_id', 'full_name', 'class_name', 'section'];

const STANDARD_LABELS: Record<string, string> = {
  unique_id: 'SRN / Student ID',
  roll_no: 'Roll No',
  full_name: 'Student Full Name',
  class_name: 'Grade / Class',
  section: 'Division / Section',
  date_of_birth: 'Date of Birth (YYYY-MM-DD)',
  gender: 'Gender (MALE/FEMALE/OTHER)',
  blood_group: 'Blood Group',
  guardian_name: 'Parent / Guardian Name',
  guardian_phone: 'Parent / Guardian Phone',
  phone: 'Student Phone',
  photo_url: 'Photo URL'
};

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const parseSimpleCsv = (text: string): Array<Record<string, string>> => {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim());
  if (lines.length < 2) return [];
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  return lines.slice(1).map((line) => {
    const vals = splitLine(line);
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = vals[i] ?? '';
    });
    return obj;
  });
};

async function findClassTeacherFor(
  client: any,
  tenantId: string,
  institutionId: string,
  className: string | null,
  section: string | null
): Promise<{ id: string; full_name: string } | null> {
  const cls = (className ?? '').trim();
  const sec = (section ?? '').trim();
  if (!cls) return null;
  const targetA = normalizeClassKey(sec ? `${cls}-${sec}` : cls);
  const targetB = normalizeClassKey(sec ? `${cls} ${sec}` : cls);
  const res = await client.query(
    `SELECT id, full_name, assigned_classes
     FROM users
     WHERE tenant_id = $1
       AND (institution_id = $2 OR institution_id IS NULL)
       AND is_active = TRUE
       AND teacher_scope = 'CLASS_TEACHER'
       AND COALESCE(array_length(assigned_classes, 1), 0) > 0`,
    [tenantId, institutionId]
  );
  for (const t of res.rows as Array<{ id: string; full_name: string; assigned_classes: string[] }>) {
    const keys = (t.assigned_classes ?? []).map(normalizeClassKey);
    if (keys.includes(targetA) || keys.includes(targetB)) {
      return { id: t.id, full_name: t.full_name };
    }
  }
  return null;
}

function nextSuffixForIds(prefix: string, ids: string[], startNum = 101): string {
  let maxN = startNum - 1;
  const used = new Set(ids.map((r) => r.toUpperCase()));
  for (const id of used) {
    if (id.startsWith(prefix)) {
      const tail = id.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const n = Number(tail);
        if (n > maxN && n < 900000) maxN = n;
      }
    }
  }
  let candidate = maxN + 1;
  while (used.has(`${prefix}${String(candidate).padStart(3, '0')}`)) candidate++;
  return String(candidate).padStart(3, '0');
}

async function computeNextClassRollNo(
  client: any,
  tenantId: string,
  institutionId: string,
  className: string,
  section: string
): Promise<{ currentCount: number; maxNumber: number; nextNumber: number; nextRollNo: string }> {
  const cls = className.trim();
  const sec = section.trim();
  const cntRes = await client.query(
    `SELECT COUNT(*)::int AS cnt,
            COALESCE(MAX(NULLIF(regexp_replace(roll_no, '\\D', '', 'g'), '')::int), 0) AS max_num
     FROM people
     WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
       AND lower(COALESCE(class_name,'')) = lower($3) AND lower(COALESCE(section,'')) = lower($4)`,
    [tenantId, institutionId, cls, sec]
  );
  const currentCount = Number(cntRes.rows[0]?.cnt ?? 0);
  const maxNumber = Number(cntRes.rows[0]?.max_num ?? 0);
  let nextN = Math.max(currentCount, maxNumber) + 1;
  while (true) {
    const candidate = String(nextN).padStart(2, '0');
    const chk = await client.query(
      `SELECT 1 FROM people
       WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
         AND lower(COALESCE(class_name,'')) = lower($3) AND lower(COALESCE(section,'')) = lower($4)
         AND (lower(COALESCE(roll_no,'')) = lower($5) OR NULLIF(regexp_replace(roll_no, '\\D', '', 'g'), '')::int = $6)
       LIMIT 1`,
      [tenantId, institutionId, cls, sec, candidate, nextN]
    );
    if (!chk.rowCount) {
      return { currentCount, maxNumber, nextNumber: nextN, nextRollNo: candidate };
    }
    nextN++;
  }
}

export function registerAdmissionsRoutes(app: FastifyInstance): void {
  // Get admission form & Excel setup
  app.get('/api/v1/institutions/:id/admission-config', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [cfgRes, cfRes, teacherRes] = await Promise.all([
        client.query(
          'SELECT * FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1',
          [u.tenantId, id]
        ),
        client.query(
          `SELECT field_key, label, is_required, is_visible, appears_in
           FROM custom_field_definitions
           WHERE tenant_id = $1 AND target_entity = 'STUDENT' AND is_visible = TRUE
           ORDER BY sort_order ASC`,
          [u.tenantId]
        ),
        client.query(
          `SELECT id, full_name, assigned_classes, view_classes, teacher_scope
           FROM users
           WHERE tenant_id = $1 AND (institution_id = $2 OR institution_id IS NULL)
             AND is_active = TRUE AND teacher_scope = 'CLASS_TEACHER'
           ORDER BY full_name ASC`,
          [u.tenantId, id]
        )
      ]);
      const raw = cfgRes.rows[0];
      const admissionCustomFields = cfRes.rows.filter((f: any) => {
        const list = Array.isArray(f.appears_in) ? f.appears_in : ['ADD_STUDENT', 'ADMISSION_FORM', 'ID_CARD', 'EXCEL'];
        return list.includes('ADMISSION_FORM');
      });
      return {
        config: raw
          ? {
              ...raw,
              student_id_prefix: raw.student_id_prefix || 'SRN2026',
              staff_id_prefix: raw.staff_id_prefix || 'EMP2026'
            }
          : {
              columns: DEFAULT_ADMISSION_COLS,
              required_columns: DEFAULT_REQUIRED_COLS,
              field_labels: STANDARD_LABELS,
              include_sample_row: true,
              student_id_prefix: 'SRN2026',
              staff_id_prefix: 'EMP2026'
            },
        customFields: admissionCustomFields,
        classTeachers: teacherRes.rows
      };
    });
  });

  // Save admission form & Excel setup
  app.put(
    '/api/v1/institutions/:id/admission-config',
    { preHandler: [authenticate] },
    async (req, reply) => {
      const u = req.authUser!;
      const hasAdmEditPerm =
        u.isSuperAdmin ||
        u.isTenantAdmin ||
        u.isUnitAdmin ||
        u.permissions.has('*') ||
        u.permissions.has('admissions.edit');
      if (!hasAdmEditPerm) {
        return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to edit admission/Excel template setup.' });
      }
      const { id } = req.params as { id: string };
      const body = z
        .object({
          columns: z.array(z.string().min(1)).min(1),
          required_columns: z.array(z.string()).default(['unique_id', 'full_name']),
          field_labels: z.record(z.string()).default({}),
          include_sample_row: z.boolean().default(true),
          student_id_prefix: z.string().trim().min(1).max(20).optional().default('SRN2026'),
          staff_id_prefix: z.string().trim().min(1).max(20).optional().default('EMP2026')
        })
        .parse(req.body);
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `INSERT INTO admission_form_configs (tenant_id, institution_id, columns, required_columns, field_labels, include_sample_row, student_id_prefix, staff_id_prefix, updated_by, updated_at)
           VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8,$9,now())
           ON CONFLICT (tenant_id, institution_id)
           DO UPDATE SET columns=EXCLUDED.columns, required_columns=EXCLUDED.required_columns,
             field_labels=EXCLUDED.field_labels, include_sample_row=EXCLUDED.include_sample_row,
             student_id_prefix=EXCLUDED.student_id_prefix, staff_id_prefix=EXCLUDED.staff_id_prefix,
             updated_by=EXCLUDED.updated_by, updated_at=now()
           RETURNING *`,
          [
            u.tenantId,
            id,
            JSON.stringify(body.columns),
            JSON.stringify(body.required_columns),
            JSON.stringify(body.field_labels),
            body.include_sample_row,
            body.student_id_prefix.toUpperCase(),
            body.staff_id_prefix.toUpperCase(),
            u.id
          ]
        );
        return { config: res.rows[0] };
      });
    }
  );

  // List admitted students/staff with filters + auto-generated unique SRN suffixes & Student Roll No
  app.get('/api/v1/admissions/students', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        personType: z.enum(['STUDENT', 'STAFF', 'ALL']).optional().default('STUDENT'),
        status: z.enum(['ACTIVE', 'INACTIVE', 'ALL']).optional().default('ACTIVE'),
        search: z.string().optional(),
        className: z.string().optional(),
        section: z.string().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      const conds = [`p.tenant_id = $1`, `p.institution_id = $2`];
      if (q.status === 'ACTIVE') conds.push(`p.is_active = TRUE`);
      else if (q.status === 'INACTIVE') conds.push(`p.is_active = FALSE`);
      if (q.personType !== 'ALL') {
        params.push(q.personType);
        conds.push(`p.person_type = $${params.length}`);
      }
      if (q.search?.trim()) {
        params.push(`%${q.search.trim().toLowerCase()}%`);
        conds.push(`(lower(p.full_name) LIKE $${params.length} OR lower(p.unique_id) LIKE $${params.length} OR lower(COALESCE(p.roll_no, '')) LIKE $${params.length})`);
      }
      if (q.className?.trim() && q.className !== 'ALL') {
        params.push(q.className.trim().toLowerCase());
        conds.push(`lower(COALESCE(p.class_name, '')) = $${params.length}`);
      }
      if (q.section?.trim() && q.section !== 'ALL') {
        params.push(q.section.trim().toLowerCase());
        conds.push(`lower(COALESCE(p.section, '')) = $${params.length}`);
      }
      const [res, classesRes, cfgRes, allIdsRes] = await Promise.all([
        client.query(
          `SELECT p.*,
                  u.full_name AS assigned_teacher_name
           FROM people p
           LEFT JOIN users u ON u.id = p.assigned_teacher_id
           WHERE ${conds.join(' AND ')}
           ORDER BY p.class_name ASC NULLS LAST, p.section ASC NULLS LAST, p.roll_no ASC NULLS LAST, p.full_name ASC
           LIMIT 500`,
          params
        ),
        client.query<{ class_name: string; section: string }>(
          `SELECT DISTINCT COALESCE(class_name, '') AS class_name, COALESCE(section, '') AS section
           FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
           ORDER BY class_name, section`,
          [u.tenantId, q.institutionId]
        ),
        client.query<{ student_id_prefix: string; staff_id_prefix: string }>(
          `SELECT COALESCE(student_id_prefix, 'SRN2026') AS student_id_prefix,
                  COALESCE(staff_id_prefix, 'EMP2026') AS staff_id_prefix
           FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1`,
          [u.tenantId, q.institutionId]
        ),
        client.query<{ person_type: string; unique_id: string }>(
          `SELECT person_type, unique_id FROM people WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        )
      ]);

      const studentPrefix = (cfgRes.rows[0]?.student_id_prefix || 'SRN2026').toUpperCase();
      const staffPrefix = (cfgRes.rows[0]?.staff_id_prefix || 'EMP2026').toUpperCase();

      const studentIds = allIdsRes.rows.filter((r) => r.person_type === 'STUDENT').map((r) => r.unique_id);
      const staffIds = allIdsRes.rows.filter((r) => r.person_type === 'STAFF').map((r) => r.unique_id);

      const classRollInfo =
        q.className?.trim() && q.className !== 'ALL'
          ? await computeNextClassRollNo(client, u.tenantId!, q.institutionId, q.className.trim(), q.section?.trim() && q.section !== 'ALL' ? q.section.trim() : '')
          : null;

      return {
        items: res.rows,
        grades: Array.from(new Set(classesRes.rows.map((r) => r.class_name).filter(Boolean))),
        divisions: Array.from(new Set(classesRes.rows.map((r) => r.section).filter(Boolean))),
        nextRollNo: classRollInfo?.nextRollNo ?? String(res.rows.filter((r) => r.person_type === 'STUDENT').length + 1).padStart(2, '0'),
        studentPrefix,
        staffPrefix,
        nextStudentSuffix: nextSuffixForIds(studentPrefix, studentIds, 101),
        nextStaffSuffix: nextSuffixForIds(staffPrefix, staffIds, 101)
      };
    });
  });

  // Real-time Next Sequential Roll No & SRN lookup when Class / Section changes on Admission form
  const nextRollHandler = async (req: any, reply: any) => {
    const q = z
      .object({
        institutionId: z.string().uuid().optional(),
        className: z.string().optional(),
        class: z.string().optional(),
        section: z.string().optional().default('')
      })
      .parse(req.query);
    const u = req.authUser!;
    const instId = q.institutionId || u.institutionId;
    if (!instId) {
      return reply.code(400).send({ error: 'INSTITUTION_REQUIRED', message: 'institutionId is required.' });
    }
    const cls = (q.className ?? q.class ?? '').trim();
    const sec = (q.section ?? '').trim();

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [cfgRes, allIdsRes] = await Promise.all([
        client.query<{ student_id_prefix: string; staff_id_prefix: string }>(
          `SELECT COALESCE(student_id_prefix, 'SRN2026') AS student_id_prefix,
                  COALESCE(staff_id_prefix, 'EMP2026') AS staff_id_prefix
           FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1`,
          [u.tenantId, instId]
        ),
        client.query<{ person_type: string; unique_id: string }>(
          `SELECT person_type, unique_id FROM people WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, instId]
        )
      ]);
      const studentPrefix = (cfgRes.rows[0]?.student_id_prefix || 'SRN2026').toUpperCase();
      const staffPrefix = (cfgRes.rows[0]?.staff_id_prefix || 'EMP2026').toUpperCase();
      const studentIds = allIdsRes.rows.filter((r) => r.person_type === 'STUDENT').map((r) => r.unique_id);
      const staffIds = allIdsRes.rows.filter((r) => r.person_type === 'STAFF').map((r) => r.unique_id);
      const nextStudentSuffix = nextSuffixForIds(studentPrefix, studentIds, 101);
      const nextStaffSuffix = nextSuffixForIds(staffPrefix, staffIds, 101);

      if (!cls) {
        return {
          className: '',
          section: sec,
          currentCount: 0,
          maxNumber: 0,
          nextNumber: 1,
          nextRollNo: '01',
          studentPrefix,
          staffPrefix,
          nextStudentSuffix,
          nextStaffSuffix,
          suggestedSrn: `${studentPrefix}${nextStudentSuffix}`
        };
      }

      const info = await computeNextClassRollNo(client, u.tenantId!, instId, cls, sec);
      return {
        className: cls,
        section: sec,
        ...info,
        studentPrefix,
        staffPrefix,
        nextStudentSuffix,
        nextStaffSuffix,
        suggestedSrn: `${studentPrefix}${nextStudentSuffix}`
      };
    });
  };
  app.get('/api/v1/admissions/next-roll-number', { preHandler: [authenticate] }, nextRollHandler);
  app.get('/api/v1/students/next-roll-number', { preHandler: [authenticate] }, nextRollHandler);

  // Manual Student OR Staff admission -> strict unique ID/SRN (no overwrite!), prefix enforcement, & auto-locked Student Roll No (none for Staff!)
  app.post('/api/v1/admissions/students', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        person_type: z.enum(['STUDENT', 'STAFF']).optional().default('STUDENT'),
        id_suffix: z.string().trim().max(40).optional().nullable(),
        unique_id: z.string().trim().min(2).max(60).optional().nullable(),
        roll_no: z.string().trim().max(30).optional().nullable(),
        full_name: z.string().trim().min(2).max(120).optional().nullable(),
        first_name: z.string().trim().max(60).optional().nullable(),
        middle_name: z.string().trim().max(60).optional().nullable(),
        last_name: z.string().trim().max(60).optional().nullable(),
        class_name: z.string().trim().max(40).optional().default(''),
        section: z.string().trim().max(20).optional().default(''),
        date_of_birth: z.string().optional().nullable(),
        gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
        blood_group: z.string().max(15).optional().nullable(),
        guardian_name: z.string().max(120).optional().nullable(),
        guardian_first_name: z.string().trim().max(60).optional().nullable(),
        guardian_middle_name: z.string().trim().max(60).optional().nullable(),
        guardian_last_name: z.string().trim().max(60).optional().nullable(),
        guardian_phone: z.string().max(30).optional().nullable(),
        phone: z.string().max(30).optional().nullable(),
        photo_url: z
          .string()
          .max(500_000, 'Photo is too large (max ~350 KB after compression).')
          .refine(
            (v) => !v || /^(https?:\/\/|\/|data:image\/(jpeg|jpg|png|webp);base64,)/i.test(v),
            'Invalid photo URL or image format.'
          )
          .optional()
          .nullable(),
        custom_data: z.record(z.any()).optional().default({})
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('*') && !u.permissions.has('admissions.create') && !u.permissions.has('users.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing admission creation permission.' });
    }

    const isStaff = body.person_type === 'STAFF';
    const rawFull = composeFullName(body.first_name, body.middle_name, body.last_name) || (body.full_name ?? '').trim();
    if (rawFull.length < 2) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'First Name and Last Name (minimum 2 characters) are required.' });
    }
    const parts = body.first_name
      ? {
          first: body.first_name.trim(),
          middle: String(body.middle_name ?? '').trim(),
          last: String(body.last_name ?? '').trim()
        }
      : splitFullNameParts(rawFull, 'three');
    const guardianFull = isStaff
      ? null
      : (composeFullName(body.guardian_first_name, body.guardian_middle_name, body.guardian_last_name) || (body.guardian_name?.trim() || null));
    const gParts = guardianFull
      ? body.guardian_first_name
        ? {
            first: body.guardian_first_name.trim(),
            middle: String(body.guardian_middle_name ?? '').trim(),
            last: String(body.guardian_last_name ?? '').trim()
          }
        : splitFullNameParts(guardianFull, 'three')
      : { first: null as string | null, middle: null as string | null, last: null as string | null };

    const dobCheck = normalizeDobToIso(body.date_of_birth);
    if (dobCheck.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: dobCheck.error });
    }
    const dob = dobCheck.iso;

    if (!isStaff && !body.class_name?.trim()) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Grade / Class is required for student admission.' });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cfgRes = await client.query<{ student_id_prefix: string; staff_id_prefix: string }>(
        `SELECT COALESCE(student_id_prefix, 'SRN2026') AS student_id_prefix,
                COALESCE(staff_id_prefix, 'EMP2026') AS staff_id_prefix
         FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1`,
        [u.tenantId, body.institution_id]
      );
      const activePrefix = isStaff
        ? (cfgRes.rows[0]?.staff_id_prefix || 'EMP2026').toUpperCase()
        : (cfgRes.rows[0]?.student_id_prefix || 'SRN2026').toUpperCase();

      let fullUniqueId = '';
      if (body.id_suffix && body.id_suffix.trim()) {
        const cleanSuffix = body.id_suffix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
        if (!cleanSuffix) {
          throw Object.assign(new Error(`Enter the remaining ID number after prefix "${activePrefix}".`), { statusCode: 400 });
        }
        fullUniqueId = cleanSuffix.startsWith(activePrefix) ? cleanSuffix : `${activePrefix}${cleanSuffix}`;
      } else if (body.unique_id && body.unique_id.trim()) {
        fullUniqueId = body.unique_id.trim().toUpperCase();
      } else {
        throw Object.assign(
          new Error(`Enter the remaining ${isStaff ? 'Staff ID' : 'SRN'} number after "${activePrefix}".`),
          { statusCode: 400 }
        );
      }

      // Atomic transaction advisory locks prevent race conditions on concurrent admissions for same class/section or SRN!
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`srn:${u.tenantId}:${body.institution_id}:${fullUniqueId}`]);
      if (!isStaff) {
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtext($1))`,
          [`roll:${u.tenantId}:${body.institution_id}:${body.class_name.trim().toLowerCase()}:${(body.section || '').trim().toLowerCase()}`]
        );
      }

      // Strict global uniqueness check on SRN / Staff ID within institution (never overwrite!)
      const dupId = await client.query<{ full_name: string; person_type: string }>(
        `SELECT full_name, person_type FROM people
         WHERE tenant_id = $1 AND institution_id = $2 AND lower(unique_id) = lower($3) LIMIT 1`,
        [u.tenantId, body.institution_id, fullUniqueId]
      );
      if (dupId.rowCount) {
        throw Object.assign(
          new Error(`${isStaff ? 'Staff ID' : 'SRN'} "${fullUniqueId}" is already assigned to ${dupId.rows[0].full_name}. IDs cannot repeat.`),
          { statusCode: 409 }
        );
      }

      const teacher = !isStaff
        ? await findClassTeacherFor(client, u.tenantId!, body.institution_id, body.class_name, body.section || null)
        : null;

      // Staff NEVER receive a Roll No; Students ALWAYS get a strict server-generated unique sequential Roll No!
      let rollNo: string | null = null;
      if (!isStaff) {
        const nextRoll = await computeNextClassRollNo(client, u.tenantId!, body.institution_id, body.class_name, body.section || '');
        rollNo = nextRoll.nextRollNo;
      }

      const pRes = await client.query(
        `INSERT INTO people (
           tenant_id, institution_id, unique_id, roll_no, person_type, full_name,
           first_name, middle_name, last_name,
           class_name, section, gender, date_of_birth, blood_group, phone,
           guardian_name, guardian_first_name, guardian_middle_name, guardian_last_name,
           guardian_phone, photo_url, custom_data,
           assigned_teacher_id, admission_date, admission_status, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23,CURRENT_DATE,'ACTIVE',$24)
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          fullUniqueId,
          rollNo,
          body.person_type,
          rawFull,
          parts.first || null,
          parts.middle || null,
          parts.last || null,
          body.class_name || null,
          body.section || null,
          body.gender ?? null,
          dob,
          body.blood_group ?? null,
          body.phone ?? null,
          guardianFull,
          isStaff ? null : (gParts.first || null),
          isStaff ? null : (gParts.middle || null),
          isStaff ? null : (gParts.last || null),
          isStaff ? null : (body.guardian_phone ?? null),
          body.photo_url ?? null,
          JSON.stringify(body.custom_data ?? {}),
          teacher?.id ?? null,
          u.id
        ]
      );
      const student = pRes.rows[0];
      // Ensure wallet row + permanent QR card exist for newly admitted person
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, holder_type, status)
         VALUES ($1,$2,$3,$4,'active') ON CONFLICT (tenant_id, person_id) DO NOTHING`,
        [u.tenantId, body.institution_id, student.id, isStaff ? 'STAFF' : 'STUDENT']
      );
      const cardExists = await client.query(
        `SELECT id FROM id_cards WHERE tenant_id = $1 AND person_id = $2 AND card_kind = 'PERMANENT' AND status = 'ACTIVE' LIMIT 1`,
        [u.tenantId, student.id]
      );
      if (!cardExists.rowCount) {
        const qr = generateCardQrToken({ uniqueId: student.unique_id, cardVersion: 1, cardKind: 'PERMANENT' });
        await client.query(
          `INSERT INTO id_cards (tenant_id, institution_id, person_id, unique_id, card_kind, card_version, error_correction, token_hash, status, issue_reason, issued_by, issued_by_name)
           VALUES ($1,$2,$3,$4,'PERMANENT',1,'H',$5,'ACTIVE','ADMISSION',$6,$7)`,
          [u.tenantId, body.institution_id, student.id, student.unique_id, qr.tokenHash, u.id, u.name]
        );
      }

      // Notify assigned class teacher via Bell inbox!
      if (teacher) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'STAFF','NORMAL',$5,$6,$7,'ADMISSION')`,
          [
            u.tenantId,
            body.institution_id,
            `New Student Admitted: ${student.full_name}`,
            `${student.full_name} (${student.unique_id}) was admitted to ${student.class_name}${student.section ? `-${student.section}` : ''} and assigned to your class roll.`,
            u.id,
            u.name,
            teacher.id
          ]
        );
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: isStaff ? 'STAFF_ADMITTED' : 'STUDENT_ADMITTED',
        entityType: 'people',
        entityId: student.id,
        newValue: { person_type: body.person_type, unique_id: student.unique_id, roll_no: rollNo, class: student.class_name, section: student.section, assigned_teacher: teacher?.full_name ?? null },
        ipAddress: req.ip
      });
      return { student: { ...student, assigned_teacher_name: teacher?.full_name ?? null } };
    });

    return reply.code(201).send(out);
  });

  // Download configured admission template CSV
  app.get('/api/v1/admissions/template', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    const csv = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cfgRes = await client.query('SELECT * FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1', [u.tenantId, institutionId]);
      const cols: string[] = cfgRes.rows[0]?.columns ?? DEFAULT_ADMISSION_COLS;
      const includeSample = cfgRes.rows[0]?.include_sample_row !== false;
      const lines = [cols.map(csvSafe).join(',')];
      if (includeSample) {
        const sample: Record<string, string> = {
          unique_id: 'SRN2026901',
          roll_no: '15',
          full_name: 'Aarav Sharma',
          class_name: 'X',
          section: 'A',
          date_of_birth: '2011-05-14',
          gender: 'MALE',
          blood_group: 'O+',
          guardian_name: 'Ramesh Sharma',
          guardian_phone: '9876543210',
          phone: '9876543210'
        };
        lines.push(cols.map((c) => csvSafe(sample[c] ?? '')).join(','));
      }
      return lines.join('\n');
    });
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="student-admission-template.csv"');
    return reply.send(csv);
  });

  // Export saved admitted students CSV
  app.get('/api/v1/admissions/export', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId, className, section } = z
      .object({
        institutionId: z.string().uuid(),
        className: z.string().optional(),
        section: z.string().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const csv = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cfgRes = await client.query('SELECT * FROM admission_form_configs WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1', [u.tenantId, institutionId]);
      const cols: string[] = cfgRes.rows[0]?.columns ?? DEFAULT_ADMISSION_COLS;
      const params: unknown[] = [u.tenantId, institutionId];
      const conds = [`p.tenant_id = $1`, `p.institution_id = $2`, `p.person_type = 'STUDENT'`, `p.is_active = TRUE`];
      if (className && className !== 'ALL') {
        params.push(className.toLowerCase());
        conds.push(`lower(COALESCE(p.class_name, '')) = $${params.length}`);
      }
      if (section && section !== 'ALL') {
        params.push(section.toLowerCase());
        conds.push(`lower(COALESCE(p.section, '')) = $${params.length}`);
      }
      const res = await client.query(
        `SELECT p.*, u.full_name AS assigned_teacher_name
         FROM people p LEFT JOIN users u ON u.id = p.assigned_teacher_id
         WHERE ${conds.join(' AND ')}
         ORDER BY p.class_name, p.section, p.roll_no, p.full_name`,
        params
      );
      const header = [...cols, 'assigned_class_teacher'].map(csvSafe).join(',');
      const lines = res.rows.map((r) => {
        const vals = cols.map((c) => {
          if (c === 'date_of_birth' && r[c]) return r[c] instanceof Date ? r[c].toISOString().slice(0, 10) : String(r[c]).slice(0, 10);
          return r[c] !== undefined ? r[c] : r.custom_data?.[c] ?? '';
        });
        vals.push(r.assigned_teacher_name ?? '');
        return vals.map(csvSafe).join(',');
      });
      return [header, ...lines].join('\n');
    });
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="student-admissions-roster.csv"');
    return reply.send(csv);
  });

  // Bulk import students from CSV/XLSX -> auto-assigns Class Teacher per class+division
  app.post('/api/v1/admissions/import', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('*') && !u.permissions.has('admissions.create') && !u.permissions.has('admissions.edit') && !u.permissions.has('users.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing admission import permission.' });
    }
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'FILE_REQUIRED', message: 'Upload a .csv or .xlsx file.' });
    const buf = await file.toBuffer();
    const fname = (file.filename || '').toLowerCase();

    let rows: Array<Record<string, string>> = [];
    if (fname.endsWith('.xlsx')) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      const sheet = wb.worksheets[0];
      if (!sheet) return reply.code(400).send({ error: 'EMPTY_FILE', message: 'Spreadsheet has no sheets.' });
      const headers: string[] = [];
      sheet.getRow(1).eachCell((cell, colNumber) => {
        headers[colNumber - 1] = String(cell.value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      });
      for (let r = 2; r <= sheet.rowCount; r++) {
        const obj: Record<string, string> = {};
        let hasAny = false;
        headers.forEach((h, i) => {
          const val = sheet.getRow(r).getCell(i + 1).value;
          const s = val instanceof Date ? val.toISOString().slice(0, 10) : String(val ?? '').trim();
          if (s) hasAny = true;
          obj[h] = s;
        });
        if (hasAny) rows.push(obj);
      }
    } else {
      rows = parseSimpleCsv(buf.toString('utf8'));
    }

    const summary = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      let imported = 0;
      let autoAssignedTeachers = 0;
      const errors: Array<{ row: number; reason: string }> = [];
      const stdKeys = new Set(['unique_id', 'srn', 'student_id', 'roll_no', 'full_name', 'name', 'class_name', 'class', 'grade', 'section', 'division', 'div', 'date_of_birth', 'dob', 'gender', 'blood_group', 'guardian_name', 'guardian_phone', 'phone', 'photo_url']);

      for (let i = 0; i < rows.length; i++) {
        const raw = rows[i];
        const uniqueId = (raw.unique_id || raw.srn || raw.student_id || '').trim().toUpperCase();
        const fullName = (raw.full_name || raw.name || '').trim();
        const className = (raw.class_name || raw.class || raw.grade || '').trim();
        const section = (raw.section || raw.division || raw.div || '').trim();
        if (!uniqueId || !fullName || !className) {
          errors.push({ row: i + 2, reason: 'Missing unique_id, full_name, or class_name' });
          continue;
        }
        const customData: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (!stdKeys.has(k) && v) customData[k] = v;
        }
        const teacher = await findClassTeacherFor(client, u.tenantId!, q.institutionId, className, section || null);
        if (teacher) autoAssignedTeachers++;
        const dobRaw = (raw.date_of_birth || raw.dob || '').trim();
        const dob = /^\d{4}-\d{2}-\d{2}$/.test(dobRaw) ? dobRaw : null;

        const pRes = await client.query(
          `INSERT INTO people (
             tenant_id, institution_id, unique_id, roll_no, person_type, full_name,
             class_name, section, gender, date_of_birth, blood_group, phone,
             guardian_name, guardian_phone, photo_url, custom_data, assigned_teacher_id,
             admission_date, admission_status, created_by
           ) VALUES ($1,$2,$3,$4,'STUDENT',$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$14,$15::jsonb,$16,CURRENT_DATE,'ACTIVE',$17)
           ON CONFLICT (tenant_id, institution_id, unique_id)
           DO UPDATE SET
             roll_no=COALESCE(EXCLUDED.roll_no, people.roll_no),
             full_name=EXCLUDED.full_name,
             class_name=EXCLUDED.class_name,
             section=EXCLUDED.section,
             assigned_teacher_id=COALESCE(EXCLUDED.assigned_teacher_id, people.assigned_teacher_id),
             custom_data=people.custom_data || EXCLUDED.custom_data,
             is_active=TRUE, updated_at=now()
           RETURNING id, unique_id`,
          [
            u.tenantId,
            q.institutionId,
            uniqueId,
            raw.roll_no || null,
            fullName,
            className,
            section || null,
            ['MALE', 'FEMALE', 'OTHER'].includes((raw.gender || '').toUpperCase()) ? raw.gender.toUpperCase() : null,
            dob,
            raw.blood_group ? raw.blood_group.trim().toUpperCase().replace(/\s+/g, '') : null,
            raw.phone || null,
            raw.guardian_name || null,
            raw.guardian_phone || null,
            raw.photo_url || null,
            JSON.stringify(customData),
            teacher?.id ?? null,
            u.id
          ]
        );
        const st = pRes.rows[0];
        await client.query(
          `INSERT INTO wallets (tenant_id, institution_id, person_id, holder_type, status)
           VALUES ($1,$2,$3,'STUDENT','active') ON CONFLICT (tenant_id, person_id) DO NOTHING`,
          [u.tenantId, q.institutionId, st.id]
        );
        imported++;
      }

      return { total_rows: rows.length, imported_count: imported, auto_assigned_teachers: autoAssignedTeachers, errors };
    });

    return reply.send(summary);
  });

  // Update admitted Student / Staff profile details (incl. soft deactivation / reactivation)
  app.patch('/api/v1/admissions/students/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        unique_id: z.string().trim().min(2).max(60).optional(),
        first_name: z.string().trim().min(1).max(60).optional(),
        middle_name: z.string().trim().max(60).optional().nullable(),
        last_name: z.string().trim().min(1).max(60).optional(),
        class_name: z.string().trim().max(40).optional(),
        section: z.string().trim().max(20).optional().nullable(),
        roll_no: z.string().trim().max(30).optional().nullable(),
        date_of_birth: z.string().optional().nullable(),
        gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
        blood_group: z.string().max(15).optional().nullable(),
        phone: z.string().max(30).optional().nullable(),
        guardian_first_name: z.string().trim().max(60).optional().nullable(),
        guardian_middle_name: z.string().trim().max(60).optional().nullable(),
        guardian_last_name: z.string().trim().max(60).optional().nullable(),
        guardian_phone: z.string().max(30).optional().nullable(),
        photo_url: z.string().max(500_000).optional().nullable(),
        custom_data: z.record(z.any()).optional(),
        is_active: z.boolean().optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('*') && !u.permissions.has('admissions.edit') && !u.permissions.has('admissions.create') && !u.permissions.has('users.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to edit student records.' });
    }

    const dobCheck = body.date_of_birth !== undefined ? normalizeDobToIso(body.date_of_birth) : null;
    if (dobCheck?.error) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: dobCheck.error });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return { code: 404 as const, message: 'Student record not found' };
      const old = oldRes.rows[0];
      if (u.allowedInstitutionIds && !u.allowedInstitutionIds.includes(old.institution_id)) {
        return { code: 403 as const, message: 'Not authorized for this institution unit.' };
      }

      const nextUnique = body.unique_id ? body.unique_id.trim().toUpperCase() : old.unique_id;
      if (nextUnique !== String(old.unique_id ?? '').toUpperCase()) {
        return { code: 400 as const, message: 'Existing Student/Staff ID is locked and cannot be modified.' };
      }

      const nextFirst = body.first_name !== undefined ? body.first_name.trim() : (old.first_name ?? '');
      const nextMiddle = body.middle_name !== undefined ? (body.middle_name?.trim() || '') : (old.middle_name ?? '');
      const nextLast = body.last_name !== undefined ? body.last_name.trim() : (old.last_name ?? '');
      const nextFull = composeFullName(nextFirst, nextMiddle, nextLast) || old.full_name;

      const isStaff = old.person_type === 'STAFF';
      const nextGFirst = isStaff ? null : (body.guardian_first_name !== undefined ? (body.guardian_first_name?.trim() || null) : old.guardian_first_name);
      const nextGMiddle = isStaff ? null : (body.guardian_middle_name !== undefined ? (body.guardian_middle_name?.trim() || null) : old.guardian_middle_name);
      const nextGLast = isStaff ? null : (body.guardian_last_name !== undefined ? (body.guardian_last_name?.trim() || null) : old.guardian_last_name);
      const nextGuardianFull = isStaff ? null : (composeFullName(nextGFirst, nextGMiddle, nextGLast) || old.guardian_name);

      const nextClass = body.class_name !== undefined ? body.class_name.trim() : old.class_name;
      const nextSection = body.section !== undefined ? (body.section?.trim() || null) : old.section;
      const classChanged =
        (nextClass || '').trim().toLowerCase() !== (old.class_name || '').trim().toLowerCase() ||
        (nextSection || '').trim().toLowerCase() !== (old.section || '').trim().toLowerCase();
      let nextRoll = isStaff ? null : (body.roll_no !== undefined ? (body.roll_no?.trim() || old.roll_no) : old.roll_no);
      if (!isStaff && nextClass) {
        if (classChanged && body.roll_no === undefined) {
          nextRoll = (await computeNextClassRollNo(client, u.tenantId!, old.institution_id, nextClass, nextSection || '')).nextRollNo;
        } else if (nextRoll) {
          const rollConflict = await client.query(
            `SELECT 1 FROM people
             WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
               AND lower(COALESCE(class_name,'')) = lower($3) AND lower(COALESCE(section,'')) = lower($4)
               AND lower(COALESCE(roll_no,'')) = lower($5) AND id <> $6 LIMIT 1`,
            [u.tenantId, old.institution_id, nextClass, nextSection || '', nextRoll, id]
          );
          if (rollConflict.rowCount) {
            nextRoll = (await computeNextClassRollNo(client, u.tenantId!, old.institution_id, nextClass, nextSection || '')).nextRollNo;
          }
        }
      }
      const teacher = !isStaff && nextClass
        ? await findClassTeacherFor(client, u.tenantId!, old.institution_id, nextClass, nextSection)
        : null;
      const nextActive = body.is_active !== undefined ? body.is_active : old.is_active;

      const upd = await client.query(
        `UPDATE people
         SET unique_id = $1,
             full_name = $2,
             first_name = $3,
             middle_name = $4,
             last_name = $5,
             class_name = $6,
             section = $7,
             roll_no = $8,
             date_of_birth = $9::date,
             gender = $10,
             blood_group = $11,
             phone = $12,
             guardian_name = $13,
             guardian_first_name = $14,
             guardian_middle_name = $15,
             guardian_last_name = $16,
             guardian_phone = $17,
             photo_url = $18,
             custom_data = $19::jsonb,
             assigned_teacher_id = $20,
             is_active = $21,
             admission_status = CASE WHEN $21 THEN 'ACTIVE' ELSE 'INACTIVE' END,
             updated_at = now()
         WHERE id = $22 AND tenant_id = $23
         RETURNING *`,
        [
          nextUnique,
          nextFull,
          nextFirst || null,
          nextMiddle || null,
          nextLast || null,
          nextClass || null,
          nextSection,
          nextRoll,
          dobCheck !== null ? dobCheck.iso : old.date_of_birth,
          body.gender !== undefined ? body.gender : old.gender,
          body.blood_group !== undefined ? (body.blood_group?.trim().toUpperCase() || null) : old.blood_group,
          body.phone !== undefined ? (body.phone?.trim() || null) : old.phone,
          nextGuardianFull,
          nextGFirst,
          nextGMiddle,
          nextGLast,
          isStaff ? null : (body.guardian_phone !== undefined ? (body.guardian_phone?.trim() || null) : old.guardian_phone),
          body.photo_url !== undefined ? (body.photo_url || null) : old.photo_url,
          JSON.stringify(body.custom_data !== undefined ? { ...(old.custom_data ?? {}), ...body.custom_data } : (old.custom_data ?? {})),
          teacher?.id ?? old.assigned_teacher_id,
          nextActive,
          id,
          u.tenantId
        ]
      );

      if (body.is_active !== undefined && body.is_active !== old.is_active) {
        const linkedUsers = await client.query<{ id: string }>(
          'UPDATE users SET is_active = $1 WHERE tenant_id = $2 AND linked_person_id = $3 RETURNING id',
          [nextActive, u.tenantId, id]
        );
        if (!nextActive && linkedUsers.rowCount) {
          await client.query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [linkedUsers.rows.map((r) => r.id)]);
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: old.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: body.is_active !== undefined && body.is_active !== old.is_active
          ? (nextActive ? 'STUDENT_REACTIVATED' : 'STUDENT_DEACTIVATED')
          : 'STUDENT_UPDATED',
        entityType: 'people',
        entityId: id,
        oldValue: { full_name: old.full_name, class_name: old.class_name, section: old.section, is_active: old.is_active },
        newValue: { full_name: nextFull, class_name: nextClass, section: nextSection, is_active: nextActive },
        ipAddress: req.ip
      });
      return { code: 200 as const, student: { ...upd.rows[0], assigned_teacher_name: teacher?.full_name ?? null } };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'ADMISSION_UPDATE_ERROR', message: out.message });
    return reply.send({ student: out.student });
  });

  // Soft Deactivate / Reactivate Student account (Deactivation requires reason + Admin password + audit trail)
  app.patch('/api/v1/admissions/students/:id/status', { preHandler: [authenticate] }, async (req, reply) => {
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
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('*') && !u.permissions.has('admissions.edit') && !u.permissions.has('users.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to change student account status.' });
    }
    if (!is_active && (!body.reason || body.reason.trim().length < 2)) {
      return reply.code(400).send({ error: 'REASON_REQUIRED', message: 'Deactivation reason is required.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT id, institution_id, person_type, class_name, section, roll_no, full_name, is_active FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return { code: 404 as const, message: 'Student not found' };
      const old = oldRes.rows[0];
      if (!is_active) {
        const pwCheck = await verifyActingAdminPassword(client, u, body.admin_password, req.ip);
        if (!pwCheck.ok) return { code: pwCheck.statusCode as 400 | 401, message: pwCheck.message };
      }
      let nextRoll = old.roll_no;
      if (is_active && old.person_type === 'STUDENT' && old.class_name && old.roll_no) {
        const conflict = await client.query(
          `SELECT 1 FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
             AND lower(COALESCE(class_name,'')) = lower($3) AND lower(COALESCE(section,'')) = lower($4)
             AND lower(COALESCE(roll_no,'')) = lower($5) AND id <> $6 LIMIT 1`,
          [u.tenantId, old.institution_id, old.class_name, old.section || '', old.roll_no, id]
        );
        if (conflict.rowCount) {
          nextRoll = (await computeNextClassRollNo(client, u.tenantId!, old.institution_id, old.class_name, old.section || '')).nextRollNo;
        }
      }
      const upd = await client.query(
        `UPDATE people
         SET is_active = $1, roll_no = $2,
             admission_status = CASE WHEN $1 THEN 'ACTIVE' ELSE 'INACTIVE' END,
             deactivation_reason = CASE WHEN $1 = FALSE THEN $5 ELSE NULL END,
             deactivation_notes = CASE WHEN $1 = FALSE THEN $6 ELSE NULL END,
             deactivated_at = CASE WHEN $1 = FALSE THEN now() ELSE NULL END,
             deactivated_by = CASE WHEN $1 = FALSE THEN $7::uuid ELSE NULL END,
             updated_at = now()
         WHERE id = $3 AND tenant_id = $4
         RETURNING *`,
        [is_active, nextRoll, id, u.tenantId, body.reason?.trim() || null, body.notes?.trim() || null, u.id]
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
        action: is_active ? 'STUDENT_REACTIVATED' : 'STUDENT_DEACTIVATED',
        entityType: 'people',
        entityId: id,
        oldValue: { is_active: old.is_active },
        newValue: {
          is_active,
          ...(is_active ? {} : { reason: body.reason?.trim(), notes: body.notes?.trim() || null, acting_admin: u.name })
        },
        ipAddress: req.ip
      });
      return { code: 200 as const, student: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'STUDENT_STATUS_ERROR', message: out.message });
    return reply.send({ student: out.student });
  });
}
