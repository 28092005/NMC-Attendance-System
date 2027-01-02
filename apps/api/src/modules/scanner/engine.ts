import crypto from 'node:crypto';
import type pg from 'pg';
import { FIXED_SCAN_COLORS } from '@campus/shared';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { parseCardQrPayload, verifyTokenHash } from '../../utils/qr.js';

export type ScanMode = 'GATE_ENTRY' | 'GATE_EXIT' | 'MESS' | 'CANTEEN' | 'BUS';

export type ScanOutcome =
  | 'VALID_ON_TIME'
  | 'VALID_LATE'
  | 'VALID_EXIT'
  | 'VALID_SERVICE'
  | 'ALLOWED_OVERRIDE'
  | 'BLOCKED_INVALID_QR'
  | 'BLOCKED_EXPIRED'
  | 'BLOCKED_REVOKED'
  | 'BLOCKED_UNAVAILABLE'
  | 'BLOCKED_HOLIDAY'
  | 'BLOCKED_NON_WORKING_DAY'
  | 'BLOCKED_DUPLICATE'
  | 'BLOCKED_MAX_SCANS'
  | 'BLOCKED_GATE_CLOSED'
  | 'BLOCKED_REPEAT_ABUSE';

export interface ScanInput {
  tenantId: string;
  institutionId: string;
  qrPayload: string;
  scanMode: ScanMode;
  gateName?: string;
  deviceId?: string | null;
  deviceScannedAt?: string;
  clientEventId?: string;
  isOfflineSync?: boolean;
  syncBatchId?: string | null;
  overrideReason?: string | null;
  scannedBy: string;
  scannedByName: string;
  timezoneOffsetMinutes?: number;
}

export interface ScanResult {
  duplicateReplay: boolean;
  needsAllocation?: boolean;
  poolCard?: { id: string; pool_code: string; status: string };
  event: Record<string, any>;
  person: Record<string, any> | null;
  card: Record<string, any> | null;
  alertCreated?: Record<string, any> | null;
}

const WEEKDAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

export function toLocalDateAndMinutes(
  utcDate: Date,
  tzOffsetMinutes?: number
): { localDate: string; localHHMM: number; weekday: string } {
  // JS getTimezoneOffset() returns minutes behind UTC (e.g., IST = -330)
  const offsetMin =
    typeof tzOffsetMinutes === 'number' && Number.isFinite(tzOffsetMinutes)
      ? tzOffsetMinutes
      : -330; // default IST
  const shiftedMs = utcDate.getTime() - offsetMin * 60_000;
  const d = new Date(shiftedMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  return {
    localDate: `${y}-${m}-${day}`,
    localHHMM: hh * 60 + mm,
    weekday: WEEKDAY_CODES[d.getUTCDay()]
  };
}

export function hhmmToMinutes(hhmm?: string | null, fallback = 0): number {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return fallback;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function evaluateEntryTiming(params: {
  localMinutes: number;
  onTimeCutoffHHMM: string;
  entryEndHHMM: string;
  gateCloseHHMM: string;
}): { outcome: 'VALID_ON_TIME' | 'VALID_LATE' | 'BLOCKED_GATE_CLOSED'; color: string; message: string } {
  const onTime = hhmmToMinutes(params.onTimeCutoffHHMM, 8 * 60);
  const entryEnd = hhmmToMinutes(params.entryEndHHMM, 8 * 60 + 30);
  const gateClose = hhmmToMinutes(params.gateCloseHHMM, 8 * 60 + 45);
  const effectiveClose = Math.max(entryEnd, gateClose);

  if (params.localMinutes <= onTime) {
    return {
      outcome: 'VALID_ON_TIME',
      color: FIXED_SCAN_COLORS.valid,
      message: `Entry allowed — On time (cutoff ${params.onTimeCutoffHHMM}).`
    };
  }
  if (params.localMinutes <= effectiveClose) {
    return {
      outcome: 'VALID_LATE',
      color: FIXED_SCAN_COLORS.valid,
      message: `Entry allowed — Recorded (LATE after ${params.onTimeCutoffHHMM}).`
    };
  }
  return {
    outcome: 'BLOCKED_GATE_CLOSED',
    color: FIXED_SCAN_COLORS.blocked,
    message: `Gate closed after ${params.gateCloseHHMM}. Special pass or override required.`
  };
}

async function createAlert(
  client: pg.PoolClient,
  params: {
    tenantId: string;
    institutionId: string;
    alertType: string;
    severity: 'INFO' | 'WARN' | 'CRITICAL';
    title: string;
    message: string;
    entityType?: string;
    entityId?: string | null;
  }
) {
  const ins = await client.query(
    `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING *`,
    [
      params.tenantId,
      params.institutionId,
      params.alertType,
      params.severity,
      params.title,
      params.message,
      params.entityType ?? null,
      params.entityId ?? null
    ]
  );
  const alert = ins.rows[0];
  void publishEvent(CHANNELS.ALERT_CREATED, {
    tenantId: params.tenantId,
    institutionId: params.institutionId,
    alert
  });
  return alert;
}

export async function processScanEvent(
  client: pg.PoolClient,
  input: ScanInput
): Promise<ScanResult> {
  const clientEventId = input.clientEventId || crypto.randomUUID();
  const serverNow = new Date();
  const parsedDeviceDate = input.deviceScannedAt ? new Date(input.deviceScannedAt) : serverNow;
  const deviceScannedAt = Number.isNaN(parsedDeviceDate.getTime()) ? serverNow : parsedDeviceDate;
  const gateName = (input.gateName || 'Main Gate').trim() || 'Main Gate';
  const clockSkewSeconds = Math.round((serverNow.getTime() - deviceScannedAt.getTime()) / 1000);
  const { localDate, localHHMM, weekday } = toLocalDateAndMinutes(deviceScannedAt, input.timezoneOffsetMinutes);

  // 1. Idempotency check (for offline sync batch retries)
  const existing = await client.query(
    `SELECT * FROM scan_events WHERE tenant_id=$1 AND client_event_id=$2 LIMIT 1`,
    [input.tenantId, clientEventId]
  );
  if (existing.rowCount) {
    return {
      duplicateReplay: true,
      event: existing.rows[0],
      person: null,
      card: null
    };
  }

  // Load latest Module 1 institution settings
  const sRes = await client.query(
    `SELECT school_timings, attendance_rules, security_rules
     FROM institution_settings
     WHERE tenant_id=$1 AND institution_id=$2
     ORDER BY version DESC LIMIT 1`,
    [input.tenantId, input.institutionId]
  );
  const timings = sRes.rows[0]?.school_timings ?? {};
  const attRules = sRes.rows[0]?.attendance_rules ?? {};
  const secRules = sRes.rows[0]?.security_rules ?? {};
  const skewWarnSec = Number(secRules.offline_clock_skew_warn_seconds ?? 120);

  let syncExceptionFlag = false;
  let syncExceptionReason: string | null = null;
  if (input.isOfflineSync && Math.abs(clockSkewSeconds) > skewWarnSec) {
    syncExceptionFlag = true;
    syncExceptionReason = `Device clock skew of ${clockSkewSeconds}s exceeds threshold (${skewWarnSec}s).`;
  }

  let outcome: ScanOutcome = 'BLOCKED_INVALID_QR';
  let isAllowed = false;
  let displayColor: string = FIXED_SCAN_COLORS.blocked;
  let reasonMessage = 'Unrecognized or invalid QR code.';
  let cardRow: any = null;
  let personRow: any = null;
  let alertCreated: any = null;
  let poolRowId: string | null = null;
  const meta: Record<string, any> = {};

  // 2. Parse zero-PII QR payload (or check pooled Temp ID card from temp_id_pool)
  const parsedQr = parseCardQrPayload(input.qrPayload);
  const rawTrimmed = input.qrPayload.trim();
  const isBarePoolCode = !parsedQr && /^TMP-[A-Z0-9-]+$/i.test(rawTrimmed);

  if (!parsedQr && !isBarePoolCode) {
    reasonMessage = 'Invalid QR format (expected Smart QR CS1 payload).';
  } else {
    // 3. Lookup permanent/temp card in id_cards first (only when CS1 payload exists)
    const cRes = parsedQr
      ? await client.query(
          `SELECT c.*,
                  eb.event_name AS event_name,
                  p.id AS p_id, p.full_name AS p_full_name, p.person_type AS p_person_type,
                  p.class_name AS p_class_name, p.section AS p_section, p.photo_url AS p_photo_url,
                  p.unique_id AS p_unique_id, p.is_active AS p_is_active
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
           WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.token_hash=$3
           LIMIT 1`,
          [input.tenantId, input.institutionId, parsedQr.tokenHash]
        )
      : { rowCount: 0, rows: [] as any[] };

    let signatureVerified = false;
    if (cRes.rowCount && parsedQr) {
      cardRow = cRes.rows[0];
      if (!verifyTokenHash(cardRow.token_hash, parsedQr.tokenHash)) {
        reasonMessage = 'QR signature mismatch.';
      } else if (cardRow.unique_id !== parsedQr.uniqueId || Number(cardRow.card_version) !== parsedQr.cardVersion) {
        reasonMessage = 'QR version/ID mismatch — old card version rejected.';
      } else {
        signatureVerified = true;
      }
    } else {
      // 3b. Fallback lookup in reusable temp_id_pool (token_hash match for signed QR, or pool_code for bare code on Guard terminal)
      const poolRes = parsedQr
        ? await client.query(
            `SELECT tp.*,
                    p.id AS p_id, p.full_name AS p_full_name, p.person_type AS p_person_type,
                    p.class_name AS p_class_name, p.section AS p_section, p.photo_url AS p_photo_url,
                    p.unique_id AS p_unique_id, p.is_active AS p_is_active
             FROM temp_id_pool tp
             LEFT JOIN people p ON p.id = tp.assigned_person_id
             WHERE tp.tenant_id=$1 AND tp.institution_id=$2 AND tp.token_hash=$3
             LIMIT 1`,
            [input.tenantId, input.institutionId, parsedQr.tokenHash]
          )
        : await client.query(
            `SELECT tp.*,
                    p.id AS p_id, p.full_name AS p_full_name, p.person_type AS p_person_type,
                    p.class_name AS p_class_name, p.section AS p_section, p.photo_url AS p_photo_url,
                    p.unique_id AS p_unique_id, p.is_active AS p_is_active
             FROM temp_id_pool tp
             LEFT JOIN people p ON p.id = tp.assigned_person_id
             WHERE tp.tenant_id=$1 AND tp.institution_id=$2 AND upper(tp.pool_code)=upper($3)
             LIMIT 1`,
            [input.tenantId, input.institutionId, rawTrimmed]
          );

      if (!poolRes.rowCount) {
        reasonMessage = 'QR card not found in this organization (foreign or fake card).';
        meta.uniqueIdAttempted = parsedQr?.uniqueId ?? rawTrimmed;
      } else {
        const poolRow = poolRes.rows[0];
        if (poolRow.status === 'ASSIGNED' && poolRow.expires_at && new Date(poolRow.expires_at).getTime() < deviceScannedAt.getTime()) {
          await client.query(`UPDATE temp_id_pool SET status='EXPIRED' WHERE id=$1`, [poolRow.id]);
          poolRow.status = 'EXPIRED';
        }
        if (poolRow.status === 'AVAILABLE' || poolRow.status === 'RETURNED') {
          if (input.scanMode !== 'GATE_ENTRY') {
            poolRowId = poolRow.id;
            cardRow = {
              id: null,
              unique_id: poolRow.pool_code,
              card_kind: 'TEMP_ONE_DAY',
              pass_category: 'TEMP_POOL',
              card_version: 1,
              visitor_name: null,
              return_required: true
            };
            outcome = 'BLOCKED_UNAVAILABLE';
            reasonMessage = `Unassigned Temp ID ${poolRow.pool_code} — Guard must scan & link it at the Entry Gate first.`;
          } else {
            return {
              duplicateReplay: false,
              needsAllocation: true,
              poolCard: { id: poolRow.id, pool_code: poolRow.pool_code, status: poolRow.status },
              event: {
                id: poolRow.id,
                tenant_id: input.tenantId,
                institution_id: input.institutionId,
                unique_id: poolRow.pool_code,
                scan_mode: input.scanMode,
                gate_name: gateName,
                outcome: 'NEEDS_ALLOCATION',
                is_allowed: false,
                display_color: '#0284C7',
                reason_message: `Temp ID ${poolRow.pool_code} is unassigned — complete the Entry Gate form to issue & mark Present.`,
                scan_date: localDate,
                device_scanned_at: deviceScannedAt.toISOString(),
                meta: { needsAllocation: true, pool_code: poolRow.pool_code }
              },
              person: null,
              card: null,
              alertCreated: null
            };
          }
        } else {
          poolRowId = poolRow.id;
          meta.pool_id = poolRow.id;
          meta.allocated_by_role = poolRow.allocated_by_role ?? null;
          meta.temp_reason = poolRow.reason ?? null;
          cardRow = {
            id: null,
            unique_id: poolRow.pool_code,
            card_kind: 'TEMP_ONE_DAY',
            pass_category: 'TEMP_POOL',
            card_version: 1,
            visitor_name: poolRow.assigned_name,
            visitor_purpose: poolRow.reason
              ? `${poolRow.reason}${poolRow.assigned_srn ? ` (${poolRow.assigned_srn})` : ''}`
              : (poolRow.assigned_srn ? `Pooled Temp Pass (${poolRow.assigned_srn})` : 'Pooled Temp Pass'),
            status: poolRow.status,
            return_required: true,
            is_returned: false,
            expires_at: poolRow.expires_at,
            max_scans: 2,
            valid_from: poolRow.allocated_at,
            p_id: poolRow.p_id,
            p_full_name: poolRow.p_full_name || poolRow.assigned_name,
            p_person_type: poolRow.p_person_type || 'STUDENT',
            p_class_name: poolRow.p_class_name,
            p_section: poolRow.p_section,
            p_photo_url: poolRow.p_photo_url,
            p_unique_id: poolRow.p_unique_id || poolRow.assigned_srn,
            p_is_active: poolRow.p_is_active
          };
          signatureVerified = true;
        }
      }
    }

    if (signatureVerified && cardRow) {
        if (cardRow.p_id) {
          personRow = {
            id: cardRow.p_id,
            full_name: cardRow.p_full_name,
            person_type: cardRow.p_person_type,
            class_name: cardRow.p_class_name,
            section: cardRow.p_section,
            photo_url: cardRow.p_photo_url,
            unique_id: cardRow.p_unique_id,
            is_active: cardRow.p_is_active
          };
        }
        meta.visitor_name = cardRow.visitor_name ?? null;
        meta.visitor_purpose = cardRow.visitor_purpose ?? null;
        meta.event_name = cardRow.event_name ?? null;
        meta.guests_allowed = cardRow.guests_allowed ?? 1;

        // 4. Card & Account status checks
        if (personRow && personRow.is_active === false) {
          outcome = 'BLOCKED_REVOKED';
          reasonMessage = `${personRow.full_name}'s account is deactivated — attendance & gate access disabled.`;
        } else if (cardRow.status === 'AVAILABLE') {
          outcome = 'BLOCKED_UNAVAILABLE';
          reasonMessage = `Reusable badge ${cardRow.unique_id} is currently returned/AVAILABLE. Check it out at the Visitor Desk first.`;
        } else if (cardRow.status === 'REPLACED' || cardRow.status === 'DISABLED') {
          outcome = 'BLOCKED_REVOKED';
          reasonMessage = cardRow.status === 'DISABLED'
            ? `Temp pass ${cardRow.unique_id} is disabled.`
            : `Old card replaced by a newer version. Use the latest card.`;
        } else if (cardRow.status === 'REVOKED' || cardRow.is_returned) {
          outcome = 'BLOCKED_REVOKED';
          reasonMessage = cardRow.is_returned
            ? `Temporary pass ${cardRow.unique_id} was already returned & deactivated.`
            : `Card ${cardRow.unique_id} has been revoked.`;
        } else if (
          cardRow.status === 'EXPIRED' ||
          (cardRow.expires_at && new Date(cardRow.expires_at).getTime() < deviceScannedAt.getTime())
        ) {
          outcome = 'BLOCKED_EXPIRED';
          reasonMessage = `Pass ${cardRow.unique_id} expired at ${new Date(cardRow.expires_at).toLocaleString()}.`;
        } else {
          // 5. Repeat-Scan Deduplication & Cooldown Escalation:
          //    - Active cooldown block -> BLOCKED_REPEAT_ABUSE (instruct to contact Principal)
          //    - Repeat scans 1–3 within day -> INFO ("Valid - Already Scanned"), no WARN alert, no block, no double-count
          //    - Scan 4+ (>3 scans) -> Temp block (15–30m configurable), WARN alert escalated to Principal (REPORTED_TO_PRINCIPAL)
          const cooldownMins = Math.min(30, Math.max(15, Number(secRules.repeat_scan_cooldown_minutes ?? 15)));
          const blockCol = poolRowId ? 'temp_pool_id' : 'id_card_id';
          const blockKeyId = poolRowId ?? cardRow.id;
          const activeBlockRes = await client.query(
            `SELECT * FROM qr_scan_blocks
             WHERE tenant_id=$1 AND institution_id=$2 AND ${blockCol}=$3
               AND gate_name=$4 AND scan_mode=$5
               AND unblocked_at IS NULL AND block_until > now()
             ORDER BY block_until DESC LIMIT 1`,
            [input.tenantId, input.institutionId, blockKeyId, gateName, input.scanMode]
          );
          if (activeBlockRes.rowCount && !input.overrideReason) {
            const blk = activeBlockRes.rows[0];
            const remMin = Math.max(1, Math.ceil((new Date(blk.block_until).getTime() - Date.now()) / 60_000));
            return {
              duplicateReplay: true,
              event: {
                id: blk.id,
                tenant_id: input.tenantId,
                institution_id: input.institutionId,
                client_event_id: clientEventId,
                unique_id: cardRow.unique_id,
                scan_mode: input.scanMode,
                gate_name: gateName,
                outcome: 'BLOCKED_REPEAT_ABUSE',
                is_allowed: false,
                display_color: FIXED_SCAN_COLORS.blocked,
                severity: 'WARN',
                reason_message: `Temporarily blocked at ${gateName} (${remMin} min left). Repeated scanning detected — please contact the Principal.`,
                scan_date: localDate,
                device_scanned_at: deviceScannedAt.toISOString(),
                sync_exception_flag: false,
                meta: {
                  cooldownActive: true,
                  block_id: blk.id,
                  block_until: blk.block_until,
                  remaining_minutes: remMin,
                  scan_count: blk.scan_count,
                  report_status: blk.report_status
                }
              },
              person: personRow,
              card: {
                id: cardRow.id,
                unique_id: cardRow.unique_id,
                card_kind: cardRow.card_kind,
                pass_category: cardRow.pass_category,
                card_version: cardRow.card_version,
                visitor_name: cardRow.visitor_name
              },
              alertCreated: null
            };
          }

          const dupTodayRes = await client.query(
            `SELECT id, device_scanned_at, gate_name
             FROM scan_events
             WHERE tenant_id=$1
               AND (${blockCol}=$2 ${personRow ? 'OR person_id=$5' : ''})
               AND scan_mode=$3
               AND scan_date=$4
               AND is_allowed=TRUE
             ORDER BY device_scanned_at ASC
             LIMIT 1`,
            personRow
              ? [input.tenantId, blockKeyId, input.scanMode, localDate, personRow.id]
              : [input.tenantId, blockKeyId, input.scanMode, localDate]
          );
          if (dupTodayRes.rowCount && !input.overrideReason) {
            const firstScan = dupTodayRes.rows[0];
            const firstTimeStr = new Date(firstScan.device_scanned_at).toLocaleTimeString('en-US', {
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
              timeZone: 'Asia/Kolkata'
            });
            const personLabel = personRow?.full_name || cardRow.visitor_name || cardRow.unique_id;

            // Track total scan count today for this card+gate+mode
            const existingBlk = await client.query(
              `SELECT * FROM qr_scan_blocks
               WHERE tenant_id=$1 AND institution_id=$2 AND ${blockCol}=$3
                 AND gate_name=$4 AND scan_mode=$5
                 AND created_at::date = $6::date
                 AND unblocked_at IS NULL
               ORDER BY created_at DESC LIMIT 1`,
              [input.tenantId, input.institutionId, blockKeyId, gateName, input.scanMode, localDate]
            );

            let scanCount = 2; // first valid scan = 1, first repeat = 2
            let blockRow: any = null;
            if (existingBlk.rowCount) {
              scanCount = Number(existingBlk.rows[0].scan_count) + 1;
              const shouldBlock = scanCount >= 4;
              const upd = await client.query(
                `UPDATE qr_scan_blocks
                 SET scan_count = $1,
                     block_until = CASE WHEN $2 THEN now() + make_interval(mins => $3) ELSE block_until END,
                     report_status = CASE WHEN $2 THEN 'REPORTED_TO_PRINCIPAL' ELSE report_status END,
                     updated_at = now()
                 WHERE id = $4
                 RETURNING *`,
                [scanCount, shouldBlock, cooldownMins, existingBlk.rows[0].id]
              );
              blockRow = upd.rows[0];
            } else {
              const ins = await client.query(
                `INSERT INTO qr_scan_blocks (tenant_id, institution_id, id_card_id, temp_pool_id, person_id, person_label, gate_name, scan_mode, scan_count, report_status)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'NONE')
                 RETURNING *`,
                [input.tenantId, input.institutionId, poolRowId ? null : cardRow.id, poolRowId, personRow?.id ?? null, personLabel, gateName, input.scanMode, scanCount]
              );
              blockRow = ins.rows[0];
            }

            if (scanCount <= 3) {
              // Scans 1–3: INFO only — NO WARN alert, NO temp block, NO double-counting!
              return {
                duplicateReplay: true,
                event: {
                  id: firstScan.id,
                  tenant_id: input.tenantId,
                  institution_id: input.institutionId,
                  client_event_id: clientEventId,
                  unique_id: cardRow.unique_id,
                  scan_mode: input.scanMode,
                  gate_name: gateName,
                  outcome: 'BLOCKED_DUPLICATE',
                  is_allowed: false,
                  display_color: FIXED_SCAN_COLORS.late,
                  severity: 'INFO',
                  reason_message: `Valid (Already Scanned #${scanCount}/3) at ${firstTimeStr} (${firstScan.gate_name}). Attendance NOT double-counted.`,
                  scan_date: localDate,
                  device_scanned_at: deviceScannedAt.toISOString(),
                  sync_exception_flag: false,
                  meta: {
                    duplicateIgnored: true,
                    scan_count: scanCount,
                    report_status: 'NONE',
                    firstScannedAt: firstScan.device_scanned_at,
                    firstGate: firstScan.gate_name
                  }
                },
                person: personRow,
                card: {
                  id: cardRow.id,
                  unique_id: cardRow.unique_id,
                  card_kind: cardRow.card_kind,
                  pass_category: cardRow.pass_category,
                  card_version: cardRow.card_version,
                  visitor_name: cardRow.visitor_name
                },
                alertCreated: null
              };
            }

            // Scan 4+: Temp block + Escalate WARN alert to Principal!
            alertCreated = await createAlert(client, {
              tenantId: input.tenantId,
              institutionId: input.institutionId,
              alertType: 'REPEAT_SCAN_ABUSE',
              severity: 'WARN',
              title: 'Repeated QR Scan — Reported to Principal',
              message: `${personLabel} (${cardRow.unique_id}) scanned ${scanCount} times at ${gateName} (${input.scanMode}). Blocked for ${cooldownMins} min (until ${new Date(blockRow.block_until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })}). Status: REPORTED_TO_PRINCIPAL.`,
              entityType: 'qr_scan_blocks',
              entityId: blockRow.id
            });

            return {
              duplicateReplay: true,
              event: {
                id: blockRow.id,
                tenant_id: input.tenantId,
                institution_id: input.institutionId,
                client_event_id: clientEventId,
                unique_id: cardRow.unique_id,
                scan_mode: input.scanMode,
                gate_name: gateName,
                outcome: 'BLOCKED_REPEAT_ABUSE',
                is_allowed: false,
                display_color: FIXED_SCAN_COLORS.blocked,
                severity: 'WARN',
                reason_message: `Blocked (${scanCount} scans detected). Cooldown active for ${cooldownMins} min — please contact the Principal.`,
                scan_date: localDate,
                device_scanned_at: deviceScannedAt.toISOString(),
                sync_exception_flag: false,
                meta: {
                  cooldownActive: true,
                  block_id: blockRow.id,
                  block_until: blockRow.block_until,
                  remaining_minutes: cooldownMins,
                  scan_count: scanCount,
                  gate_id: gateName,
                  report_status: 'REPORTED_TO_PRINCIPAL'
                }
              },
              person: personRow,
              card: {
                id: cardRow.id,
                unique_id: cardRow.unique_id,
                card_kind: cardRow.card_kind,
                pass_category: cardRow.pass_category,
                card_version: cardRow.card_version,
                visitor_name: cardRow.visitor_name
              },
              alertCreated
            };
          } else {
            const isGateMode = input.scanMode === 'GATE_ENTRY' || input.scanMode === 'GATE_EXIT';

            // 6. Holiday, Half-Day & working-day check (Gate modes only, if configured)
            let blockedByCalendar = false;
            const holRes = await client.query<{ name: string; holiday_type: string; half_day_end_time: string | null; disable_scanning: boolean }>(
              `SELECT name, holiday_type, half_day_end_time, disable_scanning FROM holiday_calendar
               WHERE tenant_id=$1 AND institution_id=$2 AND holiday_date=$3 LIMIT 1`,
              [input.tenantId, input.institutionId, localDate]
            );
            const calRow = holRes.rows[0] ?? null;
            const isHalfDayByCal = Boolean(calRow && calRow.holiday_type === 'HALF_DAY');
            const isHalfDayByWeekday = Boolean(
              timings.half_day_enabled &&
                Array.isArray(timings.half_day_weekdays) &&
                timings.half_day_weekdays.includes(weekday)
            );
            const isHalfDayToday = isHalfDayByCal || isHalfDayByWeekday;
            const halfDayExitHHMM = calRow?.half_day_end_time || timings.half_day_end_time || '12:30';
            if (isHalfDayToday) {
              meta.is_half_day = true;
              meta.effective_exit_time = halfDayExitHHMM;
              if (calRow?.name) meta.half_day_reason = calRow.name;
            }

            if (isGateMode && timings.block_scans_on_holidays !== false && cardRow.pass_category !== 'EVENT_FAMILY') {
              if (calRow && calRow.disable_scanning && !input.overrideReason) {
                outcome = 'BLOCKED_HOLIDAY';
                displayColor = FIXED_SCAN_COLORS.blocked;
                reasonMessage = `Scanning paused for holiday: ${calRow.name}.`;
                blockedByCalendar = true;
              } else if (
                !isHalfDayByCal &&
                Array.isArray(timings.working_days) &&
                timings.working_days.length > 0 &&
                !timings.working_days.includes(weekday) &&
                !input.overrideReason
              ) {
                outcome = 'BLOCKED_NON_WORKING_DAY';
                displayColor = FIXED_SCAN_COLORS.blocked;
                reasonMessage = `${weekday} is marked as a non-working day in Timings & Rules.`;
                blockedByCalendar = true;
              }
            }

            // 7. Temp Pass Max Gate Scans check — STRICTLY GATE_ENTRY / GATE_EXIT ONLY!
            let blockedByMaxScans = false;
            if (!blockedByCalendar && isGateMode && cardRow.card_kind === 'TEMP_ONE_DAY' && cardRow.max_scans && cardRow.valid_from) {
              const usedRes = await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM scan_events
                 WHERE tenant_id=$1 AND ${blockCol}=$2
                   AND scan_mode IN ('GATE_ENTRY', 'GATE_EXIT')
                   AND is_allowed = TRUE
                   AND device_scanned_at >= $3::timestamptz`,
                [input.tenantId, blockKeyId, cardRow.valid_from]
              );
              const used = usedRes.rows[0].cnt;
              meta.gate_scans_used = used;
              meta.gate_scans_max = cardRow.max_scans;
              if (used >= Number(cardRow.max_scans) && !input.overrideReason) {
                outcome = 'BLOCKED_MAX_SCANS';
                displayColor = FIXED_SCAN_COLORS.blocked;
                reasonMessage = `Max gate scans reached (${used}/${cardRow.max_scans}). Mess/Canteen remain unrestricted.`;
                blockedByMaxScans = true;
              }
            }

            // 8. Mode-specific evaluation
            if (!blockedByCalendar && !blockedByMaxScans) {
              if (input.scanMode === 'GATE_ENTRY') {
                // Check one-entry-per-day rule for permanent cards
                let dupToday = false;
                if (
                  cardRow.card_kind === 'PERMANENT' &&
                  personRow &&
                  attRules.one_entry_per_day !== false &&
                  !input.overrideReason
                ) {
                  const eRes = await client.query<{ cnt: number }>(
                    `SELECT count(*)::int AS cnt FROM scan_events
                     WHERE tenant_id=$1 AND person_id=$2 AND scan_date=$3 AND scan_mode='GATE_ENTRY' AND is_allowed=TRUE`,
                    [input.tenantId, personRow.id, localDate]
                  );
                  if (eRes.rows[0].cnt > 0) dupToday = true;
                }

                if (dupToday) {
                  outcome = 'BLOCKED_DUPLICATE';
                  displayColor = FIXED_SCAN_COLORS.blocked;
                  reasonMessage = `Already entered today (${localDate}). One entry per day is enabled.`;
                } else if (cardRow.pass_category === 'EVENT_FAMILY' || cardRow.pass_category === 'VISITOR') {
                  outcome = 'VALID_ON_TIME';
                  isAllowed = true;
                  displayColor = FIXED_SCAN_COLORS.valid;
                  const gText = cardRow.guests_allowed > 1 ? ` · Admits ${cardRow.guests_allowed}` : '';
                  reasonMessage = `${cardRow.pass_category === 'EVENT_FAMILY' ? 'Event pass' : 'Visitor pass'} accepted${gText}.`;
                } else {
                  const timingEval = evaluateEntryTiming({
                    localMinutes: localHHMM,
                    onTimeCutoffHHMM: timings.on_time_cutoff || '08:00',
                    entryEndHHMM: timings.entry_end || '08:30',
                    gateCloseHHMM: timings.gate_close || '08:45'
                  });
                  if (timingEval.outcome === 'BLOCKED_GATE_CLOSED' && input.overrideReason) {
                    outcome = 'ALLOWED_OVERRIDE';
                    isAllowed = true;
                    displayColor = FIXED_SCAN_COLORS.late;
                    reasonMessage = `Override allowed after gate close: ${input.overrideReason}`;
                  } else {
                    outcome = timingEval.outcome;
                    displayColor = timingEval.color;
                    reasonMessage = timingEval.message;
                    isAllowed = timingEval.outcome !== 'BLOCKED_GATE_CLOSED';
                  }
                }
              } else if (input.scanMode === 'GATE_EXIT') {
                // Enforce Principal-scheduled exit date & time on approved gate passes
                let blockedBySchedule = false;
                if (personRow) {
                  const schedRes = await client.query<{ scheduled_exit_at: Date | null }>(
                    `SELECT scheduled_exit_at FROM gate_pass_requests
                     WHERE tenant_id=$1 AND institution_id=$2 AND person_id=$3
                       AND status='APPROVED' AND scheduled_exit_at IS NOT NULL
                     ORDER BY scheduled_exit_at ASC LIMIT 1`,
                    [input.tenantId, input.institutionId, personRow.id]
                  );
                  const schedAt = schedRes.rows[0]?.scheduled_exit_at;
                  if (schedAt && new Date(schedAt).getTime() > deviceScannedAt.getTime() + 60_000) {
                    const whenStr = new Date(schedAt).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      hour: 'numeric',
                      minute: '2-digit',
                      hour12: true,
                      timeZone: 'Asia/Kolkata'
                    });
                    blockedBySchedule = true;
                    outcome = 'BLOCKED_GATE_CLOSED';
                    isAllowed = false;
                    displayColor = FIXED_SCAN_COLORS.blocked;
                    reasonMessage = `Exit not allowed before Principal's scheduled time (${whenStr}).`;
                    meta.scheduled_exit_at = new Date(schedAt).toISOString();
                  }
                }
                if (!blockedBySchedule) {
                  outcome = 'VALID_EXIT';
                  isAllowed = true;
                  displayColor = FIXED_SCAN_COLORS.valid;
                  reasonMessage = meta.is_half_day
                    ? `Half-day exit recorded at ${gateName} (dismissal ${meta.effective_exit_time}).`
                    : `Exit recorded at ${gateName}.`;
                }

                // Real-time sync back to Module 2 Temp Pass Hub!
                if (isAllowed && cardRow.card_kind === 'TEMP_ONE_DAY' && cardRow.return_required !== false && !cardRow.is_returned) {
                  if (!poolRowId && cardRow.id) {
                    await client.query(
                      `UPDATE id_cards
                       SET exit_scanned_at = COALESCE(exit_scanned_at, $1),
                           exit_scan_gate = COALESCE(exit_scan_gate, $2)
                       WHERE id=$3 AND tenant_id=$4`,
                      [deviceScannedAt.toISOString(), gateName, cardRow.id, input.tenantId]
                    );
                  }
                  meta.temp_pass_exit_flagged = true;
                  reasonMessage = `Exit recorded — Reminder: collect physical pass ${cardRow.unique_id} back!`;
                  void publishEvent(CHANNELS.TEMP_PASS_UPDATED, {
                    tenantId: input.tenantId,
                    institutionId: input.institutionId,
                    action: 'temp_pass_exit_scanned',
                    passId: poolRowId || cardRow.id
                  });
                  alertCreated = await createAlert(client, {
                    tenantId: input.tenantId,
                    institutionId: input.institutionId,
                    alertType: 'TEMP_PASS_UNRETURNED_EXIT',
                    severity: 'WARN',
                    title: 'Exited — Temp Pass Not Returned',
                    message: `${personRow?.full_name || cardRow.visitor_name || cardRow.unique_id} exited at ${gateName} without returning pass ${cardRow.unique_id}.`,
                    entityType: poolRowId ? 'temp_id_pool' : 'id_cards',
                    entityId: poolRowId || cardRow.id
                  });
                }
              } else {
                // MESS, CANTEEN, BUS — check wallet status & meal slot rules when scanning MESS/CANTEEN
                if ((input.scanMode === 'MESS' || input.scanMode === 'CANTEEN') && personRow) {
                  const wRes = await client.query<{ id: string; balance_paise: string; status: string; pin_reset_required: boolean; is_active: boolean }>(
                    `SELECT id, balance_paise, COALESCE(status, 'active') AS status, COALESCE(pin_reset_required, FALSE) AS pin_reset_required, COALESCE(is_active, TRUE) AS is_active
                     FROM wallets WHERE tenant_id = $1 AND person_id = $2 LIMIT 1`,
                    [input.tenantId, personRow.id]
                  );
                  const w = wRes.rows[0];
                  if (w && (w.status === 'frozen' || !w.is_active)) {
                    outcome = 'BLOCKED_REVOKED';
                    isAllowed = false;
                    displayColor = FIXED_SCAN_COLORS.blocked;
                    reasonMessage = 'Wallet is FROZEN. Contact campus office.';
                    meta.wallet_reason = 'FROZEN';
                  } else if (w && (w.status === 'pin_reset_required' || w.pin_reset_required)) {
                    outcome = 'BLOCKED_UNAVAILABLE';
                    isAllowed = false;
                    displayColor = FIXED_SCAN_COLORS.late;
                    reasonMessage = 'PIN_RESET_REQUIRED — Parent must reset m-Wallet PIN before spending.';
                    meta.wallet_reason = 'PIN_RESET_REQUIRED';
                  } else {
                    outcome = 'VALID_SERVICE';
                    isAllowed = true;
                    displayColor = FIXED_SCAN_COLORS.valid;
                    reasonMessage = `${input.scanMode} scan verified (OK).`;
                    meta.wallet_reason = 'OK';
                  }
                } else {
                  outcome = 'VALID_SERVICE';
                  isAllowed = true;
                  displayColor = FIXED_SCAN_COLORS.valid;
                  reasonMessage = `${input.scanMode} scan verified.`;
                }
              }

              if (isAllowed && isGateMode && cardRow.card_kind === 'TEMP_ONE_DAY' && cardRow.max_scans) {
                meta.gate_scans_used = (meta.gate_scans_used ?? 0) + 1;
              }
            }
          }
        }
    }
  }

  // Flag override on any allowed override
  if (input.overrideReason && !isAllowed && cardRow) {
    outcome = 'ALLOWED_OVERRIDE';
    isAllowed = true;
    displayColor = FIXED_SCAN_COLORS.late;
    reasonMessage = `Guard override applied: ${input.overrideReason}`;
  }

  if (syncExceptionFlag && !alertCreated) {
    alertCreated = await createAlert(client, {
      tenantId: input.tenantId,
      institutionId: input.institutionId,
      alertType: 'SYNC_CONFLICT_EXCEPTION',
      severity: 'WARN',
      title: 'Offline Clock Skew Detected',
      message: `${cardRow?.unique_id || 'Scan'} at ${gateName}: ${syncExceptionReason}`,
      entityType: 'scan_events',
      entityId: null
    });
  }

  // Deduplicate repeated BLOCKED scans for the exact same card + mode + outcome today
  // so holding a card in front of the webcam never creates 7 duplicate rows!
  if (!isAllowed && !input.overrideReason && cardRow && !syncExceptionFlag) {
    const dupCol = poolRowId ? 'temp_pool_id' : 'id_card_id';
    const dupKey = poolRowId ?? cardRow.id;
    const dupBlocked = await client.query(
      `SELECT * FROM scan_events
       WHERE tenant_id=$1 AND institution_id=$2 AND ${dupCol}=$3
         AND scan_mode=$4 AND scan_date=$5 AND outcome=$6 AND is_allowed=FALSE
       ORDER BY device_scanned_at DESC LIMIT 1`,
      [input.tenantId, input.institutionId, dupKey, input.scanMode, localDate, outcome]
    );
    if (dupBlocked.rowCount) {
      return {
        duplicateReplay: true,
        event: {
          ...dupBlocked.rows[0],
          reason_message: `${reasonMessage} (Duplicate attempt ignored — already logged once today.)`,
          meta: { ...(dupBlocked.rows[0].meta ?? {}), duplicateIgnored: true }
        },
        person: personRow,
        card: {
          id: poolRowId || cardRow.id,
          unique_id: cardRow.unique_id,
          card_kind: cardRow.card_kind,
          pass_category: cardRow.pass_category,
          card_version: cardRow.card_version,
          visitor_name: cardRow.visitor_name,
          visitor_purpose: cardRow.visitor_purpose,
          event_name: cardRow.event_name,
          guests_allowed: cardRow.guests_allowed,
          max_scans: cardRow.max_scans,
          return_required: cardRow.return_required
        },
        alertCreated: null
      };
    }
  }

  const ins = await client.query(
    `INSERT INTO scan_events (
       tenant_id, institution_id, client_event_id, person_id, id_card_id, temp_pool_id, device_id, sync_batch_id,
       unique_id, card_kind, pass_category, scan_mode, gate_name, outcome, is_allowed,
       display_color, reason_message, override_reason, scan_date, is_offline_sync,
       device_scanned_at, server_received_at, clock_skew_seconds,
       sync_exception_flag, sync_exception_reason, scanned_by, scanned_by_name, meta
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,now(),$22,$23,$24,$25,$26,$27::jsonb
     ) RETURNING *`,
    [
      input.tenantId,
      input.institutionId,
      clientEventId,
      personRow?.id ?? null,
      poolRowId ? null : (cardRow?.id ?? null),
      poolRowId,
      input.deviceId ?? null,
      input.syncBatchId ?? null,
      cardRow?.unique_id ?? parsedQr?.uniqueId ?? null,
      cardRow?.card_kind ?? null,
      cardRow?.pass_category ?? null,
      input.scanMode,
      gateName,
      outcome,
      isAllowed,
      displayColor,
      reasonMessage,
      input.overrideReason ?? null,
      localDate,
      Boolean(input.isOfflineSync),
      deviceScannedAt.toISOString(),
      clockSkewSeconds,
      syncExceptionFlag,
      syncExceptionReason,
      input.scannedBy,
      input.scannedByName,
      JSON.stringify(meta)
    ]
  );

  // 9. Update daily attendance rollup for linked Student/Staff
  if (isAllowed && personRow && (input.scanMode === 'GATE_ENTRY' || input.scanMode === 'GATE_EXIT')) {
    if (input.scanMode === 'GATE_ENTRY') {
      const entryStatus =
        outcome === 'VALID_LATE' ? 'LATE' : outcome === 'ALLOWED_OVERRIDE' ? 'OVERRIDE' : 'ON_TIME';
      const dailyStatus = entryStatus === 'LATE' ? 'LATE' : 'PRESENT';
      await client.query(
        `INSERT INTO attendance_daily (
           tenant_id, institution_id, person_id, attendance_date,
           first_entry_at, first_entry_status, entry_count, status
         ) VALUES ($1,$2,$3,$4,$5,$6,1,$7)
         ON CONFLICT (tenant_id, institution_id, person_id, attendance_date)
         DO UPDATE SET
           first_entry_at = COALESCE(attendance_daily.first_entry_at, EXCLUDED.first_entry_at),
           first_entry_status = COALESCE(attendance_daily.first_entry_status, EXCLUDED.first_entry_status),
           entry_count = attendance_daily.entry_count + 1,
           status = CASE WHEN attendance_daily.status = 'ABSENT' THEN EXCLUDED.status ELSE attendance_daily.status END`,
        [input.tenantId, input.institutionId, personRow.id, localDate, deviceScannedAt.toISOString(), entryStatus, dailyStatus]
      );
    } else {
      await client.query(
        `INSERT INTO attendance_daily (
           tenant_id, institution_id, person_id, attendance_date,
           last_exit_at, exit_count, status
         ) VALUES ($1,$2,$3,$4,$5,1,'EXITED')
         ON CONFLICT (tenant_id, institution_id, person_id, attendance_date)
         DO UPDATE SET
           last_exit_at = GREATEST(COALESCE(attendance_daily.last_exit_at, EXCLUDED.last_exit_at), EXCLUDED.last_exit_at),
           exit_count = attendance_daily.exit_count + 1,
           status = 'EXITED'`,
        [input.tenantId, input.institutionId, personRow.id, localDate, deviceScannedAt.toISOString()]
      );
      // Automatically mark any Principal-approved gate pass as CHECKED_OUT upon real Gate Exit QR scan
      await client.query(
        `UPDATE gate_pass_requests
         SET status = 'CHECKED_OUT',
             checked_out_at = $1,
             checked_out_by_name = COALESCE(checked_out_by_name, 'Gate Exit Scanner')
         WHERE tenant_id = $2 AND institution_id = $3 AND person_id = $4 AND status = 'APPROVED'`,
        [deviceScannedAt.toISOString(), input.tenantId, input.institutionId, personRow.id]
      );
    }
  }

  const event = ins.rows[0];
  void publishEvent(CHANNELS.SCAN_RECORDED, {
    tenantId: input.tenantId,
    institutionId: input.institutionId,
    eventId: event.id,
    scanMode: input.scanMode,
    outcome,
    isAllowed,
    scanDate: localDate
  });

  return {
    duplicateReplay: false,
    event,
    person: personRow,
    card: cardRow
      ? {
          id: cardRow.id,
          unique_id: cardRow.unique_id,
          card_kind: cardRow.card_kind,
          pass_category: cardRow.pass_category,
          card_version: cardRow.card_version,
          visitor_name: cardRow.visitor_name,
          visitor_purpose: cardRow.visitor_purpose,
          event_name: cardRow.event_name,
          guests_allowed: cardRow.guests_allowed,
          max_scans: cardRow.max_scans,
          return_required: cardRow.return_required
        }
      : null,
    alertCreated
  };
}
