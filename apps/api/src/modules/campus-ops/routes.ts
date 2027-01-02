import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { withDbContext } from '../../db/pool.js';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { authenticate } from '../../plugins/auth.js';
import {
  createDynamicGatewayOrder,
  hasRealGatewayKeys,
  verifyCashfreeWebhookSignature,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  type DynamicGatewayProvider,
  type GatewayCredentials
} from '../../providers/payment.js';
import { sendWithTenantOrPlatformSmtp } from '../../providers/notifications.js';
import { writeAuditLog } from '../../utils/audit.js';
import { decryptSecretAes256Gcm, hashSecret, sha256Hex, verifySecret } from '../../utils/crypto.js';

function hasAnyPerm(
  user: { isSuperAdmin: boolean; isTenantAdmin: boolean; isUnitAdmin?: boolean; permissions: Set<string> },
  perms: string[]
): boolean {
  if (user.isSuperAdmin || user.isTenantAdmin || user.isUnitAdmin || user.permissions.has('*')) return true;
  return perms.some((p) => user.permissions.has(p));
}

async function isBusDriverUser(
  client: any,
  tenantId: string,
  userId: string
): Promise<boolean> {
  const r = await client.query(
    `SELECT r.code, r.name
     FROM user_roles ur
     JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
     WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_active = TRUE
       AND (ur.valid_from IS NULL OR ur.valid_from <= now())
       AND (ur.valid_until IS NULL OR ur.valid_until >= now())`,
    [tenantId, userId]
  );
  return r.rows.some((row: any) => /DRIVER/i.test(String(row.code ?? '')) || /DRIVER/i.test(String(row.name ?? '')));
}

async function verifyDriverCanOperateRoute(
  client: any,
  u: { id: string; tenantId: string | null; isSuperAdmin: boolean; isTenantAdmin: boolean; isUnitAdmin?: boolean; permissions: Set<string> },
  routeId: string
): Promise<{ ok: true; route: any } | { ok: false; code: number; error: string; message: string }> {
  const targetRes = await client.query(`SELECT * FROM bus_routes WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [routeId, u.tenantId]);
  if (!targetRes.rowCount) {
    return { ok: false, code: 404, error: 'NOT_FOUND', message: 'Bus route not found.' };
  }
  const target = targetRes.rows[0];
  const isTransportAdmin = hasAnyPerm(u, ['transport.manage', 'institutions.update', 'settings.update', 'users.manage']);
  if (isTransportAdmin) return { ok: true, route: target };

  if (target.driver_user_id && target.driver_user_id !== u.id) {
    return {
      ok: false,
      code: 403,
      error: 'DRIVER_ROUTE_MISMATCH',
      message: `Route ${target.route_code} is assigned to a different Bus Driver.`
    };
  }
  const ownOther = await client.query(
    `SELECT route_code FROM bus_routes WHERE tenant_id = $1 AND driver_user_id = $2 AND id <> $3 LIMIT 1`,
    [u.tenantId, u.id, routeId]
  );
  if (ownOther.rowCount) {
    return {
      ok: false,
      code: 403,
      error: 'DRIVER_ROUTE_MISMATCH',
      message: `Your Bus Driver login is assigned to ${ownOther.rows[0].route_code} — cannot operate ${target.route_code}.`
    };
  }
  return { ok: true, route: target };
}

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function registerCampusOpsRoutes(app: FastifyInstance): void {
  // ===== 1. m-WALLET, MESS & CANTEEN =====
  app.get('/api/v1/wallets', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        search: z.string().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'reports.read', 'cards.read', 'users.manage', 'attendance.unlock', 'passes.approve_final'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing wallet/mess permission.' });
    }

    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const today = new Date().toISOString().slice(0, 10);
      const params: unknown[] = [u.tenantId, q.institutionId, today];
      let searchSql = '';
      if (q.search?.trim()) {
        params.push(`%${q.search.trim().toLowerCase()}%`);
        searchSql = `AND (lower(p.full_name) LIKE $4 OR lower(p.unique_id) LIKE $4)`;
      }
      const res = await client.query(
        `SELECT
           p.id AS person_id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section, p.photo_url, p.roll_no,
           w.id AS wallet_id,
           COALESCE(w.balance_paise, 0)::bigint AS balance_paise,
           COALESCE(w.daily_limit_paise, 50000)::bigint AS daily_limit_paise,
           COALESCE(w.low_balance_alert_paise, 5000)::bigint AS low_balance_alert_paise,
           (w.pin_hash IS NOT NULL) AS has_pin,
           COALESCE(w.pin_reset_required, FALSE) AS pin_reset_required,
           COALESCE(w.is_locked, FALSE) AS is_locked,
           COALESCE(w.failed_pin_attempts, 0)::int AS failed_pin_attempts,
           COALESCE(w.status, 'active') AS wallet_status,
           w.pin_set_by_role,
           COALESCE(w.is_active, TRUE) AS is_active,
           COALESCE((
             SELECT sum(wt.amount_paise)
             FROM wallet_transactions wt
             WHERE wt.tenant_id = p.tenant_id
               AND wt.person_id = p.id
               AND wt.txn_type = 'CANTEEN_CHARGE'
               AND wt.txn_date = $3::date
           ), 0)::bigint AS canteen_spent_today_paise
         FROM people p
         LEFT JOIN wallets w ON w.tenant_id = p.tenant_id AND w.person_id = p.id
         WHERE p.tenant_id = $1 AND p.institution_id = $2 AND p.is_active ${searchSql}
         ORDER BY p.full_name ASC
         LIMIT 150`,
        params
      );
      return res.rows;
    });
    return { items };
  });

  app.get('/api/v1/wallets/transactions', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        personId: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50)
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'reports.read', 'cards.read', 'users.manage', 'attendance.unlock', 'passes.approve_final'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const items = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      let pFilter = '';
      if (q.personId) {
        params.push(q.personId);
        pFilter = `AND wt.person_id = $3`;
      }
      params.push(q.limit);
      const res = await client.query(
        `SELECT wt.id, wt.tenant_id, wt.institution_id, wt.wallet_id, wt.person_id, wt.txn_type,
                wt.amount_paise, wt.balance_after_paise, wt.meal_slot, wt.shop_label,
                COALESCE(wt.status, 'SUCCESS') AS status, wt.txn_date::text AS txn_date,
                wt.reference_note, wt.created_by, wt.created_by_name, wt.created_at,
                p.full_name AS person_name, p.unique_id
         FROM wallet_transactions wt
         JOIN people p ON p.id = wt.person_id
         WHERE wt.tenant_id = $1 AND wt.institution_id = $2 ${pFilter}
         ORDER BY wt.created_at DESC
         LIMIT $${params.length}`,
        params
      );
      return res.rows;
    });
    return { items };
  });

  // Resolve scanned student QR code or SRN to wallet profile (never exposes PIN value)
  app.post('/api/v1/wallets/resolve-qr', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        qr_text: z.string().trim().min(1).max(1200)
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'scanner.bus', 'cards.read', 'users.manage'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing wallet lookup permission.' });
    }
    const raw = body.qr_text.trim();
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // 1. Direct match by unique_id / SRN
      let pRes = await client.query(
        `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section, p.photo_url, p.roll_no
         FROM people p
         WHERE p.tenant_id = $1 AND p.institution_id = $2 AND p.is_active
           AND lower(p.unique_id) = lower($3) LIMIT 1`,
        [u.tenantId, body.institution_id, raw]
      );
      // 2. Match via signed ID card QR hash / jti / serial
      if (!pRes.rowCount) {
        const { sha256Hex } = await import('../../utils/crypto.js');
        const cRes = await client.query(
          `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section, p.photo_url, p.roll_no
           FROM id_cards c
           JOIN people p ON p.id = c.person_id
           WHERE c.tenant_id = $1 AND c.status = 'ACTIVE'
             AND (c.qr_jti = $2 OR c.card_serial = $2 OR c.qr_payload_hash = $3)
           LIMIT 1`,
          [u.tenantId, raw, sha256Hex(raw)]
        );
        pRes = cRes;
      }
      if (!pRes.rowCount) {
        // 3. Try parsing compact JSON QR payload or suffix SRN
        try {
          const parsed = JSON.parse(raw);
          const candidate = parsed.unique_id || parsed.srn || parsed.jti || parsed.serial;
          if (candidate) {
            pRes = await client.query(
              `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section, p.photo_url, p.roll_no
               FROM people p WHERE p.tenant_id = $1 AND p.institution_id = $2 AND lower(p.unique_id) = lower($3) LIMIT 1`,
              [u.tenantId, body.institution_id, String(candidate)]
            );
          }
        } catch {
          // ignore non-JSON QR
        }
      }
      if (!pRes.rowCount) return null;
      const p = pRes.rows[0];
      const wRes = await client.query(
        `SELECT COALESCE(balance_paise, 0)::bigint AS balance_paise,
                COALESCE(daily_limit_paise, 50000)::bigint AS daily_limit_paise,
                (pin_hash IS NOT NULL) AS has_pin,
                COALESCE(pin_reset_required, FALSE) AS pin_reset_required,
                COALESCE(is_locked, FALSE) AS is_locked,
                COALESCE(failed_pin_attempts, 0)::int AS failed_pin_attempts,
                COALESCE(status, 'active') AS wallet_status,
                COALESCE(is_active, TRUE) AS is_active
         FROM wallets WHERE tenant_id = $1 AND person_id = $2 LIMIT 1`,
        [u.tenantId, p.id]
      );
      const w = wRes.rows[0] ?? { balance_paise: 0, daily_limit_paise: 50000, has_pin: false, pin_reset_required: false, is_locked: false, failed_pin_attempts: 0, wallet_status: 'active', is_active: true };
      const vendorOnly = !u.isTenantAdmin && !hasAnyPerm(u, ['reports.read', 'users.manage']);
      return {
        person_id: p.id,
        ...p,
        ...w,
        balance_paise: vendorOnly ? null : Number(w.balance_paise),
        has_funds: Number(w.balance_paise) > 0 && !w.is_locked && w.wallet_status !== 'frozen'
      };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No active student/staff found for this QR code or SRN.' });
    return reply.send(out);
  });

  // Check bill fund sufficiency for Vendor without exposing raw wallet balance
  app.post('/api/v1/wallets/check-balance', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        person_id: z.string().uuid(),
        amount_inr: z.number().positive().max(100000)
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'scanner.bus', 'reports.read', 'users.manage'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const wantPaise = Math.round(body.amount_inr * 100);
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const wRes = await client.query(
        `SELECT balance_paise, is_active, is_locked, status FROM wallets WHERE tenant_id = $1 AND institution_id = $2 AND person_id = $3 LIMIT 1`,
        [u.tenantId, body.institution_id, body.person_id]
      );
      if (!wRes.rowCount) return { sufficient: false, reason: 'Wallet balance is ₹0.' };
      const w = wRes.rows[0];
      if (w.is_locked || w.status === 'frozen' || w.is_active === false) {
        return { sufficient: false, reason: 'Wallet is frozen or locked.' };
      }
      const ok = Number(w.balance_paise) >= wantPaise;
      return { sufficient: ok, reason: ok ? 'Sufficient balance available.' : 'Insufficient balance for this bill amount.' };
    });
    return reply.send(out);
  });

  app.post('/api/v1/wallets/transact', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        person_id: z.string().uuid(),
        txn_type: z.enum(['TOP_UP', 'MESS_CHARGE', 'CANTEEN_CHARGE', 'SHOP_CHARGE', 'REFUND', 'ADJUSTMENT']),
        amount_inr: z.number().positive().max(100000),
        meal_slot: z.enum(['BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER']).optional().nullable(),
        shop_label: z.string().trim().max(80).optional().nullable(),
        idempotency_key: z.string().trim().max(120).optional(),
        scanner_device_id: z.string().uuid().optional().nullable(),
        pin: z.string().trim().optional(),
        reference_note: z.string().max(240).optional(),
        offline_queued: z.boolean().optional(),
        override_daily_limit: z.boolean().optional(),
        override_reason: z.string().trim().max(200).optional()
      })
      .parse(req.body);

    if (body.offline_queued) {
      return reply.code(400).send({
        error: 'OFFLINE_WALLET_BLOCKED',
        message: 'Live server connection is required for m-Wallet deductions to prevent double-spend.'
      });
    }

    const u = req.authUser!;
    // Admin / Unit Admin oversight rule: oversee disputes & resets, CANNOT perform charges/top-ups/self-transfers
    if (u.isTenantAdmin || u.isUnitAdmin) {
      return reply.code(403).send({
        error: 'ADMIN_TRANSACTION_BLOCKED',
        message: 'Admins have read-only oversight on wallets and cannot perform charges, refunds, or send money. Only Vendors (Mess/Canteen/Book Stall) or Parents can transact.'
      });
    }

    const isVendor = hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'scanner.bus']);
    const allowed =
      body.txn_type === 'MESS_CHARGE'
        ? hasAnyPerm(u, ['scanner.mess'])
        : body.txn_type === 'CANTEEN_CHARGE' || body.txn_type === 'SHOP_CHARGE'
          ? hasAnyPerm(u, ['scanner.canteen', 'scanner.mess', 'scanner.bus'])
          : body.txn_type === 'REFUND'
            ? isVendor || hasAnyPerm(u, ['reports.export'])
            : hasAnyPerm(u, ['reports.export']);
    if (!allowed) {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: `Missing permission for ${body.txn_type}.`
      });
    }
    const canOverride = hasAnyPerm(u, ['attendance.unlock', 'passes.approve_final']);

    const amountPaise = Math.round(body.amount_inr * 100);
    const today = new Date().toISOString().slice(0, 10);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Idempotency replay protection on immutable wallet_ledger
      const idemKey = body.idempotency_key?.trim() || `${u.id}:${body.person_id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
      const existingLedger = await client.query(
        `SELECT * FROM wallet_ledger WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [u.tenantId, idemKey]
      );
      if (existingLedger.rowCount) {
        const prev = existingLedger.rows[0];
        return {
          code: 201 as const,
          duplicateReplay: true,
          ledger: prev,
          txn: prev,
          balance_paise: Number(prev.balance_after_paise),
          override_applied: false
        };
      }

      // Ensure wallet row exists and acquire row-level lock (prevents concurrent race double-spend!)
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, status)
         VALUES ($1,$2,$3,'active')
         ON CONFLICT (tenant_id, person_id) DO NOTHING`,
        [u.tenantId, body.institution_id, body.person_id]
      );
      const wLock = await client.query(
        `SELECT * FROM wallets WHERE tenant_id = $1 AND person_id = $2 FOR UPDATE`,
        [u.tenantId, body.person_id]
      );
      const w = wLock.rows[0];

      const isDebit = body.txn_type === 'MESS_CHARGE' || body.txn_type === 'CANTEEN_CHARGE' || body.txn_type === 'SHOP_CHARGE';
      if (isDebit && (w.is_locked || w.status === 'frozen' || w.is_active === false)) {
        return {
          code: 403 as const,
          error: w.is_locked ? 'WALLET_LOCKED' : 'WALLET_FROZEN',
          message: w.is_locked
            ? 'Wallet is LOCKED after 3 wrong PIN attempts. Parent must unlock & reset PIN in the Parent Portal.'
            : 'Wallet is frozen. Debits are blocked until reactivated.'
        };
      }
      if (isDebit && (w.status === 'pin_reset_required' || w.pin_reset_required === true)) {
        return {
          code: 403 as const,
          error: 'PIN_RESET_REQUIRED',
          message: 'PIN_RESET_REQUIRED: Parent must set a new m-Wallet PIN before spending.'
        };
      }
      let isOverrideApplied = false;
      let overrideReason = '';

      const notifyParent = async (title: string, msg: string, priority: 'NORMAL' | 'IMPORTANT' | 'URGENT' = 'NORMAL') => {
        const parentRes = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE',
          [u.tenantId, body.person_id]
        );
        for (const pr of parentRes.rows) {
          await client.query(
            `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
             VALUES ($1,$2,$3,$4,'PARENTS',$5,$6,$7,$8,'WALLET_TXN')`,
            [u.tenantId, body.institution_id, title, msg, priority, u.id, u.name, pr.id]
          );
        }
      };

      const logFailedTxn = async (reason: string) => {
        await client.query(
          `INSERT INTO wallet_transactions (
             tenant_id, institution_id, wallet_id, person_id, txn_type,
             amount_paise, balance_after_paise, meal_slot, shop_label, status, txn_date, reference_note, created_by, created_by_name
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'FAILED',$10::date,$11,$12,$13)`,
          [
            u.tenantId,
            body.institution_id,
            w.id,
            body.person_id,
            body.txn_type,
            amountPaise,
            Number(w.balance_paise),
            body.meal_slot ?? null,
            body.shop_label ?? null,
            today,
            reason,
            u.id,
            u.name
          ]
        );
        await notifyParent(
          `m-Wallet Payment FAILED (₹${body.amount_inr.toFixed(2)})`,
          `${body.shop_label || body.txn_type.replace('_', ' ')} attempt failed: ${reason}.`,
          'URGENT'
        );
      };

      if (isDebit) {
        if (!w.pin_hash) {
          await logFailedTxn('PIN not set by Parent');
          return {
            code: 403 as const,
            error: 'PIN_NOT_SET',
            message: 'Student secret PIN is not set yet. Ask the Parent to set a private PIN in the Parent Portal before paying.'
          };
        }
        if (!body.pin || !(await verifySecret(w.pin_hash, body.pin))) {
          const nextAttempts = Number(w.failed_pin_attempts ?? 0) + 1;
          const lockedNow = nextAttempts >= 3;
          await client.query(
            `UPDATE wallets
             SET failed_pin_attempts = $1,
                 is_locked = CASE WHEN $2 THEN TRUE ELSE is_locked END,
                 status = CASE WHEN $2 THEN 'frozen' ELSE status END,
                 locked_at = CASE WHEN $2 THEN now() ELSE locked_at END,
                 updated_at = now()
             WHERE id = $3`,
            [nextAttempts, lockedNow, w.id]
          );
          await logFailedTxn(
            lockedNow
              ? 'WALLET LOCKED — 3 consecutive wrong PIN attempts'
              : body.pin
                ? `Incorrect secret PIN (${nextAttempts}/3 attempts)`
                : `Missing secret PIN (${nextAttempts}/3 attempts)`
          );
          if (lockedNow) {
            await client.query(
              `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
               VALUES ($1,$2,'WALLET_PIN_LOCKOUT','CRITICAL','m-Wallet Locked After 3 Wrong PINs',$3,'wallets',$4)`,
              [u.tenantId, body.institution_id, `Student wallet locked after 3 failed PIN attempts at ${body.shop_label || 'POS'}.`, w.id]
            );
            await notifyParent(
              '⚠️ SECURITY ALERT: Student m-Wallet Locked',
              `The wallet was automatically locked after 3 consecutive wrong PIN attempts at ${body.shop_label || 'POS'}. Open the Parent Portal to review and reset the PIN.`,
              'URGENT'
            );
            await writeAuditLog(client, {
              tenantId: u.tenantId,
              institutionId: body.institution_id,
              actorType: 'USER',
              actorId: u.id,
              actorLabel: u.name,
              action: 'WALLET_PIN_BRUTE_FORCE_LOCKED',
              entityType: 'wallets',
              entityId: w.id,
              newValue: { failed_pin_attempts: nextAttempts, is_locked: true },
              ipAddress: req.ip
            });
            return {
              code: 403 as const,
              error: 'WALLET_LOCKED',
              message: 'Wallet automatically LOCKED after 3 consecutive wrong PIN attempts. Security alert sent to Parent & Admin.'
            };
          }
          return {
            code: 403 as const,
            error: 'INVALID_PIN',
            message: body.pin
              ? `Incorrect m-Wallet PIN (${3 - nextAttempts} attempt(s) left before lock).`
              : 'Student must enter their secret PIN to authorize payment.'
          };
        }
        if (Number(w.failed_pin_attempts ?? 0) > 0) {
          await client.query(`UPDATE wallets SET failed_pin_attempts = 0, updated_at = now() WHERE id = $1`, [w.id]);
        }
        // Flexible Mess Meal Plan limits (replaces hardcoded 1-meal-per-slot restriction)
        if (body.txn_type === 'MESS_CHARGE' && body.meal_slot) {
          const mpRes = await client.query(
            `SELECT * FROM mess_meal_plans
             WHERE tenant_id = $1 AND institution_id = $2
             ORDER BY is_default DESC, updated_at DESC LIMIT 1`,
            [u.tenantId, body.institution_id]
          );
          const mp = mpRes.rows[0] ?? {
            meals_per_day: 3,
            breakfast_limit: 1,
            lunch_limit: 1,
            snacks_limit: 2,
            dinner_limit: 1,
            monthly_limit: 0,
            allow_overage_to_wallet: true
          };

          const countRes = await client.query<{ day_cnt: string; slot_cnt: string; month_cnt: string }>(
            `SELECT
               COUNT(*) FILTER (WHERE txn_date = $3::date)::text AS day_cnt,
               COUNT(*) FILTER (WHERE txn_date = $3::date AND meal_slot = $4)::text AS slot_cnt,
               COUNT(*) FILTER (WHERE date_trunc('month', txn_date) = date_trunc('month', $3::date))::text AS month_cnt
             FROM wallet_transactions
             WHERE tenant_id = $1 AND person_id = $2 AND txn_type = 'MESS_CHARGE'`,
            [u.tenantId, body.person_id, today, body.meal_slot]
          );
          const dayCnt = Number(countRes.rows[0].day_cnt);
          const slotCnt = Number(countRes.rows[0].slot_cnt);
          const monthCnt = Number(countRes.rows[0].month_cnt);
          const slotKey = `${body.meal_slot.toLowerCase()}_limit` as
            | 'breakfast_limit'
            | 'lunch_limit'
            | 'snacks_limit'
            | 'dinner_limit';
          const slotMax = Number(mp[slotKey] ?? 1);
          const dayMax = Number(mp.meals_per_day ?? 3);
          const monthMax = Number(mp.monthly_limit ?? 0);

          const exceedsSlot = slotMax >= 0 && slotCnt >= slotMax;
          const exceedsDay = dayMax > 0 && dayCnt >= dayMax;
          const exceedsMonth = monthMax > 0 && monthCnt >= monthMax;

          if ((exceedsSlot || exceedsDay || exceedsMonth) && !mp.allow_overage_to_wallet) {
            return {
              code: 409 as const,
              error: 'MEAL_PLAN_LIMIT_REACHED',
              message: exceedsSlot
                ? `Meal plan limit reached: max ${slotMax} ${body.meal_slot} meal(s)/day (overage blocked by plan).`
                : exceedsDay
                  ? `Meal plan limit reached: max ${dayMax} total meal(s)/day.`
                  : `Monthly meal plan limit reached (${monthMax} meals/month).`
            };
          }
        }
        if (Number(w.balance_paise) < amountPaise) {
          await logFailedTxn(`Insufficient balance (₹${(Number(w.balance_paise) / 100).toFixed(2)} available)`);
          return {
            code: 400 as const,
            error: 'INSUFFICIENT_BALANCE',
            message: `Insufficient wallet balance (₹${(Number(w.balance_paise) / 100).toFixed(2)} available).`
          };
        }
        // Daily spending limit applies ONLY to discretionary CANTEEN_CHARGE (essential MESS_CHARGE meals are never blocked by snack cap)
        if (body.txn_type === 'CANTEEN_CHARGE' && Number(w.daily_limit_paise) > 0) {
          const spentRes = await client.query<{ spent: string }>(
            `SELECT COALESCE(sum(amount_paise), 0)::text AS spent
             FROM wallet_transactions
             WHERE tenant_id = $1 AND person_id = $2 AND txn_date = $3::date
               AND txn_type = 'CANTEEN_CHARGE'`,
            [u.tenantId, body.person_id, today]
          );
          const spentToday = Number(spentRes.rows[0].spent);
          const dailyLimit = Number(w.daily_limit_paise);
          if (spentToday + amountPaise > dailyLimit) {
            if (body.override_daily_limit) {
              if (!canOverride) {
                return {
                  code: 403 as const,
                  error: 'OVERRIDE_FORBIDDEN',
                  message: 'Only Admin, Principal, or Warden can authorize a one-time daily limit override.'
                };
              }
              const cleanedReason = (body.override_reason ?? '').trim();
              if (cleanedReason.length < 3) {
                return {
                  code: 400 as const,
                  error: 'OVERRIDE_REASON_REQUIRED',
                  message: 'Enter a valid reason (min 3 characters) for the one-time urgent override.'
                };
              }
              isOverrideApplied = true;
              overrideReason = cleanedReason;
            } else {
              return {
                code: 400 as const,
                error: 'DAILY_LIMIT_EXCEEDED',
                message: `Daily canteen limit (₹${(dailyLimit / 100).toFixed(2)}) exceeded. Spent today: ₹${(spentToday / 100).toFixed(2)}.`,
                extra: {
                  spent_today_paise: spentToday,
                  daily_limit_paise: dailyLimit,
                  remaining_paise: Math.max(0, dailyLimit - spentToday),
                  can_override: canOverride
                }
              };
            }
          }
        }
      }

      const nextBalance = isDebit ? Number(w.balance_paise) - amountPaise : Number(w.balance_paise) + amountPaise;
      if (isDebit) {
        const updW = await client.query(
          `UPDATE wallets SET balance_paise = balance_paise - $1, updated_at = now()
           WHERE id = $2 AND balance_paise >= $1 RETURNING balance_paise`,
          [amountPaise, w.id]
        );
        if (!updW.rowCount) {
          return {
            code: 400 as const,
            error: 'INSUFFICIENT_FUNDS',
            message: 'Insufficient wallet balance (atomic balance check).'
          };
        }
      } else {
        await client.query('UPDATE wallets SET balance_paise = $1, updated_at = now() WHERE id = $2', [nextBalance, w.id]);
      }

      const ledgerTxType = isDebit ? 'debit' : body.txn_type === 'REFUND' ? 'refund' : 'credit';
      const ledgerSource =
        body.txn_type === 'MESS_CHARGE' ? 'mess'
        : body.txn_type === 'CANTEEN_CHARGE' ? 'canteen'
        : body.txn_type === 'SHOP_CHARGE' ? 'shop'
        : body.txn_type === 'TOP_UP' ? 'admin_topup'
        : 'api';
      const ledgerRes = await client.query(
        `INSERT INTO wallet_ledger (
           idempotency_key, tenant_id, unit_id, wallet_id, holder_id,
           tx_type, amount_paise, balance_after_paise, source, meal_slot,
           scanner_device_id, actor_id, actor_name, reference_note
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          idemKey,
          u.tenantId,
          body.institution_id,
          w.id,
          body.person_id,
          ledgerTxType,
          amountPaise,
          nextBalance,
          ledgerSource,
          body.meal_slot ? body.meal_slot.toLowerCase() : null,
          body.scanner_device_id ?? null,
          u.id,
          u.name,
          (body.reference_note?.trim() || null)
        ]
      );

      void publishEvent(CHANNELS.WALLET_TX_CREATED, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        holderId: body.person_id,
        tx: ledgerRes.rows[0]
      });
      void publishEvent(CHANNELS.WALLET_BALANCE_UPDATED, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        holderId: body.person_id,
        balance_paise: nextBalance
      });

      const rawNote = body.reference_note?.trim() ?? '';
      const finalNote = isOverrideApplied
        ? `[OVERRIDE: ${overrideReason}]${rawNote ? ` ${rawNote}` : ''}`
        : rawNote || null;

      const txnStatus = body.txn_type === 'REFUND' ? 'REFUNDED' : 'SUCCESS';
      const tRes = await client.query(
        `INSERT INTO wallet_transactions (
           tenant_id, institution_id, wallet_id, person_id, txn_type,
           amount_paise, balance_after_paise, meal_slot, shop_label, status, txn_date, reference_note, created_by, created_by_name
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14)
         RETURNING id, tenant_id, institution_id, wallet_id, person_id, txn_type,
                   amount_paise, balance_after_paise, meal_slot, shop_label, status, txn_date::text AS txn_date,
                   reference_note, created_by, created_by_name, created_at`,
        [
          u.tenantId,
          body.institution_id,
          w.id,
          body.person_id,
          body.txn_type,
          amountPaise,
          nextBalance,
          body.meal_slot ?? null,
          body.shop_label ?? null,
          txnStatus,
          today,
          finalNote,
          u.id,
          u.name
        ]
      );

      await notifyParent(
        body.txn_type === 'REFUND'
          ? `m-Wallet Refunded (+₹${body.amount_inr.toFixed(2)})`
          : `m-Wallet Paid (-₹${body.amount_inr.toFixed(2)})`,
        `${body.shop_label || body.txn_type.replace('_', ' ')}${rawNote ? ` (${rawNote})` : ''} · Status: ${txnStatus} · Remaining Balance: ₹${(nextBalance / 100).toFixed(2)}.`,
        'NORMAL'
      );

      if (isOverrideApplied) {
        await client.query(
          `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
           VALUES ($1,$2,'WALLET_LIMIT_OVERRIDE','WARN','One-Time Canteen Limit Override',$3,'wallet_transactions',$4)`,
          [
            u.tenantId,
            body.institution_id,
            `Override approved by ${u.name}: ₹${(amountPaise / 100).toFixed(2)} canteen charge (${overrideReason}). Daily limit remains ₹${(Number(w.daily_limit_paise) / 100).toFixed(2)}.`,
            tRes.rows[0].id
          ]
        );
      }

      if (isDebit && nextBalance <= Number(w.low_balance_alert_paise)) {
        await client.query(
          `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
           VALUES ($1,$2,'LOW_WALLET_BALANCE','WARN','Low m-Wallet Balance',$3,'wallets',$4)`,
          [u.tenantId, body.institution_id, `Wallet balance fell to ₹${(nextBalance / 100).toFixed(2)}.`, w.id]
        );
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: isOverrideApplied ? 'WALLET_LIMIT_OVERRIDE' : `WALLET_${body.txn_type}`,
        entityType: 'wallet_transactions',
        entityId: tRes.rows[0].id,
        newValue: {
          txn_type: body.txn_type,
          amount_inr: body.amount_inr,
          balance_after_inr: nextBalance / 100,
          meal_slot: body.meal_slot ?? null,
          override_daily_limit: isOverrideApplied,
          override_reason: isOverrideApplied ? overrideReason : null
        },
        ipAddress: req.ip
      });
      return { code: 201 as const, txn: tRes.rows[0], ledger: ledgerRes.rows[0], balance_paise: nextBalance, override_applied: isOverrideApplied };
    });

    if (out.code !== 201) {
      return reply.code(out.code).send({
        error: out.error,
        message: out.message,
        ...(('extra' in out && out.extra) ? out.extra : {})
      });
    }
    return reply.code(201).send(out);
  });

  // Immutable append-only reversal endpoint (never mutates historical ledger rows)
  app.post('/api/v1/wallets/ledger/:txId/reverse', { preHandler: [authenticate] }, async (req, reply) => {
    const { txId } = req.params as { txId: string };
    const body = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body ?? {});
    const u = req.authUser!;
    if (u.isTenantAdmin) {
      return reply.code(403).send({ error: 'ADMIN_TRANSACTION_BLOCKED', message: 'Admins cannot reverse wallet transactions directly.' });
    }
    if (!hasAnyPerm(u, ['scanner.mess', 'scanner.canteen', 'reports.export'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing refund/reversal permission.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const origRes = await client.query(
        'SELECT * FROM wallet_ledger WHERE tx_id = $1 AND tenant_id = $2 LIMIT 1',
        [txId, u.tenantId]
      );
      if (!origRes.rowCount) return { code: 404 as const, message: 'Ledger transaction not found.' };
      const orig = origRes.rows[0];
      if (orig.tx_type !== 'debit') return { code: 400 as const, message: 'Only debit entries can be reversed.' };
      const alreadyRev = await client.query('SELECT tx_id FROM wallet_ledger WHERE reverses_tx_id = $1 LIMIT 1', [txId]);
      if (alreadyRev.rowCount) return { code: 409 as const, message: 'Transaction already reversed.' };

      const wLock = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [orig.wallet_id]);
      const nextBal = Number(wLock.rows[0].balance_paise) + Number(orig.amount_paise);
      await client.query('UPDATE wallets SET balance_paise = $1, updated_at = now() WHERE id = $2', [nextBal, orig.wallet_id]);
      const rev = await client.query(
        `INSERT INTO wallet_ledger (
           idempotency_key, tenant_id, unit_id, wallet_id, holder_id,
           tx_type, amount_paise, balance_after_paise, source, meal_slot,
           actor_id, actor_name, reverses_tx_id, reference_note
         ) VALUES ($1,$2,$3,$4,$5,'reversal',$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          `rev:${txId}`,
          u.tenantId,
          orig.unit_id,
          orig.wallet_id,
          orig.holder_id,
          orig.amount_paise,
          nextBal,
          orig.source,
          orig.meal_slot,
          u.id,
          u.name,
          txId,
          body.reason
        ]
      );
      void publishEvent(CHANNELS.WALLET_TX_CREATED, { tenantId: u.tenantId, institutionId: orig.unit_id, holderId: orig.holder_id, tx: rev.rows[0] });
      void publishEvent(CHANNELS.WALLET_BALANCE_UPDATED, { tenantId: u.tenantId, institutionId: orig.unit_id, holderId: orig.holder_id, balance_paise: nextBal });
      return { code: 201 as const, reversal: rev.rows[0], balance_paise: nextBal };
    });
    if (out.code !== 201) return reply.code(out.code).send({ error: 'REVERSAL_ERROR', message: out.message });
    return reply.code(201).send(out);
  });

  app.get('/api/v1/wallets/ledger', { preHandler: [authenticate] }, async (req) => {
    const q = z.object({ institutionId: z.string().uuid(), holderId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, q.institutionId];
      let holderFilter = '';
      if (q.holderId) {
        params.push(q.holderId);
        holderFilter = `AND l.holder_id = $${params.length}`;
      }
      params.push(q.limit);
      const res = await client.query(
        `SELECT l.*, p.full_name AS holder_name, p.unique_id
         FROM wallet_ledger l JOIN people p ON p.id = l.holder_id
         WHERE l.tenant_id = $1 AND l.unit_id = $2 ${holderFilter}
         ORDER BY l.created_at DESC LIMIT $${params.length}`,
        params
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/wallets/set-pin', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        person_id: z.string().uuid(),
        pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits').optional().or(z.literal('')),
        daily_limit_inr: z.number().min(0).max(50000).optional()
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['wallet.oversight', 'users.manage', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can update wallet daily limit.' });
    }
    const cleanPin = (body.pin ?? '').trim();
    if (!cleanPin && body.daily_limit_inr === undefined) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Enter a new 4–6 digit PIN or a daily canteen limit.' });
    }
    const pinHash = cleanPin ? await hashSecret(cleanPin) : null;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Strict privacy rule: Admin/Principal CANNOT set or overwrite a student's secret PIN (only Parent/Student can!)
      if (pinHash) {
        return {
          code: 403 as const,
          message: 'Student secret PINs can only be set privately by the linked Parent or Student. Use "Force Parent PIN Reset" if a reset is needed.'
        };
      }
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, pin_hash, daily_limit_paise, pin_set_by_role, pin_updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $4 IS NOT NULL THEN now() ELSE NULL END)
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET
           pin_hash = COALESCE($4, wallets.pin_hash),
           pin_set_by_role = CASE WHEN $4 IS NOT NULL THEN 'ADMIN' ELSE wallets.pin_set_by_role END,
           pin_updated_at = CASE WHEN $4 IS NOT NULL THEN now() ELSE wallets.pin_updated_at END,
           daily_limit_paise = COALESCE($7, wallets.daily_limit_paise),
           updated_at = now()`,
        [
          u.tenantId,
          body.institution_id,
          body.person_id,
          pinHash,
          Math.round((body.daily_limit_inr ?? 500) * 100),
          pinHash ? 'ADMIN' : null,
          body.daily_limit_inr !== undefined ? Math.round(body.daily_limit_inr * 100) : null
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_SECURITY_UPDATE',
        entityType: 'wallets',
        entityId: body.person_id,
        newValue: {
          pin_updated: Boolean(pinHash),
          daily_limit_inr: body.daily_limit_inr
        },
        ipAddress: req.ip
      });
      return { code: 200 as const };
    });
    if (out.code !== 200) {
      return reply.code(out.code).send({ error: 'PIN_PRIVACY_PROTECTED', message: out.message });
    }
    return reply.send({ ok: true, pin_updated: Boolean(pinHash), daily_limit_inr: body.daily_limit_inr ?? null });
  });

  // Audited "Force PIN Reset Required" (never reveals or sets raw PIN on parent's behalf)
  // Sends BOTH an SMTP email link AND a Portal Bell Notification link!
  app.post('/api/v1/wallets/:personId/force-pin-reset', { preHandler: [authenticate] }, async (req, reply) => {
    const { personId } = z.object({ personId: z.string().uuid() }).parse(req.params);
    const { institution_id } = z.object({ institution_id: z.string().uuid() }).parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['wallet.oversight', 'users.manage', 'attendance.unlock', 'passes.approve_final'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can flag a PIN reset.' });
    }
    const baseUrl =
      (req.headers.origin && String(req.headers.origin).startsWith('http')
        ? String(req.headers.origin).replace(/\/$/, '')
        : (process.env.APP_PUBLIC_URL || 'http://localhost:8090').replace(/\/$/, ''));

    const stats = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const wUpsert = await client.query<{ id: string }>(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, pin_reset_required)
         VALUES ($1,$2,$3,TRUE)
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET pin_reset_required = TRUE, updated_at = now()
         RETURNING id`,
        [u.tenantId, institution_id, personId]
      );
      const walletId = wUpsert.rows[0].id;

      const [pRes, tRes, parentsRes] = await Promise.all([
        client.query<{ full_name: string; unique_id: string }>(
          `SELECT full_name, unique_id FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
          [personId, u.tenantId]
        ),
        client.query<{ slug: string; display_name: string }>(
          `SELECT slug, display_name FROM tenants WHERE id = $1 LIMIT 1`,
          [u.tenantId]
        ),
        client.query<{ id: string; email: string | null; full_name: string }>(
          `SELECT id, email, full_name FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE`,
          [u.tenantId, personId]
        )
      ]);
      const studentName = pRes.rows[0]?.full_name || 'Student';
      const studentSrn = pRes.rows[0]?.unique_id || '';
      const slug = tRes.rows[0]?.slug || 'admin';
      const orgName = tRes.rows[0]?.display_name || 'Campus';

      const rawResetToken = `wpr_${crypto.randomBytes(18).toString('hex')}`;
      const tokenHash = sha256Hex(rawResetToken);
      const parentEmails = Array.from(
        new Set(parentsRes.rows.map((r) => (r.email ? r.email.trim().toLowerCase() : '')).filter(Boolean))
      );

      await client.query(
        `INSERT INTO wallet_pin_reset_tokens (
           tenant_id, institution_id, person_id, wallet_id, token_hash,
           requested_by, requested_by_name, parent_email, expires_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now() + interval '24 hours')`,
        [u.tenantId, institution_id, personId, walletId, tokenHash, u.id, u.name, parentEmails[0] ?? null]
      );

      const portalRelLink = `/${slug}/parent?pinResetToken=${encodeURIComponent(rawResetToken)}&via=PORTAL`;
      const emailFullLink = `${baseUrl}/${slug}/parent?pinResetToken=${encodeURIComponent(rawResetToken)}&via=EMAIL`;

      let portalNotifiedCount = 0;
      for (const pr of parentsRes.rows) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'PARENTS','URGENT',$5,$6,$7,'WALLET_PIN_RESET_LINK')`,
          [
            u.tenantId,
            institution_id,
            `🔒 Action Required: Reset m-Wallet PIN — ${studentName}`,
            `Admin (${u.name}) requested a Student m-Wallet PIN reset for ${studentName} (${studentSrn}). Open reset link in portal: ${portalRelLink} (Valid 24h; one-time across Email & Portal).`,
            u.id,
            u.name,
            pr.id
          ]
        );
        portalNotifiedCount++;
      }

      let emailSentCount = 0;
      for (const em of parentEmails) {
        const res = await sendWithTenantOrPlatformSmtp(
          u.tenantId!,
          em,
          `${orgName} — Reset Student m-Wallet PIN (${studentName})`,
          `Hello,\n\nAn administrator (${u.name}) flagged ${studentName} (${studentSrn})'s m-Wallet for a private PIN reset.\n\nReset your PIN directly using this secure link (valid 24 hours):\n${emailFullLink}\n\nYou can complete this reset from either this email link OR your Parent Portal Bell notification — completing either one immediately secures your PIN and marks the other link as already used.\n\nStaff and vendors can never view your PIN.`
        );
        if (res?.delivered) emailSentCount++;
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_FORCE_PIN_RESET_REQUIRED',
        entityType: 'wallets',
        entityId: personId,
        newValue: { pin_reset_required: true, emailSentCount, portalNotifiedCount },
        ipAddress: req.ip
      });
      return { emailSentCount, portalNotifiedCount, parentCount: parentsRes.rowCount ?? 0 };
    });
    return reply.send({
      ok: true,
      ...stats,
      message:
        stats.parentCount === 0
          ? 'PIN reset flag set. No linked Parent login found yet — once a Parent links this student, they will see the PIN reset prompt.'
          : `PIN reset link sent to ${stats.portalNotifiedCount} Parent Portal inbox(es)${stats.emailSentCount > 0 ? ` and ${stats.emailSentCount} email(s)` : ''}.`
    });
  });

  // Flexible Mess Meal Plans CRUD (Mess Manager / Admin)
  app.get('/api/v1/mess-meal-plans', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const r = await client.query(
        `SELECT * FROM mess_meal_plans WHERE tenant_id = $1 AND institution_id = $2 ORDER BY is_default DESC, name ASC`,
        [u.tenantId, institutionId]
      );
      const plan = r.rows[0] ?? {
        id: null,
        name: 'Standard Meal Plan',
        meals_per_day: 3,
        breakfast_limit: 1,
        lunch_limit: 1,
        snacks_limit: 2,
        dinner_limit: 1,
        monthly_limit: 0,
        allow_overage_to_wallet: true,
        is_default: true
      };
      return { plan, items: r.rows };
    });
  });

  app.put('/api/v1/mess-meal-plans', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        name: z.string().trim().min(2).max(80).default('Standard Meal Plan'),
        meals_per_day: z.number().int().min(0).max(20),
        breakfast_limit: z.number().int().min(0).max(10),
        lunch_limit: z.number().int().min(0).max(10),
        snacks_limit: z.number().int().min(0).max(10),
        dinner_limit: z.number().int().min(0).max(10),
        monthly_limit: z.number().int().min(0).default(0),
        allow_overage_to_wallet: z.boolean().default(true)
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['mess.manage', 'scanner.mess', 'wallet.oversight', 'users.manage', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to configure meal plans.' });
    }
    const saved = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const r = await client.query(
        `INSERT INTO mess_meal_plans (
           tenant_id, institution_id, name, meals_per_day, breakfast_limit, lunch_limit,
           snacks_limit, dinner_limit, monthly_limit, allow_overage_to_wallet, is_default, updated_by, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,now())
         ON CONFLICT (tenant_id, institution_id, name)
         DO UPDATE SET
           meals_per_day = EXCLUDED.meals_per_day,
           breakfast_limit = EXCLUDED.breakfast_limit,
           lunch_limit = EXCLUDED.lunch_limit,
           snacks_limit = EXCLUDED.snacks_limit,
           dinner_limit = EXCLUDED.dinner_limit,
           monthly_limit = EXCLUDED.monthly_limit,
           allow_overage_to_wallet = EXCLUDED.allow_overage_to_wallet,
           is_default = TRUE,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          body.name,
          body.meals_per_day,
          body.breakfast_limit,
          body.lunch_limit,
          body.snacks_limit,
          body.dinner_limit,
          body.monthly_limit,
          body.allow_overage_to_wallet,
          u.id
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: body.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'MESS_MEAL_PLAN_UPDATED',
        entityType: 'mess_meal_plans',
        entityId: r.rows[0].id,
        newValue: body,
        ipAddress: req.ip
      });
      return r.rows[0];
    });
    return reply.send({ ok: true, plan: saved });
  });

  // ===== UNIVERSAL BROADCAST NOTIFICATION INBOX (ALL ROLES) =====
  app.get('/api/v1/inbox', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid().optional() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const params: unknown[] = [u.tenantId, u.id];
      let instFilter = '';
      if (institutionId) {
        params.push(institutionId);
        instFilter = `AND (cn.institution_id = $3 OR cn.institution_id IS NULL)`;
      }
      const res = await client.query(
        `SELECT cn.*, (nr.read_at IS NOT NULL) AS is_read, nr.read_at
         FROM campus_notices cn
         LEFT JOIN notice_reads nr ON nr.notice_id = cn.id AND nr.user_id = $2
         WHERE cn.tenant_id = $1 ${instFilter}
           AND (cn.recipient_user_id IS NULL OR cn.recipient_user_id = $2)
         ORDER BY cn.created_at DESC
         LIMIT 60`,
        params
      );
      const unreadCount = res.rows.filter((r) => !r.is_read).length;
      return { items: res.rows, unreadCount };
    });
  });

  app.post('/api/v1/inbox/:noticeId/read', { preHandler: [authenticate] }, async (req) => {
    const { noticeId } = req.params as { noticeId: string };
    const u = req.authUser!;
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(
        `INSERT INTO notice_reads (tenant_id, notice_id, user_id, read_at)
         VALUES ($1,$2,$3,now())
         ON CONFLICT (notice_id, user_id) DO UPDATE SET read_at = now()`,
        [u.tenantId, noticeId, u.id]
      );
    });
    return { ok: true };
  });

  app.post('/api/v1/inbox/mark-all-read', { preHandler: [authenticate] }, async (req) => {
    const u = req.authUser!;
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(
        `INSERT INTO notice_reads (tenant_id, notice_id, user_id, read_at)
         SELECT cn.tenant_id, cn.id, $2, now()
         FROM campus_notices cn
         WHERE cn.tenant_id = $1
           AND (cn.recipient_user_id IS NULL OR cn.recipient_user_id = $2)
         ON CONFLICT (notice_id, user_id) DO NOTHING`,
        [u.tenantId, u.id]
      );
    });
    return { ok: true };
  });

  // ===== ADMIN DASHBOARD OPERATIONAL PULSE =====
  app.get('/api/v1/dashboard/ops-pulse', { preHandler: [authenticate] }, async (req) => {
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [unitsRes, passesRes, leavesRes, unlocksRes, blocksRes, auditRes] = await Promise.all([
        client.query(
          `SELECT i.id, i.name, i.code, i.unit_type, i.dashboard_selected_roles,
             (SELECT count(*)::int FROM people p WHERE p.institution_id = i.id AND p.person_type = 'STUDENT' AND p.is_active) AS total_students,
             (SELECT count(*)::int FROM attendance_daily a WHERE a.institution_id = i.id AND a.attendance_date = CURRENT_DATE) AS present_today,
             (SELECT count(*)::int FROM scan_events se WHERE se.institution_id = i.id AND se.scan_date = CURRENT_DATE) AS scans_today,
             (SELECT count(*)::int FROM attendance_daily a WHERE a.institution_id = i.id AND a.attendance_date = CURRENT_DATE AND a.status = 'LATE') AS late_today
           FROM institutions i
           WHERE i.tenant_id = $1 AND i.is_active = TRUE
           ORDER BY i.created_at ASC`,
          [u.tenantId]
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM gate_pass_requests WHERE tenant_id = $1 AND status IN ('PENDING_CLASS', 'PENDING_FINAL')`,
          [u.tenantId]
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM staff_leave_requests WHERE tenant_id = $1 AND status IN ('PENDING', 'PENDING_PRINCIPAL')`,
          [u.tenantId]
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM class_unlock_requests WHERE tenant_id = $1 AND status = 'PENDING'`,
          [u.tenantId]
        ),
        client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM qr_scan_blocks WHERE tenant_id = $1 AND unblocked_at IS NULL AND block_until > now()`,
          [u.tenantId]
        ),
        client.query(
          `SELECT id, action, actor_label, entity_type, created_at
           FROM audit_logs
           WHERE tenant_id = $1
           ORDER BY created_at DESC
           LIMIT 3`,
          [u.tenantId]
        )
      ]);
      return {
        units: unitsRes.rows,
        pending: {
          gate_passes: passesRes.rows[0].cnt,
          leaves: leavesRes.rows[0].cnt,
          unlocks: unlocksRes.rows[0].cnt,
          scan_blocks: blocksRes.rows[0].cnt
        },
        recentAudit: auditRes.rows
      };
    });
  });

  const formatViaLabel = (via?: string | null) =>
    via === 'EMAIL_LINK' ? 'Email Link' : via === 'PORTAL_NOTIFICATION' ? 'Portal Notification' : 'Parent Portal';

  // Check whether a PIN reset link/request is pending or was ALREADY completed via Email or Portal
  app.get('/api/v1/portal/wallet/pin-reset-status', { preHandler: [authenticate] }, async (req, reply) => {
    const { token } = z.object({ token: z.string().optional() }).parse(req.query ?? {});
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found for this account.' });
    }
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (token?.trim()) {
        const tHash = sha256Hex(token.trim());
        const tokRes = await client.query(
          `SELECT * FROM wallet_pin_reset_tokens WHERE tenant_id = $1 AND person_id = $2 AND token_hash = $3 LIMIT 1`,
          [u.tenantId, u.linkedPersonId, tHash]
        );
        if (tokRes.rowCount) {
          const tok = tokRes.rows[0];
          if (tok.used_at) {
            const whenStr = new Date(tok.used_at).toLocaleString('en-IN', {
              day: '2-digit',
              month: 'short',
              hour: 'numeric',
              minute: '2-digit',
              hour12: true
            });
            const viaTxt = formatViaLabel(tok.completed_via);
            return {
              status: 'ALREADY_RESET',
              completed_via: tok.completed_via,
              completed_at: tok.used_at,
              message: `Already Reset: Your Student m-Wallet PIN was already reset via ${viaTxt} on ${whenStr}. No further action is needed.`
            };
          }
          if (new Date(tok.expires_at).getTime() < Date.now()) {
            return { status: 'EXPIRED', message: 'This PIN reset link has expired (24h limit). Set a new PIN directly below or request a new link.' };
          }
          return { status: 'PENDING_RESET', expires_at: tok.expires_at, requested_by_name: tok.requested_by_name };
        }
      }
      const wRes = await client.query<{
        pin_reset_required: boolean;
        pin_reset_completed_at: Date | null;
        pin_reset_completed_via: string | null;
      }>(
        `SELECT COALESCE(pin_reset_required, FALSE) AS pin_reset_required, pin_reset_completed_at, pin_reset_completed_via
         FROM wallets WHERE tenant_id = $1 AND person_id = $2 LIMIT 1`,
        [u.tenantId, u.linkedPersonId]
      );
      const w = wRes.rows[0];
      if (!w || (!w.pin_reset_required && w.pin_reset_completed_at)) {
        const viaTxt = formatViaLabel(w?.pin_reset_completed_via);
        const whenStr = w?.pin_reset_completed_at
          ? new Date(w.pin_reset_completed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
          : '';
        return {
          status: w?.pin_reset_completed_at ? 'ALREADY_RESET' : 'NONE',
          completed_via: w?.pin_reset_completed_via ?? null,
          completed_at: w?.pin_reset_completed_at ?? null,
          message: w?.pin_reset_completed_at
            ? `Already Reset: Your Student m-Wallet PIN was already reset via ${viaTxt}${whenStr ? ` on ${whenStr}` : ''}.`
            : null
        };
      }
      return { status: w.pin_reset_required ? 'PENDING_RESET' : 'NONE' };
    });
  });

  // ===== PARENT / STUDENT PRIVATE WALLET PIN SET / RESET =====
  app.post('/api/v1/portal/wallet/pin', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
        reset_token: z.string().trim().max(200).optional(),
        via: z.enum(['EMAIL_LINK', 'PORTAL_NOTIFICATION', 'PORTAL_DIRECT']).optional().default('PORTAL_DIRECT')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found for this account.' });
    }
    const pinHash = await hashSecret(body.pin);
    const viaLabel = formatViaLabel(body.via);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (body.reset_token?.trim()) {
        const tHash = sha256Hex(body.reset_token.trim());
        const tokRes = await client.query(
          `SELECT * FROM wallet_pin_reset_tokens
           WHERE tenant_id = $1 AND person_id = $2 AND token_hash = $3
           FOR UPDATE`,
          [u.tenantId, u.linkedPersonId, tHash]
        );
        if (tokRes.rowCount) {
          const tok = tokRes.rows[0];
          if (tok.used_at) {
            const whenStr = new Date(tok.used_at).toLocaleString('en-IN', {
              day: '2-digit',
              month: 'short',
              hour: 'numeric',
              minute: '2-digit',
              hour12: true
            });
            return {
              code: 409 as const,
              error: 'PIN_ALREADY_RESET',
              completed_via: tok.completed_via,
              completed_at: tok.used_at,
              message: `Your Student m-Wallet PIN was already reset via ${formatViaLabel(tok.completed_via)} on ${whenStr}. Duplicate reset skipped safely.`
            };
          }
          if (new Date(tok.expires_at).getTime() < Date.now()) {
            return {
              code: 400 as const,
              error: 'RESET_LINK_EXPIRED',
              message: 'This PIN reset link expired after 24 hours. Please clear the expired link or reset directly from your Parent Portal.'
            };
          }
        }
      }

      const pRes = await client.query<{ institution_id: string; full_name: string; unique_id: string }>(
        'SELECT institution_id, full_name, unique_id FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [u.linkedPersonId, u.tenantId]
      );
      if (!pRes.rowCount) return { code: 404 as const, error: 'NOT_FOUND', message: 'Linked student not found.' };
      const person = pRes.rows[0];
      const roleTag = (u.roleCodes ?? []).includes('STUDENT') ? 'STUDENT' : 'PARENT';

      await client.query(
        `INSERT INTO wallets (
           tenant_id, institution_id, person_id, pin_hash, pin_set_by_role,
           pin_reset_required, pin_reset_completed_at, pin_reset_completed_via,
           is_locked, failed_pin_attempts, status, locked_at, pin_updated_at
         )
         VALUES ($1,$2,$3,$4,$5,FALSE,now(),$6,FALSE,0,'active',NULL,now())
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET
           pin_hash = EXCLUDED.pin_hash,
           pin_set_by_role = EXCLUDED.pin_set_by_role,
           pin_reset_required = FALSE,
           pin_reset_completed_at = now(),
           pin_reset_completed_via = $6,
           is_locked = FALSE,
           failed_pin_attempts = 0,
           status = 'active',
           locked_at = NULL,
           pin_updated_at = now(),
           updated_at = now()`,
        [u.tenantId, person.institution_id, u.linkedPersonId, pinHash, roleTag, body.via]
      );

      // Invalidate any pending dual-channel reset tokens so clicking the other channel later clearly reports "Already Reset"
      await client.query(
        `UPDATE wallet_pin_reset_tokens
         SET used_at = now(), completed_via = $3
         WHERE tenant_id = $1 AND person_id = $2 AND used_at IS NULL`,
        [u.tenantId, u.linkedPersonId, body.via]
      );

      // Send confirmation via BOTH Portal Bell notification & Email so Parent sees it in whichever channel they check
      const parents = await client.query<{ id: string; email: string | null }>(
        `SELECT id, email FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE`,
        [u.tenantId, u.linkedPersonId]
      );
      for (const pr of parents.rows) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'PARENTS','NORMAL','m-Wallet Security',$5,'WALLET_PIN_CONFIRMED')`,
          [
            u.tenantId,
            person.institution_id,
            `✓ m-Wallet PIN Reset Completed via ${viaLabel}`,
            `Your Student m-Wallet PIN for ${person.full_name} (${person.unique_id}) was reset via ${viaLabel}. If you open another reset link from this request later, it will confirm "Already Reset".`,
            pr.id
          ]
        );
        if (pr.email) {
          void sendWithTenantOrPlatformSmtp(
            u.tenantId!,
            pr.email,
            `m-Wallet PIN Reset Confirmed (${person.full_name})`,
            `Hello,\n\nYour Student m-Wallet PIN for ${person.full_name} (${person.unique_id}) was successfully reset via ${viaLabel}.\n\nIf you click an older reset link later by mistake, no duplicate change will happen — it will confirm your PIN is already reset.\n\nIf you did not perform this change, freeze the wallet immediately in Parent Portal.`
          );
        }
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: person.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_PIN_UPDATED_BY_OWNER',
        entityType: 'wallets',
        entityId: u.linkedPersonId,
        newValue: { pin_updated: true, role: roleTag, completed_via: body.via }, // NEVER log PIN or hash!
        ipAddress: req.ip
      });
      return {
        code: 200 as const,
        message: `Student m-Wallet PIN reset completed via ${viaLabel}. Confirmation sent to your Email & Parent Portal.`
      };
    });

    if (out.code !== 200) {
      return reply.code(out.code).send({
        error: out.error,
        message: out.message,
        ...('completed_via' in out ? { completed_via: out.completed_via, completed_at: out.completed_at, alreadyReset: true } : {})
      });
    }
    return reply.send({ ok: true, completed_via: body.via, message: out.message });
  });

  // Parent Freeze / Unfreeze & Daily Spend Limit Control
  app.post('/api/v1/portal/wallet/controls', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        frozen: z.boolean().optional(),
        daily_limit_inr: z.number().min(0).max(50000).optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found.' });
    }
    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ institution_id: string }>(
        `SELECT institution_id FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        [u.linkedPersonId, u.tenantId]
      );
      if (!pRes.rowCount) return null;
      const limitPaise = body.daily_limit_inr !== undefined ? Math.round(body.daily_limit_inr * 100) : null;
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, is_active, status, daily_limit_paise)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6, 50000))
         ON CONFLICT (tenant_id, person_id) DO UPDATE SET
           is_active = CASE WHEN $7::boolean IS NULL THEN wallets.is_active ELSE NOT $7::boolean END,
           status = CASE WHEN $7::boolean IS TRUE THEN 'frozen' WHEN $7::boolean IS FALSE THEN CASE WHEN wallets.pin_reset_required THEN 'pin_reset_required' ELSE 'active' END ELSE wallets.status END,
           is_locked = CASE WHEN $7::boolean IS FALSE THEN FALSE ELSE wallets.is_locked END,
           failed_pin_attempts = CASE WHEN $7::boolean IS FALSE THEN 0 ELSE wallets.failed_pin_attempts END,
           daily_limit_paise = COALESCE($6, wallets.daily_limit_paise),
           updated_at = now()`,
        [
          u.tenantId,
          pRes.rows[0].institution_id,
          u.linkedPersonId,
          body.frozen !== undefined ? !body.frozen : true,
          body.frozen ? 'frozen' : 'active',
          limitPaise,
          body.frozen ?? null
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: pRes.rows[0].institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_PARENT_CONTROLS_UPDATED',
        entityType: 'wallets',
        entityId: u.linkedPersonId,
        newValue: body,
        ipAddress: req.ip
      });
      const res = await client.query(`SELECT balance_paise, daily_limit_paise, is_active, is_locked, status FROM wallets WHERE tenant_id=$1 AND person_id=$2 LIMIT 1`, [u.tenantId, u.linkedPersonId]);
      return res.rows[0];
    });
    return reply.send({ ok: true, wallet: updated });
  });

  // Helper to resolve Tenant Gateway Credentials (or Platform Fallback ONLY if allowed by Super Admin)
  const resolveTenantWalletGateway = async (tenantId: string): Promise<{
    enabled: boolean;
    creds: GatewayCredentials | null;
    usedFallback: boolean;
    message: string;
  }> => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const tGw = (
        await client.query(`SELECT * FROM tenant_payment_settings WHERE tenant_id = $1 LIMIT 1`, [tenantId])
      ).rows[0];
      if (tGw && tGw.is_enabled && tGw.merchant_key_id && tGw.merchant_key_secret_enc) {
        const decSecret = decryptSecretAes256Gcm(tGw.merchant_key_secret_enc) ?? '';
        const decWh = decryptSecretAes256Gcm(tGw.webhook_secret_enc) ?? '';
        if (decSecret) {
          return {
            enabled: true,
            usedFallback: false,
            message: `Using institution ${tGw.provider} (${tGw.mode})`,
            creds: {
              provider: (tGw.provider === 'CASHFREE' ? 'CASHFREE' : 'RAZORPAY') as DynamicGatewayProvider,
              keyId: String(tGw.merchant_key_id),
              keySecret: decSecret,
              webhookSecret: decWh || decSecret,
              mode: tGw.mode === 'LIVE' ? 'LIVE' : 'TEST',
              isPlaceholderFallback: false
            }
          };
        }
      }

      const fbRes = await client.query(
        `SELECT * FROM payment_gateway_configs
         WHERE COALESCE(allow_tenant_fallback, FALSE) = TRUE AND provider IN ('RAZORPAY','CASHFREE')
         ORDER BY CASE WHEN is_active THEN 0 ELSE 1 END, sort_order ASC
         LIMIT 1`
      );
      if (fbRes.rowCount) {
        const fb = fbRes.rows[0];
        const fbSecret = decryptSecretAes256Gcm(fb.secret_key_enc) || env.RAZORPAY_KEY_SECRET;
        const fbKey = fb.public_key || env.RAZORPAY_KEY_ID;
        const fbWh = decryptSecretAes256Gcm(fb.webhook_secret_enc) || env.RAZORPAY_WEBHOOK_SECRET;
        const isPlaceholder = !hasRealGatewayKeys({
          provider: (fb.provider === 'CASHFREE' ? 'CASHFREE' : 'RAZORPAY') as DynamicGatewayProvider,
          keyId: fbKey,
          keySecret: fbSecret
        });
        return {
          enabled: true,
          usedFallback: true,
          message: `Platform Managed Gateway (${fb.provider} ${fb.mode})`,
          creds: {
            provider: (fb.provider === 'CASHFREE' ? 'CASHFREE' : 'RAZORPAY') as DynamicGatewayProvider,
            keyId: fbKey,
            keySecret: fbSecret,
            webhookSecret: fbWh,
            mode: fb.mode === 'LIVE' ? 'LIVE' : 'TEST',
            isPlaceholderFallback: isPlaceholder
          }
        };
      }

      return {
        enabled: false,
        usedFallback: false,
        creds: null,
        message: 'Online top-ups are currently being configured by your institution.'
      };
    });
  };

  // Atomic idempotent wallet credit shared by Client Signature Verify AND Webhook
  const settleTopupOrderAtomic = async (opts: {
    providerOrderId: string;
    providerPaymentId: string;
    tenantId: string;
    verifiedVia: 'CLIENT_VERIFY' | 'WEBHOOK';
    rawPayload: unknown;
    actorId?: string | null;
    actorLabel?: string;
    ipAddress?: string;
  }) => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('BEGIN');
      try {
        const ordRes = await client.query(
          `SELECT * FROM wallet_topup_orders WHERE provider_order_id = $1 AND tenant_id = $2 FOR UPDATE`,
          [opts.providerOrderId, opts.tenantId]
        );
        if (!ordRes.rowCount) {
          await client.query('ROLLBACK');
          return { code: 404 as const, message: 'Top-up order not found for this institution.' };
        }
        const ord = ordRes.rows[0];
        if (ord.status === 'PAID') {
          const wCur = await client.query(`SELECT balance_paise FROM wallets WHERE id = $1`, [ord.wallet_id]);
          await client.query('COMMIT');
          return {
            code: 200 as const,
            alreadyPaid: true,
            balance_paise: Number(wCur.rows[0]?.balance_paise ?? 0),
            order: ord
          };
        }

        const wLock = await client.query(`SELECT * FROM wallets WHERE id = $1 FOR UPDATE`, [ord.wallet_id]);
        if (!wLock.rowCount) {
          await client.query('ROLLBACK');
          return { code: 404 as const, message: 'Wallet record missing.' };
        }
        const amountPaise = Number(ord.amount_paise);
        const nextBalance = Number(wLock.rows[0].balance_paise) + amountPaise;

        await client.query(`UPDATE wallets SET balance_paise = $1, updated_at = now() WHERE id = $2`, [nextBalance, ord.wallet_id]);
        await client.query(
          `UPDATE wallet_topup_orders
           SET status = 'PAID', provider_payment_id = $1, verified_via = $2, raw_payload = $3::jsonb, updated_at = now()
           WHERE id = $4`,
          [opts.providerPaymentId, opts.verifiedVia, JSON.stringify(opts.rawPayload ?? {}), ord.id]
        );

        const today = new Date().toISOString().slice(0, 10);
        const ledgerIdem = `topup:${ord.provider_order_id}`;
        await client.query(
          `INSERT INTO wallet_ledger (
             idempotency_key, tenant_id, unit_id, wallet_id, holder_id,
             tx_type, amount_paise, balance_after_paise, source, actor_id, actor_name, reference_note
           ) VALUES ($1,$2,$3,$4,$5,'credit',$6,$7,'parent_topup',$8,$9,$10)
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
          [
            ledgerIdem,
            ord.tenant_id,
            ord.institution_id,
            ord.wallet_id,
            ord.person_id,
            amountPaise,
            nextBalance,
            opts.actorId ?? ord.initiated_by ?? null,
            opts.actorLabel || 'Verified Gateway Top-Up',
            `${ord.provider} (${opts.verifiedVia}) · Payment ID: ${opts.providerPaymentId}`
          ]
        );

        const tRes = await client.query(
          `INSERT INTO wallet_transactions (
             tenant_id, institution_id, wallet_id, person_id, txn_type,
             amount_paise, balance_after_paise, shop_label, status, txn_date, reference_note, created_by, created_by_name
           ) VALUES ($1,$2,$3,$4,'TOP_UP',$5,$6,$7,'SUCCESS',$8::date,$9,$10,$11)
           RETURNING *`,
          [
            ord.tenant_id,
            ord.institution_id,
            ord.wallet_id,
            ord.person_id,
            amountPaise,
            nextBalance,
            `Online Top-Up (${ord.provider})`,
            today,
            `Ref: ${opts.providerPaymentId}`,
            opts.actorId ?? ord.initiated_by ?? null,
            opts.actorLabel || 'Parent Gateway Top-Up'
          ]
        );

        const pInfo = await client.query<{ full_name: string }>(`SELECT full_name FROM people WHERE id = $1`, [ord.person_id]);
        const parentRes = await client.query<{ id: string; email: string | null }>(
          `SELECT id, email FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE`,
          [ord.tenant_id, ord.person_id]
        );
        for (const pr of parentRes.rows) {
          await client.query(
            `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by_name, recipient_user_id, notification_kind)
             VALUES ($1,$2,$3,$4,'PARENTS','NORMAL','m-Wallet System',$5,'WALLET_TXN')`,
            [
              ord.tenant_id,
              ord.institution_id,
              `m-Wallet Recharged (+₹${(amountPaise / 100).toFixed(2)})`,
              `${pInfo.rows[0]?.full_name || 'Student'} wallet topped up via ${ord.provider} (Ref: ${opts.providerPaymentId}). Available Balance: ₹${(nextBalance / 100).toFixed(2)}.`,
              pr.id
            ]
          );
          if (pr.email) {
            void sendWithTenantOrPlatformSmtp(
              ord.tenant_id,
              pr.email,
              `m-Wallet Top-Up Receipt (+₹${(amountPaise / 100).toFixed(2)})`,
              `Your top-up of ₹${(amountPaise / 100).toFixed(2)} for ${pInfo.rows[0]?.full_name || 'Student'} is confirmed.\nReference: ${opts.providerPaymentId}\nNew Balance: ₹${(nextBalance / 100).toFixed(2)}`
            );
          }
        }

        await writeAuditLog(client, {
          tenantId: ord.tenant_id,
          institutionId: ord.institution_id,
          actorType: 'USER',
          actorId: opts.actorId ?? undefined,
          actorLabel: opts.actorLabel || ord.provider,
          action: 'WALLET_TOPUP_VERIFIED_CREDIT',
          entityType: 'wallet_transactions',
          entityId: tRes.rows[0].id,
          newValue: {
            provider: ord.provider,
            provider_order_id: opts.providerOrderId,
            provider_payment_id: opts.providerPaymentId,
            verified_via: opts.verifiedVia,
            amount_paise: amountPaise,
            balance_after_paise: nextBalance
          },
          ipAddress: opts.ipAddress
        });

        await client.query('COMMIT');
        void publishEvent(CHANNELS.WALLET_TX_CREATED, { tenantId: ord.tenant_id, institutionId: ord.institution_id, holderId: ord.person_id, tx: tRes.rows[0] });
        void publishEvent(CHANNELS.WALLET_BALANCE_UPDATED, { tenantId: ord.tenant_id, institutionId: ord.institution_id, holderId: ord.person_id, balance_paise: nextBalance });

        return { code: 200 as const, alreadyPaid: false, balance_paise: nextBalance, txn: tRes.rows[0], order: ord };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  };

  app.get('/api/v1/portal/wallet/topup-status', { preHandler: [authenticate] }, async (req, reply) => {
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant login required.' });
    const resolved = await resolveTenantWalletGateway(u.tenantId);
    return reply.send({
      onlineTopupEnabled: resolved.enabled,
      provider: resolved.creds?.provider ?? null,
      mode: resolved.creds?.mode ?? null,
      usedPlatformFallback: resolved.usedFallback,
      message: resolved.message
    });
  });

  const handleCreateWalletTopupOrder = async (req: any, reply: any) => {
    const body = z
      .object({
        amount_inr: z.number().positive().max(25000),
        idempotency_key: z.string().trim().max(120).optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!u.linkedPersonId || !u.tenantId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found.' });
    }
    const resolved = await resolveTenantWalletGateway(u.tenantId);
    if (!resolved.enabled || !resolved.creds) {
      return reply.code(400).send({
        error: 'GATEWAY_NOT_CONFIGURED',
        message: 'Online top-ups are currently being configured by your institution.'
      });
    }

    const amountPaise = Math.round(body.amount_inr * 100);
    const idemKey = body.idempotency_key?.trim() || `ord_${u.tenantId}_${u.linkedPersonId}_${crypto.randomBytes(6).toString('hex')}`;

    const prep = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const existing = await client.query(`SELECT * FROM wallet_topup_orders WHERE idempotency_key = $1 AND tenant_id = $2 LIMIT 1`, [idemKey, u.tenantId]);
      if (existing.rowCount) {
        return { reuse: existing.rows[0] };
      }
      const pRes = await client.query(`SELECT id, institution_id, full_name, phone, guardian_phone FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [u.linkedPersonId, u.tenantId]);
      if (!pRes.rowCount) return null;
      const p = pRes.rows[0];
      const wRes = await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id)
         VALUES ($1,$2,$3) ON CONFLICT (tenant_id, person_id) DO UPDATE SET updated_at = now() RETURNING *`,
        [u.tenantId, p.institution_id, u.linkedPersonId]
      );
      return { person: p, wallet: wRes.rows[0] };
    });

    if (!prep) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Linked student not found.' });
    if ('reuse' in prep && prep.reuse) {
      return reply.code(201).send({
        order: {
          provider: prep.reuse.provider,
          providerOrderId: prep.reuse.provider_order_id,
          amountPaise: Number(prep.reuse.amount_paise),
          currency: prep.reuse.currency,
          keyId: resolved.creds.keyId,
          mode: prep.reuse.gateway_mode.toLowerCase(),
          isLiveApiOrder: !resolved.creds.isPlaceholderFallback
        },
        usedPlatformFallback: prep.reuse.used_platform_fallback
      });
    }

    const order = await createDynamicGatewayOrder(resolved.creds, {
      amountPaise,
      currency: 'INR',
      receipt: `wal_${prep.wallet.id.slice(0, 8)}_${Date.now().toString().slice(-6)}`,
      customer: {
        id: u.id,
        name: u.name,
        phone: prep.person.guardian_phone || prep.person.phone || undefined
      },
      notes: {
        tenantId: u.tenantId,
        personId: prep.person.id,
        walletId: prep.wallet.id
      }
    });

    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query(
        `INSERT INTO wallet_topup_orders (
           idempotency_key, tenant_id, institution_id, wallet_id, person_id, initiated_by,
           provider, gateway_mode, used_platform_fallback, provider_order_id, amount_paise, currency, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PENDING')`,
        [
          idemKey,
          u.tenantId,
          prep.person.institution_id,
          prep.wallet.id,
          prep.person.id,
          u.id,
          resolved.creds!.provider,
          resolved.creds!.mode,
          resolved.usedFallback,
          order.providerOrderId,
          amountPaise,
          'INR'
        ]
      );
    });

    return reply.code(201).send({
      order,
      usedPlatformFallback: resolved.usedFallback
    });
  };

  app.post('/api/v1/wallet/topup/create-order', { preHandler: [authenticate] }, handleCreateWalletTopupOrder);
  app.post('/api/v1/portal/wallet/topup/create-order', { preHandler: [authenticate] }, handleCreateWalletTopupOrder);

  // Test-only cryptographic helper ONLY allowed in TEST / fallback mode when real Razorpay popup isn't attached
  const handleVerifyWalletTopup = async (req: any, reply: any) => {
    const body = z
      .object({
        order_id: z.string().trim().min(4).max(160),
        payment_id: z.string().trim().min(4).max(160),
        signature: z.string().trim().optional(),
        simulate_sandbox_test: z.boolean().optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant login required.' });

    const resolved = await resolveTenantWalletGateway(u.tenantId);
    if (!resolved.enabled || !resolved.creds) {
      return reply.code(400).send({ error: 'GATEWAY_NOT_CONFIGURED', message: 'Payment gateway not configured for institution.' });
    }

    let sigToVerify = body.signature?.trim() || '';
    if (!sigToVerify && body.simulate_sandbox_test && resolved.creds.mode === 'TEST') {
      sigToVerify = crypto
        .createHmac('sha256', resolved.creds.keySecret)
        .update(`${body.order_id}|${body.payment_id}`)
        .digest('hex');
    }

    if (!verifyRazorpayPaymentSignature(body.order_id, body.payment_id, sigToVerify, resolved.creds.keySecret)) {
      return reply.code(401).send({
        error: 'INVALID_PAYMENT_SIGNATURE',
        message: 'HMAC-SHA256 payment signature verification failed.'
      });
    }

    const res = await settleTopupOrderAtomic({
      providerOrderId: body.order_id,
      providerPaymentId: body.payment_id,
      tenantId: u.tenantId,
      verifiedVia: 'CLIENT_VERIFY',
      rawPayload: body,
      actorId: u.id,
      actorLabel: u.name,
      ipAddress: req.ip
    });

    if (res.code !== 200) return reply.code(res.code).send({ error: 'TOPUP_ERROR', message: res.message });
    return reply.send({ ok: true, ...res });
  };

  app.post('/api/v1/wallet/topup/verify', { preHandler: [authenticate] }, handleVerifyWalletTopup);
  app.post('/api/v1/portal/wallet/topup/verify', { preHandler: [authenticate] }, handleVerifyWalletTopup);

  app.get('/api/webhooks/payments/:tenantId', async (req) => {
    const { tenantId } = req.params as { tenantId: string };
    return {
      ok: true,
      tenantId,
      method: 'POST required for signed Razorpay/Cashfree webhook events',
      status: 'Tenant payment webhook endpoint ready'
    };
  });

  // Tenant-Isolated Production Payment Webhook (credits reliably even if mobile browser closed after UPI payment)
  app.post('/api/webhooks/payments/:tenantId', async (req, reply) => {
    const { tenantId } = req.params as { tenantId: string };
    const resolved = await resolveTenantWalletGateway(tenantId);
    if (!resolved.enabled || !resolved.creds) {
      return reply.code(400).send({ error: 'GATEWAY_NOT_CONFIGURED', message: 'No active gateway configured for tenant.' });
    }
    const whSecret = resolved.creds.webhookSecret || resolved.creds.keySecret;
    const rzpSig = String(req.headers['x-razorpay-signature'] ?? '');
    const cfSig = String(req.headers['x-webhook-signature'] ?? '');
    const cfTs = String(req.headers['x-webhook-timestamp'] ?? '');
    const rawBody = JSON.stringify(req.body ?? {});

    const verified =
      (rzpSig && verifyRazorpayWebhookSignature(rawBody, rzpSig, whSecret)) ||
      (cfSig && verifyCashfreeWebhookSignature(cfTs, rawBody, cfSig, whSecret));

    if (!verified) {
      return reply.code(401).send({ error: 'INVALID_WEBHOOK_SIGNATURE', message: 'Gateway webhook signature mismatch.' });
    }

    const p: any = req.body ?? {};
    const orderId =
      p?.payload?.payment?.entity?.order_id ||
      p?.data?.order?.order_id ||
      p?.order_id ||
      p?.orderId;
    const paymentId =
      p?.payload?.payment?.entity?.id ||
      p?.data?.payment?.cf_payment_id ||
      p?.payment_id ||
      p?.paymentId ||
      `wh_${Date.now()}`;

    if (!orderId) {
      return reply.code(400).send({ error: 'MISSING_ORDER_ID', message: 'Webhook missing order_id.' });
    }

    const res = await settleTopupOrderAtomic({
      providerOrderId: String(orderId),
      providerPaymentId: String(paymentId),
      tenantId,
      verifiedVia: 'WEBHOOK',
      rawPayload: p,
      ipAddress: req.ip
    });

    if (res.code !== 200) return reply.code(res.code).send({ error: 'WEBHOOK_ERROR', message: res.message });
    return reply.send({ ok: true, alreadyPaid: res.alreadyPaid, balance_paise: res.balance_paise });
  });

  // Require verified gateway checkout for parent top-ups instead of direct unverified credit
  app.post('/api/v1/portal/wallet/topup', { preHandler: [authenticate] }, async (_req, reply) => {
    return reply.code(400).send({
      error: 'USE_VERIFIED_CHECKOUT',
      message: 'Use the verified Gateway Top-Up checkout (/api/v1/wallet/topup/create-order & verify).'
    });
  });

  // Month-End Vendor Settlement Report + CSV Export
  app.get('/api/v1/wallets/settlements', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        format: z.enum(['json', 'csv']).optional().default('json')
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['reports.read', 'reports.export', 'scanner.mess', 'scanner.canteen', 'users.manage'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing settlement view permission.' });
    }
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;
    const fromDate = q.from ?? monthStart;
    const toDate = q.to ?? today;

    const rows = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT
           COALESCE(wt.shop_label, wt.txn_type) AS vendor_shop,
           wt.txn_type,
           COUNT(*) FILTER (WHERE COALESCE(wt.status, 'SUCCESS') <> 'FAILED')::int AS tx_count,
           COALESCE(SUM(wt.amount_paise) FILTER (WHERE COALESCE(wt.status, 'SUCCESS') <> 'FAILED'), 0)::bigint AS total_paise
         FROM wallet_transactions wt
         WHERE wt.tenant_id = $1 AND wt.institution_id = $2
           AND wt.txn_date BETWEEN $3::date AND $4::date
           AND wt.txn_type IN ('MESS_CHARGE','CANTEEN_CHARGE','SHOP_CHARGE','REFUND')
         GROUP BY COALESCE(wt.shop_label, wt.txn_type), wt.txn_type
         ORDER BY vendor_shop ASC`,
        [u.tenantId, q.institutionId, fromDate, toDate]
      );
      return res.rows;
    });

    if (q.format === 'csv') {
      const header = 'Vendor / Shop,Transaction Type,Count,Amount (INR)\n';
      const body = rows
        .map((r: any) => `${csvSafe(r.vendor_shop)},${csvSafe(r.txn_type)},${r.tx_count},${(Number(r.total_paise) / 100).toFixed(2)}`)
        .join('\n');
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="wallet-settlements-${fromDate}-to-${toDate}.csv"`);
      return reply.send(header + body);
    }

    return reply.send({ items: rows, from: fromDate, to: toDate });
  });

  // Parent requests a PIN Reset alert sent to Admin / Principal (never reveals PIN)
  app.post('/api/v1/portal/wallet/request-pin-reset', { preHandler: [authenticate] }, async (req, reply) => {
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found.' });
    }
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ institution_id: string; full_name: string; unique_id: string }>(
        'SELECT institution_id, full_name, unique_id FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [u.linkedPersonId, u.tenantId]
      );
      if (!pRes.rowCount) return;
      const p = pRes.rows[0];
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, pin_reset_required)
         VALUES ($1,$2,$3,TRUE)
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET pin_reset_required = TRUE, updated_at = now()`,
        [u.tenantId, p.institution_id, u.linkedPersonId]
      );
      const admins = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE tenant_id = $1 AND (is_tenant_admin = TRUE OR institution_id = $2) AND is_active = TRUE`,
        [u.tenantId, p.institution_id]
      );
      for (const a of admins.rows.slice(0, 10)) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'STAFF','IMPORTANT',$5,$6,$7,'PIN_RESET_REQUEST')`,
          [
            u.tenantId,
            p.institution_id,
            `m-Wallet PIN Reset Request — ${p.full_name}`,
            `Parent ${u.name} requested a PIN reset assist for ${p.full_name} (${p.unique_id}). The PIN itself remains private.`,
            u.id,
            u.name,
            a.id
          ]
        );
      }
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: p.institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_PIN_RESET_REQUESTED_BY_PARENT',
        entityType: 'wallets',
        entityId: u.linkedPersonId,
        newValue: { requested: true },
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true, message: 'PIN reset request sent to Admin/Principal. You can also set a new PIN directly right here.' });
  });

  // ===== 2. BUS & TRANSPORT =====
  app.get('/api/v1/transport/routes', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.read', 'transport.operate', 'transport.manage', 'scanner.bus', 'attendance.read', 'settings.read', 'notices.read'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing transport read permission.' });
    }
    const showSecretKey = hasAnyPerm(u, ['transport.manage', 'settings.update', 'institutions.update']);
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT r.*,
           du.full_name AS driver_user_name,
           du.username AS driver_username,
           (SELECT count(*)::int FROM bus_boarding_logs b WHERE b.route_id = r.id AND b.log_date = CURRENT_DATE) AS boardings_today
         FROM bus_routes r
         LEFT JOIN users du ON du.id = r.driver_user_id AND du.tenant_id = r.tenant_id
         WHERE r.tenant_id = $1 AND r.institution_id = $2
         ORDER BY r.route_code ASC`,
        [u.tenantId, institutionId]
      );
      const items = res.rows.map((r) => {
        if (!showSecretKey) {
          const { gps_ingest_key: _k, ...rest } = r;
          return rest;
        }
        return r;
      });
      return { items };
    });
  });

  app.post('/api/v1/transport/routes', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        route_code: z.string().trim().min(1).max(30),
        route_name: z.string().trim().min(2).max(120),
        vehicle_number: z.string().trim().min(3, 'Enter a valid vehicle/bus registration number').max(40),
        driver_name: z.string().trim().min(2, 'Driver name is required').max(100),
        driver_phone: z.string().trim().min(10, 'Enter valid 10-digit driver phone number').max(30),
        driver_user_id: z.string().uuid().optional().nullable(),
        gps_device_id: z.string().trim().max(80).optional().nullable(),
        stops: z.array(z.string().trim().min(1)).default([]),
        departure_time: z.string().max(10).default('07:30'),
        arrival_time: z.string().max(10).default('08:20')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.manage', 'institutions.update', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Transport Manager can create bus routes.' });
    }
    const cleanDeviceId = body.gps_device_id?.trim() || null;
    const ingestKey = `bgps_${crypto.randomBytes(16).toString('hex')}`;
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (body.driver_user_id) {
        const isDrv = await isBusDriverUser(client, u.tenantId!, body.driver_user_id);
        if (!isDrv) {
          throw Object.assign(
            new Error('Only users with the Bus Driver role can be assigned as a route driver.'),
            { statusCode: 400 }
          );
        }
      }
      const dup = await client.query(
        `SELECT route_code FROM bus_routes
         WHERE tenant_id = $1 AND institution_id = $2 AND upper(vehicle_number) = upper($3) LIMIT 1`,
        [u.tenantId, body.institution_id, body.vehicle_number]
      );
      if (dup.rowCount) {
        throw Object.assign(
          new Error(`Vehicle number ${body.vehicle_number} is already assigned to route ${dup.rows[0].route_code}.`),
          { statusCode: 409 }
        );
      }
      if (cleanDeviceId) {
        const dupDev = await client.query(
          `SELECT route_code FROM bus_routes
           WHERE tenant_id = $1 AND institution_id = $2 AND upper(gps_device_id) = upper($3) LIMIT 1`,
          [u.tenantId, body.institution_id, cleanDeviceId]
        );
        if (dupDev.rowCount) {
          throw Object.assign(
            new Error(`GPS device "${cleanDeviceId}" is already bound to route ${dupDev.rows[0].route_code}. Each bus must use its own device ID.`),
            { statusCode: 409 }
          );
        }
      }
      const res = await client.query(
        `INSERT INTO bus_routes (tenant_id, institution_id, route_code, route_name, vehicle_number, driver_name, driver_phone, driver_user_id, gps_device_id, gps_ingest_key, stops, departure_time, arrival_time)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          body.route_code.toUpperCase(),
          body.route_name,
          body.vehicle_number,
          body.driver_name,
          body.driver_phone,
          body.driver_user_id ?? null,
          cleanDeviceId,
          ingestKey,
          JSON.stringify(body.stops),
          body.departure_time,
          body.arrival_time
        ]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
  });

  app.patch('/api/v1/transport/routes/:id', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        route_code: z.string().trim().min(1).max(30).optional(),
        route_name: z.string().trim().min(2).max(120).optional(),
        vehicle_number: z.string().trim().max(40).optional(),
        driver_name: z.string().trim().max(100).optional(),
        driver_phone: z.string().trim().max(24).optional(),
        stops: z.array(z.string()).optional(),
        departure_time: z.string().trim().max(10).optional(),
        arrival_time: z.string().trim().max(10).optional(),
        status: z.enum(['ON_TIME', 'DELAYED', 'COMPLETED', 'INACTIVE']).optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.manage', 'institutions.update', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Transport Manager can edit bus routes.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM bus_routes WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const upd = await client.query(
        `UPDATE bus_routes
         SET route_code = $1, route_name = $2, vehicle_number = $3, driver_name = $4,
             driver_phone = $5, stops = $6::jsonb, departure_time = $7, arrival_time = $8, status = $9, updated_at = now()
         WHERE id = $10 AND tenant_id = $11
         RETURNING *`,
        [
          body.route_code ? body.route_code.toUpperCase() : old.route_code,
          body.route_name ?? old.route_name,
          body.vehicle_number ?? old.vehicle_number,
          body.driver_name ?? old.driver_name,
          body.driver_phone ?? old.driver_phone,
          JSON.stringify(body.stops ?? old.stops ?? []),
          body.departure_time ?? old.departure_time,
          body.arrival_time ?? old.arrival_time,
          body.status ?? old.status,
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
        action: 'BUS_ROUTE_UPDATED',
        entityType: 'bus_routes',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return upd.rows[0];
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Bus route not found.' });
    return reply.send({ route: out });
  });

  app.put('/api/v1/transport/routes/:id/binding', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        driver_user_id: z.string().uuid().nullable().optional(),
        gps_device_id: z.string().trim().max(80).nullable().optional(),
        regenerate_key: z.boolean().optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.manage', 'institutions.update', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Transport Manager can bind drivers/GPS hardware.' });
    }
    const cleanDev = body.gps_device_id !== undefined ? (body.gps_device_id?.trim() || null) : undefined;
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (body.driver_user_id) {
        const isDrv = await isBusDriverUser(client, u.tenantId!, body.driver_user_id);
        if (!isDrv) {
          return {
            code: 400 as const,
            message: 'Only users with the Bus Driver role can be assigned to a bus route.'
          };
        }
      }
      const curRes = await client.query(`SELECT * FROM bus_routes WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [id, u.tenantId]);
      if (!curRes.rowCount) return { code: 404 as const, message: 'Bus route not found.' };
      const cur = curRes.rows[0];
      if (cleanDev) {
        const dupDev = await client.query(
          `SELECT route_code FROM bus_routes WHERE tenant_id = $1 AND institution_id = $2 AND id <> $3 AND upper(gps_device_id) = upper($4) LIMIT 1`,
          [u.tenantId, cur.institution_id, id, cleanDev]
        );
        if (dupDev.rowCount) {
          return {
            code: 409 as const,
            message: `GPS device "${cleanDev}" is already assigned to route ${dupDev.rows[0].route_code}. Each bus requires a unique device.`
          };
        }
      }
      const nextKey = body.regenerate_key || !cur.gps_ingest_key ? `bgps_${crypto.randomBytes(16).toString('hex')}` : cur.gps_ingest_key;
      const upd = await client.query(
        `UPDATE bus_routes
         SET driver_user_id = $1, gps_device_id = $2, gps_ingest_key = $3
         WHERE id = $4 AND tenant_id = $5 RETURNING *`,
        [
          body.driver_user_id !== undefined ? body.driver_user_id : cur.driver_user_id,
          cleanDev !== undefined ? cleanDev : cur.gps_device_id,
          nextKey,
          id,
          u.tenantId
        ]
      );
      return { code: 200 as const, route: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'BINDING_ERROR', message: out.message });
    return reply.send(out.route);
  });

  app.put('/api/v1/transport/routes/:id/status', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        status: z.enum(['ON_TIME', 'DELAYED', 'COMPLETED', 'INACTIVE']),
        delay_minutes: z.number().int().min(0).max(240).default(0),
        delay_note: z.string().max(240).optional().nullable()
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.operate', 'transport.manage', 'scanner.bus', 'settings.update', 'notices.send'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing transport permission.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const check = await verifyDriverCanOperateRoute(client, u, id);
      if (!check.ok && !hasAnyPerm(u, ['notices.send'])) return check;
      const upd = await client.query(
        `UPDATE bus_routes SET status=$1, delay_minutes=$2, delay_note=$3 WHERE id=$4 AND tenant_id=$5 RETURNING *`,
        [body.status, body.delay_minutes, body.delay_note ?? null, id, u.tenantId]
      );
      if (!upd.rowCount) return { ok: false as const, code: 404, error: 'NOT_FOUND', message: 'Bus route not found' };
      const rt = upd.rows[0];
      if (body.status === 'DELAYED') {
        await client.query(
          `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
           VALUES ($1,$2,'BUS_DELAY','WARN',$3,$4,'bus_routes',$5)`,
          [
            u.tenantId,
            rt.institution_id,
            `Bus ${rt.route_code} Delayed (${body.delay_minutes} min)`,
            body.delay_note || `${rt.route_name} is running ${body.delay_minutes} minutes behind schedule.`,
            rt.id
          ]
        );
      }
      return { ok: true as const, route: rt };
    });
    if (!out.ok) return reply.code(out.code).send({ error: out.error, message: out.message });
    return reply.send(out.route);
  });

  app.get('/api/v1/transport/boardings', { preHandler: [authenticate] }, async (req) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const logDate = q.date ?? new Date().toISOString().slice(0, 10);
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT b.*, p.full_name AS person_name, p.unique_id, r.route_code, r.route_name
         FROM bus_boarding_logs b
         JOIN people p ON p.id = b.person_id
         JOIN bus_routes r ON r.id = b.route_id
         WHERE b.tenant_id = $1 AND b.institution_id = $2 AND b.log_date = $3::date
         ORDER BY b.boarded_at DESC LIMIT 150`,
        [u.tenantId, q.institutionId, logDate]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/transport/boardings', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        route_id: z.string().uuid(),
        person_id: z.string().uuid(),
        direction: z.enum(['PICKUP', 'DROP']),
        stop_name: z.string().max(120).default('')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.operate', 'transport.manage', 'scanner.bus', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing bus boarding permission.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const check = await verifyDriverCanOperateRoute(client, u, body.route_id);
      if (!check.ok) return check;
      const res = await client.query(
        `INSERT INTO bus_boarding_logs (tenant_id, institution_id, route_id, person_id, direction, stop_name, recorded_by, recorded_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [u.tenantId, body.institution_id, body.route_id, body.person_id, body.direction, body.stop_name, u.id, u.name]
      );
      const [pRes, rRes, parents] = await Promise.all([
        client.query<{ full_name: string }>('SELECT full_name FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1', [body.person_id, u.tenantId]),
        client.query<{ route_code: string; route_name: string }>('SELECT route_code, route_name FROM bus_routes WHERE id = $1 AND tenant_id = $2 LIMIT 1', [body.route_id, u.tenantId]),
        client.query<{ id: string }>('SELECT id FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE', [u.tenantId, body.person_id])
      ]);
      const pName = pRes.rows[0]?.full_name ?? 'Student';
      const rCode = rRes.rows[0]?.route_code ?? 'Bus';
      const verb = body.direction === 'PICKUP' ? 'PICKED UP' : 'DROPPED';
      for (const pr of parents.rows) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'PARENTS','IMPORTANT',$5,$6,$7,'BUS_BOARDING')`,
          [
            u.tenantId,
            body.institution_id,
            `🚌 ${pName} ${verb} (${rCode})`,
            `${pName} scanned ${body.direction === 'PICKUP' ? 'onto' : 'off'} Bus ${rCode}${body.stop_name ? ` at ${body.stop_name}` : ''} at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`,
            u.id,
            u.name,
            pr.id
          ]
        );
      }
      return { ok: true as const, data: res.rows[0] };
    });
    if (!out.ok) return reply.code(out.code).send({ error: out.error, message: out.message });
    return reply.code(201).send(out.data);
  });

  // Bus Scanner QR Pickup / Drop endpoint (auto-resolves QR or SRN + alerts linked Parents!)
  app.post('/api/v1/transport/boardings/scan-qr', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        institution_id: z.string().uuid(),
        route_id: z.string().uuid(),
        qr_text: z.string().trim().min(1).max(1200),
        direction: z.enum(['PICKUP', 'DROP']),
        stop_name: z.string().max(120).optional().default('')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.operate', 'transport.manage', 'scanner.bus', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing bus scanner permission.' });
    }
    const raw = body.qr_text.trim();
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const check = await verifyDriverCanOperateRoute(client, u, body.route_id);
      if (!check.ok) return check;
      let pRes = await client.query<{ id: string; full_name: string; unique_id: string }>(
        `SELECT id, full_name, unique_id FROM people WHERE tenant_id = $1 AND institution_id = $2 AND is_active AND lower(unique_id) = lower($3) LIMIT 1`,
        [u.tenantId, body.institution_id, raw]
      );
      if (!pRes.rowCount) {
        const { sha256Hex } = await import('../../utils/crypto.js');
        pRes = await client.query(
          `SELECT p.id, p.full_name, p.unique_id FROM id_cards c JOIN people p ON p.id = c.person_id
           WHERE c.tenant_id = $1 AND c.status = 'ACTIVE' AND (c.qr_jti = $2 OR c.card_serial = $2 OR c.qr_payload_hash = $3) LIMIT 1`,
          [u.tenantId, raw, sha256Hex(raw)]
        );
      }
      if (!pRes.rowCount) return null;
      const p = pRes.rows[0];
      const bRes = await client.query(
        `INSERT INTO bus_boarding_logs (tenant_id, institution_id, route_id, person_id, direction, stop_name, recorded_by, recorded_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [u.tenantId, body.institution_id, body.route_id, p.id, body.direction, body.stop_name, u.id, u.name]
      );
      const rRes = await client.query<{ route_code: string }>('SELECT route_code FROM bus_routes WHERE id = $1 LIMIT 1', [body.route_id]);
      const rCode = rRes.rows[0]?.route_code ?? 'Bus';
      const parents = await client.query<{ id: string }>('SELECT id FROM users WHERE tenant_id = $1 AND linked_person_id = $2 AND is_active = TRUE', [u.tenantId, p.id]);
      const verb = body.direction === 'PICKUP' ? 'PICKED UP' : 'DROPPED';
      for (const pr of parents.rows) {
        await client.query(
          `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name, recipient_user_id, notification_kind)
           VALUES ($1,$2,$3,$4,'PARENTS','IMPORTANT',$5,$6,$7,'BUS_BOARDING')`,
          [
            u.tenantId,
            body.institution_id,
            `🚌 ${p.full_name} ${verb} (${rCode})`,
            `${p.full_name} (${p.unique_id}) scanned ${body.direction === 'PICKUP' ? 'onto' : 'off'} Bus ${rCode}${body.stop_name ? ` at ${body.stop_name}` : ''}.`,
            u.id,
            u.name,
            pr.id
          ]
        );
      }
      return { ok: true as const, code: 201, data: { boarding: bRes.rows[0], person: p, route_code: rCode } };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No active student found for this QR code or SRN.' });
    if ('ok' in out && !out.ok) return reply.code(out.code).send({ error: out.error, message: out.message });
    return reply.code(201).send((out as any).data);
  });

  // ===== 2b. LIVE BUS GPS TRACKING (Strict Per-Bus Driver / Device Isolation) =====
  app.post('/api/v1/transport/routes/:id/gps', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        speed_kmph: z.number().min(0).max(200).optional().nullable(),
        heading: z.number().min(0).max(360).optional().nullable(),
        accuracy_m: z.number().min(0).max(5000).optional().nullable(),
        active: z.boolean().default(true),
        device_session_id: z.string().trim().max(120).optional().nullable(),
        gps_device_id: z.string().trim().max(80).optional().nullable()
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.operate', 'transport.manage', 'scanner.bus', 'settings.update', 'institutions.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to publish bus GPS location.' });
    }
    const isAdminOrDispatcher = hasAnyPerm(u, ['transport.manage', 'institutions.update', 'settings.update', 'users.manage']);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const targetRes = await client.query(`SELECT * FROM bus_routes WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [id, u.tenantId]);
      if (!targetRes.rowCount) return { code: 404 as const, error: 'NOT_FOUND', message: 'Bus route not found' };
      const target = targetRes.rows[0];

      // 1. Enforce Driver-to-Route binding: a bus driver can ONLY broadcast their own assigned bus route
      if (!isAdminOrDispatcher) {
        if (target.driver_user_id && target.driver_user_id !== u.id) {
          return {
            code: 403 as const,
            error: 'DRIVER_ROUTE_MISMATCH',
            message: `Route ${target.route_code} is bound to a different driver. You can only broadcast GPS for your assigned bus route.`
          };
        }
        const ownOther = await client.query<{ route_code: string }>(
          `SELECT route_code FROM bus_routes WHERE tenant_id = $1 AND driver_user_id = $2 AND id <> $3 LIMIT 1`,
          [u.tenantId, u.id, id]
        );
        if (ownOther.rowCount) {
          return {
            code: 403 as const,
            error: 'DRIVER_ROUTE_MISMATCH',
            message: `Your login is assigned to Bus ${ownOther.rows[0].route_code} — cannot push GPS onto ${target.route_code}.`
          };
        }
      }

      // 2. Prevent ONE laptop/browser/phone from mirroring its GPS coordinates to 2 different buses simultaneously!
      if (body.active && body.device_session_id?.trim()) {
        const busyRes = await client.query<{ route_code: string; route_name: string }>(
          `SELECT route_code, route_name FROM bus_routes
           WHERE tenant_id = $1 AND id <> $2
             AND gps_sharing_active = TRUE
             AND gps_device_session_id = $3
             AND gps_updated_at > now() - interval '15 minutes'
           LIMIT 1`,
          [u.tenantId, id, body.device_session_id.trim()]
        );
        if (busyRes.rowCount) {
          return {
            code: 409 as const,
            error: 'DEVICE_BUSY_ON_OTHER_ROUTE',
            message: `This browser/device is already streaming Live GPS for ${busyRes.rows[0].route_code} (${busyRes.rows[0].route_name}). Stop ${busyRes.rows[0].route_code} first, or start Live GPS from Bus ${target.route_code}'s own Driver phone / installed bus device.`
          };
        }
      }

      const rRes = await client.query(
        `UPDATE bus_routes
         SET last_lat = $1, last_lng = $2, last_speed_kmph = $3, last_heading = $4,
             gps_updated_at = now(), gps_sharing_active = $5,
             gps_device_session_id = CASE WHEN $5 THEN COALESCE($6, gps_device_session_id) ELSE NULL END
         WHERE id = $7 AND tenant_id = $8
         RETURNING *`,
        [
          body.lat,
          body.lng,
          body.speed_kmph ?? null,
          body.heading ?? null,
          body.active,
          body.device_session_id?.trim() || null,
          id,
          u.tenantId
        ]
      );
      const rt = rRes.rows[0];
      await client.query(
        `INSERT INTO bus_gps_pings (tenant_id, institution_id, route_id, lat, lng, speed_kmph, heading, accuracy_m, recorded_by, gps_device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          u.tenantId,
          rt.institution_id,
          rt.id,
          body.lat,
          body.lng,
          body.speed_kmph ?? null,
          body.heading ?? null,
          body.accuracy_m ?? null,
          u.id,
          body.gps_device_id?.trim() || rt.gps_device_id || null
        ]
      );
      return { code: 200 as const, route: rt };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: out.error, message: out.message });
    return reply.send(out.route);
  });

  // Dedicated Per-Bus Hardware / Tablet GPS Telemetry Endpoint (each bus hardware unit authenticates with its unique route gps_ingest_key)
  app.post('/api/v1/transport/device-ping', async (req, reply) => {
    const body = z
      .object({
        route_id: z.string().uuid(),
        ingest_key: z.string().trim().min(10).max(120).optional(),
        gps_device_id: z.string().trim().max(80).optional(),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        speed_kmph: z.number().min(0).max(200).optional().nullable(),
        heading: z.number().min(0).max(360).optional().nullable(),
        accuracy_m: z.number().min(0).max(5000).optional().nullable()
      })
      .parse(req.body ?? {});
    const key = String(req.headers['x-bus-device-key'] ?? body.ingest_key ?? '').trim();
    if (!key) {
      return reply.code(401).send({ error: 'DEVICE_KEY_REQUIRED', message: 'Provide x-bus-device-key header or ingest_key.' });
    }
    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const rRes = await client.query(`SELECT * FROM bus_routes WHERE id = $1 LIMIT 1`, [body.route_id]);
      if (!rRes.rowCount) return { code: 404 as const, message: 'Bus route not found.' };
      const rt = rRes.rows[0];
      if (!rt.gps_ingest_key || rt.gps_ingest_key !== key) {
        return { code: 401 as const, message: 'Invalid bus GPS device telemetry key.' };
      }
      if (rt.gps_device_id && body.gps_device_id && rt.gps_device_id.toUpperCase() !== body.gps_device_id.trim().toUpperCase()) {
        return {
          code: 403 as const,
          message: `Device ID mismatch: route ${rt.route_code} expects ${rt.gps_device_id}, got ${body.gps_device_id}.`
        };
      }
      const upd = await client.query(
        `UPDATE bus_routes
         SET last_lat = $1, last_lng = $2, last_speed_kmph = $3, last_heading = $4,
             gps_updated_at = now(), gps_sharing_active = TRUE
         WHERE id = $5 RETURNING *`,
        [body.lat, body.lng, body.speed_kmph ?? null, body.heading ?? null, rt.id]
      );
      await client.query(
        `INSERT INTO bus_gps_pings (tenant_id, institution_id, route_id, lat, lng, speed_kmph, heading, accuracy_m, gps_device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [rt.tenant_id, rt.institution_id, rt.id, body.lat, body.lng, body.speed_kmph ?? null, body.heading ?? null, body.accuracy_m ?? null, body.gps_device_id?.trim() || rt.gps_device_id || null]
      );
      return { code: 200 as const, route: upd.rows[0] };
    });
    if (out.code !== 200) return reply.code(out.code).send({ error: 'DEVICE_PING_ERROR', message: out.message });
    return reply.send({ ok: true, route_code: out.route.route_code, gps_updated_at: out.route.gps_updated_at });
  });

  app.post('/api/v1/transport/routes/:id/gps/stop', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['transport.operate', 'transport.manage', 'scanner.bus', 'settings.update', 'institutions.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const check = await verifyDriverCanOperateRoute(client, u, id);
      if (!check.ok) return check;
      const rRes = await client.query(
        `UPDATE bus_routes SET gps_sharing_active = FALSE, gps_device_session_id = NULL WHERE id = $1 AND tenant_id = $2 RETURNING *`,
        [id, u.tenantId]
      );
      if (!rRes.rowCount) return { ok: false as const, code: 404, error: 'NOT_FOUND', message: 'Bus route not found' };
      return { ok: true as const, route: rRes.rows[0] };
    });
    if (!out.ok) return reply.code(out.code).send({ error: out.error, message: out.message });
    return reply.send(out.route);
  });

  app.get('/api/v1/transport/routes/:id/gps/history', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT lat, lng, speed_kmph, heading, accuracy_m, recorded_at
         FROM bus_gps_pings
         WHERE tenant_id = $1 AND route_id = $2
         ORDER BY recorded_at DESC LIMIT 30`,
        [u.tenantId, id]
      );
      return { items: res.rows };
    });
  });

  // ===== 3. REPORTS, ANALYTICS, KSEAB/SATS PORTAL CONFIG & CSV EXPORTS =====
  app.get('/api/v1/institutions/:id/govt-portal', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['reports.read', 'exports.sats_kseab', 'settings.read'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const r = await client.query<{ govt_portal_config: Record<string, any> }>(
        'SELECT govt_portal_config FROM institutions WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [id, u.tenantId]
      );
      return r.rows[0]?.govt_portal_config ?? {};
    });
    return reply.send({ config: row });
  });

  app.put('/api/v1/institutions/:id/govt-portal', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        udise_code: z.string().trim().min(2, 'UDISE / School Code is required (*)').max(40),
        sats_institute_id: z.string().trim().min(2, 'SATS Institute ID is required (*)').max(60),
        kseab_center_code: z.string().trim().max(60).optional().default(''),
        academic_year: z.string().trim().min(4, 'Academic Year is required (*)').max(20).default('2026-27'),
        district_code: z.string().trim().max(40).optional().default(''),
        block_code: z.string().trim().max(40).optional().default(''),
        export_format: z.enum(['CSV', 'SATS_V1', 'KSEAB_V1']).default('SATS_V1'),
        portal_api_url: z.string().trim().max(240).optional().default('')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['govt_portal.manage', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin/Principal with portal setup permission can update KSEAB/SATS config.' });
    }
    const saved = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const r = await client.query(
        'UPDATE institutions SET govt_portal_config = $1::jsonb WHERE id = $2 AND tenant_id = $3 RETURNING govt_portal_config',
        [JSON.stringify(body), id, u.tenantId]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'GOVT_PORTAL_CONFIG_UPDATED',
        entityType: 'institutions',
        entityId: id,
        newValue: body,
        ipAddress: req.ip
      });
      return r.rows[0]?.govt_portal_config ?? body;
    });
    return reply.send({ ok: true, config: saved });
  });

  app.get('/api/v1/reports/summary', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        classSection: z.string().trim().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['reports.read', 'attendance.read'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing reports.read permission.' });
    }
    const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [dailyRes, classRes, allClassesRes, leaveRes, scanRes] = await Promise.all([
        client.query(
          `SELECT attendance_date::text AS date,
             count(*) FILTER (WHERE status IN ('PRESENT', 'EXITED'))::int AS present_count,
             count(*) FILTER (WHERE status = 'LATE')::int AS late_count,
             count(*) FILTER (WHERE status = 'ABSENT')::int AS absent_count
           FROM attendance_daily
           WHERE tenant_id = $1 AND institution_id = $2
             AND attendance_date BETWEEN $3::date AND $4::date
           GROUP BY attendance_date ORDER BY attendance_date DESC`,
          [u.tenantId, q.institutionId, q.from, q.to]
        ),
        client.query(
          `SELECT class_section,
             sum(present_count)::int AS present_total,
             sum(late_count)::int AS late_total,
             sum(absent_count)::int AS absent_total,
             sum(leave_count)::int AS leave_total,
             count(*)::int AS rolls_submitted
           FROM class_rolls
           WHERE tenant_id = $1 AND institution_id = $2
             AND roll_date BETWEEN $3::date AND $4::date
           GROUP BY class_section ORDER BY class_section`,
          [u.tenantId, q.institutionId, q.from, q.to]
        ),
        client.query<{ class_section: string }>(
          `SELECT DISTINCT class_section FROM (
             SELECT TRIM(COALESCE(class_name, '') || CASE WHEN COALESCE(section, '') <> '' THEN '-' || section ELSE '' END) AS class_section
             FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active AND COALESCE(class_name, '') <> ''
             UNION
             SELECT class_section FROM custom_classes WHERE tenant_id = $1 AND institution_id = $2
             UNION
             SELECT class_section FROM class_rolls WHERE tenant_id = $1 AND institution_id = $2
           ) t WHERE class_section <> '' ORDER BY class_section`,
          [u.tenantId, q.institutionId]
        ),
        client.query(
          `SELECT applicant_name, count(*)::int AS requests,
             count(*) FILTER (WHERE status = 'APPROVED')::int AS approved
           FROM staff_leave_requests
           WHERE tenant_id = $1 AND institution_id = $2
             AND start_date BETWEEN $3::date AND $4::date
           GROUP BY applicant_name ORDER BY approved DESC, requests DESC`,
          [u.tenantId, q.institutionId, q.from, q.to]
        ),
        client.query(
          `SELECT scan_mode, count(*)::int AS total_scans,
             count(*) FILTER (WHERE is_allowed)::int AS allowed_scans,
             count(*) FILTER (WHERE NOT is_allowed)::int AS blocked_scans
           FROM scan_events
           WHERE tenant_id = $1 AND institution_id = $2
             AND scan_date BETWEEN $3::date AND $4::date
           GROUP BY scan_mode ORDER BY scan_mode`,
          [u.tenantId, q.institutionId, q.from, q.to]
        )
      ]);
      // Merge ALL admin-added & roster classes so classes with 0 rolls still appear!
      const statsMap = new Map(classRes.rows.map((r) => [r.class_section, r]));
      const allClasses = allClassesRes.rows.map((r) => r.class_section);
      let mergedClasses = allClasses.map(
        (cls) =>
          statsMap.get(cls) ?? {
            class_section: cls,
            present_total: 0,
            late_total: 0,
            absent_total: 0,
            leave_total: 0,
            rolls_submitted: 0
          }
      );
      if (q.classSection && q.classSection !== 'ALL') {
        mergedClasses = mergedClasses.filter((c) => c.class_section === q.classSection);
      }
      return {
        range: { from: q.from, to: q.to },
        daily: dailyRes.rows,
        allClasses,
        byClass: mergedClasses,
        staffLeaves: leaveRes.rows,
        byScanMode: scanRes.rows
      };
    });
    return reply.send(data);
  });

  app.get('/api/v1/reports/export', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        type: z.enum(['attendance', 'sats_kseab', 'leaves', 'temp_ids']).default('attendance'),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        classSection: z.string().trim().optional()
      })
      .parse(req.query);
    const u = req.authUser!;
    const ok = q.type === 'sats_kseab' ? hasAnyPerm(u, ['exports.sats_kseab', 'reports.export']) : hasAnyPerm(u, ['reports.export']);
    if (!ok) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing export permission.' });
    }

    const csv = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (q.type === 'sats_kseab') {
        const gRes = await client.query<{ govt_portal_config: Record<string, any> }>(
          'SELECT govt_portal_config FROM institutions WHERE id = $1 AND tenant_id = $2 LIMIT 1',
          [q.institutionId, u.tenantId]
        );
        const gCfg = gRes.rows[0]?.govt_portal_config ?? {};
        const fmt: 'CSV' | 'SATS_V1' | 'KSEAB_V1' =
          gCfg.export_format === 'KSEAB_V1' || gCfg.export_format === 'CSV' ? gCfg.export_format : 'SATS_V1';
        const params: unknown[] = [u.tenantId, q.institutionId, q.from, q.to];
        let clsFilter = '';
        if (q.classSection && q.classSection !== 'ALL') {
          params.push(q.classSection);
          clsFilter = `AND TRIM(COALESCE(p.class_name, '') || CASE WHEN COALESCE(p.section, '') <> '' THEN '-' || p.section ELSE '' END) = $5`;
        }
        const res = await client.query(
          `SELECT p.unique_id, p.full_name, p.class_name, p.section, p.gender, p.date_of_birth,
             p.guardian_name, p.guardian_phone,
             count(ad.id) FILTER (WHERE ad.status IN ('PRESENT','LATE','EXITED'))::int AS days_present,
             count(ad.id) FILTER (WHERE ad.status = 'LATE')::int AS days_late
           FROM people p
           LEFT JOIN attendance_daily ad
             ON ad.person_id = p.id AND ad.tenant_id = p.tenant_id
            AND ad.attendance_date BETWEEN $3::date AND $4::date
           WHERE p.tenant_id = $1 AND p.institution_id = $2 AND p.person_type = 'STUDENT' AND p.is_active ${clsFilter}
           GROUP BY p.id ORDER BY p.class_name, p.section, p.full_name`,
          params
        );
        const metaRow = `# FORMAT=${fmt}, UDISE=${gCfg.udise_code || ''}, SATS_ID=${gCfg.sats_institute_id || ''}, KSEAB_CODE=${gCfg.kseab_center_code || ''}, ACADEMIC_YEAR=${gCfg.academic_year || '2026-27'}`;
        const header =
          fmt === 'KSEAB_V1'
            ? ['KSEAB_CENTER_CODE', 'UDISE_CODE', 'CANDIDATE_SRN', 'STUDENT_NAME', 'CLASS', 'DIVISION', 'GENDER', 'DOB', 'PARENT_NAME', 'PARENT_PHONE', 'ATTENDED_DAYS', 'LATE_DAYS']
            : fmt === 'SATS_V1'
              ? ['SATS_INSTITUTE_ID', 'UDISE_CODE', 'ACADEMIC_YEAR', 'SATS_STUDENT_ID', 'FULL_NAME', 'STANDARD', 'SECTION', 'GENDER', 'DOB', 'GUARDIAN_NAME', 'GUARDIAN_MOBILE', 'DAYS_PRESENT', 'DAYS_LATE']
              : ['SRN_ID', 'FULL_NAME', 'CLASS', 'SECTION', 'GENDER', 'DOB', 'GUARDIAN_NAME', 'GUARDIAN_PHONE', 'DAYS_PRESENT', 'DAYS_LATE'];
        const lines = res.rows.map((r) => {
          const dob = r.date_of_birth instanceof Date ? r.date_of_birth.toISOString().slice(0, 10) : (r.date_of_birth ? String(r.date_of_birth).slice(0, 10) : '');
          const base = [r.unique_id, r.full_name, r.class_name, r.section, r.gender, dob, r.guardian_name, r.guardian_phone, r.days_present, r.days_late];
          const cols =
            fmt === 'KSEAB_V1'
              ? [gCfg.kseab_center_code || '', gCfg.udise_code || '', ...base]
              : fmt === 'SATS_V1'
                ? [gCfg.sats_institute_id || '', gCfg.udise_code || '', gCfg.academic_year || '2026-27', ...base]
                : base;
          return cols.map(csvSafe).join(',');
        });
        reply.header('X-Export-Format', fmt);
        reply.header('Content-Disposition', `attachment; filename="${fmt.toLowerCase()}-${q.from}-to-${q.to}.csv"`);
        return [metaRow, header.join(','), ...lines].join('\n');
      }

      if (q.type === 'temp_ids') {
        const res = await client.query(
          `SELECT pool_code, action, student_srn, student_name, reason, gate_name, actor_name, notes, created_at
           FROM temp_id_audit_logs
           WHERE tenant_id = $1 AND institution_id = $2
             AND created_at::date BETWEEN $3::date AND $4::date
           ORDER BY created_at DESC`,
          [u.tenantId, q.institutionId, q.from, q.to]
        );
        const header = ['POOL_CODE', 'ACTION', 'STUDENT_SRN', 'STUDENT_NAME', 'REASON', 'GATE', 'ISSUED_BY', 'NOTES', 'TIMESTAMP'];
        const lines = res.rows.map((r) => [
          r.pool_code, r.action, r.student_srn ?? '', r.student_name ?? '',
          r.reason ?? '', r.gate_name ?? '', r.actor_name ?? '', r.notes ?? '',
          r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? '')
        ].map(csvSafe).join(','));
        return [header.join(','), ...lines].join('\n');
      }

      if (q.type === 'leaves') {
        const res = await client.query(
          `SELECT applicant_name, leave_type, start_date, end_date, status, substitute_name, reason
           FROM staff_leave_requests
           WHERE tenant_id = $1 AND institution_id = $2 AND start_date BETWEEN $3::date AND $4::date
           ORDER BY start_date DESC`,
          [u.tenantId, q.institutionId, q.from, q.to]
        );
        const header = ['STAFF_NAME', 'LEAVE_TYPE', 'START_DATE', 'END_DATE', 'STATUS', 'SUBSTITUTE', 'REASON'];
        const fmtD = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
        const lines = res.rows.map((r) => [
          r.applicant_name, r.leave_type, fmtD(r.start_date),
          fmtD(r.end_date), r.status, r.substitute_name ?? '', r.reason
        ].map(csvSafe).join(','));
        return [header.join(','), ...lines].join('\n');
      }

      const params: unknown[] = [u.tenantId, q.institutionId, q.from, q.to];
      let clsFilter = '';
      if (q.classSection && q.classSection !== 'ALL') {
        params.push(q.classSection);
        clsFilter = `AND TRIM(COALESCE(p.class_name, '') || CASE WHEN COALESCE(p.section, '') <> '' THEN '-' || p.section ELSE '' END) = $5`;
      }
      const res = await client.query(
        `SELECT ad.attendance_date, p.unique_id, p.full_name, p.class_name, p.section,
           ad.status, ad.first_entry_at, ad.last_exit_at, ad.entry_count, ad.exit_count
         FROM attendance_daily ad
         JOIN people p ON p.id = ad.person_id
         WHERE ad.tenant_id = $1 AND ad.institution_id = $2
           AND ad.attendance_date BETWEEN $3::date AND $4::date ${clsFilter}
         ORDER BY ad.attendance_date DESC, p.full_name ASC`,
        params
      );
      const header = ['DATE', 'UNIQUE_ID', 'FULL_NAME', 'CLASS', 'SECTION', 'STATUS', 'FIRST_ENTRY', 'LAST_EXIT', 'ENTRIES', 'EXITS'];
      const fmtD = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
      const lines = res.rows.map((r) => [
        fmtD(r.attendance_date), r.unique_id, r.full_name, r.class_name ?? '',
        r.section ?? '', r.status, r.first_entry_at ?? '', r.last_exit_at ?? '', r.entry_count, r.exit_count
      ].map(csvSafe).join(','));
      return [header.join(','), ...lines].join('\n');
    });

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${q.type}-${q.from}-to-${q.to}.csv"`);
    return reply.send(csv);
  });

  // Per-Student Chronological Timeline Logs (scans, roll calls, edits, status/deactivations, gate passes, temp IDs)
  app.get('/api/v1/reports/student-logs', { preHandler: [authenticate] }, async (req, reply) => {
    const q = z
      .object({
        institutionId: z.string().uuid(),
        studentId: z.string().uuid(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        format: z.enum(['json', 'csv']).optional().default('json')
      })
      .parse(req.query);
    const u = req.authUser!;
    const fromDate = q.from ?? (() => { const d = new Date(); d.setDate(d.getDate() - 30); return d.toISOString().slice(0, 10); })();
    const toDate = q.to ?? new Date().toISOString().slice(0, 10);

    const isParentOnly =
      !u.isSuperAdmin &&
      !u.isTenantAdmin &&
      !u.isUnitAdmin &&
      u.roleCodes.length > 0 &&
      u.roleCodes.every((rc) => /PARENT|STUDENT/i.test(String(rc)));
    if (isParentOnly && u.linkedPersonId !== q.studentId) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Parents can only view logs for their linked child.' });
    }
    if (!isParentOnly && !hasAnyPerm(u, ['reports.read', 'attendance.read', 'admissions.read'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to view student logs.' });
    }

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query(
        `SELECT id, unique_id, roll_no, full_name, class_name, section, person_type, is_active, deactivation_reason, deactivated_at
         FROM people WHERE id = $1 AND tenant_id = $2 AND institution_id = $3 LIMIT 1`,
        [q.studentId, u.tenantId, q.institutionId]
      );
      if (!pRes.rowCount) return null;
      const student = pRes.rows[0];

      const [scansRes, rollsRes, passesRes, auditsRes, tempRes] = await Promise.all([
        client.query(
          `SELECT id, scan_mode, is_allowed, outcome, reason_message, gate_name, scanned_by_name, device_scanned_at AS ts
           FROM scan_events
           WHERE tenant_id = $1 AND institution_id = $2 AND person_id = $3
             AND scan_date BETWEEN $4::date AND $5::date
           ORDER BY device_scanned_at DESC LIMIT 200`,
          [u.tenantId, q.institutionId, q.studentId, fromDate, toDate]
        ),
        client.query(
          `SELECT rce.id, rce.status, rce.remark, cr.roll_date, cr.period_label, cr.class_section, cr.teacher_name, rce.updated_at AS ts
           FROM class_roll_entries rce
           JOIN class_rolls cr ON cr.id = rce.roll_id AND cr.tenant_id = rce.tenant_id
           WHERE rce.tenant_id = $1 AND cr.institution_id = $2 AND rce.person_id = $3
             AND cr.roll_date BETWEEN $4::date AND $5::date
           ORDER BY cr.roll_date DESC, rce.updated_at DESC LIMIT 200`,
          [u.tenantId, q.institutionId, q.studentId, fromDate, toDate]
        ),
        client.query(
          `SELECT id, pass_type, reason, status, requested_by_name, final_approved_by_name, checked_out_at, created_at AS ts
           FROM gate_pass_requests
           WHERE tenant_id = $1 AND institution_id = $2 AND person_id = $3
             AND created_at::date BETWEEN $4::date AND $5::date
           ORDER BY created_at DESC LIMIT 100`,
          [u.tenantId, q.institutionId, q.studentId, fromDate, toDate]
        ),
        client.query(
          `SELECT id, action, actor_label, new_value, old_value, ip_address, device_summary, created_at AS ts
           FROM audit_logs
           WHERE tenant_id = $1 AND entity_id = $2
             AND created_at::date BETWEEN $3::date AND $4::date
           ORDER BY created_at DESC LIMIT 100`,
          [u.tenantId, q.studentId, fromDate, toDate]
        ),
        client.query(
          `SELECT id, pool_code, action, reason, gate_name, actor_name, notes, created_at AS ts
           FROM temp_id_audit_logs
           WHERE tenant_id = $1 AND institution_id = $2 AND upper(COALESCE(student_srn, '')) = upper($3)
             AND created_at::date BETWEEN $4::date AND $5::date
           ORDER BY created_at DESC LIMIT 100`,
          [u.tenantId, q.institutionId, student.unique_id, fromDate, toDate]
        )
      ]);

      const timeline = [
        ...scansRes.rows.map((r) => ({
          id: `scan-${r.id}`,
          category: 'SCAN',
          title: `${String(r.scan_mode ?? '').replace(/_/g, ' ')} — ${r.is_allowed ? 'Allowed' : 'Blocked'}`,
          detail: [r.reason_message, r.gate_name ? `Gate: ${r.gate_name}` : ''].filter(Boolean).join(' · ') || r.outcome || 'QR Scan',
          actor: r.scanned_by_name || r.gate_name || 'Scanner',
          status: r.is_allowed ? 'OK' : 'WARN',
          timestamp: r.ts
        })),
        ...rollsRes.rows.map((r) => ({
          id: `roll-${r.id}`,
          category: 'ROLL_CALL',
          title: `Class Roll (${r.class_section} · ${r.period_label}): ${r.status}`,
          detail: r.remark || `Roll Date: ${r.roll_date instanceof Date ? r.roll_date.toISOString().slice(0, 10) : String(r.roll_date).slice(0, 10)}`,
          actor: r.teacher_name || 'Teacher / Substitute',
          status: r.status === 'ABSENT' ? 'WARN' : 'OK',
          timestamp: r.ts
        })),
        ...passesRes.rows.map((r) => ({
          id: `pass-${r.id}`,
          category: 'GATE_PASS',
          title: `Gate Pass (${r.pass_type}) — ${r.status}`,
          detail: r.reason || 'Gate pass event',
          actor: r.final_approved_by_name || r.requested_by_name || 'Staff',
          status: r.status === 'REJECTED' ? 'WARN' : 'INFO',
          timestamp: r.checked_out_at || r.ts
        })),
        ...tempRes.rows.map((r) => ({
          id: `tmp-${r.id}`,
          category: 'TEMP_ID',
          title: `Temp ID ${r.pool_code} — ${r.action}`,
          detail: [r.reason ? `Reason: ${r.reason}` : '', r.notes, r.gate_name ? `Gate: ${r.gate_name}` : ''].filter(Boolean).join(' · ') || 'Temp card event',
          actor: r.actor_name || 'Guard',
          status: r.action === 'DUPLICATE_BLOCKED' ? 'WARN' : 'INFO',
          timestamp: r.ts
        })),
        ...auditsRes.rows.map((r) => {
          const nv = r.new_value && typeof r.new_value === 'object' ? r.new_value : {};
          const reasonTxt = nv.reason || nv.deactivation_reason || nv.notes || '';
          return {
            id: `audit-${r.id}`,
            category: 'PROFILE_AUDIT',
            title: String(r.action || 'UPDATED').replace(/_/g, ' '),
            detail: reasonTxt ? `Reason: ${reasonTxt}` : (r.device_summary || 'Profile/Status change recorded'),
            actor: r.actor_label || 'Admin',
            status: String(r.action || '').includes('DEACTIVATED') ? 'WARN' : 'INFO',
            timestamp: r.ts
          };
        })
      ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      return { student, from: fromDate, to: toDate, items: timeline };
    });

    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Student not found in this unit.' });

    if (q.format === 'csv') {
      const header = ['TIMESTAMP', 'STUDENT_SRN', 'STUDENT_NAME', 'CATEGORY', 'EVENT', 'DETAIL', 'ACTOR', 'STATUS'];
      const lines = out.items.map((it) =>
        [
          it.timestamp instanceof Date ? it.timestamp.toISOString() : String(it.timestamp ?? ''),
          out.student.unique_id,
          out.student.full_name,
          it.category,
          it.title,
          it.detail,
          it.actor,
          it.status
        ]
          .map(csvSafe)
          .join(',')
      );
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="student-logs-${out.student.unique_id}-${out.from}-to-${out.to}.csv"`);
      return reply.send([header.join(','), ...lines].join('\n'));
    }

    return reply.send(out);
  });

  // ===== 4. PARENT / STUDENT SCOPED PORTAL =====
  app.get('/api/v1/portal/me', { preHandler: [authenticate] }, async (req, reply) => {
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Tenant workspace required' });

    const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      if (!u.linkedPersonId) {
        return { linked: false, person: null, attendance: [], passes: [], wallet: null, walletTxns: [], busLogs: [], notices: [] };
      }
      const pRes = await client.query(
        `SELECT id, institution_id, unique_id, full_name, person_type, class_name, section, blood_group, guardian_name, guardian_phone, bus_route_id
         FROM people WHERE id = $1 AND tenant_id = $2`,
        [u.linkedPersonId, u.tenantId]
      );
      const person = pRes.rows[0] ?? null;
      if (!person) {
        return { linked: false, person: null, attendance: [], passes: [], wallet: null, walletTxns: [], busLogs: [], busRoutes: [], notices: [] };
      }

      const [attRes, passRes, walletRes, txnRes, busRes, routesRes, noticeRes] = await Promise.all([
        client.query(
          `SELECT attendance_date::text AS date, status, first_entry_at, last_exit_at, entry_count, exit_count
           FROM attendance_daily WHERE tenant_id = $1 AND person_id = $2 ORDER BY attendance_date DESC LIMIT 30`,
          [u.tenantId, person.id]
        ),
        client.query(
          `SELECT id, pass_type, other_reason, reason, requested_exit_at, status, decision_note, created_at
           FROM gate_pass_requests WHERE tenant_id = $1 AND person_id = $2 ORDER BY created_at DESC LIMIT 20`,
          [u.tenantId, person.id]
        ),
        client.query(
          `SELECT id, balance_paise, daily_limit_paise, is_active, (pin_hash IS NOT NULL) AS has_pin,
                  COALESCE(pin_reset_required, FALSE) AS pin_reset_required,
                  pin_reset_completed_at, pin_reset_completed_via,
                  COALESCE(is_locked, FALSE) AS is_locked,
                  COALESCE(failed_pin_attempts, 0)::int AS failed_pin_attempts,
                  COALESCE(status, 'active') AS status
           FROM wallets WHERE tenant_id = $1 AND person_id = $2`,
          [u.tenantId, person.id]
        ),
        client.query(
          `SELECT txn_type, amount_paise, balance_after_paise, meal_slot, shop_label, COALESCE(status, 'SUCCESS') AS status, txn_date::text AS txn_date, reference_note, created_at
           FROM wallet_transactions WHERE tenant_id = $1 AND person_id = $2 ORDER BY created_at DESC LIMIT 30`,
          [u.tenantId, person.id]
        ),
        client.query(
          `SELECT b.log_date::text AS log_date, b.direction, b.stop_name, b.boarded_at, r.id AS route_id, r.route_code, r.route_name, r.status AS route_status, r.delay_minutes, r.last_lat, r.last_lng, r.last_speed_kmph, r.gps_updated_at, r.gps_sharing_active
           FROM bus_boarding_logs b JOIN bus_routes r ON r.id = b.route_id
           WHERE b.tenant_id = $1 AND b.person_id = $2 ORDER BY b.boarded_at DESC LIMIT 20`,
          [u.tenantId, person.id]
        ),
        // Strictly scope Parents to ONLY their child's assigned route (or boarded route)
        client.query(
          `SELECT id, route_code, route_name, vehicle_number, driver_name, driver_phone, status, delay_minutes, delay_note, last_lat, last_lng, last_speed_kmph, gps_updated_at, gps_sharing_active
           FROM bus_routes
           WHERE tenant_id = $1 AND institution_id = $2 AND status <> 'INACTIVE'
             AND (
               id = $3
               OR id IN (SELECT route_id FROM bus_boarding_logs WHERE tenant_id = $1 AND person_id = $4)
             )
           ORDER BY route_code ASC`,
          [u.tenantId, person.institution_id, person.bus_route_id ?? null, person.id]
        ),
        client.query(
          `SELECT id, title, body, audience, priority, created_by_name, created_at
           FROM campus_notices
           WHERE tenant_id = $1 AND institution_id = $2
             AND (recipient_user_id IS NULL AND audience IN ('ALL', 'PARENTS', 'STUDENTS') OR recipient_user_id = $3)
           ORDER BY created_at DESC LIMIT 20`,
          [u.tenantId, person.institution_id, u.id]
        )
      ]);

      return {
        linked: true,
        person,
        attendance: attRes.rows,
        passes: passRes.rows,
        wallet: walletRes.rows[0] ?? null,
        walletTxns: txnRes.rows,
        busLogs: busRes.rows,
        busRoutes: routesRes.rows,
        notices: noticeRes.rows
      };
    });

    return reply.send(data);
  });
}
