import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requirePermission } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { parseCardQrPayload, verifyTokenHash } from '../../utils/qr.js';
import { processScanEvent, type ScanMode } from './engine.js';

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const scanModeSchema = z.enum(['GATE_ENTRY', 'GATE_EXIT', 'MESS', 'CANTEEN', 'BUS']);

const modeToPermAction: Record<ScanMode, string> = {
  GATE_ENTRY: 'gate_entry',
  GATE_EXIT: 'gate_exit',
  MESS: 'mess',
  CANTEEN: 'canteen',
  BUS: 'bus'
};

function hasModePermission(user: { isSuperAdmin: boolean; isTenantAdmin: boolean; permissions: Set<string> }, mode: ScanMode): boolean {
  if (user.isSuperAdmin || user.isTenantAdmin || user.permissions.has('*')) return true;
  return user.permissions.has(`scanner.${modeToPermAction[mode]}`);
}

export function registerScannerRoutes(app: FastifyInstance): void {
  // 1. Live Single Scan
  app.post('/api/v1/scanner/scan', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        qr_payload: z.string().trim().min(1),
        scan_mode: scanModeSchema.default('GATE_ENTRY'),
        gate_name: z.string().trim().max(80).optional(),
        device_id: z.string().uuid().optional().nullable(),
        device_scanned_at: z.string().optional(),
        client_event_id: z.string().uuid().optional(),
        override_reason: z.string().trim().max(160).optional().nullable(),
        timezone_offset_minutes: z.number().int().min(-840).max(840).optional()
      })
      .parse(req.body);

    const u = req.authUser!;
    if (!hasModePermission(u, body.scan_mode)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: `Missing permission for ${body.scan_mode} scanner mode.` });
    }

    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      return processScanEvent(client, {
        tenantId: u.tenantId!,
        institutionId: body.institution_id,
        qrPayload: body.qr_payload,
        scanMode: body.scan_mode,
        gateName: body.gate_name,
        deviceId: body.device_id,
        deviceScannedAt: body.device_scanned_at,
        clientEventId: body.client_event_id,
        overrideReason: body.override_reason,
        timezoneOffsetMinutes: body.timezone_offset_minutes,
        scannedBy: u.id,
        scannedByName: u.name
      });
    });

    return reply.code(result.duplicateReplay ? 200 : 201).send(result);
  });

  // 1a. Read-Only Campus QR Status Check (Photo + Attendance + Gate Pass status without recording a gate scan)
  app.post('/api/v1/scanner/status-check', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        qr_payload: z.string().trim().min(1)
      })
      .parse(req.body);
    const u = req.authUser!;
    const allowed =
      u.isSuperAdmin ||
      u.isTenantAdmin ||
      u.permissions.has('*') ||
      ['cards.read', 'attendance.read', 'scanner.gate_entry', 'scanner.gate_exit', 'scanner.mess', 'scanner.canteen', 'scanner.bus', 'reports.read'].some((p) =>
        u.permissions.has(p)
      );
    if (!allowed) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to verify QR card status.' });
    }

    const parsedQr = parseCardQrPayload(body.qr_payload);
    const rawTrimmed = body.qr_payload.trim();

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      let personRow: any = null;
      let cardRow: any = null;

      if (parsedQr) {
        const cRes = await client.query(
          `SELECT c.id, c.unique_id, c.card_kind, c.status, c.expires_at, c.visitor_name, c.token_hash, c.card_version,
                  p.id AS p_id, p.unique_id AS p_unique_id, p.full_name AS p_full_name,
                  p.person_type AS p_person_type, p.class_name AS p_class_name, p.section AS p_section,
                  p.photo_url AS p_photo_url
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.token_hash=$3
           LIMIT 1`,
          [u.tenantId, body.institution_id, parsedQr.tokenHash]
        );
        if (cRes.rowCount && verifyTokenHash(cRes.rows[0].token_hash, parsedQr.tokenHash)) {
          const r = cRes.rows[0];
          cardRow = { id: r.id, unique_id: r.unique_id, card_kind: r.card_kind, status: r.status, expires_at: r.expires_at, visitor_name: r.visitor_name };
          if (r.p_id) {
            personRow = {
              id: r.p_id,
              unique_id: r.p_unique_id,
              full_name: r.p_full_name,
              person_type: r.p_person_type,
              class_name: r.p_class_name,
              section: r.p_section,
              photo_url: r.p_photo_url
            };
          }
        } else {
          const tpRes = await client.query(
            `SELECT tp.id, tp.pool_code, tp.status, tp.expires_at, tp.assigned_name, tp.assigned_srn,
                    p.id AS p_id, p.unique_id AS p_unique_id, p.full_name AS p_full_name,
                    p.person_type AS p_person_type, p.class_name AS p_class_name, p.section AS p_section,
                    p.photo_url AS p_photo_url
             FROM temp_id_pool tp
             LEFT JOIN people p ON p.id = tp.assigned_person_id
             WHERE tp.tenant_id=$1 AND tp.institution_id=$2 AND tp.token_hash=$3
             LIMIT 1`,
            [u.tenantId, body.institution_id, parsedQr.tokenHash]
          );
          if (tpRes.rowCount) {
            const r = tpRes.rows[0];
            cardRow = {
              id: null,
              unique_id: r.pool_code,
              card_kind: 'TEMP_ONE_DAY',
              status: r.status,
              expires_at: r.expires_at,
              visitor_name: r.assigned_name
            };
            personRow = r.p_id
              ? {
                  id: r.p_id,
                  unique_id: r.p_unique_id,
                  full_name: r.p_full_name,
                  person_type: r.p_person_type,
                  class_name: r.p_class_name,
                  section: r.p_section,
                  photo_url: r.p_photo_url
                }
              : r.assigned_name
                ? {
                    id: null,
                    unique_id: r.assigned_srn ?? r.pool_code,
                    full_name: r.assigned_name,
                    person_type: 'STUDENT',
                    class_name: null,
                    section: null,
                    photo_url: null
                  }
                : null;
          }
        }
      } else if (/^[A-Za-z0-9_-]{3,60}$/.test(rawTrimmed)) {
        const pRes = await client.query(
          `SELECT id, unique_id, full_name, person_type, class_name, section, photo_url
           FROM people
           WHERE tenant_id=$1 AND institution_id=$2 AND upper(unique_id)=upper($3) AND is_active=TRUE
           LIMIT 1`,
          [u.tenantId, body.institution_id, rawTrimmed]
        );
        if (pRes.rowCount) {
          personRow = pRes.rows[0];
          const cRes = await client.query(
            `SELECT id, unique_id, card_kind, status, expires_at, visitor_name
             FROM id_cards
             WHERE tenant_id=$1 AND institution_id=$2 AND person_id=$3 AND status='ACTIVE'
             ORDER BY card_version DESC LIMIT 1`,
            [u.tenantId, body.institution_id, personRow.id]
          );
          if (cRes.rowCount) cardRow = cRes.rows[0];
        } else {
          const tpRes = await client.query(
            `SELECT tp.id, tp.pool_code, tp.status, tp.expires_at, tp.assigned_name, tp.assigned_srn,
                    p.id AS p_id, p.unique_id AS p_unique_id, p.full_name AS p_full_name,
                    p.person_type AS p_person_type, p.class_name AS p_class_name, p.section AS p_section,
                    p.photo_url AS p_photo_url
             FROM temp_id_pool tp
             LEFT JOIN people p ON p.id = tp.assigned_person_id
             WHERE tp.tenant_id=$1 AND tp.institution_id=$2 AND upper(tp.pool_code)=upper($3)
             LIMIT 1`,
            [u.tenantId, body.institution_id, rawTrimmed]
          );
          if (tpRes.rowCount) {
            const r = tpRes.rows[0];
            cardRow = {
              id: null,
              unique_id: r.pool_code,
              card_kind: 'TEMP_ONE_DAY',
              status: r.status,
              expires_at: r.expires_at,
              visitor_name: r.assigned_name
            };
            personRow = r.p_id
              ? {
                  id: r.p_id,
                  unique_id: r.p_unique_id,
                  full_name: r.p_full_name,
                  person_type: r.p_person_type,
                  class_name: r.p_class_name,
                  section: r.p_section,
                  photo_url: r.p_photo_url
                }
              : null;
          }
        }
      }

      if (!personRow && !cardRow) {
        return { found: false as const, reason_message: 'Card or ID not found in this institution.' };
      }

      let attendanceToday: any = null;
      let activeGatePass: any = null;
      if (personRow?.id) {
        const today = new Date().toISOString().slice(0, 10);
        const [attRes, passRes] = await Promise.all([
          client.query(
            `SELECT status, first_entry_at, first_entry_status, last_exit_at, entry_count, exit_count
             FROM attendance_daily
             WHERE tenant_id=$1 AND institution_id=$2 AND person_id=$3 AND attendance_date=$4::date
             LIMIT 1`,
            [u.tenantId, body.institution_id, personRow.id, today]
          ),
          client.query(
            `SELECT id, pass_type, reason, status, requested_exit_at, scheduled_exit_at, checked_out_at
             FROM gate_pass_requests
             WHERE tenant_id=$1 AND institution_id=$2 AND person_id=$3
               AND created_at >= current_date
             ORDER BY created_at DESC LIMIT 1`,
            [u.tenantId, body.institution_id, personRow.id]
          )
        ]);
        attendanceToday = attRes.rows[0] ?? null;
        activeGatePass = passRes.rows[0] ?? null;
      }

      return {
        found: true as const,
        person: personRow,
        card: cardRow,
        attendanceToday,
        activeGatePass
      };
    });

    if (!out.found) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: out.reason_message });
    }
    return reply.send(out);
  });

  // 1b. Active Repeat-Scan Cooldown Blocks & Principal Override Unblock
  app.get('/api/v1/scanner/blocks', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!u.isSuperAdmin && !u.isTenantAdmin && !u.permissions.has('*') && !u.permissions.has('reports.read') && !u.permissions.has('attendance.unlock') && !u.permissions.has('passes.approve_final')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to view scan blocks.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM qr_scan_blocks
         WHERE tenant_id=$1 AND institution_id=$2 AND block_until IS NOT NULL
         ORDER BY CASE WHEN unblocked_at IS NULL AND block_until > now() THEN 0 ELSE 1 END, updated_at DESC
         LIMIT 50`,
        [u.tenantId, institutionId]
      );
      return res.rows;
    });
    return { items };
  });

  app.post('/api/v1/scanner/blocks/:id/unblock', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!u.isSuperAdmin && !u.isTenantAdmin && !u.permissions.has('*') && !u.permissions.has('attendance.unlock') && !u.permissions.has('passes.approve_final')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can unblock a cooldown.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const upd = await client.query(
        `UPDATE qr_scan_blocks
         SET unblocked_at = now(), unblocked_by = $1, unblocked_by_name = $2, report_status = 'RESOLVED', updated_at = now()
         WHERE id = $3 AND tenant_id = $4
         RETURNING *`,
        [u.id, u.name, id, u.tenantId]
      );
      if (!upd.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: upd.rows[0].institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'QR_SCAN_BLOCK_UNBLOCKED',
        entityType: 'qr_scan_blocks',
        entityId: id,
        newValue: { person_label: upd.rows[0].person_label, gate_name: upd.rows[0].gate_name },
        ipAddress: req.ip
      });
      return upd.rows[0];
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Block record not found' });
    return reply.send(row);
  });

  // 2. Idempotent Offline Sync Batch Upload (replays queued scans safely)
  app.post('/api/v1/scanner/sync-batch', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        device_id: z.string().uuid().optional().nullable(),
        device_code: z.string().trim().max(60).optional().nullable(),
        timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
        events: z
          .array(
            z.object({
              client_event_id: z.string().uuid(),
              qr_payload: z.string().trim().min(1),
              scan_mode: scanModeSchema,
              gate_name: z.string().trim().max(80).optional(),
              device_scanned_at: z.string(),
              override_reason: z.string().trim().max(160).optional().nullable()
            })
          )
          .min(1)
          .max(200)
      })
      .parse(req.body);

    const u = req.authUser!;
    for (const ev of body.events) {
      if (!hasModePermission(u, ev.scan_mode)) {
        return reply.code(403).send({ error: 'FORBIDDEN', message: `Missing permission for ${ev.scan_mode} scanner mode.` });
      }
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const batchIns = await client.query(
        `INSERT INTO sync_batches (tenant_id, institution_id, device_id, device_code, total_events, uploaded_by, uploaded_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [u.tenantId, body.institution_id, body.device_id ?? null, body.device_code ?? null, body.events.length, u.id, u.name]
      );
      const batch = batchIns.rows[0];
      let acceptedCount = 0;
      let duplicateCount = 0;
      let exceptionCount = 0;
      const results: any[] = [];

      // Replay offline queued scans strictly in chronological device_scanned_at order
      const sortedEvents = [...body.events].sort(
        (a, b) => new Date(a.device_scanned_at).getTime() - new Date(b.device_scanned_at).getTime()
      );
      for (const ev of sortedEvents) {
        const res = await processScanEvent(client, {
          tenantId: u.tenantId!,
          institutionId: body.institution_id,
          qrPayload: ev.qr_payload,
          scanMode: ev.scan_mode,
          gateName: ev.gate_name,
          deviceId: body.device_id,
          deviceScannedAt: ev.device_scanned_at,
          clientEventId: ev.client_event_id,
          isOfflineSync: true,
          syncBatchId: batch.id,
          overrideReason: ev.override_reason,
          timezoneOffsetMinutes: body.timezone_offset_minutes,
          scannedBy: u.id,
          scannedByName: u.name
        });
        if (res.duplicateReplay) duplicateCount++;
        else acceptedCount++;
        if (res.event.sync_exception_flag) exceptionCount++;
        results.push({
          client_event_id: ev.client_event_id,
          duplicateReplay: res.duplicateReplay,
          outcome: res.event.outcome,
          is_allowed: res.event.is_allowed,
          sync_exception_flag: res.event.sync_exception_flag,
          reason_message: res.event.reason_message
        });
      }

      await client.query(
        `UPDATE sync_batches SET accepted_count=$1, duplicate_count=$2, exception_count=$3 WHERE id=$4 AND tenant_id=$5`,
        [acceptedCount, duplicateCount, exceptionCount, batch.id, u.tenantId]
      );

      if (body.device_id) {
        await client.query(
          `UPDATE scan_devices SET last_sync_at=now(), offline_queue_count=0 WHERE id=$1 AND tenant_id=$2`,
          [body.device_id, u.tenantId]
        );
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'OFFLINE_SYNC_BATCH_UPLOADED',
        entityType: 'sync_batches',
        entityId: batch.id,
        newValue: { total: body.events.length, acceptedCount, duplicateCount, exceptionCount },
        ipAddress: req.ip
      });

      return { batchId: batch.id, total: body.events.length, acceptedCount, duplicateCount, exceptionCount, results };
    });

    return reply.send(out);
  });

  // 3. Offline Pack Download (hashes + timings + rules + holidays for zero-internet scanning)
  app.get('/api/v1/scanner/offline-pack', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = req.query as { institutionId?: string };
    if (!institutionId) return reply.code(400).send({ error: 'MISSING_INSTITUTION', message: 'institutionId query param is required' });
    const u = req.authUser!;

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [cardsRes, settingsRes, holidaysRes] = await Promise.all([
        client.query(
          `SELECT c.id, c.unique_id, c.card_kind, c.card_version, c.token_hash, c.status,
                  c.expires_at, c.max_scans, c.pass_category, c.return_required, c.visitor_name, c.guests_allowed,
                  p.full_name AS person_name, p.person_type, p.class_name, p.section
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.status='ACTIVE'`,
          [u.tenantId, institutionId]
        ),
        client.query(
          `SELECT version, school_timings, attendance_rules, security_rules
           FROM institution_settings
           WHERE tenant_id=$1 AND institution_id=$2
           ORDER BY version DESC LIMIT 1`,
          [u.tenantId, institutionId]
        ),
        client.query(
          `SELECT holiday_date::text AS holiday_date, name, holiday_type, disable_scanning
           FROM holiday_calendar
           WHERE tenant_id=$1 AND institution_id=$2 AND holiday_date >= current_date - interval '7 days'
           ORDER BY holiday_date ASC LIMIT 200`,
          [u.tenantId, institutionId]
        )
      ]);

      return {
        institutionId,
        syncedAt: new Date().toISOString(),
        settingsVersion: settingsRes.rows[0]?.version ?? 0,
        school_timings: settingsRes.rows[0]?.school_timings ?? {},
        attendance_rules: settingsRes.rows[0]?.attendance_rules ?? {},
        security_rules: settingsRes.rows[0]?.security_rules ?? {},
        holidays: holidaysRes.rows,
        cards: cardsRes.rows
      };
    });
  });

  // 4. Daily Summary KPIs
  app.get('/api/v1/scanner/summary', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId, date } = req.query as { institutionId?: string; date?: string };
    if (!institutionId) return reply.code(400).send({ error: 'MISSING_INSTITUTION', message: 'institutionId is required' });
    const u = req.authUser!;
    const scanDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const statsRes = await client.query(
        `SELECT
           COUNT(*)::int AS total_scans,
           COUNT(*) FILTER (WHERE outcome = 'VALID_ON_TIME')::int AS on_time,
           COUNT(*) FILTER (WHERE outcome = 'VALID_LATE')::int AS late,
           COUNT(*) FILTER (WHERE outcome = 'VALID_EXIT')::int AS exited,
           COUNT(*) FILTER (WHERE outcome = 'VALID_SERVICE')::int AS service_scans,
           COUNT(*) FILTER (WHERE outcome = 'ALLOWED_OVERRIDE')::int AS overrides,
           COUNT(*) FILTER (WHERE is_allowed = FALSE)::int AS blocked,
           COUNT(*) FILTER (WHERE outcome = 'BLOCKED_REPEAT_ABUSE')::int AS repeat_abuse,
           COUNT(*) FILTER (WHERE is_offline_sync = TRUE)::int AS offline_synced,
           COUNT(*) FILTER (WHERE sync_exception_flag = TRUE AND resolved_at IS NULL)::int AS open_exceptions
         FROM scan_events
         WHERE tenant_id=$1 AND institution_id=$2 AND scan_date=$3`,
        [u.tenantId, institutionId, scanDate]
      );
      const presentRes = await client.query<{ present: number; total_students: number }>(
        `SELECT
           (SELECT COUNT(*)::int FROM attendance_daily WHERE tenant_id=$1 AND institution_id=$2 AND attendance_date=$3) AS present,
           (SELECT COUNT(*)::int FROM people WHERE tenant_id=$1 AND institution_id=$2 AND person_type='STUDENT' AND is_active=TRUE) AS total_students`,
        [u.tenantId, institutionId, scanDate]
      );
      return {
        date: scanDate,
        ...statsRes.rows[0],
        present_people: presentRes.rows[0].present,
        total_students: presentRes.rows[0].total_students
      };
    });
  });

  // 5. Live Scan Feed & Filters
  app.get('/api/v1/scanner/events', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId, date, mode, outcome, search, limit } = req.query as {
      institutionId?: string;
      date?: string;
      mode?: string;
      outcome?: string;
      search?: string;
      limit?: string;
    };
    if (!institutionId) return reply.code(400).send({ error: 'MISSING_INSTITUTION', message: 'institutionId is required' });
    const u = req.authUser!;
    const maxRows = Math.min(300, Math.max(10, Number(limit || 100)));

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const conds = [`e.tenant_id=$1`, `e.institution_id=$2`];
      const params: unknown[] = [u.tenantId, institutionId];
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        params.push(date);
        conds.push(`e.scan_date=$${params.length}`);
      }
      if (mode && ['GATE_ENTRY', 'GATE_EXIT', 'MESS', 'CANTEEN', 'BUS'].includes(mode)) {
        params.push(mode);
        conds.push(`e.scan_mode=$${params.length}`);
      }
      if (outcome === 'BLOCKED') {
        conds.push(`e.is_allowed = FALSE`);
      } else if (outcome === 'ALLOWED') {
        conds.push(`e.is_allowed = TRUE`);
      } else if (outcome) {
        params.push(outcome);
        conds.push(`e.outcome=$${params.length}`);
      }
      if (search && search.trim()) {
        params.push(`%${search.trim().toLowerCase()}%`);
        conds.push(`(LOWER(COALESCE(e.unique_id,'')) LIKE $${params.length} OR LOWER(COALESCE(p.full_name,'')) LIKE $${params.length} OR LOWER(COALESCE(e.meta->>'visitor_name','')) LIKE $${params.length} OR LOWER(COALESCE(e.gate_name,'')) LIKE $${params.length})`);
      }
      params.push(maxRows);
      const res = await client.query(
        `SELECT e.*,
                p.full_name AS person_name, p.person_type, p.class_name, p.section
         FROM scan_events e
         LEFT JOIN people p ON p.id = e.person_id
         WHERE ${conds.join(' AND ')}
         ORDER BY e.device_scanned_at DESC
         LIMIT $${params.length}`,
        params
      );
      return { items: res.rows };
    });
  });

  // 6. Sync Exceptions & Clock Skew Queue
  app.get('/api/v1/scanner/exceptions', { preHandler: [requirePermission('scanner', 'exceptions_review')] }, async (req, reply) => {
    const { institutionId, includeResolved } = req.query as { institutionId?: string; includeResolved?: string };
    if (!institutionId) return reply.code(400).send({ error: 'MISSING_INSTITUTION', message: 'institutionId is required' });
    const u = req.authUser!;

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT e.*, p.full_name AS person_name, p.class_name, p.section
         FROM scan_events e
         LEFT JOIN people p ON p.id = e.person_id
         WHERE e.tenant_id=$1 AND e.institution_id=$2
           AND (e.sync_exception_flag = TRUE OR e.outcome = 'BLOCKED_REPEAT_ABUSE')
           ${includeResolved === 'true' ? '' : 'AND e.resolved_at IS NULL'}
         ORDER BY e.device_scanned_at DESC LIMIT 200`,
        [u.tenantId, institutionId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/scanner/exceptions/:id/resolve', { preHandler: [requirePermission('scanner', 'exceptions_review')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { note } = z.object({ note: z.string().trim().min(2).max(240) }).parse(req.body);
    const u = req.authUser!;

    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE scan_events
         SET resolved_at=now(), resolved_by=$1, resolved_by_name=$2, resolution_note=$3
         WHERE id=$4 AND tenant_id=$5
         RETURNING *`,
        [u.id, u.name, note, id, u.tenantId]
      );
      if (!res.rowCount) return null;
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: res.rows[0].institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SCAN_EXCEPTION_RESOLVED',
        entityType: 'scan_events',
        entityId: id,
        newValue: { note },
        ipAddress: req.ip
      });
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Exception event not found' });
    return reply.send(updated);
  });

  // 7. Registered Scanner Devices / Kiosks
  app.get('/api/v1/scanner/devices', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = req.query as { institutionId?: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM scan_devices
         WHERE tenant_id=$1 ${institutionId ? 'AND institution_id=$2' : ''}
         ORDER BY created_at DESC`,
        institutionId ? [u.tenantId, institutionId] : [u.tenantId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/scanner/devices', { preHandler: [requirePermission('devices', 'manage')] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        device_code: z.string().trim().min(2).max(40),
        device_name: z.string().trim().min(2).max(80),
        default_mode: scanModeSchema.default('GATE_ENTRY'),
        gate_name: z.string().trim().min(1).max(80).default('Main Gate')
      })
      .parse(req.body);
    const u = req.authUser!;
    const dev = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const ins = await client.query(
        `INSERT INTO scan_devices (tenant_id, institution_id, device_code, device_name, default_mode, gate_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [u.tenantId, body.institution_id, body.device_code.toUpperCase(), body.device_name, body.default_mode, body.gate_name, u.id]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'SCAN_DEVICE_REGISTERED',
        entityType: 'scan_devices',
        entityId: ins.rows[0].id,
        newValue: body,
        ipAddress: req.ip
      });
      return ins.rows[0];
    });
    return reply.code(201).send(dev);
  });

  app.delete('/api/v1/scanner/devices/:id', { preHandler: [requirePermission('devices', 'manage')] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(`DELETE FROM scan_devices WHERE id=$1 AND tenant_id=$2 RETURNING id`, [id, u.tenantId]);
      return Boolean(res.rowCount);
    });
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Device not found' });
    return reply.send({ ok: true, id });
  });

  // 8. Real-Time Alerts Feed
  app.get('/api/v1/scanner/alerts', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = req.query as { institutionId?: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM app_alerts
         WHERE tenant_id=$1 ${institutionId ? 'AND institution_id=$2' : ''}
         ORDER BY created_at DESC LIMIT 100`,
        institutionId ? [u.tenantId, institutionId] : [u.tenantId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/scanner/alerts/:id/read', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(`UPDATE app_alerts SET is_read=TRUE WHERE id=$1 AND tenant_id=$2`, [id, u.tenantId]);
      return { ok: true };
    });
  });

  // 9. CSV Export of Scan Events
  app.get('/api/v1/scanner/export', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId, date } = req.query as { institutionId?: string; date?: string };
    if (!institutionId) return reply.code(400).send({ error: 'MISSING_INSTITUTION', message: 'institutionId is required' });
    const u = req.authUser!;
    const scanDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);

    const rows = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT e.device_scanned_at, e.scan_mode, e.gate_name, e.unique_id,
                p.full_name AS person_name, p.class_name, p.section,
                e.pass_category, e.outcome, e.is_allowed, e.reason_message,
                e.is_offline_sync, e.clock_skew_seconds, e.scanned_by_name, e.meta
         FROM scan_events e
         LEFT JOIN people p ON p.id = e.person_id
         WHERE e.tenant_id=$1 AND e.institution_id=$2 AND e.scan_date=$3
         ORDER BY e.device_scanned_at DESC LIMIT 5000`,
        [u.tenantId, institutionId, scanDate]
      );
      return res.rows;
    });

    const header = [
      'Scanned At', 'Mode', 'Gate', 'ID / Pass Code', 'Name / Visitor', 'Class / Dept',
      'Pass Category', 'Outcome', 'Allowed', 'Message', 'Offline Sync', 'Clock Skew (s)', 'Guard'
    ].map(csvSafe).join(',');

    const lines = rows.map((r) => [
      r.device_scanned_at ? new Date(r.device_scanned_at).toISOString() : '',
      r.scan_mode,
      r.gate_name,
      r.unique_id || '',
      r.person_name || r.meta?.visitor_name || '',
      [r.class_name, r.section].filter(Boolean).join(' '),
      r.pass_category || 'PERMANENT',
      r.outcome,
      r.is_allowed ? 'YES' : 'NO',
      r.reason_message,
      r.is_offline_sync ? 'YES' : 'NO',
      r.clock_skew_seconds ?? 0,
      r.scanned_by_name || ''
    ].map(csvSafe).join(','));

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="scan-log-${scanDate}.csv"`);
    return reply.send([header, ...lines].join('\r\n'));
  });
}
