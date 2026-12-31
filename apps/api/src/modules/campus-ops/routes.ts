import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withDbContext } from '../../db/pool.js';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { authenticate } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { hashSecret, verifySecret } from '../../utils/crypto.js';

function hasAnyPerm(
  user: { isSuperAdmin: boolean; isTenantAdmin: boolean; permissions: Set<string> },
  perms: string[]
): boolean {
  if (user.isSuperAdmin || user.isTenantAdmin || user.permissions.has('*')) return true;
  return perms.some((p) => user.permissions.has(p));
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
           p.id AS person_id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section,
           w.id AS wallet_id,
           COALESCE(w.balance_paise, 0)::bigint AS balance_paise,
           COALESCE(w.daily_limit_paise, 50000)::bigint AS daily_limit_paise,
           COALESCE(w.low_balance_alert_paise, 5000)::bigint AS low_balance_alert_paise,
           (w.pin_hash IS NOT NULL) AS has_pin,
           COALESCE(w.pin_reset_required, FALSE) AS pin_reset_required,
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
        `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section
         FROM people p
         WHERE p.tenant_id = $1 AND p.institution_id = $2 AND p.is_active
           AND lower(p.unique_id) = lower($3) LIMIT 1`,
        [u.tenantId, body.institution_id, raw]
      );
      // 2. Match via signed ID card QR hash / jti / serial
      if (!pRes.rowCount) {
        const { sha256Hex } = await import('../../utils/crypto.js');
        const cRes = await client.query(
          `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section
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
              `SELECT p.id, p.unique_id, p.full_name, p.person_type, p.class_name, p.section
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
                COALESCE(pin_reset_required, FALSE) AS pin_reset_required
         FROM wallets WHERE tenant_id = $1 AND person_id = $2 LIMIT 1`,
        [u.tenantId, p.id]
      );
      const w = wRes.rows[0] ?? { balance_paise: 0, daily_limit_paise: 50000, has_pin: false, pin_reset_required: false };
      return { person_id: p.id, ...p, ...w };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No active student/staff found for this QR code or SRN.' });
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
        override_daily_limit: z.boolean().optional(),
        override_reason: z.string().trim().max(200).optional()
      })
      .parse(req.body);

    const u = req.authUser!;
    // Admin oversight rule: Tenant Admins oversee disputes & resets, CANNOT perform charges/top-ups/self-transfers
    if (u.isTenantAdmin) {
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
      if (isDebit && (w.status === 'frozen' || w.is_active === false)) {
        return {
          code: 403 as const,
          error: 'WALLET_FROZEN',
          message: 'Wallet is frozen. Debits are blocked until reactivated.'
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
          await logFailedTxn(body.pin ? 'Incorrect secret PIN' : 'Missing secret PIN');
          return {
            code: 403 as const,
            error: 'INVALID_PIN',
            message: body.pin ? 'Incorrect m-Wallet PIN.' : 'Student must enter their secret PIN to authorize payment.'
          };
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
    if (!hasAnyPerm(u, ['users.manage', 'attendance.unlock'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can update wallet PIN or daily limit.' });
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
  app.post('/api/v1/wallets/:personId/force-pin-reset', { preHandler: [authenticate] }, async (req, reply) => {
    const { personId } = req.params as { personId: string };
    const { institution_id } = z.object({ institution_id: z.string().uuid() }).parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['users.manage', 'attendance.unlock', 'passes.approve_final'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin or Principal can flag a PIN reset.' });
    }
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, pin_reset_required)
         VALUES ($1,$2,$3,TRUE)
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET pin_reset_required = TRUE, updated_at = now()`,
        [u.tenantId, institution_id, personId]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_FORCE_PIN_RESET_REQUIRED',
        entityType: 'wallets',
        entityId: personId,
        newValue: { pin_reset_required: true },
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true, message: 'PIN reset flag set. Linked Parent/Student will be prompted to set a new PIN.' });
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
    if (!hasAnyPerm(u, ['scanner.mess', 'users.manage', 'settings.update'])) {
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

  // ===== PARENT / STUDENT PRIVATE WALLET PIN SET / RESET =====
  app.post('/api/v1/portal/wallet/pin', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found for this account.' });
    }
    const pinHash = await hashSecret(body.pin);
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ institution_id: string }>(
        'SELECT institution_id FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [u.linkedPersonId, u.tenantId]
      );
      if (!pRes.rowCount) return;
      const roleTag = (u.roleCodes ?? []).includes('STUDENT') ? 'STUDENT' : 'PARENT';
      await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id, pin_hash, pin_set_by_role, pin_reset_required, pin_updated_at)
         VALUES ($1,$2,$3,$4,$5,FALSE,now())
         ON CONFLICT (tenant_id, person_id)
         DO UPDATE SET
           pin_hash = EXCLUDED.pin_hash,
           pin_set_by_role = EXCLUDED.pin_set_by_role,
           pin_reset_required = FALSE,
           pin_updated_at = now(),
           updated_at = now()`,
        [u.tenantId, pRes.rows[0].institution_id, u.linkedPersonId, pinHash, roleTag]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: pRes.rows[0].institution_id,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_PIN_UPDATED_BY_OWNER',
        entityType: 'wallets',
        entityId: u.linkedPersonId,
        newValue: { pin_updated: true, role: roleTag }, // NEVER log PIN or hash!
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true, message: 'Student m-Wallet PIN updated securely. Staff cannot view your PIN.' });
  });

  // Parent adds money directly to their own linked child's m-Wallet
  app.post('/api/v1/portal/wallet/topup', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        amount_inr: z.number().positive().max(25000),
        reference_note: z.string().trim().max(120).optional()
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!u.linkedPersonId) {
      return reply.code(400).send({ error: 'NOT_LINKED', message: 'No linked student profile found for this account.' });
    }
    const amountPaise = Math.round(body.amount_inr * 100);
    const today = new Date().toISOString().slice(0, 10);
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ institution_id: string; full_name: string }>(
        'SELECT institution_id, full_name FROM people WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [u.linkedPersonId, u.tenantId]
      );
      if (!pRes.rowCount) return null;
      const instId = pRes.rows[0].institution_id;
      const wRes = await client.query(
        `INSERT INTO wallets (tenant_id, institution_id, person_id)
         VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id, person_id) DO UPDATE SET updated_at = now()
         RETURNING *`,
        [u.tenantId, instId, u.linkedPersonId]
      );
      const w = wRes.rows[0];
      const nextBal = Number(w.balance_paise) + amountPaise;
      await client.query('UPDATE wallets SET balance_paise = $1, updated_at = now() WHERE id = $2', [nextBal, w.id]);
      const tRes = await client.query(
        `INSERT INTO wallet_transactions (
           tenant_id, institution_id, wallet_id, person_id, txn_type,
           amount_paise, balance_after_paise, shop_label, status, txn_date, reference_note, created_by, created_by_name
         ) VALUES ($1,$2,$3,$4,'TOP_UP',$5,$6,'Parent Top-Up','SUCCESS',$7::date,$8,$9,$10)
         RETURNING id, txn_type, amount_paise, balance_after_paise, status, txn_date::text AS txn_date, created_at`,
        [
          u.tenantId,
          instId,
          w.id,
          u.linkedPersonId,
          amountPaise,
          nextBal,
          today,
          body.reference_note || 'Added by Parent',
          u.id,
          u.name
        ]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        institutionId: instId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'WALLET_PARENT_TOP_UP',
        entityType: 'wallet_transactions',
        entityId: tRes.rows[0].id,
        newValue: { amount_inr: body.amount_inr, balance_after_inr: nextBal / 100 },
        ipAddress: req.ip
      });
      return { balance_paise: nextBal, txn: tRes.rows[0] };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Linked student not found.' });
    return reply.code(201).send(out);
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
  app.get('/api/v1/transport/routes', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT r.*,
           (SELECT count(*)::int FROM bus_boarding_logs b WHERE b.route_id = r.id AND b.log_date = CURRENT_DATE) AS boardings_today
         FROM bus_routes r
         WHERE r.tenant_id = $1 AND r.institution_id = $2
         ORDER BY r.route_code ASC`,
        [u.tenantId, institutionId]
      );
      return { items: res.rows };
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
        stops: z.array(z.string().trim().min(1)).default([]),
        departure_time: z.string().max(10).default('07:30'),
        arrival_time: z.string().max(10).default('08:20')
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update', 'institutions.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing transport management permission.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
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
      const res = await client.query(
        `INSERT INTO bus_routes (tenant_id, institution_id, route_code, route_name, vehicle_number, driver_name, driver_phone, stops, departure_time, arrival_time)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING *`,
        [
          u.tenantId,
          body.institution_id,
          body.route_code.toUpperCase(),
          body.route_name,
          body.vehicle_number,
          body.driver_name,
          body.driver_phone,
          JSON.stringify(body.stops),
          body.departure_time,
          body.arrival_time
        ]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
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
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update', 'notices.send'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing transport permission.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const upd = await client.query(
        `UPDATE bus_routes SET status=$1, delay_minutes=$2, delay_note=$3 WHERE id=$4 AND tenant_id=$5 RETURNING *`,
        [body.status, body.delay_minutes, body.delay_note ?? null, id, u.tenantId]
      );
      if (!upd.rowCount) return null;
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
      return rt;
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Bus route not found' });
    return reply.send(row);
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
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing bus boarding permission.' });
    }
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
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
      return res.rows[0];
    });
    return reply.code(201).send(row);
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
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing bus scanner permission.' });
    }
    const raw = body.qr_text.trim();
    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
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
      return { boarding: bRes.rows[0], person: p, route_code: rCode };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No active student found for this QR code or SRN.' });
    return reply.code(201).send(out);
  });

  // ===== 2b. LIVE BUS GPS TRACKING =====
  app.post('/api/v1/transport/routes/:id/gps', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        speed_kmph: z.number().min(0).max(200).optional().nullable(),
        heading: z.number().min(0).max(360).optional().nullable(),
        accuracy_m: z.number().min(0).max(5000).optional().nullable(),
        active: z.boolean().default(true)
      })
      .parse(req.body);
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update', 'institutions.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to publish bus GPS location.' });
    }
    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rRes = await client.query(
        `UPDATE bus_routes
         SET last_lat = $1, last_lng = $2, last_speed_kmph = $3, last_heading = $4,
             gps_updated_at = now(), gps_sharing_active = $5
         WHERE id = $6 AND tenant_id = $7
         RETURNING *`,
        [body.lat, body.lng, body.speed_kmph ?? null, body.heading ?? null, body.active, id, u.tenantId]
      );
      if (!rRes.rowCount) return null;
      const rt = rRes.rows[0];
      await client.query(
        `INSERT INTO bus_gps_pings (tenant_id, institution_id, route_id, lat, lng, speed_kmph, heading, accuracy_m, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [u.tenantId, rt.institution_id, rt.id, body.lat, body.lng, body.speed_kmph ?? null, body.heading ?? null, body.accuracy_m ?? null, u.id]
      );
      return rt;
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Bus route not found' });
    return reply.send(updated);
  });

  app.post('/api/v1/transport/routes/:id/gps/stop', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!hasAnyPerm(u, ['scanner.bus', 'settings.update', 'institutions.update'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission.' });
    }
    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rRes = await client.query(
        `UPDATE bus_routes SET gps_sharing_active = FALSE WHERE id = $1 AND tenant_id = $2 RETURNING *`,
        [id, u.tenantId]
      );
      return rRes.rows[0] ?? null;
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Bus route not found' });
    return reply.send(updated);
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
    if (!hasAnyPerm(u, ['settings.update', 'exports.sats_kseab', 'reports.export'])) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin/Principal can update KSEAB/SATS setup.' });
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
        type: z.enum(['attendance', 'sats_kseab', 'leaves']).default('attendance'),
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
          `SELECT id, balance_paise, daily_limit_paise, is_active, (pin_hash IS NOT NULL) AS has_pin, COALESCE(pin_reset_required, FALSE) AS pin_reset_required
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
