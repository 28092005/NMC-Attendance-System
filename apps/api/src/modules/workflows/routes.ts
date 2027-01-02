import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeClassKey } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { authenticate, canApproveWorkflow, canViewClass, isUnrestrictedClassUser } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';

function hasAnyPerm(
  user: { isSuperAdmin: boolean; isTenantAdmin: boolean; permissions: Set<string> },
  perms: string[]
): boolean {
  if (user.isSuperAdmin || user.isTenantAdmin || user.permissions.has('*')) return true;
  return perms.some((p) => user.permissions.has(p));
}

function buildPersonClassLabel(className: string | null | undefined, section: string | null | undefined): string {
  const c = (className ?? '').trim();
  const s = (section ?? '').trim();
  if (!c) return '';
  return s ? `${c}-${s}` : c;
}

export function registerWorkflowRoutes(app: FastifyInstance): void {
  // ===== 0. MY WORKFLOW CAPABILITIES (Dynamic permissions + Admin-configured Approval Routes) =====
  app.get('/api/v1/me/workflow-capabilities', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [routedPasses, routedLeaves, routedUnlock, routedTemp] = await Promise.all([
        canApproveWorkflow(client, u, institutionId, ['GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY']),
        canApproveWorkflow(client, u, institutionId, ['STAFF_LEAVE', 'HALF_DAY_LEAVE']),
        canApproveWorkflow(client, u, institutionId, ['ATTENDANCE_UNLOCK']),
        canApproveWorkflow(client, u, institutionId, ['TEMP_CARD_ISSUE'])
      ]);
      const isAdminRole =
        u.isSuperAdmin ||
        u.isTenantAdmin ||
        u.isUnitAdmin ||
        u.permissions.has('*') ||
        u.roleCodes.some((c) => /^(PRINCIPAL|VICE_PRINCIPAL|HEAD|DIRECTOR)$/i.test(c));
      return {
        canApprovePasses: routedPasses,
        canApproveLeaves: routedLeaves,
        canUnlockAttendance: routedUnlock,
        canIssueTempCards: routedTemp,
        isUnrestrictedAdmin: isAdminRole
      };
    });
  });

  // ===== 1. GATE PASS REQUESTS & MULTI-STEP APPROVALS =====
  app.get('/api/v1/gate-passes', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        status: z.string().optional(),
        personId: z.string().uuid().optional(),
        classSection: z.string().trim().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const isGuard = hasAnyPerm(u, ['passes.forgotten_issue', 'cards.temp_issue', 'scanner.gate_exit']);
    const canSeeClass = hasAnyPerm(u, ['passes.approve_class']);
    const isRoutedApprover = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) =>
      canApproveWorkflow(client, u, q.institutionId, ['GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY'])
    );
    const canSeeAll = isGuard || isRoutedApprover || canSeeClass;
    if (!canSeeAll && !hasAnyPerm(u, ['passes.request'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing gate pass permission.' });
    }

    // Strict class-teacher check (Teachers with Reports & Notices must NEVER bypass class isolation)
    const restrictToTeacherClasses =
      !isUnrestrictedClassUser(u) && !isGuard && !isRoutedApprover && u.teacherScope === 'CLASS_TEACHER';

    if (restrictToTeacherClasses && q.classSection && !canViewClass(u, q.classSection)) {
      return reply.code(403).send({ error: 'CLASS_FORBIDDEN', message: 'Not authorized for this class.' });
    }

    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      let where = 'gp.tenant_id = $1 AND gp.institution_id = $2';
      if (q.status && q.status !== 'ALL') {
        const st = q.status.toUpperCase();
        if (st === 'APPROVED') {
          // Display all Principal-approved gate passes (including those later checked out)
          where += ` AND gp.status IN ('APPROVED', 'CHECKED_OUT')`;
        } else if (st === 'PENDING_FINAL' || st === 'PENDING_CLASS') {
          // Principal handles all pending gate passes directly
          where += ` AND gp.status IN ('PENDING_FINAL', 'PENDING_CLASS')`;
        } else {
          params.push(st);
          where += ` AND gp.status = $${params.length}`;
        }
      }
      if (!canSeeAll) {
        if (u.linkedPersonId) {
          params.push(u.linkedPersonId);
          params.push(u.id);
          where += ` AND (gp.person_id = $${params.length - 1} OR gp.requested_by = $${params.length})`;
        } else {
          params.push(u.id);
          where += ` AND gp.requested_by = $${params.length}`;
        }
      } else if (q.personId) {
        params.push(q.personId);
        where += ` AND gp.person_id = $${params.length}`;
      }
      const res = await client.query(
        `SELECT gp.*, p.full_name AS person_name, p.unique_id, p.person_type, p.class_name, p.section
         FROM gate_pass_requests gp
         JOIN people p ON p.id = gp.person_id
         WHERE ${where}
         ORDER BY
           CASE gp.status
             WHEN 'PENDING_CLASS' THEN 0
             WHEN 'PENDING_FINAL' THEN 1
             WHEN 'APPROVED' THEN 2
             ELSE 3
           END,
           gp.created_at DESC
         LIMIT 200`,
        params
      );
      let rows = res.rows;
      if (restrictToTeacherClasses) {
        const allowedKeys = new Set([...u.assignedClasses, ...u.activeSubClasses].map(normalizeClassKey));
        rows = rows.filter((r) => {
          if (r.requested_by === u.id) return true;
          const label = buildPersonClassLabel(r.class_name, r.section);
          return label && allowedKeys.has(normalizeClassKey(label));
        });
      }
      if (q.classSection) {
        const target = normalizeClassKey(q.classSection);
        rows = rows.filter((r) => normalizeClassKey(buildPersonClassLabel(r.class_name, r.section)) === target);
      }
      return rows;
    });
    return { items };
  });

  app.post('/api/v1/gate-passes', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        person_id: z.string().uuid().optional(),
        pass_type: z.enum(['HALF_DAY', 'EARLY_EXIT', 'MEDICAL', 'EMERGENCY', 'OFFICIAL', 'OTHER']).default('EARLY_EXIT'),
        other_reason: z.string().trim().max(120).optional().nullable(),
        reason: z.string().trim().min(3).max(400),
        requested_exit_at: z.string(),
        expected_return_at: z.string().optional().nullable(),
        guardian_contact: z.string().max(30).optional().nullable()
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['passes.request', 'passes.approve_class', 'passes.approve_final', 'cards.temp_issue'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to request gate passes.' });
    }

    const targetPersonId = body.person_id ?? u.linkedPersonId;
    if (!targetPersonId) {
      return reply.code(400).send({ error: 'PERSON_REQUIRED', message: 'Please select a student or staff member.' });
    }

    // Enforce admin-configured advance notice days for non-emergency Parent requests
    const isEmergency = body.pass_type === 'MEDICAL' || body.pass_type === 'EMERGENCY';
    const isParentRequester = Boolean(u.linkedPersonId) || u.roleCodes.some((c) => /PARENT/i.test(c));
    if (isParentRequester && !isEmergency) {
      const ruleRes = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const s = await client.query<{ gate_pass_rules: any }>(
          'SELECT gate_pass_rules FROM institution_settings WHERE tenant_id = $1 AND institution_id = $2 ORDER BY version DESC LIMIT 1',
          [u.tenantId, body.institution_id]
        );
        return s.rows[0]?.gate_pass_rules ?? {};
      });
      const reqDays =
        body.pass_type === 'HALF_DAY'
          ? Number(ruleRes.planned_half_day_advance_days ?? 0)
          : Number(ruleRes.parent_leave_advance_days ?? ruleRes.planned_half_day_advance_days ?? 0);
      if (reqDays > 0) {
        const reqDate = new Date(body.requested_exit_at);
        const now = new Date();
        const diffDays = (reqDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000);
        if (diffDays < reqDays - 0.1) {
          return reply.code(400).send({
            error: 'ADVANCE_NOTICE_REQUIRED',
            message: `Parents must submit ${body.pass_type === 'HALF_DAY' ? 'planned half-day' : 'leave'} requests at least ${reqDays} day(s) in advance (unless sick/emergency).`
          });
        }
      }
    }

    // All gate pass requests (students & staff/teachers) go directly to Principal final approval
    const initialStatus = 'PENDING_FINAL';

    const outcome = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const canApprovePasses = await canApproveWorkflow(client, u, body.institution_id, ['GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY']);
      if (!isUnrestrictedClassUser(u) && !canApprovePasses && u.teacherScope === 'CLASS_TEACHER') {
        const pRes = await client.query<{ person_type: string; class_name: string | null; section: string | null }>(
          'SELECT person_type, class_name, section FROM people WHERE id = $1 AND tenant_id = $2',
          [targetPersonId, u.tenantId]
        );
        if (!pRes.rowCount) {
          return { code: 404 as const, message: 'Student not found in your unit.' };
        }
        if (pRes.rows[0].person_type !== 'STUDENT') {
          return { code: 403 as const, message: 'Class Teachers can only request gate passes for students in their assigned class(es).' };
        }
        const cls = buildPersonClassLabel(pRes.rows[0].class_name, pRes.rows[0].section);
        const editableSet = new Set([...u.assignedClasses, ...u.activeSubClasses].map(normalizeClassKey));
        if (!cls || !editableSet.has(normalizeClassKey(cls))) {
          return {
            code: 403 as const,
            message: `Not authorized for ${cls || 'other class'}. You can only submit gate passes for: ${[...u.assignedClasses, ...u.activeSubClasses].join(', ') || 'None'}.`
          };
        }
      }
      const ins = await client.query(
        `INSERT INTO gate_pass_requests (
           tenant_id, institution_id, person_id, requested_by, requested_by_name,
           pass_type, other_reason, reason, requested_exit_at, expected_return_at, guardian_contact, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          targetPersonId,
          u.id,
          u.name,
          body.pass_type,
          body.other_reason ?? null,
          body.reason,
          new Date(body.requested_exit_at).toISOString(),
          body.expected_return_at ? new Date(body.expected_return_at).toISOString() : null,
          body.guardian_contact ?? null,
          initialStatus
        ]
      );
      await client.query(
        `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
         VALUES ($1,$2,'GATE_PASS_REQUESTED',$3,$4,$5,'gate_pass_requests',$6)`,
        [
          u.tenantId,
          body.institution_id,
          body.pass_type === 'EMERGENCY' ? 'CRITICAL' : 'INFO',
          `New ${body.pass_type.replace('_', ' ')} Gate Pass`,
          `${u.name} requested a gate pass: ${body.reason}`,
          ins.rows[0].id
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'GATE_PASS_REQUESTED',
        entityType: 'gate_pass_requests',
        entityId: ins.rows[0].id,
        newValue: { pass_type: body.pass_type, person_id: targetPersonId },
        ipAddress: req.ip
      });
      return { code: 201 as const, row: ins.rows[0] };
    });
    if (outcome.code !== 201) {
      return reply.code(outcome.code).send({ error: 'CLASS_FORBIDDEN', message: outcome.message });
    }
    return reply.code(201).send(outcome.row);
  });

  app.post('/api/v1/gate-passes/:id/action', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        action: z.enum(['APPROVE_CLASS', 'APPROVE_FINAL', 'REJECT', 'CHECK_OUT', 'CANCEL']),
        note: z.string().max(300).optional(),
        scheduled_exit_at: z.string().optional().nullable()
      })
      .parse(req.body);
    const u = req.authUser!;

    const needed: Record<string, string[]> = {
      APPROVE_CLASS: ['passes.approve_class', 'passes.approve_final'],
      APPROVE_FINAL: ['passes.approve_final'],
      REJECT: ['passes.approve_class', 'passes.approve_final'],
      CHECK_OUT: ['scanner.gate_exit', 'passes.forgotten_issue', 'passes.approve_final'],
      CANCEL: ['passes.request', 'passes.approve_final']
    };
    const isRouteCapableAction = body.action === 'APPROVE_CLASS' || body.action === 'APPROVE_FINAL' || body.action === 'REJECT';
    const hasNonRoutePerm = !isRouteCapableAction && hasAnyPerm(u, needed[body.action]);

    if (!isRouteCapableAction && !hasNonRoutePerm) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: `Missing permission for ${body.action}.` });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const existingRes = await client.query(
        `SELECT gp.*, p.class_name, p.section
         FROM gate_pass_requests gp
         JOIN people p ON p.id = gp.person_id
         WHERE gp.id = $1 AND gp.tenant_id = $2`,
        [id, u.tenantId]
      );
      if (!existingRes.rowCount) return { code: 404 as const, message: 'Gate pass request not found' };
      const cur = existingRes.rows[0];

      if (isRouteCapableAction) {
        const wfTypes =
          body.action === 'APPROVE_CLASS'
            ? ['GATE_PASS_CLASS', 'GATE_PASS_FINAL']
            : ['GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY'];
        const routed = await canApproveWorkflow(client, u, cur.institution_id, wfTypes);
        if (!routed) {
          return { code: 403 as const, message: 'Only Principal or Admin-configured Approval Routing roles can approve/reject gate passes.' };
        }
      }

      if (
        (body.action === 'APPROVE_CLASS' || body.action === 'REJECT') &&
        !isUnrestrictedClassUser(u) &&
        !(await canApproveWorkflow(client, u, cur.institution_id, ['GATE_PASS_FINAL'])) &&
        u.teacherScope === 'CLASS_TEACHER'
      ) {
        const cls = buildPersonClassLabel(cur.class_name, cur.section);
        if (cls && !canViewClass(u, cls)) {
          return { code: 403 as const, message: 'Not authorized for this class.' };
        }
      }

      if (body.action === 'CANCEL' && !hasAnyPerm(u, ['passes.approve_final']) && cur.requested_by !== u.id) {
        return { code: 403 as const, message: 'You can only cancel your own gate pass request.' };
      }

      let upd;
      if (body.action === 'APPROVE_CLASS') {
        upd = await client.query(
          `UPDATE gate_pass_requests
           SET status='PENDING_FINAL', class_approved_by=$1, class_approved_by_name=$2, class_approved_at=now(), decision_note=COALESCE($3, decision_note)
           WHERE id=$4 AND tenant_id=$5 RETURNING *`,
          [u.id, u.name, body.note ?? null, id, u.tenantId]
        );
      } else if (body.action === 'APPROVE_FINAL') {
        const schedIso = body.scheduled_exit_at && !Number.isNaN(new Date(body.scheduled_exit_at).getTime())
          ? new Date(body.scheduled_exit_at).toISOString()
          : cur.requested_exit_at;
        upd = await client.query(
          `UPDATE gate_pass_requests
           SET status='APPROVED', final_approved_by=$1, final_approved_by_name=$2, final_approved_at=now(),
               scheduled_exit_at=$3::timestamptz, decision_note=COALESCE($4, decision_note)
           WHERE id=$5 AND tenant_id=$6 RETURNING *`,
          [u.id, u.name, schedIso, body.note ?? null, id, u.tenantId]
        );
        // Notify linked parents with exact scheduled date & time
        const parents = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE',
          [u.tenantId, cur.person_id]
        );
        const schedText = schedIso
          ? new Date(schedIso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
          : 'scheduled time';
        for (const pr of parents.rows) {
          await client.query(
            `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
             VALUES ($1,$2,$3,$4,'PARENTS','IMPORTANT',$5,$6,$7,'GATE_PASS_SCHEDULED')`,
            [
              u.tenantId,
              cur.institution_id,
              'Gate Pass Approved — Scheduled Pickup Time',
              `Principal approved the gate pass. Scheduled pickup/exit time: ${schedText}. Exit is not allowed before this time.`,
              u.id,
              u.name,
              pr.id
            ]
          );
        }
      } else if (body.action === 'CHECK_OUT') {
        if (cur.status !== 'APPROVED') {
          return { code: 409 as const, message: 'Only APPROVED gate passes can be checked out at the gate.' };
        }
        if (cur.scheduled_exit_at && new Date(cur.scheduled_exit_at).getTime() > Date.now() + 60_000) {
          const whenStr = new Date(cur.scheduled_exit_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
          return { code: 403 as const, message: `Not allowed before Principal's scheduled time (${whenStr}).` };
        }
        upd = await client.query(
          `UPDATE gate_pass_requests
           SET status='CHECKED_OUT', checked_out_at=now(), checked_out_by_name=$1, decision_note=COALESCE($2, decision_note)
           WHERE id=$3 AND tenant_id=$4 RETURNING *`,
          [u.name, body.note ?? null, id, u.tenantId]
        );
      } else {
        const nextStatus = body.action === 'REJECT' ? 'REJECTED' : 'CANCELLED';
        upd = await client.query(
          `UPDATE gate_pass_requests
           SET status=$1, decision_note=COALESCE($2, decision_note), final_approved_by=$3, final_approved_by_name=$4, final_approved_at=now()
           WHERE id=$5 AND tenant_id=$6 RETURNING *`,
          [nextStatus, body.note ?? null, u.id, u.name, id, u.tenantId]
        );
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: `GATE_PASS_${body.action}`,
        entityType: 'gate_pass_requests',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return { code: 200 as const, row: upd.rows[0] };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'WORKFLOW_ERROR', message: out.message });
    return reply.send(out.row);
  });

  app.delete('/api/v1/gate-passes/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['passes.delete'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing passes.delete permission.' });
    }
    const deleted = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const existingRes = await client.query(
        `SELECT gp.*, p.class_name, p.section FROM gate_pass_requests gp JOIN people p ON p.id = gp.person_id WHERE gp.id = $1 AND gp.tenant_id = $2`,
        [id, u.tenantId]
      );
      if (!existingRes.rowCount) return { code: 404 as const };
      const cur = existingRes.rows[0];
      if (!isUnrestrictedClassUser(u) && u.teacherScope === 'CLASS_TEACHER') {
        const cls = buildPersonClassLabel(cur.class_name, cur.section);
        if (cls && !canViewClass(u, cls)) return { code: 403 as const };
      }
      await client.query('DELETE FROM gate_pass_requests WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'GATE_PASS_DELETED',
        entityType: 'gate_pass_requests',
        entityId: id,
        ipAddress: req.ip
      });
      return { code: 200 as const };
    });
    if (deleted.code === 404) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Gate pass not found' });
    if (deleted.code === 403) return reply.code(403).send({ error: 'CLASS_FORBIDDEN', message: 'Not authorized for this class.' });
    return reply.send({ ok: true });
  });

  // ===== 2. STAFF LEAVE & SUBSTITUTION (Principal / Approval Routing Authority) =====
  app.get('/api/v1/leaves', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z.object({ institutionId: z.string().uuid(), status: z.string().optional() }).parse(req.query);
    const u = req.authUser!;
    const canSeeAll = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) =>
      canApproveWorkflow(client, u, q.institutionId, ['STAFF_LEAVE', 'HALF_DAY_LEAVE'])
    );
    if (!canSeeAll && !hasAnyPerm(u, ['leave.request'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing leave permission.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      let where = 'tenant_id = $1 AND institution_id = $2';
      if (!canSeeAll) {
        params.push(u.id);
        where += ` AND (user_id = $${params.length} OR substitute_user_id = $${params.length})`;
      }
      if (q.status && q.status !== 'ALL') {
        const st = q.status.toUpperCase();
        if (st === 'PENDING' || st === 'PENDING_PRINCIPAL') {
          where += ` AND status IN ('PENDING', 'PENDING_PRINCIPAL')`;
        } else {
          params.push(st);
          where += ` AND status = $${params.length}`;
        }
      }
      const res = await client.query(
        `SELECT * FROM staff_leave_requests
         WHERE ${where}
         ORDER BY CASE WHEN status IN ('PENDING','PENDING_PRINCIPAL') THEN 0 ELSE 1 END, created_at DESC
         LIMIT 200`,
        params
      );
      return res.rows;
    });
    return { items };
  });

  app.post('/api/v1/leaves', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        applicant_name: z.string().trim().min(2).max(120).optional(),
        class_section: z.string().trim().max(80).optional().nullable(),
        leave_duration: z.enum(['FULL_DAY', 'HALF_DAY']).optional().default('FULL_DAY'),
        leave_type: z.enum(['FULL_DAY', 'HALF_DAY', 'SICK', 'CASUAL', 'EMERGENCY', 'OFFICIAL', 'OTHER']).default('SICK'),
        other_reason: z.string().trim().max(120).optional().nullable(),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().trim().min(3).max(400),
        substitute_note: z.string().max(300).optional().nullable(),
        custom_fields: z.record(z.any()).optional().default({})
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['leave.request', 'leave.approve'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to apply for leave.' });
    }
    if (body.end_date < body.start_date) {
      return reply.code(400).send({ error: 'INVALID_DATES', message: 'End date cannot be before start date.' });
    }

    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const sRes = await client.query(
        `SELECT faculty_rules FROM institution_settings WHERE tenant_id = $1 AND institution_id = $2 ORDER BY version DESC LIMIT 1`,
        [u.tenantId, body.institution_id]
      );
      const fr = sRes.rows[0]?.faculty_rules ?? {};
      const isHalfDay = body.leave_duration === 'HALF_DAY' || body.leave_type === 'HALF_DAY';
      const neededDays = isHalfDay ? Number(fr.half_day_leave_advance_days ?? 1) : Number(fr.leave_advance_days ?? 2);
      const diffDays = Math.floor((new Date(body.start_date).getTime() - new Date(new Date().toISOString().slice(0, 10)).getTime()) / 86_400_000);
      const advanceOk = body.leave_type === 'EMERGENCY' || body.leave_type === 'SICK' || diffDays >= neededDays;
      const resolvedClass = body.class_section?.trim() || u.assignedClasses[0] || null;
      const applicantRole = u.roleCodes.length ? u.roleCodes.join(', ') : u.isTenantAdmin ? 'ADMIN' : 'STAFF';
      const normalizedCustomFields = {
        ...(body.custom_fields ?? {}),
        leave_duration: isHalfDay ? 'Half Day' : 'Full Day'
      };
      const dbLeaveType = body.leave_type === 'OFFICIAL' ? 'OTHER' : body.leave_type;
      const dbOtherReason = body.leave_type === 'OFFICIAL' ? 'Official Duty' : (body.other_reason ?? null);

      const ins = await client.query(
        `INSERT INTO staff_leave_requests (
           tenant_id, institution_id, user_id, applicant_name, applicant_role, class_section,
           leave_type, other_reason, start_date, end_date,
           reason, status, advance_notice_ok, substitute_note, custom_fields
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,'PENDING_PRINCIPAL',$12,$13,$14::jsonb)
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          u.id,
          body.applicant_name?.trim() || u.name,
          applicantRole,
          resolvedClass,
          dbLeaveType,
          dbOtherReason,
          body.start_date,
          body.end_date,
          body.reason,
          advanceOk,
          body.substitute_note ?? null,
          JSON.stringify(normalizedCustomFields)
        ]
      );
      const leave = ins.rows[0];
      await client.query(
        `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
         VALUES ($1,$2,'LEAVE_REQUESTED','INFO',$3,$4,'staff_leave_requests',$5)`,
        [
          u.tenantId,
          body.institution_id,
          `Leave Request Pending Principal (${leave.applicant_name}${resolvedClass ? ` · ${resolvedClass}` : ''})`,
          `${body.leave_type.replace('_', ' ')} from ${body.start_date} to ${body.end_date}: ${body.reason}`,
          leave.id
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'STAFF_LEAVE_SUBMITTED',
        entityType: 'staff_leave_requests',
        entityId: leave.id,
        newValue: { status: 'PENDING_PRINCIPAL', class_section: resolvedClass, start_date: body.start_date, end_date: body.end_date },
        ipAddress: req.ip
      });
      return leave;
    });
    void publishEvent(CHANNELS.ALERT_CREATED, {
      tenantId: u.tenantId,
      institutionId: body.institution_id,
      kind: 'LEAVE_SUBMITTED',
      leaveId: row.id
    });
    return reply.code(201).send(row);
  });

  app.post('/api/v1/leaves/:id/decide', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        decision: z.enum(['APPROVED', 'REJECTED', 'CANCELLED']),
        review_note: z.string().max(300).optional(),
        substitute_user_id: z.string().uuid().optional().nullable(),
        substitute_name: z.string().max(120).optional().nullable(),
        substitute_note: z.string().max(300).optional().nullable(),
        substitute_expires_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
        generate_access_code: z.boolean().optional().default(false)
      })
      .parse(req.body);
    const u = req.authUser!;
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const exRes = await client.query('SELECT * FROM staff_leave_requests WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      if (!exRes.rowCount) return { code: 404 as const, message: 'Leave request not found' };
      const ex = exRes.rows[0];
      const routed = await canApproveWorkflow(client, u, ex.institution_id, ['STAFF_LEAVE', 'HALF_DAY_LEAVE']);
      if (body.decision !== 'CANCELLED' && !routed) {
        return { code: 403 as const, message: 'Only Principal or Admin-configured Approval Routing roles can approve/reject leave requests.' };
      }
      if (body.decision === 'CANCELLED' && !routed && ex.user_id !== u.id) {
        return { code: 403 as const, message: 'You can only cancel your own leave request.' };
      }
      const endDateStr =
        ex.end_date instanceof Date
          ? `${ex.end_date.getFullYear()}-${String(ex.end_date.getMonth() + 1).padStart(2, '0')}-${String(ex.end_date.getDate()).padStart(2, '0')}`
          : String(ex.end_date).slice(0, 10);
      const subExpiresAt =
        body.substitute_user_id || body.substitute_name
          ? new Date(`${endDateStr}T${body.substitute_expires_time ?? '23:59'}:00`).toISOString()
          : ex.substitute_expires_at;

      const upd = await client.query(
        `UPDATE staff_leave_requests
         SET status=$1, reviewed_by=$2, reviewed_by_name=$3, review_note=$4, reviewed_at=now(),
             substitute_user_id=COALESCE($5, substitute_user_id),
             substitute_name=COALESCE($6, substitute_name),
             substitute_note=COALESCE($7, substitute_note),
             substitute_expires_at=$8
         WHERE id=$9 AND tenant_id=$10 RETURNING *`,
        [
          body.decision,
          u.id,
          u.name,
          body.review_note ?? null,
          body.substitute_user_id ?? null,
          body.substitute_name ?? null,
          body.substitute_note ?? null,
          subExpiresAt,
          id,
          u.tenantId
        ]
      );
      const updated = upd.rows[0];
      let issuedTempCode: string | null = null;
      // Optional auto-generated temp class access code sent directly to assigned substitute's Bell inbox
      if (
        body.decision === 'APPROVED' &&
        (body.generate_access_code || body.substitute_expires_time) &&
        (body.substitute_user_id || ex.substitute_user_id) &&
        ex.class_section
      ) {
        const crypto = await import('node:crypto');
        const { hashSecret } = await import('../../utils/crypto.js');
        const plainCode = crypto.randomInt(100000, 999999).toString();
        const codeHash = await hashSecret(plainCode);
        const validUntilTime = body.substitute_expires_time ?? '17:00';
        const codeExpiresAt = new Date(`${endDateStr}T${validUntilTime}:00`).toISOString();
        const targetSubId = body.substitute_user_id ?? ex.substitute_user_id;
        await client.query(
          `INSERT INTO class_access_codes (tenant_id, institution_id, class_section, valid_date, code_hash, code_last4, expires_at, created_by, created_by_name)
           VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9)`,
          [u.tenantId, ex.institution_id, ex.class_section, endDateStr, codeHash, plainCode.slice(-4), codeExpiresAt, u.id, u.name]
        );
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'STAFF','URGENT',$5,$6,$7,'SUBSTITUTE_CODE')`,
          [
            u.tenantId,
            ex.institution_id,
            `Substitute Code for ${ex.class_section}`,
            `Approved substitute duty covering ${ex.applicant_name} (${ex.class_section}) until ${endDateStr} ${validUntilTime}. Temporary class attendance code: ${plainCode}`,
            u.id,
            u.name,
            targetSubId
          ]
        );
        issuedTempCode = plainCode;
      }
      await client.query(
        `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
         VALUES ($1,$2,$3,'INFO',$4,$5,'staff_leave_requests',$6)`,
        [
          u.tenantId,
          ex.institution_id,
          `LEAVE_${body.decision}`,
          `Leave ${body.decision} — ${ex.applicant_name}`,
          `${u.name} marked leave (${ex.start_date} to ${ex.end_date}) as ${body.decision}${updated.substitute_name ? ` · Substitute: ${updated.substitute_name}` : ''}${body.review_note ? ` · Note: ${body.review_note}` : ''}`,
          id
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: `STAFF_LEAVE_${body.decision}`,
        entityType: 'staff_leave_requests',
        entityId: id,
        newValue: { ...body, code_sent: Boolean(issuedTempCode) },
        ipAddress: req.ip
      });
      return { code: 200 as const, row: { ...updated, temp_access_code_sent: Boolean(issuedTempCode) } };
    });
    if (row.code !== 200) return reply.code(row.code).send({ error: row.code === 404 ? 'NOT_FOUND' : 'FORBIDDEN', message: row.message });
    void publishEvent(CHANNELS.ALERT_CREATED, {
      tenantId: u.tenantId,
      institutionId: row.row.institution_id,
      kind: `LEAVE_${body.decision}`,
      leaveId: id
    });
    return reply.send(row.row);
  });

  app.delete('/api/v1/leaves/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['leave.delete', 'leave.approve'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing leave delete permission.' });
    }
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query('DELETE FROM staff_leave_requests WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
    });
    return reply.send({ ok: true });
  });

  // Staff list helper for substitute & bus driver dropdowns (safe non-admin lookup)
  app.get('/api/v1/staff-directory', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        roleFilter: z.enum(['ALL', 'DRIVER', 'TEACHER']).optional().default('ALL')
      })
      .parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query<{
        id: string;
        full_name: string;
        username: string;
        is_unavailable: boolean;
        role_codes: string[];
        role_names: string[];
      }>(
        `SELECT u.id, u.full_name, u.username, u.is_unavailable,
           COALESCE(array_agg(DISTINCT r.code) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::text[]) AS role_codes,
           COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::text[]) AS role_names
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
           AND (ur.valid_from IS NULL OR ur.valid_from <= now())
           AND (ur.valid_until IS NULL OR ur.valid_until >= now())
         LEFT JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id AND r.is_active = TRUE
         WHERE u.tenant_id = $1 AND u.is_active = TRUE
           AND (u.institution_id = $2 OR u.institution_id IS NULL)
         GROUP BY u.id, u.full_name, u.username, u.is_unavailable
         ORDER BY u.full_name ASC`,
        [u.tenantId, q.institutionId]
      );
      let items = res.rows;
      if (q.roleFilter === 'DRIVER') {
        items = items.filter((row) =>
          (row.role_codes ?? []).some((c) => /DRIVER/i.test(String(c))) ||
          (row.role_names ?? []).some((n) => /DRIVER/i.test(String(n)))
        );
      } else if (q.roleFilter === 'TEACHER') {
        items = items.filter((row) =>
          (row.role_codes ?? []).some((c) => /TEACHER|FACULTY|PRINCIPAL/i.test(String(c))) ||
          (row.role_names ?? []).some((n) => /TEACHER|FACULTY|PRINCIPAL/i.test(String(n)))
        );
      }
      return { items };
    });
  });

  // Substitution Matrix View Data & Save (Class Teacher Of locked + Multi-Class/Division Matrix Assignments)
  app.get('/api/v1/substitutions/matrix', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const targetDate = q.date ?? new Date().toISOString().slice(0, 10);

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [teacherRes, classRes, leaveRes, matrixRes] = await Promise.all([
        client.query<{
          id: string;
          full_name: string;
          username: string;
          is_unavailable: boolean;
          teacher_scope: string | null;
          assigned_classes: string[] | null;
          view_classes: string[] | null;
          role_codes: string[];
          role_names: string[];
        }>(
          `SELECT u.id, u.full_name, u.username, u.is_unavailable, u.teacher_scope, u.assigned_classes, u.view_classes,
             COALESCE(array_agg(DISTINCT r.code) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::text[]) AS role_codes,
             COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::text[]) AS role_names
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
             AND (ur.valid_from IS NULL OR ur.valid_from <= now())
             AND (ur.valid_until IS NULL OR ur.valid_until >= now())
           LEFT JOIN roles r ON r.id = ur.role_id AND r.tenant_id = u.tenant_id AND r.is_active = TRUE
           WHERE u.tenant_id = $1 AND u.is_active = TRUE
             AND (u.institution_id = $2 OR u.institution_id IS NULL)
           GROUP BY u.id, u.full_name, u.username, u.is_unavailable, u.teacher_scope, u.assigned_classes, u.view_classes
           ORDER BY u.full_name ASC`,
          [u.tenantId, q.institutionId]
        ),
        client.query<{ class_name: string; section: string; class_section: string }>(
          `SELECT DISTINCT class_name, section, class_section FROM (
             SELECT COALESCE(class_name, '') AS class_name,
                    COALESCE(section, '') AS section,
                    TRIM(COALESCE(class_name, '') || CASE WHEN COALESCE(section, '') <> '' THEN '-' || section ELSE '' END) AS class_section
             FROM people
             WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE AND COALESCE(class_name, '') <> ''
             UNION
             SELECT split_part(class_section, '-', 1) AS class_name,
                    COALESCE(NULLIF(substring(class_section FROM position('-' IN class_section) + 1), ''), '') AS section,
                    class_section
             FROM custom_classes
             WHERE tenant_id = $1 AND institution_id = $2 AND COALESCE(class_section, '') <> ''
           ) cls WHERE class_section <> '' ORDER BY class_name ASC, section ASC, class_section ASC`,
          [u.tenantId, q.institutionId]
        ),
        client.query<{ user_id: string | null; applicant_name: string; class_section: string | null; status: string }>(
          `SELECT user_id, applicant_name, class_section, status
           FROM staff_leave_requests
           WHERE tenant_id = $1 AND institution_id = $2 AND status IN ('APPROVED', 'PENDING', 'PENDING_PRINCIPAL')
             AND $3::date BETWEEN start_date AND end_date`,
          [u.tenantId, q.institutionId, targetDate]
        ),
        client.query(
          `SELECT * FROM substitution_matrix_assignments
           WHERE tenant_id = $1 AND institution_id = $2 AND assignment_date = $3::date AND is_active = TRUE
           ORDER BY class_section ASC, substitute_name ASC`,
          [u.tenantId, q.institutionId, targetDate]
        )
      ]);

      const leaveUserIds = new Set(leaveRes.rows.filter((l) => l.status === 'APPROVED' && l.user_id).map((l) => l.user_id!));
      const teachers = teacherRes.rows
        .filter(
          (row) =>
            (row.assigned_classes ?? []).length > 0 ||
            (row.role_codes ?? []).some((c) => /TEACHER|FACULTY|PRINCIPAL/i.test(String(c))) ||
            (row.role_names ?? []).some((n) => /TEACHER|FACULTY|PRINCIPAL/i.test(String(n)))
        )
        .map((t) => ({
          id: t.id,
          full_name: t.full_name,
          username: t.username,
          is_unavailable: Boolean(t.is_unavailable),
          on_leave_on_date: leaveUserIds.has(t.id),
          teacher_scope: t.teacher_scope ?? 'ALL_CLASSES',
          assigned_classes: Array.isArray(t.assigned_classes) ? t.assigned_classes : [],
          view_classes: Array.isArray(t.view_classes) ? t.view_classes : []
        }));

      const structuredClasses = classRes.rows.map((r) => {
        const dashIdx = r.class_section.indexOf('-');
        const cName = r.class_name || (dashIdx > 0 ? r.class_section.slice(0, dashIdx) : r.class_section);
        const div = r.section || (dashIdx > 0 ? r.class_section.slice(dashIdx + 1) : '');
        return {
          class_name: cName.trim(),
          division: div.trim(),
          class_section: r.class_section.trim()
        };
      });

      return {
        date: targetDate,
        teachers,
        classes: structuredClasses,
        grades: Array.from(new Set(structuredClasses.map((c) => c.class_name).filter(Boolean))),
        divisions: Array.from(new Set(structuredClasses.map((c) => c.division || 'General'))),
        assignments: matrixRes.rows,
        leavesOnDate: leaveRes.rows
      };
    });
  });

  app.put('/api/v1/substitutions/matrix', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        assignment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        absent_teacher_user_id: z.string().uuid().optional().nullable(),
        absent_teacher_name: z.string().trim().max(120).optional().nullable(),
        home_class_section: z.string().trim().max(80).optional().nullable(),
        slots: z.array(
          z.object({
            substitute_user_id: z.string().uuid(),
            class_name: z.string().trim().min(1).max(60),
            division: z.string().trim().max(30).optional().default(''),
            class_section: z.string().trim().min(1).max(80),
            expires_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional().default('17:00')
          })
        )
      })
      .parse(req.body ?? {});

    const u = req.authUser!;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const canAssign = await canApproveWorkflow(client, u, body.institution_id, ['STAFF_LEAVE', 'HALF_DAY_LEAVE']);
      if (!canAssign) {
        return { code: 403 as const, message: 'Only Principal or Admin-configured Approval Routing roles can save the Substitution Matrix.' };
      }

      const [staffRows, leaveRows] = await Promise.all([
        client.query<{ id: string; full_name: string; is_unavailable: boolean }>(
          `SELECT id, full_name, is_unavailable FROM users WHERE tenant_id = $1 AND is_active = TRUE`,
          [u.tenantId]
        ),
        client.query<{ user_id: string | null }>(
          `SELECT user_id FROM staff_leave_requests WHERE tenant_id = $1 AND institution_id = $2 AND status = 'APPROVED' AND $3::date BETWEEN start_date AND end_date`,
          [u.tenantId, body.institution_id, body.assignment_date]
        )
      ]);
      const staffMap = new Map(staffRows.rows.map((s) => [s.id, s]));
      const onLeaveIds = new Set(leaveRows.rows.map((l) => l.user_id).filter(Boolean) as string[]);

      // Replace active matrix assignments for this institution + date cleanly
      await client.query(
        `UPDATE substitution_matrix_assignments
         SET is_active = FALSE, updated_at = now()
         WHERE tenant_id = $1 AND institution_id = $2 AND assignment_date = $3::date AND is_active = TRUE`,
        [u.tenantId, body.institution_id, body.assignment_date]
      );

      const inserted: any[] = [];
      const classCoverageCounts = new Map<string, number>();
      for (const sl of body.slots) {
        classCoverageCounts.set(sl.class_section, (classCoverageCounts.get(sl.class_section) ?? 0) + 1);
      }

      for (const sl of body.slots) {
        const sub = staffMap.get(sl.substitute_user_id);
        if (!sub) continue;
        const conflicts: string[] = [];
        if (sub.is_unavailable) conflicts.push('Teacher marked Unavailable');
        if (onLeaveIds.has(sub.id)) conflicts.push('Teacher on approved Leave');
        if ((classCoverageCounts.get(sl.class_section) ?? 0) > 1) conflicts.push('Multiple substitutes assigned to class');
        const conflictNote = conflicts.length > 0 ? conflicts.join(' · ') : null;

        const r = await client.query(
          `INSERT INTO substitution_matrix_assignments (
             tenant_id, institution_id, absent_teacher_user_id, absent_teacher_name, home_class_section,
             substitute_user_id, substitute_name, class_name, division, class_section,
             assignment_date, expires_time, is_active, conflict_note, assigned_by, assigned_by_name
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,TRUE,$13,$14,$15)
           RETURNING *`,
          [
            u.tenantId,
            body.institution_id,
            body.absent_teacher_user_id ?? null,
            body.absent_teacher_name ?? null,
            body.home_class_section ?? null,
            sub.id,
            sub.full_name,
            sl.class_name,
            sl.division ?? '',
            sl.class_section,
            body.assignment_date,
            sl.expires_time ?? '17:00',
            conflictNote,
            u.id,
            u.name
          ]
        );
        inserted.push(r.rows[0]);
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SUBSTITUTION_MATRIX_SAVED',
        entityType: 'substitution_matrix_assignments',
        entityId: body.institution_id,
        newValue: {
          assignment_date: body.assignment_date,
          absent_teacher_name: body.absent_teacher_name ?? null,
          home_class_section: body.home_class_section ?? null,
          slot_count: inserted.length,
          classes: Array.from(new Set(inserted.map((x) => x.class_section)))
        },
        ipAddress: req.ip
      });

      return { code: 200 as const, items: inserted };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'FORBIDDEN', message: out.message });
    void publishEvent(CHANNELS.ALERT_CREATED, {
      tenantId: u.tenantId,
      institutionId: body.institution_id,
      kind: 'SUBSTITUTION_MATRIX_SAVED'
    });
    return reply.send({ ok: true, items: out.items });
  });

  // Safe student/staff lookup for Gate Passes, Transport Boardings, and User-to-Person Linking
  app.get('/api/v1/people-lookup', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        search: z.string().optional(),
        personType: z.enum(['STUDENT', 'STAFF']).optional(),
        scope: z.enum(['global', 'passes']).optional().default('global')
      })
      .parse(req.query);
    const u = req.authUser!;
    if (
      !hasAnyPerm(u, [
        'passes.request',
        'passes.approve_class',
        'passes.approve_final',
        'scanner.bus',
        'scanner.mess',
        'scanner.canteen',
        'users.manage',
        'cards.read',
        'reports.read'
      ])
    ) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to search people.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      let sql = `SELECT id, unique_id, full_name, person_type, class_name, section, guardian_phone
                 FROM people WHERE tenant_id = $1 AND institution_id = $2 AND is_active = TRUE`;
      if (q.personType) {
        params.push(q.personType);
        sql += ` AND person_type = $${params.length}`;
      }
      if (q.search?.trim()) {
        const raw = q.search.trim().toLowerCase();
        const hasDigit = /\d/.test(raw);
        if (hasDigit || raw.length >= 3) {
          // Match name prefix, word-start, or unique_id when user types digits or 3+ chars
          params.push(`${raw}%`, `% ${raw}%`, `${raw}%`, `%${raw}%`);
          const i = params.length - 3;
          sql += ` AND (lower(full_name) LIKE $${i} OR lower(full_name) LIKE $${i + 1} OR lower(unique_id) LIKE $${i + 2} OR lower(unique_id) LIKE $${i + 3})`;
          sql += ` ORDER BY CASE WHEN lower(full_name) LIKE $${i} THEN 0 WHEN lower(full_name) LIKE $${i + 1} THEN 1 WHEN lower(unique_id) LIKE $${i + 2} THEN 2 ELSE 3 END, full_name ASC LIMIT 80`;
        } else {
          // For 1-2 letters (e.g. "s", "a"), match ONLY names starting with those letters or word-start — never random letters inside "SRN2026..."!
          params.push(`${raw}%`, `% ${raw}%`);
          const i = params.length - 1;
          sql += ` AND (lower(full_name) LIKE $${i} OR lower(full_name) LIKE $${i + 1})`;
          sql += ` ORDER BY CASE WHEN lower(full_name) LIKE $${i} THEN 0 ELSE 1 END, full_name ASC LIMIT 80`;
        }
      } else {
        sql += ` ORDER BY full_name ASC LIMIT 80`;
      }
      const res = await client.query(sql, params);
      const canApprovePasses = await canApproveWorkflow(client, u, q.institutionId, ['GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY']);
      const isGlobalLookup =
        q.scope !== 'passes' &&
        (isUnrestrictedClassUser(u) ||
          canApprovePasses ||
          hasAnyPerm(u, ['scanner.bus', 'scanner.mess', 'scanner.canteen', 'users.manage']));
      if ((!isGlobalLookup || q.scope === 'passes') && !isUnrestrictedClassUser(u) && !canApprovePasses && u.teacherScope === 'CLASS_TEACHER') {
        const editableClassKeys = new Set([...u.assignedClasses, ...u.activeSubClasses].map(normalizeClassKey));
        return res.rows.filter((p) => {
          if (p.person_type !== 'STUDENT') return false;
          const cls = buildPersonClassLabel(p.class_name, p.section);
          return cls && editableClassKeys.has(normalizeClassKey(cls));
        });
      }
      return res.rows;
    });
    return { items };
  });

  // Toggle self availability (backup routing)
  app.post('/api/v1/me/availability', { preHandler: [authenticate] }, async (req) => {
    const { is_unavailable } = z.object({ is_unavailable: z.boolean() }).parse(req.body);
    const u = req.authUser!;
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query('UPDATE users SET is_unavailable = $1 WHERE id = $2 AND tenant_id = $3', [
        is_unavailable,
        u.id,
        u.tenantId
      ]);
    });
    return { ok: true, is_unavailable };
  });

  // ===== 3. CAMPUS NOTICES =====
  app.get('/api/v1/notices', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM campus_notices
         WHERE tenant_id = $1 AND institution_id = $2
         ORDER BY created_at DESC LIMIT 100`,
        [u.tenantId, institutionId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/notices', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        title: z.string().trim().min(3).max(160),
        body: z.string().trim().min(3).max(2000),
        audience: z.enum(['ALL', 'PARENTS', 'STAFF', 'STUDENTS']).default('ALL'),
        priority: z.enum(['NORMAL', 'IMPORTANT', 'URGENT']).default('NORMAL')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['notices.send'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing notices.send permission.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const ins = await client.query(
        `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [u.tenantId, body.institution_id, body.title, body.body, body.audience, body.priority, u.id, u.name]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'NOTICE_PUBLISHED',
        entityType: 'campus_notices',
        entityId: ins.rows[0].id,
        newValue: { title: body.title, audience: body.audience, priority: body.priority },
        ipAddress: req.ip
      });
      return ins.rows[0];
    });
    return reply.code(201).send(row);
  });

  app.delete('/api/v1/notices/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['notices.send'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing notices.send permission.' });
    }
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query('DELETE FROM campus_notices WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
    });
    return reply.send({ ok: true });
  });

  // ===== 4. ALERTS INBOX MARK READ =====
  app.post('/api/v1/alerts/mark-read', { preHandler: [authenticate] }, async (req) => {
    const body = z.object({ institution_id: z.string().uuid(), alert_id: z.string().uuid().optional() }).parse(req.body);
    const u = req.authUser!;
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (body.alert_id) {
        await client.query(
          'UPDATE app_alerts SET is_read = TRUE WHERE id = $1 AND tenant_id = $2 AND institution_id = $3',
          [body.alert_id, u.tenantId, body.institution_id]
        );
      } else {
        await client.query(
          'UPDATE app_alerts SET is_read = TRUE WHERE tenant_id = $1 AND institution_id = $2 AND is_read = FALSE',
          [u.tenantId, body.institution_id]
        );
      }
    });
    return { ok: true };
  });
}
