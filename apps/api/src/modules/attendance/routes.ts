import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeClassKey } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import {
  authenticate,
  canApproveWorkflow,
  canEditClassAttendance,
  canViewClass,
  isUnrestrictedClassUser,
  requirePermission
} from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { hashSecret, verifySecret } from '../../utils/crypto.js';

function hasAnyPerm(
  user: { isSuperAdmin: boolean; isTenantAdmin: boolean; permissions: Set<string> },
  perms: string[]
): boolean {
  if (user.isSuperAdmin || user.isTenantAdmin || user.permissions.has('*')) return true;
  return perms.some((p) => user.permissions.has(p));
}

export function registerAttendanceRoutes(app: FastifyInstance): void {
  // 1. Live role-aware Dashboard Overview (shared by Principal / Vice Principal / Teacher / Guard / Admin)
  app.get('/api/v1/dashboard/overview', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const today = q.date ?? new Date().toISOString().slice(0, 10);

    if (!u.tenantId) {
      return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant workspace required' });
    }

    const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [
        peopleStats,
        scanStats,
        passStats,
        leaveStats,
        unlockStats,
        alertStats,
        tempPassStats,
        recentAlerts,
        classesRes,
        rollStats
      ] = await Promise.all([
        client.query(
          `SELECT
             count(*) FILTER (WHERE person_type = 'STUDENT' AND is_active)::int AS total_students,
             count(*) FILTER (WHERE person_type = 'STAFF' AND is_active)::int AS total_staff
           FROM people WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT
             count(*) FILTER (WHERE status IN ('PRESENT', 'EXITED'))::int AS present_today,
             count(*) FILTER (WHERE status = 'LATE')::int AS late_today,
             count(*) FILTER (WHERE status = 'EXITED')::int AS exited_today
           FROM attendance_daily
           WHERE tenant_id = $1 AND institution_id = $2 AND attendance_date = $3::date`,
          [u.tenantId, q.institutionId, today]
        ),
        client.query(
          `SELECT
             count(*) FILTER (WHERE status = 'PENDING_CLASS')::int AS pending_class_passes,
             count(*) FILTER (WHERE status = 'PENDING_FINAL')::int AS pending_final_passes,
             count(*) FILTER (WHERE status = 'APPROVED')::int AS approved_passes
           FROM gate_pass_requests
           WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT count(*) FILTER (WHERE status IN ('PENDING', 'PENDING_PRINCIPAL'))::int AS pending_leaves
           FROM staff_leave_requests
           WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT count(*) FILTER (WHERE status = 'PENDING')::int AS pending_unlocks
           FROM class_unlock_requests
           WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT count(*) FILTER (WHERE is_read = FALSE)::int AS unread_alerts
           FROM app_alerts
           WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT count(*) FILTER (WHERE card_kind = 'TEMP_ONE_DAY' AND status = 'ACTIVE' AND returned_at IS NULL)::int AS unreturned_temp_passes
           FROM id_cards
           WHERE tenant_id = $1 AND institution_id = $2`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT id, alert_type, severity, title, message, is_read, created_at
           FROM app_alerts
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY created_at DESC LIMIT 8`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT DISTINCT TRIM(COALESCE(class_name, '') || CASE WHEN COALESCE(section, '') <> '' THEN '-' || section ELSE '' END) AS class_section
           FROM people
           WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active
             AND COALESCE(class_name, '') <> ''
           ORDER BY 1`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT
             count(*)::int AS rolls_today,
             count(*) FILTER (WHERE status = 'LOCKED')::int AS rolls_locked
           FROM class_rolls
           WHERE tenant_id = $1 AND institution_id = $2 AND roll_date = $3::date`,
          [u.tenantId, q.institutionId, today]
        )
      ]);

      return {
        date: today,
        people: peopleStats.rows[0],
        attendance: scanStats.rows[0],
        passes: passStats.rows[0],
        leaves: leaveStats.rows[0],
        unlocks: unlockStats.rows[0],
        alerts: alertStats.rows[0],
        tempPasses: tempPassStats.rows[0],
        rolls: rollStats.rows[0],
        classes: classesRes.rows.map((r) => r.class_section).filter(Boolean),
        recentAlerts: recentAlerts.rows
      };
    });

    return reply.send(data);
  });

  // 2. List distinct classes / sections for dropdowns
  app.get('/api/v1/attendance/classes', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['attendance.read', 'attendance.mark', 'attendance.unlock', 'settings.read'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Insufficient permission to view classes.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query<{ class_section: string; student_count: number }>(
        `WITH roster AS (
           SELECT
             TRIM(COALESCE(class_name, 'Unassigned') || CASE WHEN COALESCE(section, '') <> '' THEN '-' || section ELSE '' END) AS class_section,
             count(*)::int AS student_count
           FROM people
           WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active
           GROUP BY 1
         ),
         extras AS (
           SELECT class_section, 0::int AS student_count
           FROM custom_classes
           WHERE tenant_id = $1 AND institution_id = $2
         )
         SELECT class_section, max(student_count)::int AS student_count
         FROM (SELECT * FROM roster UNION ALL SELECT * FROM extras) u
         GROUP BY class_section
         ORDER BY class_section`,
        [u.tenantId, institutionId]
      );
      return res.rows;
    });
    const filtered =
      !isUnrestrictedClassUser(u) && (u.teacherScope === 'CLASS_TEACHER' || u.viewClasses.length > 0)
        ? items.filter((c) => canViewClass(u, c.class_section))
        : items;
    // Ensure assigned & view-only classes show even if 0 students enrolled yet
    if (!isUnrestrictedClassUser(u) && (u.teacherScope === 'CLASS_TEACHER' || u.viewClasses.length > 0)) {
      const presentKeys = new Set(filtered.map((c) => normalizeClassKey(c.class_section)));
      for (const cls of [...u.assignedClasses, ...u.viewClasses, ...u.activeSubClasses]) {
        if (cls && !presentKeys.has(normalizeClassKey(cls))) {
          filtered.push({ class_section: cls, student_count: 0 });
          presentKeys.add(normalizeClassKey(cls));
        }
      }
    }
    return {
      items: filtered,
      teacher_scope: u.teacherScope,
      assigned_classes: u.assignedClasses,
      view_classes: u.viewClasses,
      active_sub_classes: u.activeSubClasses
    };
  });

  // 2b. Create a new class/section (+ Add Class button)
  app.post('/api/v1/attendance/classes', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        class_section: z.string().trim().min(1).max(60)
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['settings.update', 'institutions.update', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can add new classes.' });
    }
    const clean = body.class_section.replace(/\s+/g, ' ').trim();
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `INSERT INTO custom_classes (tenant_id, institution_id, class_section, created_by)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, institution_id, class_section) DO UPDATE SET class_section = EXCLUDED.class_section
         RETURNING *`,
        [u.tenantId, body.institution_id, clean, u.id]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
  });

  // 2c. Rename / Edit a class/section across custom_classes, people, rolls, and leave requests
  app.patch('/api/v1/attendance/classes', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        old_class_section: z.string().trim().min(1).max(60),
        new_class_section: z.string().trim().min(1).max(60)
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['settings.update', 'institutions.update', 'attendance.unlock', 'admissions.edit'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can edit classes.' });
    }
    const oldClean = body.old_class_section.replace(/\s+/g, ' ').trim();
    const newClean = body.new_class_section.replace(/\s+/g, ' ').trim();
    const splitParts = newClean.includes('-') ? newClean.split('-') : [newClean, ''];
    const newClassName = splitParts[0].trim();
    const newSection = splitParts.slice(1).join('-').trim() || null;

    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(
        `INSERT INTO custom_classes (tenant_id, institution_id, class_section, created_by)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id, institution_id, class_section) DO NOTHING`,
        [u.tenantId, body.institution_id, newClean, u.id]
      );
      await client.query(
        `DELETE FROM custom_classes WHERE tenant_id = $1 AND institution_id = $2 AND class_section = $3 AND $3 <> $4`,
        [u.tenantId, body.institution_id, oldClean, newClean]
      );
      await client.query(
        `UPDATE people
         SET class_name = $1, section = $2, updated_at = now()
         WHERE tenant_id = $3 AND institution_id = $4 AND person_type = 'STUDENT'
           AND TRIM(COALESCE(class_name, 'Unassigned') || CASE WHEN COALESCE(section, '') <> '' THEN '-' || section ELSE '' END) = $5`,
        [newClassName, newSection, u.tenantId, body.institution_id, oldClean]
      );
      await client.query(
        `UPDATE class_rolls SET class_section = $1 WHERE tenant_id = $2 AND institution_id = $3 AND class_section = $4`,
        [newClean, u.tenantId, body.institution_id, oldClean]
      );
      await client.query(
        `UPDATE staff_leave_requests SET class_section = $1 WHERE tenant_id = $2 AND institution_id = $3 AND class_section = $4`,
        [newClean, u.tenantId, body.institution_id, oldClean]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'CLASS_RENAMED',
        entityType: 'custom_classes',
        newValue: { old_class_section: oldClean, new_class_section: newClean },
        ipAddress: req.ip
      });
    });

    return reply.send({ ok: true, old_class_section: oldClean, new_class_section: newClean });
  });

  // 3. Load / Create Class Attendance Roll pre-synced with today's live QR gate scans
  app.get('/api/v1/attendance/rolls', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        classSection: z.string().trim().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['attendance.read', 'attendance.mark', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing attendance permission.' });
    }
    const rollDate = q.date ?? new Date().toISOString().slice(0, 10);

    if (q.classSection && !canViewClass(u, q.classSection)) {
      return reply.code(403).send({ error: 'CLASS_FORBIDDEN', message: 'Not authorized for this class.' });
    }

    const rows = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId, rollDate];
      let clsFilter = '';
      if (q.classSection) {
        params.push(q.classSection);
        clsFilter = 'AND class_section = $4';
      }
      const res = await client.query(
        `SELECT * FROM class_rolls
         WHERE tenant_id = $1 AND institution_id = $2 AND roll_date = $3::date ${clsFilter}
         ORDER BY class_section, period_label`,
        params
      );
      if (!q.classSection && !isUnrestrictedClassUser(u) && u.teacherScope === 'CLASS_TEACHER') {
        return res.rows.filter((r) => canViewClass(u, r.class_section));
      }
      return res.rows;
    });
    return { items: rows };
  });

  app.get('/api/v1/attendance/rolls/sheet', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        classSection: z.string().trim().min(1),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        periodLabel: z.string().trim().min(1).max(40).default('MORNING')
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['attendance.read', 'attendance.mark', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing attendance permission.' });
    }
    if (!canViewClass(u, q.classSection)) {
      return reply.code(403).send({ error: 'CLASS_FORBIDDEN', message: 'Not authorized for this class.' });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rollRes = await client.query(
        `SELECT * FROM class_rolls
         WHERE tenant_id = $1 AND institution_id = $2 AND class_section = $3 AND roll_date = $4::date AND period_label = $5`,
        [u.tenantId, q.institutionId, q.classSection, q.date, q.periodLabel]
      );
      const roll = rollRes.rows[0] ?? null;

      // Active students in that class_section + live gate scan status for that date
      const studentsRes = await client.query(
        `SELECT
           p.id AS person_id, p.unique_id, p.full_name, p.class_name, p.section, p.guardian_phone,
           ad.status AS gate_status, ad.first_entry_at, ad.last_exit_at,
           cre.status AS roll_status, cre.remark
         FROM people p
         LEFT JOIN attendance_daily ad
           ON ad.tenant_id = p.tenant_id AND ad.institution_id = p.institution_id
          AND ad.person_id = p.id AND ad.attendance_date = $4::date
         LEFT JOIN class_roll_entries cre
           ON cre.roll_id = $5::uuid AND cre.person_id = p.id
         WHERE p.tenant_id = $1 AND p.institution_id = $2 AND p.person_type = 'STUDENT' AND p.is_active
           AND TRIM(COALESCE(p.class_name, 'Unassigned') || CASE WHEN COALESCE(p.section, '') <> '' THEN '-' || p.section ELSE '' END) = $3
         ORDER BY p.full_name ASC`,
        [u.tenantId, q.institutionId, q.classSection, q.date, roll?.id ?? null]
      );

      const entries = studentsRes.rows.map((r) => {
        const defaultStatus =
          r.roll_status ??
          (r.gate_status === 'LATE'
            ? 'LATE'
            : r.gate_status === 'PRESENT' || r.gate_status === 'EXITED'
              ? 'PRESENT'
              : 'ABSENT');
        return {
          person_id: r.person_id,
          unique_id: r.unique_id,
          full_name: r.full_name,
          guardian_phone: r.guardian_phone,
          gate_status: r.gate_status ?? 'NO_SCAN',
          first_entry_at: r.first_entry_at,
          last_exit_at: r.last_exit_at,
          status: defaultStatus as 'PRESENT' | 'LATE' | 'ABSENT' | 'ON_LEAVE',
          remark: r.remark ?? ''
        };
      });

      const unlockReqRes = roll
        ? await client.query(
            `SELECT * FROM class_unlock_requests WHERE roll_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 5`,
            [roll.id, u.tenantId]
          )
        : { rows: [] };

      const subRes = await client.query(
        `SELECT applicant_name, substitute_name, start_date, end_date
         FROM staff_leave_requests
         WHERE tenant_id = $1 AND institution_id = $2 AND status = 'APPROVED'
           AND class_section = $3 AND $4::date BETWEEN start_date AND end_date
           AND substitute_user_id IS NOT NULL
         ORDER BY reviewed_at DESC LIMIT 1`,
        [u.tenantId, q.institutionId, q.classSection, q.date]
      );

      return {
        roll,
        entries,
        unlockRequests: unlockReqRes.rows,
        can_edit: hasAnyPerm(u, ['attendance.mark', 'attendance.unlock']) && canEditClassAttendance(u, q.classSection),
        active_substitute: subRes.rows[0] ?? null
      };
    });

    return reply.send(out);
  });

  // 4. Save / Submit & Lock Class Attendance Roll (optionally validated by daily Class Access Code!)
  app.post('/api/v1/attendance/rolls/save', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        class_section: z.string().trim().min(1).max(80),
        roll_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        period_label: z.string().trim().min(1).max(40).default('MORNING'),
        notes: z.string().max(400).optional(),
        submit_and_lock: z.boolean().default(false),
        access_code: z.string().trim().optional(),
        entries: z
          .array(
            z.object({
              person_id: z.string().uuid(),
              status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'ON_LEAVE']),
              gate_scan_status: z.string().optional(),
              remark: z.string().max(200).optional()
            })
          )
          .min(1)
      })
      .parse(req.body);

    const u = req.authUser!;
    const permOk = hasAnyPerm(u, ['attendance.mark', 'attendance.unlock']);
    const classEditable = canEditClassAttendance(u, body.class_section);
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Strict class-teacher / non-class teacher enforcement:
      // Allow editing ONLY if (permOk && classEditable) OR user provides a valid daily class access code
      if (!permOk || !classEditable) {
        if (!body.access_code) {
          if (permOk && !classEditable) {
            return {
              code: 403 as const,
              message:
                u.teacherScope === 'NON_CLASS_VIEW_ALL'
                  ? 'Non-class teachers can view all classes, but cannot edit attendance unless assigned as an approved substitute or given a daily class access code.'
                  : 'Not authorized for this class.'
            };
          }
          return { code: 403 as const, message: 'Missing attendance.mark permission (or provide a valid daily class access code).' };
        }
        const codes = await client.query(
          `SELECT id, code_hash, expires_at FROM class_access_codes
           WHERE tenant_id = $1 AND institution_id = $2 AND class_section = $3
             AND valid_date = $4::date AND is_active = TRUE AND expires_at >= now()`,
          [u.tenantId, body.institution_id, body.class_section, body.roll_date]
        );
        let matchedId: string | null = null;
        for (const c of codes.rows) {
          if (await verifySecret(c.code_hash, body.access_code)) {
            matchedId = c.id;
            break;
          }
        }
        if (!matchedId) {
          return { code: 403 as const, message: 'Invalid or expired daily class access code.' };
        }
        await client.query('UPDATE class_access_codes SET used_count = used_count + 1 WHERE id = $1', [matchedId]);
      }

      const existingRes = await client.query(
        `SELECT * FROM class_rolls
         WHERE tenant_id = $1 AND institution_id = $2 AND class_section = $3 AND roll_date = $4::date AND period_label = $5`,
        [u.tenantId, body.institution_id, body.class_section, body.roll_date, body.period_label]
      );
      const existing = existingRes.rows[0];
      if (existing && existing.status === 'LOCKED' && !hasAnyPerm(u, ['attendance.unlock'])) {
        return { code: 409 as const, message: 'This class roll is LOCKED. Submit an Unlock Request to the Principal to edit.' };
      }

      const present = body.entries.filter((e) => e.status === 'PRESENT').length;
      const late = body.entries.filter((e) => e.status === 'LATE').length;
      const absent = body.entries.filter((e) => e.status === 'ABSENT').length;
      const leave = body.entries.filter((e) => e.status === 'ON_LEAVE').length;
      const nextStatus = body.submit_and_lock ? 'LOCKED' : 'SUBMITTED';

      const rollRes = await client.query(
        `INSERT INTO class_rolls (
           tenant_id, institution_id, class_section, roll_date, period_label,
           teacher_user_id, teacher_name, status, present_count, late_count, absent_count, leave_count,
           notes, submitted_at, locked_at
         ) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,now(),$14)
         ON CONFLICT (tenant_id, institution_id, class_section, roll_date, period_label)
         DO UPDATE SET
           teacher_user_id = EXCLUDED.teacher_user_id,
           teacher_name = EXCLUDED.teacher_name,
           status = EXCLUDED.status,
           present_count = EXCLUDED.present_count,
           late_count = EXCLUDED.late_count,
           absent_count = EXCLUDED.absent_count,
           leave_count = EXCLUDED.leave_count,
           notes = EXCLUDED.notes,
           submitted_at = now(),
           locked_at = CASE WHEN EXCLUDED.status = 'LOCKED' THEN now() ELSE class_rolls.locked_at END
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          body.class_section,
          body.roll_date,
          body.period_label,
          u.id,
          u.name,
          nextStatus,
          present,
          late,
          absent,
          leave,
          body.notes ?? null,
          body.submit_and_lock ? new Date().toISOString() : null
        ]
      );
      const roll = rollRes.rows[0];

      for (const e of body.entries) {
        await client.query(
          `INSERT INTO class_roll_entries (tenant_id, institution_id, roll_id, person_id, status, gate_scan_status, remark)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (roll_id, person_id)
           DO UPDATE SET status = EXCLUDED.status, gate_scan_status = EXCLUDED.gate_scan_status, remark = EXCLUDED.remark`,
          [u.tenantId, body.institution_id, roll.id, e.person_id, e.status, e.gate_scan_status ?? null, e.remark ?? null]
        );

        // Alert Principal if student scanned at gate (PRESENT/LATE) but Teacher marked ABSENT
        if (e.gate_scan_status && ['PRESENT', 'LATE', 'EXITED'].includes(e.gate_scan_status) && e.status === 'ABSENT') {
          await client.query(
            `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
             VALUES ($1,$2,'ENTERED_MISSING_IN_CLASS','CRITICAL',$3,$4,'class_rolls',$5)`,
            [
              u.tenantId,
              body.institution_id,
              `Entered gate but absent in ${body.class_section}`,
              `Student marked ABSENT in ${body.class_section} (${body.period_label}) despite gate scan status ${e.gate_scan_status}.`,
              roll.id
            ]
          );
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: body.submit_and_lock ? 'CLASS_ROLL_LOCKED' : 'CLASS_ROLL_SAVED',
        entityType: 'class_rolls',
        entityId: roll.id,
        newValue: { class_section: body.class_section, roll_date: body.roll_date, present, late, absent, leave },
        ipAddress: req.ip
      });

      return { code: 200 as const, roll };
    });

    if (result.code !== 200) return reply.code(result.code).send({ error: 'ROLL_ERROR', message: result.message });
    return reply.send(result.roll);
  });

  // 5. Daily Temporary Class Access Codes (Strictly Principal / Admin / Approval Routing Authority — NOT regular Teachers)
  app.get('/api/v1/attendance/access-codes', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const routed = await canApproveWorkflow(client, u, institutionId, ['ATTENDANCE_UNLOCK', 'STAFF_LEAVE']);
      if (!routed) return null;
      const res = await client.query(
        `SELECT id, class_section, valid_date, code_last4, expires_at, created_by_name, used_count, is_active, created_at
         FROM class_access_codes
         WHERE tenant_id = $1 AND institution_id = $2
         ORDER BY created_at DESC LIMIT 30`,
        [u.tenantId, institutionId]
      );
      return res.rows;
    });
    if (items === null) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Principal, Admin, or configured approvers can view/manage daily class access codes.' });
    }
    return { items };
  });

  app.post('/api/v1/attendance/access-codes', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        class_section: z.string().trim().min(1).max(80),
        valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        expires_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).default('18:00'),
        assigned_user_id: z.string().uuid().optional().nullable()
      })
      .parse(req.body);
    const u = req.authUser!;
    const plainCode = crypto.randomInt(100000, 999999).toString();
    const codeHash = await hashSecret(plainCode);
    const expiresAt = new Date(`${body.valid_date}T${body.expires_time}:00`);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const routed = await canApproveWorkflow(client, u, body.institution_id, ['ATTENDANCE_UNLOCK', 'STAFF_LEAVE']);
      if (!routed) return null;
      const res = await client.query(
        `INSERT INTO class_access_codes (tenant_id, institution_id, class_section, valid_date, code_hash, code_last4, expires_at, created_by, created_by_name)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9)
         RETURNING id, class_section, valid_date, code_last4, expires_at, created_by_name, is_active`,
        [u.tenantId, body.institution_id, body.class_section, body.valid_date, codeHash, plainCode.slice(-4), expiresAt.toISOString(), u.id, u.name]
      );
      let deliveredToName: string | null = null;
      if (body.assigned_user_id) {
        const subRes = await client.query<{ full_name: string }>(
          'SELECT full_name FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1',
          [body.assigned_user_id, u.tenantId]
        );
        deliveredToName = subRes.rows[0]?.full_name ?? null;
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'STAFF','URGENT',$5,$6,$7,'SUBSTITUTE_CODE')`,
          [
            u.tenantId,
            body.institution_id,
            `Class Access Code for ${body.class_section}`,
            `Your one-time substitute attendance code for ${body.class_section} on ${body.valid_date} is ${plainCode}. Valid until ${body.expires_time}.`,
            u.id,
            u.name,
            body.assigned_user_id
          ]
        );
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'CLASS_ACCESS_CODE_ISSUED',
        entityType: 'class_access_codes',
        entityId: res.rows[0].id,
        newValue: { class_section: body.class_section, valid_date: body.valid_date, expires_at: expiresAt.toISOString(), sent_to: deliveredToName },
        ipAddress: req.ip
      });
      return { ...res.rows[0], delivered_to: deliveredToName };
    });
    if (!out) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Principal, Admin, or configured approvers can generate daily class access codes.' });
    }

    if (body.assigned_user_id) {
      const { CHANNELS, publishEvent } = await import('../../db/redis.js');
      void publishEvent(CHANNELS.ALERT_CREATED, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        kind: 'SUBSTITUTE_CODE_SENT',
        recipientUserId: body.assigned_user_id
      });
    }

    return reply.code(201).send({ ...out, plain_code: plainCode });
  });

  app.post('/api/v1/attendance/access-codes/:id/revoke', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['attendance.unlock', 'leave.substitute_assign', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Insufficient permission.' });
    }
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query('UPDATE class_access_codes SET is_active = FALSE WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
    });
    return reply.send({ ok: true });
  });

  // 6. Unlock Requests for Locked Rolls (Teacher asks -> Principal approves/rejects)
  app.get('/api/v1/attendance/unlock-requests', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['attendance.read', 'attendance.mark', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT ur.*, cr.class_section, cr.roll_date, cr.period_label
         FROM class_unlock_requests ur
         JOIN class_rolls cr ON cr.id = ur.roll_id
         WHERE ur.tenant_id = $1 AND ur.institution_id = $2
         ORDER BY CASE WHEN ur.status = 'PENDING' THEN 0 ELSE 1 END, ur.created_at DESC`,
        [u.tenantId, institutionId]
      );
      return res.rows;
    });
    const filtered =
      !isUnrestrictedClassUser(u) && u.teacherScope === 'CLASS_TEACHER'
        ? items.filter((r) => canViewClass(u, r.class_section))
        : items;
    return { items: filtered };
  });

  app.post('/api/v1/attendance/rolls/:rollId/unlock-request', { preHandler: [authenticate] }, async (req, reply) => {
    const { rollId } = req.params as { rollId: string };
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rRes = await client.query('SELECT * FROM class_rolls WHERE id = $1 AND tenant_id = $2', [rollId, u.tenantId]);
      if (!rRes.rowCount) return null;
      const roll = rRes.rows[0];
      const ins = await client.query(
        `INSERT INTO class_unlock_requests (tenant_id, institution_id, roll_id, requested_by, requested_by_name, reason)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [u.tenantId, roll.institution_id, rollId, u.id, u.name, reason]
      );
      return ins.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Class roll not found' });
    return reply.code(201).send(out);
  });

  app.post('/api/v1/attendance/unlock-requests/:id/decide', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ decision: z.enum(['APPROVED', 'REJECTED']), review_note: z.string().max(300).optional() })
      .parse(req.body);
    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const urRes = await client.query('SELECT * FROM class_unlock_requests WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!urRes.rowCount) return null;
      const ur = urRes.rows[0];
      const routed = await canApproveWorkflow(client, u, ur.institution_id, ['ATTENDANCE_UNLOCK']);
      if (!routed) return { forbidden: true as const };
      const upd = await client.query(
        `UPDATE class_unlock_requests
         SET status = $1, reviewed_by = $2, reviewed_by_name = $3, review_note = $4, reviewed_at = now()
         WHERE id = $5 AND tenant_id = $6 RETURNING *`,
        [body.decision, u.id, u.name, body.review_note ?? null, id, u.tenantId]
      );
      if (body.decision === 'APPROVED') {
        await client.query(`UPDATE class_rolls SET status = 'SUBMITTED' WHERE id = $1 AND tenant_id = $2`, [ur.roll_id, u.tenantId]);
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: `CLASS_UNLOCK_${body.decision}`,
        entityType: 'class_unlock_requests',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return upd.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Unlock request not found' });
    if ('forbidden' in out && out.forbidden) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Principal or Admin-configured Approval Routing roles can unlock rolls.' });
    }
    return reply.send(out);
  });
}
