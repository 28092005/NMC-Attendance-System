import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeClassKey } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requirePermission } from '../../plugins/auth.js';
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
        config: raw ?? {
          columns: DEFAULT_ADMISSION_COLS,
          required_columns: DEFAULT_REQUIRED_COLS,
          field_labels: STANDARD_LABELS,
          include_sample_row: true
        },
        customFields: admissionCustomFields,
        classTeachers: teacherRes.rows
      };
    });
  });

  // Save admission form & Excel setup
  app.put(
    '/api/v1/institutions/:id/admission-config',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = z
        .object({
          columns: z.array(z.string().min(1)).min(1),
          required_columns: z.array(z.string()).default(['unique_id', 'full_name']),
          field_labels: z.record(z.string()).default({}),
          include_sample_row: z.boolean().default(true)
        })
        .parse(req.body);
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `INSERT INTO admission_form_configs (tenant_id, institution_id, columns, required_columns, field_labels, include_sample_row, updated_by, updated_at)
           VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,now())
           ON CONFLICT (tenant_id, institution_id)
           DO UPDATE SET columns=EXCLUDED.columns, required_columns=EXCLUDED.required_columns,
             field_labels=EXCLUDED.field_labels, include_sample_row=EXCLUDED.include_sample_row,
             updated_by=EXCLUDED.updated_by, updated_at=now()
           RETURNING *`,
          [
            u.tenantId,
            id,
            JSON.stringify(body.columns),
            JSON.stringify(body.required_columns),
            JSON.stringify(body.field_labels),
            body.include_sample_row,
            u.id
          ]
        );
        return { config: res.rows[0] };
      });
    }
  );

  // List admitted students with filters (name / SRN / roll_no / grade / division) + auto-assigned Class Teacher
  app.get('/api/v1/admissions/students', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        search: z.string().optional(),
        className: z.string().optional(),
        section: z.string().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      const conds = [`p.tenant_id = $1`, `p.institution_id = $2`, `p.person_type = 'STUDENT'`, `p.is_active = TRUE`];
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
      const res = await client.query(
        `SELECT p.*,
                u.full_name AS assigned_teacher_name
         FROM people p
         LEFT JOIN users u ON u.id = p.assigned_teacher_id
         WHERE ${conds.join(' AND ')}
         ORDER BY p.class_name ASC NULLS LAST, p.section ASC NULLS LAST, p.roll_no ASC NULLS LAST, p.full_name ASC
         LIMIT 500`,
        params
      );
      const classesRes = await client.query<{ class_name: string; section: string }>(
        `SELECT DISTINCT COALESCE(class_name, '') AS class_name, COALESCE(section, '') AS section
         FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
         ORDER BY class_name, section`,
        [u.tenantId, q.institutionId]
      );
      return {
        items: res.rows,
        grades: Array.from(new Set(classesRes.rows.map((r) => r.class_name).filter(Boolean))),
        divisions: Array.from(new Set(classesRes.rows.map((r) => r.section).filter(Boolean))),
        nextRollNo: String(res.rows.length + 1).padStart(2, '0')
      };
    });
  });

  // Manual student admission -> auto-assigns existing Class Teacher for grade + division
  app.post('/api/v1/admissions/students', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        unique_id: z.string().trim().min(2).max(60),
        roll_no: z.string().trim().max(30).optional().nullable(),
        full_name: z.string().trim().min(2).max(120),
        class_name: z.string().trim().min(1).max(40),
        section: z.string().trim().max(20).optional().default(''),
        date_of_birth: z.string().optional().nullable(),
        gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
        blood_group: z.string().max(15).optional().nullable(),
        guardian_name: z.string().max(120).optional().nullable(),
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
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('cards.issue') && !u.permissions.has('users.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing admission permission.' });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const teacher = await findClassTeacherFor(client, u.tenantId!, body.institution_id, body.class_name, body.section || null);
      const dob = body.date_of_birth && /^\d{4}-\d{2}-\d{2}$/.test(body.date_of_birth) ? body.date_of_birth : null;

      // Roll number uniqueness check (or auto-generate next unique Roll No per org/class)
      let rollNo = (body.roll_no ?? '').trim();
      if (rollNo) {
        const dupRoll = await client.query(
          `SELECT unique_id, full_name FROM people
           WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE
             AND lower(COALESCE(class_name,'')) = lower($3)
             AND lower(COALESCE(section,'')) = lower($4)
             AND lower(COALESCE(roll_no,'')) = lower($5)
             AND upper(unique_id) <> upper($6) LIMIT 1`,
          [u.tenantId, body.institution_id, body.class_name, body.section || '', rollNo, body.unique_id]
        );
        if (dupRoll.rowCount) {
          throw Object.assign(
            new Error(`Roll No "${rollNo}" is already used by ${dupRoll.rows[0].full_name} (${dupRoll.rows[0].unique_id}) in ${body.class_name}${body.section ? `-${body.section}` : ''}.`),
            { statusCode: 409 }
          );
        }
      } else {
        const cntRes = await client.query<{ next_num: number }>(
          `SELECT COALESCE(MAX(NULLIF(regexp_replace(roll_no, '\\D', '', 'g'), '')::int), 0) + 1 AS next_num
           FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT'
             AND lower(COALESCE(class_name,'')) = lower($3) AND lower(COALESCE(section,'')) = lower($4)`,
          [u.tenantId, body.institution_id, body.class_name, body.section || '']
        );
        rollNo = String(cntRes.rows[0].next_num).padStart(2, '0');
      }

      const pRes = await client.query(
        `INSERT INTO people (
           tenant_id, institution_id, unique_id, roll_no, person_type, full_name,
           class_name, section, gender, date_of_birth, blood_group, phone,
           guardian_name, guardian_phone, photo_url, custom_data,
           assigned_teacher_id, admission_date, admission_status, created_by
         ) VALUES ($1,$2,$3,$4,'STUDENT',$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$14,$15::jsonb,$16,CURRENT_DATE,'ACTIVE',$17)
         ON CONFLICT (tenant_id, institution_id, unique_id)
         DO UPDATE SET
           roll_no=EXCLUDED.roll_no, full_name=EXCLUDED.full_name, class_name=EXCLUDED.class_name,
           section=EXCLUDED.section, gender=COALESCE(EXCLUDED.gender, people.gender),
           date_of_birth=COALESCE(EXCLUDED.date_of_birth, people.date_of_birth),
           blood_group=COALESCE(EXCLUDED.blood_group, people.blood_group),
           phone=COALESCE(EXCLUDED.phone, people.phone),
           guardian_name=COALESCE(EXCLUDED.guardian_name, people.guardian_name),
           guardian_phone=COALESCE(EXCLUDED.guardian_phone, people.guardian_phone),
           photo_url=COALESCE(EXCLUDED.photo_url, people.photo_url),
           custom_data=people.custom_data || EXCLUDED.custom_data,
           assigned_teacher_id=COALESCE(EXCLUDED.assigned_teacher_id, people.assigned_teacher_id),
           is_active=TRUE, updated_at=now()
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          body.unique_id.toUpperCase(),
          rollNo || null,
          body.full_name,
          body.class_name,
          body.section || null,
          body.gender ?? null,
          dob,
          body.blood_group ?? null,
          body.phone ?? null,
          body.guardian_name ?? null,
          body.guardian_phone ?? null,
          body.photo_url ?? null,
          JSON.stringify(body.custom_data ?? {}),
          teacher?.id ?? null,
          u.id
        ]
      );
      const student = pRes.rows[0];
      // Ensure wallet row + permanent QR card exist for newly admitted student
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, holder_type, status)
         VALUES ($1,$2,$3,'STUDENT','active') ON CONFLICT (tenant_id, person_id) DO NOTHING`,
        [u.tenantId, body.institution_id, student.id]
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
        action: 'STUDENT_ADMITTED',
        entityType: 'people',
        entityId: student.id,
        newValue: { unique_id: student.unique_id, class: student.class_name, section: student.section, assigned_teacher: teacher?.full_name ?? null },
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
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('cards.issue') && !u.permissions.has('users.manage')) {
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
            raw.blood_group || null,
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
}
