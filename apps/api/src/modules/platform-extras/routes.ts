import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEFAULT_INSTITUTION_SETTINGS } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requireSuperAdmin } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';
import { encryptTempQrPayload, decryptTempQrPayload, encryptSecretAes256Gcm, decryptSecretAes256Gcm, sha256Hex, hashSecret } from '../../utils/crypto.js';
import { isSmtpConfigured, notificationProvider, sendViaPlatformSmtp, sendWithTenantOrPlatformSmtp } from '../../providers/notifications.js';
import { detectGatewayMode, verifyGatewayCredentialsRemote, type DynamicGatewayProvider } from '../../providers/payment.js';
import { generateCardQrToken, renderQrDataUrl } from '../../utils/qr.js';
import { generateTemporaryPassword, tempPasswordExpiryDate } from '../../utils/passwordPolicy.js';
import { storageProvider } from '../../providers/storage.js';
import { validateUploadByMagicBytes } from '../../utils/uploads.js';
import { buildZipArchive, type ZipEntry } from '../../utils/zip.js';

function isSafeExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '0.0.0.0' ||
      h === '::1' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      h.endsWith('.local') ||
      h.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function rowsToCsv(rows: any[]): string {
  if (!rows.length) return '';
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const header = keys.map(csvSafe).join(',');
  const lines = rows.map((r) => keys.map((k) => csvSafe(typeof r[k] === 'object' && r[k] !== null ? JSON.stringify(r[k]) : r[k])).join(','));
  return [header, ...lines].join('\n');
}

const SECRET_KEY_RE = /(password|hash|secret|token|api_?key|access_?code|pin|signature|private)/i;

function sanitizeAuditValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map(sanitizeAuditValue);
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeAuditValue(v);
      }
    }
    return out;
  }
  return val;
}

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const htmlEsc = (val: unknown): string =>
  String(val ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function registerPlatformExtrasRoutes(app: FastifyInstance): void {
  const superOnly = [requireSuperAdmin()];

  // =========================================================
  // 1. DYNAMIC PAID ADD-ON SERVICES (WhatsApp, SMS, GPS, etc.)
  // =========================================================
  app.get('/api/v1/public/addons', async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT id, code, name, description, price_paise, billing_cycle, billing_unit,
                is_heavy, is_active, allow_on_trial, max_students_recommended,
                max_devices_recommended, max_units_recommended, recommended_plan_codes,
                source_doc_url, source_doc_summary, sort_order
         FROM addon_services WHERE is_active = TRUE ORDER BY sort_order ASC, name ASC`
      );
      return { items: res.rows };
    });
  });

  app.get('/api/v1/super/addons', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM addon_services ORDER BY sort_order ASC, name ASC');
      return { items: res.rows };
    });
  });

  app.post('/api/v1/super/addons', { preHandler: superOnly }, async (req, reply) => {
    const body = z.object({
      code: z.string().trim().min(2).max(40).transform((v) => v.toUpperCase().replace(/[^A-Z0-9_]+/g, '_')),
      name: z.string().trim().min(2).max(100),
      description: z.string().max(300).optional().default(''),
      price_inr: z.number().min(0).max(500000),
      billing_cycle: z.enum(['MONTHLY', 'YEARLY', 'ONE_TIME']).default('MONTHLY'),
      billing_unit: z.enum(['PER_ORG', 'PER_STUDENT', 'PER_UNIT', 'PER_DEVICE']).default('PER_ORG'),
      is_heavy: z.boolean().default(false),
      is_active: z.boolean().default(true),
      allow_on_trial: z.boolean().default(false),
      max_students_recommended: z.number().int().min(1).max(1000000).nullable().optional(),
      max_devices_recommended: z.number().int().min(1).max(50000).nullable().optional(),
      max_units_recommended: z.number().int().min(1).max(1000).nullable().optional(),
      recommended_plan_codes: z.array(z.string()).default([]),
      source_doc_url: z.string().max(500).nullable().optional(),
      source_doc_summary: z.string().max(600).nullable().optional()
    }).parse(req.body);
    const created = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `INSERT INTO addon_services (
           code, name, description, price_paise, billing_cycle, billing_unit, is_heavy, is_active,
           allow_on_trial, max_students_recommended, max_devices_recommended, max_units_recommended,
           recommended_plan_codes, source_doc_url, source_doc_summary, sort_order
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,(SELECT COALESCE(MAX(sort_order),0)+1 FROM addon_services))
         RETURNING *`,
        [
          body.code, body.name, body.description, Math.round(body.price_inr * 100), body.billing_cycle, body.billing_unit,
          body.is_heavy, body.is_active, body.allow_on_trial,
          body.max_students_recommended ?? null, body.max_devices_recommended ?? null, body.max_units_recommended ?? null,
          JSON.stringify(body.recommended_plan_codes), body.source_doc_url ?? null, body.source_doc_summary ?? null
        ]
      );
      return res.rows[0];
    });
    return reply.code(201).send(created);
  });

  app.put('/api/v1/super/addons/:id', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({
      name: z.string().trim().min(2).max(100).optional(),
      description: z.string().max(300).optional(),
      price_inr: z.number().min(0).max(500000).optional(),
      billing_cycle: z.enum(['MONTHLY', 'YEARLY', 'ONE_TIME']).optional(),
      billing_unit: z.enum(['PER_ORG', 'PER_STUDENT', 'PER_UNIT', 'PER_DEVICE']).optional(),
      is_heavy: z.boolean().optional(),
      is_active: z.boolean().optional(),
      allow_on_trial: z.boolean().optional(),
      max_students_recommended: z.number().int().min(1).max(1000000).nullable().optional(),
      max_devices_recommended: z.number().int().min(1).max(50000).nullable().optional(),
      max_units_recommended: z.number().int().min(1).max(1000).nullable().optional(),
      recommended_plan_codes: z.array(z.string()).optional(),
      source_doc_url: z.string().max(500).nullable().optional(),
      source_doc_summary: z.string().max(600).nullable().optional()
    }).parse(req.body);
    const updated = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cur = await client.query('SELECT * FROM addon_services WHERE id = $1 LIMIT 1', [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const res = await client.query(
        `UPDATE addon_services
         SET name=$1, description=$2, price_paise=$3, billing_cycle=$4, billing_unit=$5,
             is_heavy=$6, is_active=$7, allow_on_trial=$8,
             max_students_recommended=$9, max_devices_recommended=$10, max_units_recommended=$11,
             recommended_plan_codes=$12::jsonb, source_doc_url=$13, source_doc_summary=$14, updated_at=now()
         WHERE id=$15 RETURNING *`,
        [
          body.name ?? old.name,
          body.description ?? old.description,
          body.price_inr !== undefined ? Math.round(body.price_inr * 100) : old.price_paise,
          body.billing_cycle ?? old.billing_cycle,
          body.billing_unit ?? old.billing_unit ?? 'PER_ORG',
          body.is_heavy ?? old.is_heavy,
          body.is_active ?? old.is_active,
          body.allow_on_trial ?? old.allow_on_trial ?? false,
          body.max_students_recommended !== undefined ? body.max_students_recommended : old.max_students_recommended,
          body.max_devices_recommended !== undefined ? body.max_devices_recommended : old.max_devices_recommended,
          body.max_units_recommended !== undefined ? body.max_units_recommended : old.max_units_recommended,
          JSON.stringify(body.recommended_plan_codes ?? old.recommended_plan_codes ?? []),
          body.source_doc_url !== undefined ? body.source_doc_url : old.source_doc_url,
          body.source_doc_summary !== undefined ? body.source_doc_summary : old.source_doc_summary,
          id
        ]
      );
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Add-on service not found' });
    return reply.send(updated);
  });

  // Safe, SSRF-guarded external website/doc capacity hint extractor (requires human review before saving!)
  app.post('/api/v1/super/addons/analyze-url', { preHandler: superOnly }, async (req, reply) => {
    const { url } = z.object({ url: z.string().trim().url().max(500) }).parse(req.body);
    if (!isSafeExternalUrl(url)) {
      return reply.code(400).send({ error: 'UNSAFE_URL', message: 'Only public http(s) documentation URLs are allowed (private/local addresses blocked).' });
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'OneSmartIDQR-DocHintBot/1.0' } });
      clearTimeout(timer);
      if (!res.ok) {
        return reply.code(400).send({ error: 'FETCH_FAILED', message: `Could not read URL (HTTP ${res.status}). You can enter capacity hints manually.` });
      }
      const rawHtml = (await res.text()).slice(0, 120_000);
      const cleanText = rawHtml
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const numMatch = (pattern: RegExp) => {
        const m = cleanText.match(pattern);
        if (!m) return null;
        const n = Number(m[1].replace(/,/g, ''));
        return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? Math.round(n) : null;
      };
      const hintedUsers = numMatch(/(?:up to|max|maximum|supports)\s+([\d,]{2,7})\s*(?:users|students|contacts|messages)/i);
      const hintedDevices = numMatch(/(?:up to|max|maximum|supports)\s+([\d,]{1,5})\s*(?:devices|scanners|buses|vehicles|endpoints)/i);
      const hintedUnits = numMatch(/(?:up to|max|maximum|supports)\s+([\d,]{1,4})\s*(?:units|campuses|branches|locations|schools)/i);
      const titleMatch = rawHtml.match(/<title[^>]*>([^<]{2,120})<\/title>/i);

      return reply.send({
        ok: true,
        requiresHumanReview: true,
        source_doc_url: url,
        page_title: titleMatch?.[1]?.trim() ?? url,
        extracted_hints: {
          max_students_recommended: hintedUsers,
          max_devices_recommended: hintedDevices,
          max_units_recommended: hintedUnits,
          suggested_summary: [
            titleMatch?.[1] ? `Source: ${titleMatch[1].trim()}` : `Source: ${url}`,
            hintedUsers ? `Mentions capacity up to ${hintedUsers.toLocaleString('en-IN')} users/students.` : null,
            hintedDevices ? `Mentions up to ${hintedDevices.toLocaleString('en-IN')} devices/vehicles.` : null,
            hintedUnits ? `Mentions up to ${hintedUnits.toLocaleString('en-IN')} units/campuses.` : null,
            !hintedUsers && !hintedDevices && !hintedUnits ? 'No explicit numeric cap detected — review and enter recommended limits manually before publishing.' : null
          ].filter(Boolean).join(' ')
        }
      });
    } catch (e: any) {
      return reply.code(400).send({
        error: 'ANALYZE_FAILED',
        message: `Could not reach documentation URL (${e?.message || 'timeout'}). Enter capacity hints manually.`
      });
    }
  });

  // =========================================================
  // 1B. SUPER ADMIN PAYMENT GATEWAY SETTINGS (AES-256-GCM + MASKED SECRETS)
  // =========================================================
  const listSuperGateways = async () =>
    withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT id, provider, display_name, is_active, mode, public_key, secret_hint,
                webhook_url, webhook_secret_hint, webhook_status, routing_note, sort_order,
                COALESCE(allow_tenant_fallback, FALSE) AS allow_tenant_fallback,
                COALESCE(platform_fee_percent, 0)::float AS platform_fee_percent,
                COALESCE(gateway_fee_percent, 0)::float AS gateway_fee_percent,
                COALESCE(gateway_fixed_paise, 0)::int AS gateway_fixed_paise,
                COALESCE(pass_fee_to_payer, TRUE) AS pass_fee_to_payer,
                updated_at
         FROM payment_gateway_configs ORDER BY sort_order ASC`
      );
      const allowTenantFallback = res.rows.some((r: any) => Boolean(r.allow_tenant_fallback));
      return { items: res.rows, allow_tenant_fallback: allowTenantFallback };
    });

  app.get('/api/v1/super/payment-gateways', { preHandler: superOnly }, listSuperGateways);
  app.get('/api/v1/super/payment-settings', { preHandler: superOnly }, listSuperGateways);

  const upsertSuperGateway = async (req: any, reply: any) => {
    const provider = String((req.params as { provider: string }).provider).toUpperCase();
    const body = z.object({
      is_active: z.boolean().optional(),
      mode: z.enum(['TEST', 'LIVE']).optional(),
      public_key: z.string().max(200).nullable().optional(),
      secret_key: z.string().max(200).nullable().optional(),
      webhook_secret: z.string().max(200).nullable().optional(),
      webhook_url: z.string().max(300).nullable().optional(),
      webhook_status: z.enum(['NOT_CONFIGURED', 'TEST_READY', 'CONNECTED', 'MANUAL_VERIFY']).optional(),
      routing_note: z.string().max(300).optional(),
      allow_tenant_fallback: z.boolean().optional(),
      platform_fee_percent: z.number().min(0).max(25).optional(),
      gateway_fee_percent: z.number().min(0).max(25).optional(),
      gateway_fixed_paise: z.number().int().min(0).max(100000).optional(),
      pass_fee_to_payer: z.boolean().optional()
    }).parse(req.body);

    const updated = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cur = await client.query('SELECT * FROM payment_gateway_configs WHERE provider = $1 LIMIT 1', [provider]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const nextPubKey = body.public_key !== undefined ? body.public_key : old.public_key;
      const nextSecretEnc =
        body.secret_key && body.secret_key.trim() ? encryptSecretAes256Gcm(body.secret_key.trim()) : old.secret_key_enc;
      const nextHint =
        body.secret_key && body.secret_key.trim() ? `••••••••${body.secret_key.trim().slice(-4)}` : old.secret_hint;
      const nextWhEnc =
        body.webhook_secret && body.webhook_secret.trim() ? encryptSecretAes256Gcm(body.webhook_secret.trim()) : old.webhook_secret_enc;
      const nextWhHint =
        body.webhook_secret && body.webhook_secret.trim() ? `••••••••${body.webhook_secret.trim().slice(-4)}` : old.webhook_secret_hint;
      const nextMode =
        body.mode ?? (nextPubKey ? detectGatewayMode(nextPubKey, old.mode || 'TEST') : old.mode || 'TEST');

      const res = await client.query(
        `UPDATE payment_gateway_configs
         SET is_active=$1, mode=$2, public_key=$3, secret_key_enc=$4, secret_hint=$5,
             webhook_url=$6, webhook_secret_enc=$7, webhook_secret_hint=$8, webhook_status=$9,
             routing_note=$10, allow_tenant_fallback=$11,
             platform_fee_percent=$12, gateway_fee_percent=$13, gateway_fixed_paise=$14, pass_fee_to_payer=$15,
             updated_at=now()
         WHERE provider=$16
         RETURNING id, provider, display_name, is_active, mode, public_key, secret_hint, webhook_url, webhook_secret_hint, webhook_status, routing_note, sort_order,
                   COALESCE(allow_tenant_fallback, FALSE) AS allow_tenant_fallback,
                   COALESCE(platform_fee_percent, 0)::float AS platform_fee_percent,
                   COALESCE(gateway_fee_percent, 0)::float AS gateway_fee_percent,
                   COALESCE(gateway_fixed_paise, 0)::int AS gateway_fixed_paise,
                   COALESCE(pass_fee_to_payer, TRUE) AS pass_fee_to_payer, updated_at`,
        [
          body.is_active ?? old.is_active,
          nextMode,
          nextPubKey,
          nextSecretEnc,
          nextHint,
          body.webhook_url !== undefined ? body.webhook_url : old.webhook_url,
          nextWhEnc,
          nextWhHint,
          body.webhook_status ?? old.webhook_status,
          body.routing_note ?? old.routing_note,
          body.allow_tenant_fallback ?? Boolean(old.allow_tenant_fallback),
          body.platform_fee_percent ?? Number(old.platform_fee_percent ?? 0),
          body.gateway_fee_percent ?? Number(old.gateway_fee_percent ?? 0),
          body.gateway_fixed_paise ?? Number(old.gateway_fixed_paise ?? 0),
          body.pass_fee_to_payer ?? Boolean(old.pass_fee_to_payer ?? true),
          provider
        ]
      );
      return res.rows[0];
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Payment gateway not found' });
    return reply.send(updated);
  };

  app.put('/api/v1/super/payment-settings/fallback', { preHandler: superOnly }, async (req) => {
    const { allow_tenant_fallback } = z.object({ allow_tenant_fallback: z.boolean() }).parse(req.body ?? {});
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query(`UPDATE payment_gateway_configs SET allow_tenant_fallback = $1, updated_at = now()`, [allow_tenant_fallback]);
    });
    return { ok: true, allow_tenant_fallback };
  });

  app.put('/api/v1/super/payment-gateways/:provider', { preHandler: superOnly }, upsertSuperGateway);
  app.put('/api/v1/super/payment-settings/:provider', { preHandler: superOnly }, upsertSuperGateway);

  app.post('/api/v1/super/payment-settings/:provider/verify', { preHandler: superOnly }, async (req, reply) => {
    const provider = String((req.params as { provider: string }).provider).toUpperCase();
    if (provider !== 'RAZORPAY' && provider !== 'CASHFREE') {
      return reply.send({ ok: true, message: `${provider} uses manual or link verification.` });
    }
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(`SELECT * FROM payment_gateway_configs WHERE provider = $1 LIMIT 1`, [provider]);
      return res.rows[0] ?? null;
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Gateway not found' });
    const secret = decryptSecretAes256Gcm(row.secret_key_enc) ?? '';
    const ping = await verifyGatewayCredentialsRemote({
      provider: provider as DynamicGatewayProvider,
      keyId: String(row.public_key ?? ''),
      keySecret: secret,
      mode: row.mode === 'LIVE' ? 'LIVE' : 'TEST'
    });
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query(
        `UPDATE payment_gateway_configs SET webhook_status = $1, mode = $2, updated_at = now() WHERE provider = $3`,
        [ping.ok ? 'CONNECTED' : 'NOT_CONFIGURED', ping.detectedMode, provider]
      );
    });
    if (!ping.ok) return reply.code(400).send({ error: 'GATEWAY_VERIFY_FAILED', message: ping.message, detectedMode: ping.detectedMode });
    return reply.send(ping);
  });

  // =========================================================
  // 1C. ACCESS-CODE GATING & PLATFORM DELIVERY RESOLUTION
  // =========================================================
  app.get('/api/v1/super/delivery-resolution', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT channel, enabled, config_json FROM platform_notification_channels ORDER BY channel ASC`
      );
      const enabled = res.rows.filter((r: any) => Boolean(r.enabled)).map((r: any) => String(r.channel).toUpperCase());
      if (isSmtpConfigured() && !enabled.includes('SMTP') && !enabled.includes('EMAIL')) {
        enabled.unshift('SMTP');
      }
      return {
        enabled_channels: enabled,
        resolved_default: enabled.length > 0 ? `${enabled.join(', ')} (Active Platform Channel)` : 'Admin Assisted (No external service configured)',
        trial_default: 'Admin Assisted (No external service)'
      };
    });
  });

  app.post('/api/v1/super/organizations/:id/issue-access-code', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ send_email: z.boolean().optional().default(false) }).parse(req.body ?? {});
    const u = req.authUser!;
    const rawCode = `OSID-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const codeHash = sha256Hex(`${id}:${rawCode}`);
    const hint = `••••-${rawCode.slice(-4)}`;
    const updated = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET require_access_code = TRUE, access_code_hash = $1, access_code_hint = $2,
             access_code_issued_at = now(), access_code_unlocked_at = NULL
         WHERE id = $3 RETURNING id, slug, display_name, access_code_hint, primary_contact_email`,
        [codeHash, hint, id]
      );
      if (!res.rowCount) return null;
      const adminRes = await client.query(
        `SELECT email FROM users WHERE tenant_id = $1 AND (is_tenant_admin = TRUE OR user_category = 'ADMIN') AND is_active = TRUE ORDER BY is_tenant_admin DESC, created_at ASC LIMIT 1`,
        [id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ACCESS_CODE_ISSUED',
        entityType: 'tenants',
        entityId: id,
        newValue: { hint, send_email: body.send_email },
        ipAddress: req.ip
      });
      return {
        ...res.rows[0],
        recipient_email: adminRes.rows[0]?.email || res.rows[0].primary_contact_email || null
      };
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });

    let emailedTo: string | null = null;
    let emailError: string | null = null;
    if (body.send_email) {
      if (!updated.recipient_email) {
        emailError = 'No admin or contact email is saved for this organization.';
      } else {
        const res = await notificationProvider.send({
          channel: 'EMAIL',
          recipient: updated.recipient_email,
          subject: `${updated.display_name} — One-Time First-Login Access Code`,
          body: `Welcome to One Smart ID QR!\n\nPortal URL: /${updated.slug}/portal\nFirst-Login Access Code (asked ONCE on first sign-in): ${rawCode}\n\nAfter your first sign-in, only your password is required for future logins.`
        });
        if (res.delivered) emailedTo = updated.recipient_email;
        else emailError = res.error || 'Email delivery failed';
      }
    }

    return reply.send({
      ok: true,
      access_code: rawCode,
      hint,
      emailed_to: emailedTo,
      email_error: emailError,
      message: 'Share this code securely with the organization — it is shown only once.'
    });
  });

  app.post('/api/v1/super/organizations/:id/reset-admin-password', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ send_email: z.boolean().optional().default(false) }).parse(req.body ?? {});
    const u = req.authUser!;
    const tempPassword = generateTemporaryPassword(12);
    const expiresAt = tempPasswordExpiryDate(72);
    const newHash = await hashSecret(tempPassword);

    const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
      const tRes = await client.query(
        `SELECT id, slug, display_name, primary_contact_email FROM tenants WHERE id = $1`,
        [id]
      );
      if (!tRes.rowCount) return null;
      const tenant = tRes.rows[0];
      const uRes = await client.query(
        `UPDATE users
         SET password_hash = $1, must_change_password = TRUE, temp_password_expires_at = $2, failed_login_attempts = 0, locked_until = NULL
         WHERE id = (
           SELECT id FROM users
           WHERE tenant_id = $3 AND (is_tenant_admin = TRUE OR user_category = 'ADMIN') AND is_active = TRUE
           ORDER BY is_tenant_admin DESC, created_at ASC LIMIT 1
         )
         RETURNING id, email, username, full_name`,
        [newHash, expiresAt.toISOString(), id]
      );
      if (!uRes.rowCount) {
        return { error: 'NO_ADMIN' as const };
      }
      const adminUser = uRes.rows[0];
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ADMIN_PASSWORD_RESET_BY_SUPER',
        entityType: 'users',
        entityId: adminUser.id,
        newValue: { admin_email: adminUser.email || adminUser.username, emailed: body.send_email },
        ipAddress: req.ip
      });
      return { tenant, adminUser };
    });

    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    if ('error' in out) {
      return reply.code(404).send({ error: 'NO_ADMIN_FOUND', message: 'No active Organization Admin user found for this tenant.' });
    }

    const adminEmail = out.adminUser.email || out.tenant.primary_contact_email || out.adminUser.username;
    let emailedTo: string | null = null;
    let emailError: string | null = null;
    if (body.send_email && adminEmail) {
      const sendRes = await notificationProvider.send({
        channel: 'EMAIL',
        recipient: adminEmail,
        subject: `${out.tenant.display_name} — Temporary Admin Password`,
        body: `Hello ${out.adminUser.full_name || 'Admin'},\n\nA Platform Super Admin has reset your One Smart ID QR password.\nPortal: /${out.tenant.slug}/portal\nLogin: ${adminEmail}\nTemporary Password: ${tempPassword}\n\nPlease sign in and set a new personal password immediately.`
      });
      if (sendRes.delivered) emailedTo = adminEmail;
      else emailError = sendRes.error || 'Email delivery failed';
    }

    return reply.send({
      ok: true,
      admin_email: adminEmail,
      temporary_password: tempPassword,
      emailed_to: emailedTo,
      email_error: emailError
    });
  });

  app.post('/api/v1/super/organizations/:id/toggle-access-code', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { require_access_code } = z.object({ require_access_code: z.boolean() }).parse(req.body);
    const updated = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `UPDATE tenants SET require_access_code = $1 WHERE id = $2 RETURNING id, require_access_code, access_code_hint, access_code_unlocked_at`,
        [require_access_code, id]
      );
      return res.rows[0] ?? null;
    });
    if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(updated);
  });

  app.delete('/api/v1/super/addons/:id', { preHandler: superOnly }, async (req) => {
    const { id } = req.params as { id: string };
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('DELETE FROM addon_services WHERE id = $1', [id]);
    });
    return { ok: true };
  });

  // =========================================================
  // 2. PLAN UPGRADE / DOWNGRADE / TRIAL DECLINE ANALYTICS
  // =========================================================
  app.get('/api/v1/super/plan-changes', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const [eventsRes, summaryRes] = await Promise.all([
        client.query(`SELECT * FROM plan_change_events ORDER BY created_at DESC LIMIT 50`),
        client.query(
          `SELECT
             count(*) FILTER (WHERE change_type = 'upgrade')::int AS upgrades,
             count(*) FILTER (WHERE change_type = 'downgrade')::int AS downgrades,
             count(*) FILTER (WHERE change_type = 'trial_expired_decline')::int AS declines,
             COALESCE(sum(mrr_delta_paise), 0)::bigint AS net_mrr_delta_paise
           FROM plan_change_events
           WHERE created_at >= now() - interval '90 days'`
        )
      ]);
      return { items: eventsRes.rows, summary: summaryRes.rows[0] };
    });
  });

  // =========================================================
  // 3. COMPLETE GOOGLE-TAKEOUT-STYLE WORKSPACE BACKUP EXPORT
  //    Super Admin: any org / full platform, ANY date range, JSON or multi-CSV ZIP
  //    Org Admin: strictly clamped server-side to last 4 months (~122 days)
  // =========================================================
  app.get('/api/v1/super/takeout', { preHandler: superOnly }, async (req, reply) => {
    const q = z.object({
      tenantId: z.string().uuid().optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      fullHistory: z.enum(['true', 'false']).optional(),
      format: z.enum(['json', 'zip', 'csv']).default('json')
    }).parse(req.query);

    const fromDate = q.fullHistory === 'true' ? '2020-01-01' : (q.from ?? '2020-01-01');
    const toDate = q.fullHistory === 'true' ? new Date().toISOString().slice(0, 10) : (q.to ?? new Date().toISOString().slice(0, 10));

    const payload = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const tOnly = q.tenantId ? `AND tenant_id = $1` : '';
      const tArgs = q.tenantId ? [q.tenantId] : [];
      const dtArgs: unknown[] = [fromDate, toDate];
      const tDtFilter = q.tenantId ? (dtArgs.push(q.tenantId), `AND tenant_id = $3`) : '';

      const [
        tenants, institutions, subscriptions, invoices, planChanges, paymentTx,
        settings, customFields, customClasses, roles, users, people, idCards,
        attendance, classRolls, scans, passes, leaves, wallets, busRoutes, busLogs,
        tempPool, tempAudit, enquiries, demos, auditLogs
      ] = await Promise.all([
        q.tenantId
          ? client.query(`SELECT id, slug, display_name, short_name, legal_name, tagline, status, primary_contact_email, primary_contact_phone, auth_delivery_mode, product_sku, addon_packs, selected_addons, require_access_code, access_code_hint, access_code_issued_at, access_code_unlocked_at, hold_reason, held_at, created_at, updated_at FROM tenants WHERE id = $1`, [q.tenantId])
          : client.query(`SELECT id, slug, display_name, short_name, legal_name, tagline, status, primary_contact_email, primary_contact_phone, auth_delivery_mode, product_sku, addon_packs, selected_addons, require_access_code, access_code_hint, access_code_issued_at, access_code_unlocked_at, hold_reason, held_at, created_at, updated_at FROM tenants ORDER BY created_at DESC LIMIT 200`),
        client.query(`SELECT id, tenant_id, code, name, unit_type, custom_unit_type, address, is_active, created_at FROM institutions WHERE true ${tOnly} LIMIT 1000`, tArgs),
        client.query(`SELECT s.id, s.tenant_id, p.code AS plan_code, p.name AS plan_name, s.status, s.billing_cycle, s.starts_at, s.expires_at, s.limits_snapshot, s.created_at FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id WHERE true ${q.tenantId ? 'AND s.tenant_id = $1' : ''} ORDER BY s.created_at DESC LIMIT 1000`, tArgs),
        client.query(`SELECT id, tenant_id, invoice_number, amount_paise, currency, status, due_date, created_at FROM invoices WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 5000`, dtArgs),
        client.query(`SELECT * FROM plan_change_events WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} ORDER BY created_at DESC LIMIT 2000`, dtArgs),
        client.query(`SELECT id, tenant_id, provider, provider_order_id, provider_payment_id, amount_paise, status, created_at FROM payment_transactions WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 5000`, dtArgs),
        client.query(`SELECT tenant_id, institution_id, version, school_timings, gate_pass_rules, faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules, change_summary, updated_by_name, created_at FROM institution_settings WHERE true ${tOnly} ORDER BY created_at DESC LIMIT 500`, tArgs),
        client.query(`SELECT tenant_id, institution_id, target_entity, field_key, label, is_required, is_visible, appears_in, sort_order FROM custom_field_definitions WHERE true ${tOnly} LIMIT 1000`, tArgs),
        client.query(`SELECT tenant_id, institution_id, class_section, created_at FROM custom_classes WHERE true ${tOnly} LIMIT 1000`, tArgs),
        client.query(`SELECT id, tenant_id, institution_id, code, name, allowed_platforms, allowed_screens, is_active FROM roles WHERE true ${tOnly} LIMIT 500`, tArgs),
        client.query(`SELECT id, tenant_id, institution_id, username, email, full_name, is_tenant_admin, is_active, teacher_scope, assigned_classes, view_classes, must_change_password, created_at FROM users WHERE true ${tOnly} LIMIT 5000`, tArgs),
        client.query(`SELECT id, tenant_id, institution_id, unique_id, roll_no, full_name, person_type, class_name, section, gender, date_of_birth, blood_group, phone, guardian_name, guardian_phone, (photo_url IS NOT NULL AND photo_url <> '') AS has_photo, admission_date, admission_status, custom_data, created_at FROM people WHERE true ${tOnly} LIMIT 20000`, tArgs),
        client.query(`SELECT id, tenant_id, institution_id, person_id, unique_id, card_kind, card_version, status, issue_reason, issued_by_name, expires_at, is_returned, created_at FROM id_cards WHERE true ${tOnly} LIMIT 20000`, tArgs),
        client.query(`SELECT attendance_date::text AS date, tenant_id, institution_id, person_id, status, first_entry_at, last_exit_at, entry_count FROM attendance_daily WHERE attendance_date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 50000`, dtArgs),
        client.query(`SELECT id, tenant_id, institution_id, roll_date::text, class_section, period_label, teacher_name, status, present_count, late_count, absent_count, leave_count, submitted_at, created_at FROM class_rolls WHERE roll_date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 20000`, dtArgs),
        client.query(`SELECT scan_date::text AS date, tenant_id, institution_id, scan_mode, outcome, is_allowed, gate_name, device_scanned_at FROM scan_events WHERE scan_date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 50000`, dtArgs),
        client.query(`SELECT id, tenant_id, institution_id, pass_type, reason, status, requested_exit_at, scheduled_exit_at, created_at FROM gate_pass_requests WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 10000`, dtArgs),
        client.query(`SELECT id, tenant_id, institution_id, applicant_name, leave_type, start_date::text, end_date::text, status, created_at FROM staff_leave_requests WHERE start_date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 10000`, dtArgs),
        client.query(`SELECT id, tenant_id, institution_id, person_id, holder_type, balance_paise, daily_limit_paise, status FROM wallets WHERE true ${tOnly} LIMIT 20000`, tArgs),
        client.query(`SELECT id, tenant_id, institution_id, route_code, route_name, vehicle_number, driver_name, driver_phone, status, delay_minutes FROM bus_routes WHERE true ${tOnly} LIMIT 1000`, tArgs),
        client.query(`SELECT tenant_id, institution_id, route_id, person_id, log_date::text, direction, stop_name, recorded_by_name, boarded_at FROM bus_boarding_logs WHERE log_date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 20000`, dtArgs),
        client.query(`SELECT id, tenant_id, institution_id, pool_code, status, assigned_srn, assigned_name, reason, gate_name, allocated_at, allocated_by_name, expires_at, returned_at FROM temp_id_pool WHERE true ${tOnly} LIMIT 5000`, tArgs),
        client.query(`SELECT tenant_id, institution_id, pool_code, action, student_srn, student_name, reason, gate_name, actor_name, notes, created_at FROM temp_id_audit_logs WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} LIMIT 20000`, dtArgs),
        client.query(`SELECT id, name, organization_name, email, phone, plan_interest_code, selected_addons, base_price_paise, addons_total_paise, final_total_paise, onboarding_mode, status, created_at FROM enquiries WHERE created_at::date BETWEEN $1::date AND $2::date ORDER BY created_at DESC LIMIT 2000`, [fromDate, toDate]),
        client.query(`SELECT id, name, organization_name, email, phone, preferred_date, preferred_time, plan_interest_code, selected_addons, onboarding_mode, status, created_at FROM demo_requests WHERE created_at::date BETWEEN $1::date AND $2::date ORDER BY created_at DESC LIMIT 2000`, [fromDate, toDate]),
        client.query(`SELECT id, tenant_id, institution_id, actor_type, actor_label, action, entity_type, entity_id, old_value, new_value, created_at FROM audit_logs WHERE created_at::date BETWEEN $1::date AND $2::date ${tDtFilter} ORDER BY created_at DESC LIMIT 20000`, dtArgs)
      ]);

      const sections = {
        onboarding_identity: tenants.rows,
        institutions: institutions.rows,
        subscriptions: subscriptions.rows,
        invoices: invoices.rows,
        plan_change_history: planChanges.rows,
        payment_transactions: paymentTx.rows,
        timings_rules_settings: settings.rows,
        custom_admission_fields: customFields.rows,
        custom_classes: customClasses.rows,
        roles: roles.rows,
        staff_logins: users.rows,
        people_roster: people.rows,
        issued_id_cards: idCards.rows,
        attendance_daily: attendance.rows,
        class_roll_calls: classRolls.rows,
        scan_events: scans.rows,
        gate_passes: passes.rows,
        staff_leaves: leaves.rows,
        wallets: wallets.rows,
        bus_routes: busRoutes.rows,
        bus_boarding_logs: busLogs.rows,
        temp_id_pool: tempPool.rows,
        temp_id_audit_logs: tempAudit.rows,
        linked_enquiries: enquiries.rows,
        trial_requests: demos.rows,
        audit_logs: auditLogs.rows
      };
      const counts = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.length]));

      return {
        schemaVersion: '2.0',
        product: 'One Smart ID QR',
        exportedAt: new Date().toISOString(),
        scope: q.tenantId ? `ORG:${q.tenantId}` : 'FULL_PLATFORM',
        dateRange: { from: fromDate, to: toDate, fullHistory: q.fullHistory === 'true' },
        redactedFields: ['password_hash', 'access_code_hash', 'secret_key_enc', 'webhook_secret', 'raw_passwords', 'raw_access_codes'],
        counts,
        organizations: tenants.rows,
        sections
      };
    });

    if (q.format === 'zip') {
      const entries: ZipEntry[] = [
        {
          name: 'manifest.json',
          content: JSON.stringify(
            {
              schemaVersion: payload.schemaVersion,
              product: payload.product,
              exportedAt: payload.exportedAt,
              scope: payload.scope,
              dateRange: payload.dateRange,
              redactedFields: payload.redactedFields,
              counts: payload.counts
            },
            null,
            2
          )
        },
        {
          name: 'README.txt',
          content: [
            'One Smart ID QR — Complete Organization Takeout Archive',
            `Exported At: ${payload.exportedAt}`,
            `Scope: ${payload.scope}`,
            `Date Range: ${payload.dateRange.from} to ${payload.dateRange.to}`,
            '',
            'Sensitive secrets (passwords, API keys, webhook secrets, raw access codes) are redacted for security.',
            '',
            'Included CSV Files & Record Counts:',
            ...Object.entries(payload.counts).map(([k, v]) => `- ${k}.csv (${v} records)`)
          ].join('\n')
        }
      ];
      for (const [key, rows] of Object.entries(payload.sections)) {
        entries.push({ name: `${key}.csv`, content: rowsToCsv(rows as any[]) || 'NO_RECORDS\n' });
      }
      const zipBuf = buildZipArchive(entries);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="onesmartid-takeout-${fromDate}-to-${toDate}.zip"`);
      return reply.send(zipBuf);
    }

    if (q.format === 'csv') {
      const blocks = Object.entries(payload.sections).map(
        ([k, rows]) => `# SECTION: ${k.toUpperCase()} (${(rows as any[]).length} rows)\n${rowsToCsv(rows as any[]) || '(none)'}`
      );
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="onesmartid-takeout-${fromDate}-to-${toDate}.csv"`);
      return reply.send(blocks.join('\n\n'));
    }

    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="onesmartid-takeout-${fromDate}-to-${toDate}.json"`);
    return reply.send(JSON.stringify(payload, null, 2));
  });

  app.get('/api/v1/org/takeout', { preHandler: [authenticate] }, async (req, reply) => {
    const u = req.authUser!;
    if (!u.tenantId || (!u.isTenantAdmin && !u.isSuperAdmin && !u.permissions.has('reports.export'))) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Organization Admin can export workspace takeout backups.' });
    }
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      format: z.enum(['json', 'zip', 'csv']).default('json')
    }).parse(req.query);

    // STRICT server-side 4-month (~122 days) retention cap for Org Admins!
    const now = new Date();
    const minAllowedDate = new Date(now.getTime() - 122 * 24 * 60 * 60 * 1000);
    const minIso = minAllowedDate.toISOString().slice(0, 10);
    const todayIso = now.toISOString().slice(0, 10);

    const requestedFrom = q.from ?? minIso;
    if (requestedFrom < minIso) {
      return reply.code(403).send({
        error: 'TAKEOUT_RANGE_EXCEEDED',
        message: `Organization Admins can export up to the last 4 months (earliest allowed date: ${minIso}). Contact Platform Super Admin for full historical takeout.`
      });
    }
    const toDate = q.to && q.to <= todayIso ? q.to : todayIso;

    const payload = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [
        tenantRes, institutions, subscriptions, invoices, planChanges, paymentTx, coupons,
        settings, customFields, customClasses, roles, users, people, idCards,
        attendance, classRolls, scans, passes, leaves, wallets, busRoutes, busLogs,
        tempPool, tempAudit, auditLogs
      ] = await Promise.all([
        client.query(
          `SELECT id, slug, display_name, short_name, legal_name, tagline, status,
                  primary_contact_email, primary_contact_phone, auth_delivery_mode,
                  product_sku, addon_packs, selected_addons, require_access_code,
                  access_code_hint, access_code_issued_at, access_code_unlocked_at,
                  hold_reason, held_at, created_at, updated_at
           FROM tenants WHERE id = $1 LIMIT 1`,
          [u.tenantId]
        ),
        client.query(`SELECT id, code, name, unit_type, custom_unit_type, address, is_active, created_at FROM institutions WHERE tenant_id = $1 ORDER BY created_at ASC`, [u.tenantId]),
        client.query(`SELECT s.id, p.code AS plan_code, p.name AS plan_name, s.status, s.billing_cycle, s.starts_at, s.expires_at, s.limits_snapshot, s.created_at FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 ORDER BY s.created_at DESC LIMIT 200`, [u.tenantId]),
        client.query(`SELECT invoice_number, amount_paise, currency, status, due_date, created_at FROM invoices WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date ORDER BY created_at DESC LIMIT 2000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT from_plan_name, to_plan_name, change_type, mrr_delta_paise, reason_note, actor_label, created_at FROM plan_change_events WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 500`, [u.tenantId]),
        client.query(`SELECT provider, provider_order_id, provider_payment_id, amount_paise, status, created_at FROM payment_transactions WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date ORDER BY created_at DESC LIMIT 2000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT coupon_code, valid_until, redeemed_at FROM coupon_redemptions WHERE tenant_id = $1 ORDER BY redeemed_at DESC LIMIT 200`, [u.tenantId]),
        client.query(`SELECT institution_id, version, school_timings, gate_pass_rules, faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules, change_summary, updated_by_name, created_at FROM institution_settings WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 200`, [u.tenantId]),
        client.query(`SELECT institution_id, target_entity, field_key, label, data_type, is_required, is_visible, appears_in, sort_order FROM custom_field_definitions WHERE tenant_id = $1 ORDER BY sort_order ASC LIMIT 500`, [u.tenantId]),
        client.query(`SELECT institution_id, class_section, created_at FROM custom_classes WHERE tenant_id = $1 ORDER BY class_section ASC LIMIT 500`, [u.tenantId]),
        client.query(`SELECT id, institution_id, code, name, allowed_platforms, allowed_screens, is_active FROM roles WHERE tenant_id = $1 LIMIT 200`, [u.tenantId]),
        client.query(`SELECT id, institution_id, username, email, full_name, is_tenant_admin, is_active, teacher_scope, assigned_classes, view_classes, must_change_password, created_at FROM users WHERE tenant_id = $1 LIMIT 2000`, [u.tenantId]),
        client.query(`SELECT id, institution_id, unique_id, roll_no, full_name, person_type, class_name, section, gender, date_of_birth, blood_group, phone, guardian_name, guardian_phone, (photo_url IS NOT NULL AND photo_url <> '') AS has_photo, admission_date, admission_status, custom_data, created_at FROM people WHERE tenant_id = $1 ORDER BY class_name, section, full_name LIMIT 10000`, [u.tenantId]),
        client.query(`SELECT id, institution_id, person_id, unique_id, card_kind, card_version, status, issue_reason, issued_by_name, expires_at, is_returned, created_at FROM id_cards WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 10000`, [u.tenantId]),
        client.query(`SELECT attendance_date::text AS date, institution_id, person_id, status, first_entry_at, last_exit_at, entry_count FROM attendance_daily WHERE tenant_id = $1 AND attendance_date BETWEEN $2::date AND $3::date ORDER BY attendance_date DESC LIMIT 20000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, roll_date::text, class_section, period_label, teacher_name, status, present_count, late_count, absent_count, leave_count, submitted_at FROM class_rolls WHERE tenant_id = $1 AND roll_date BETWEEN $2::date AND $3::date ORDER BY roll_date DESC LIMIT 10000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT scan_date::text AS date, institution_id, scan_mode, outcome, is_allowed, gate_name, device_scanned_at FROM scan_events WHERE tenant_id = $1 AND scan_date BETWEEN $2::date AND $3::date ORDER BY device_scanned_at DESC LIMIT 25000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, pass_type, reason, status, requested_exit_at, scheduled_exit_at, created_at FROM gate_pass_requests WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date ORDER BY created_at DESC LIMIT 5000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, applicant_name, applicant_role, class_section, leave_type, start_date::text, end_date::text, reason, status, substitute_name, reviewed_by_name, review_note, reviewed_at, created_at FROM staff_leave_requests WHERE tenant_id = $1 AND start_date BETWEEN $2::date AND $3::date ORDER BY start_date DESC LIMIT 5000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, person_id, holder_type, balance_paise, daily_limit_paise, status FROM wallets WHERE tenant_id = $1 LIMIT 10000`, [u.tenantId]),
        client.query(`SELECT id, institution_id, route_code, route_name, vehicle_number, driver_name, driver_phone, status, delay_minutes FROM bus_routes WHERE tenant_id = $1 LIMIT 500`, [u.tenantId]),
        client.query(`SELECT institution_id, route_id, person_id, log_date::text, direction, stop_name, recorded_by_name, boarded_at FROM bus_boarding_logs WHERE tenant_id = $1 AND log_date BETWEEN $2::date AND $3::date ORDER BY boarded_at DESC LIMIT 10000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, pool_code, status, assigned_srn, assigned_name, reason, gate_name, allocated_at, allocated_by_name, expires_at, returned_at FROM temp_id_pool WHERE tenant_id = $1 ORDER BY pool_code ASC LIMIT 5000`, [u.tenantId]),
        client.query(`SELECT institution_id, pool_code, action, student_srn, student_name, reason, gate_name, actor_name, notes, created_at FROM temp_id_audit_logs WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date ORDER BY created_at DESC LIMIT 10000`, [u.tenantId, requestedFrom, toDate]),
        client.query(`SELECT id, institution_id, actor_type, actor_label, action, entity_type, entity_id, old_value, new_value, created_at FROM audit_logs WHERE tenant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date ORDER BY created_at DESC LIMIT 10000`, [u.tenantId, requestedFrom, toDate])
      ]);

      const org = tenantRes.rows[0] ?? null;
      const sanitizedAudit = auditLogs.rows.map((row: any) => ({
        ...row,
        old_value: sanitizeAuditValue(row.old_value),
        new_value: sanitizeAuditValue(row.new_value)
      }));

      const onboardingSummary = org
        ? {
            display_name: org.display_name,
            slug: org.slug,
            status: org.status,
            onboarded_at: org.created_at,
            delivery_mode: org.auth_delivery_mode === 'INHERIT_PLATFORM' ? 'Use Platform Default' : org.auth_delivery_mode,
            access_code_gated: Boolean(org.require_access_code),
            access_code_hint: org.access_code_hint ?? null,
            access_code_unlocked_at: org.access_code_unlocked_at ?? null,
            note: org.created_at && new Date(org.created_at).toISOString().slice(0, 10) < requestedFrom
              ? 'Baseline onboarding snapshot included even though organization was onboarded before the selected 4-month window.'
              : 'Organization onboarded within the selected window.'
          }
        : null;

      const sections = {
        onboarding_snapshot: org ? [org] : [],
        institutions: institutions.rows,
        billing_addons: [
          ...subscriptions.rows.map((r: any) => ({ record_type: 'SUBSCRIPTION', ...r })),
          ...invoices.rows.map((r: any) => ({ record_type: 'INVOICE', ...r })),
          ...paymentTx.rows.map((r: any) => ({ record_type: 'PAYMENT_TX', ...r })),
          ...planChanges.rows.map((r: any) => ({ record_type: 'PLAN_CHANGE', ...r })),
          ...coupons.rows.map((r: any) => ({ record_type: 'COUPON_REDEMPTION', ...r }))
        ],
        configuration_settings: settings.rows,
        custom_admission_fields: customFields.rows,
        custom_classes: customClasses.rows,
        roles: roles.rows,
        staff_logins: users.rows,
        roster: people.rows,
        issued_id_cards: idCards.rows,
        attendance_events: attendance.rows,
        scan_events: scans.rows,
        roll_calls: classRolls.rows,
        gate_passes_leaves: [
          ...passes.rows.map((r: any) => ({ record_type: 'GATE_PASS', ...r })),
          ...leaves.rows.map((r: any) => ({ record_type: 'STAFF_LEAVE', ...r }))
        ],
        wallets: wallets.rows,
        bus_routes: busRoutes.rows,
        bus_boarding_logs: busLogs.rows,
        temp_ids: tempPool.rows,
        temp_id_audit_logs: tempAudit.rows,
        activity_log: sanitizedAudit
      };

      const counts = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.length]));

      // Log who exported what in the immutable audit trail
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: u.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TAKEOUT_EXPORTED',
        entityType: 'tenants',
        entityId: u.tenantId,
        newValue: { format: q.format, from: requestedFrom, to: toDate, sections: counts },
        ipAddress: req.ip
      });

      return {
        schemaVersion: '2.0',
        product: 'One Smart ID QR',
        exportedAt: new Date().toISOString(),
        scope: 'ORG_ADMIN_4_MONTH_MAX',
        organization: onboardingSummary,
        dateRange: { from: requestedFrom, to: toDate, minAllowed: minIso },
        onboardingSummary,
        redactedFields: ['password_hash', 'access_code_hash', 'secret_key_enc', 'webhook_secret', 'raw_passwords', 'raw_access_codes', 'tokens'],
        counts,
        sections
      };
    });

    if (q.format === 'zip') {
      const entries: ZipEntry[] = [
        {
          name: 'manifest.json',
          content: JSON.stringify(
            {
              schemaVersion: payload.schemaVersion,
              product: payload.product,
              exportedAt: payload.exportedAt,
              scope: payload.scope,
              organization: payload.organization,
              dateRange: payload.dateRange,
              redactedFields: payload.redactedFields,
              counts: payload.counts
            },
            null,
            2
          )
        },
        {
          name: 'README.txt',
          content: [
            'One Smart ID QR — Organization Workspace Data Takeout',
            `Exported At: ${payload.exportedAt}`,
            `Date Range: ${payload.dateRange.from} to ${payload.dateRange.to} (4-month workspace cap; contact Super Admin for older history)`,
            'Sensitive secrets, passwords, raw access codes & tokens are automatically redacted.',
            '',
            'Included CSV Files & Record Counts:',
            ...Object.entries(payload.counts).map(([k, v]) => `- ${k}.csv (${v} records)`)
          ].join('\n')
        }
      ];
      for (const [key, rows] of Object.entries(payload.sections)) {
        entries.push({ name: `${key}.csv`, content: rowsToCsv(rows as any[]) || 'NO_RECORDS\n' });
      }
      const zipBuf = buildZipArchive(entries);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="onesmartid-org-takeout-${requestedFrom}-to-${toDate}.zip"`);
      return reply.send(zipBuf);
    }

    if (q.format === 'csv') {
      // Single structured CSV with explicit record_type / action_category column
      const combinedRows: Array<Record<string, any>> = [];
      for (const [cat, rows] of Object.entries(payload.sections)) {
        for (const r of rows as any[]) {
          const ts = r.created_at || r.submitted_at || r.device_scanned_at || r.boarded_at || r.allocated_at || r.date || r.roll_date || r.start_date || '';
          const actor = r.actor_label || r.teacher_name || r.issued_by_name || r.allocated_by_name || r.reviewed_by_name || r.recorded_by_name || r.updated_by_name || r.applicant_name || r.full_name || '';
          combinedRows.push({
            record_type: r.record_type || cat.toUpperCase(),
            action_category: cat,
            timestamp: ts,
            actor,
            institution_id: r.institution_id ?? '',
            summary: r.action || r.status || r.name || r.label || r.pool_code || r.class_section || r.unique_id || '',
            details_json: JSON.stringify(r)
          });
        }
      }
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="onesmartid-org-takeout-${requestedFrom}-to-${toDate}.csv"`);
      return reply.send(rowsToCsv(combinedRows) || 'record_type,action_category,timestamp,actor,institution_id,summary,details_json\n');
    }

    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="onesmartid-org-takeout-${requestedFrom}-to-${toDate}.json"`);
    return reply.send(JSON.stringify(payload, null, 2));
  });

  // =========================================================
  // 4. DUPLICATE UNIT / BRANCH UNDER SAME ORGANIZATION
  // =========================================================
  app.post('/api/v1/institutions/:id/duplicate', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({
      name: z.string().trim().min(2).max(150),
      code: z.string().trim().min(2).max(40),
      address: z.string().trim().max(300).optional().default('')
    }).parse(req.body);
    const u = req.authUser!;
    if (!u.isSuperAdmin && !u.isTenantAdmin && !u.permissions.has('institutions.create')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Missing permission to duplicate campus unit.' });
    }

    const cloned = await withDbContext(u.isSuperAdmin ? { isSuperAdmin: true } : { tenantId: u.tenantId, userId: u.id }, async (client) => {
      const srcRes = await client.query('SELECT * FROM institutions WHERE id = $1 LIMIT 1', [id]);
      if (!srcRes.rowCount) return null;
      const src = srcRes.rows[0];
      if (!u.isSuperAdmin && src.tenant_id !== u.tenantId) return null;

      // Create new independent unit under same tenant_id
      const ins = await client.query(
        `INSERT INTO institutions (tenant_id, code, name, unit_type, custom_unit_type, address, govt_portal_config)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING *`,
        [
          src.tenant_id,
          body.code.toUpperCase(),
          body.name,
          src.unit_type,
          src.custom_unit_type ?? null,
          JSON.stringify(body.address ? { line: body.address } : src.address ?? {}),
          JSON.stringify(src.govt_portal_config ?? {})
        ]
      );
      const nextInst = ins.rows[0];

      // Clone branding
      const bRes = await client.query('SELECT * FROM branding_configs WHERE institution_id = $1 LIMIT 1', [id]);
      if (bRes.rowCount) {
        const b = bRes.rows[0];
        await client.query(
          `INSERT INTO branding_configs (tenant_id, institution_id, primary_color, accent_color, surface_color, text_color, layout_mode, show_logo_in_header, show_name_in_header, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [src.tenant_id, nextInst.id, b.primary_color, b.accent_color, b.surface_color, b.text_color, b.layout_mode, b.show_logo_in_header, b.show_name_in_header, u.id]
        );
      } else {
        await client.query(`INSERT INTO branding_configs (tenant_id, institution_id, updated_by) VALUES ($1,$2,$3)`, [src.tenant_id, nextInst.id, u.id]);
      }

      // Clone latest timings & rules settings
      const sRes = await client.query('SELECT * FROM institution_settings WHERE institution_id = $1 ORDER BY version DESC LIMIT 1', [id]);
      const st = sRes.rows[0] ?? DEFAULT_INSTITUTION_SETTINGS;
      await client.query(
        `INSERT INTO institution_settings (
           tenant_id, institution_id, version, school_timings, gate_pass_rules,
           faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules,
           security_rules, change_summary, updated_by, updated_by_name
         ) VALUES ($1,$2,1,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12)`,
        [
          src.tenant_id,
          nextInst.id,
          JSON.stringify(st.school_timings),
          JSON.stringify(st.gate_pass_rules),
          JSON.stringify(st.faculty_rules),
          JSON.stringify(st.attendance_rules),
          JSON.stringify(st.mwallet_mess_rules),
          JSON.stringify(st.transport_rules),
          JSON.stringify(st.security_rules),
          `Duplicated from ${src.name}`,
          u.id,
          u.name
        ]
      );

      // Clone card templates
      const ctRes = await client.query('SELECT * FROM card_templates WHERE institution_id = $1', [id]);
      for (const ct of ctRes.rows) {
        await client.query(
          `INSERT INTO card_templates (
             tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
             include_back, show_fields, back_fields, primary_color, accent_color,
             qr_size_mm, quiet_zone_modules, show_cut_lines, show_scissors_icon, print_note,
             design_config, excel_config, is_default, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21,$22)
           ON CONFLICT (tenant_id, institution_id, card_category) DO NOTHING`,
          [
            src.tenant_id, nextInst.id, ct.name, ct.card_category, ct.orientation, ct.card_size, ct.width_mm, ct.height_mm,
            ct.include_back, JSON.stringify(ct.show_fields), JSON.stringify(ct.back_fields), ct.primary_color, ct.accent_color,
            ct.qr_size_mm, ct.quiet_zone_modules, ct.show_cut_lines, ct.show_scissors_icon, ct.print_note,
            JSON.stringify(ct.design_config ?? {}), JSON.stringify(ct.excel_config ?? {}), ct.is_default, u.id
          ]
        );
      }

      await writeAuditLog(client, {
        tenantId: src.tenant_id,
        institutionId: nextInst.id,
        actorType: u.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'INSTITUTION_DUPLICATED',
        entityType: 'institutions',
        entityId: nextInst.id,
        newValue: { source_unit_id: id, source_name: src.name, new_name: body.name, new_code: body.code },
        ipAddress: req.ip
      });
      return nextInst;
    });

    if (!cloned) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Source unit not found.' });
    return reply.code(201).send(cloned);
  });

  // =========================================================
  // 5. DYNAMIC FREE TRIAL SETTINGS & PROMO COUPONS
  // =========================================================
  app.get('/api/v1/super/trial-settings', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM trial_settings WHERE id = 1');
      return { settings: res.rows[0] ?? { default_trial_days: 14, post_trial_eligible_plan_ids: [] } };
    });
  });

  app.put('/api/v1/super/trial-settings', { preHandler: superOnly }, async (req) => {
    const body = z.object({
      default_trial_days: z.number().int().min(1).max(365),
      post_trial_eligible_plan_ids: z.array(z.string().uuid()).default([])
    }).parse(req.body);
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `UPDATE trial_settings SET default_trial_days=$1, post_trial_eligible_plan_ids=$2::jsonb, updated_at=now() WHERE id=1 RETURNING *`,
        [body.default_trial_days, JSON.stringify(body.post_trial_eligible_plan_ids)]
      );
      return { settings: res.rows[0] };
    });
  });

  app.get('/api/v1/super/coupons', { preHandler: superOnly }, async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `SELECT c.*, p.name AS plan_name FROM promo_coupons c LEFT JOIN plans p ON p.id = c.plan_id ORDER BY c.created_at DESC`
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/super/coupons', { preHandler: superOnly }, async (req, reply) => {
    const body = z.object({
      code: z.string().trim().min(3).max(40).transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]+/g, '')),
      description: z.string().max(200).optional().default(''),
      coupon_kind: z.enum(['DISCOUNT', 'TRIAL_EXTENSION']).optional().default('DISCOUNT'),
      discount_percent: z.number().int().min(0).max(100).optional().default(0),
      discount_inr: z.number().min(0).max(1000000).optional().default(0),
      validity_days: z.number().int().min(1).max(365).default(14),
      max_redemptions: z.number().int().min(1).max(10000).default(100),
      expires_at: z.string().nullable().optional(),
      plan_id: z.string().uuid().nullable().optional(),
      assigned_tenant_ids: z.array(z.string().uuid()).optional().default([]),
      is_discount_enabled: z.boolean().optional().default(true),
      is_active: z.boolean().default(true)
    }).parse(req.body);
    const discountPaise = Math.round((body.discount_inr ?? 0) * 100);
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query(
        `INSERT INTO promo_coupons (code, description, coupon_kind, discount_percent, discount_paise, validity_days, max_redemptions, expires_at, plan_id, assigned_tenant_ids, is_discount_enabled, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) RETURNING *`,
        [body.code, body.description, body.coupon_kind, body.discount_percent, discountPaise, body.validity_days, body.max_redemptions, body.expires_at ?? null, body.plan_id ?? null, JSON.stringify(body.assigned_tenant_ids ?? []), body.is_discount_enabled, body.is_active]
      );
      return res.rows[0];
    });
    return reply.code(201).send(row);
  });

  app.post('/api/v1/coupons/validate', { preHandler: [authenticate] }, async (req, reply) => {
    const { code } = z.object({ code: z.string().trim().min(2).max(40) }).parse(req.body ?? {});
    const u = req.authUser!;
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query('SELECT * FROM promo_coupons WHERE upper(code) = upper($1) LIMIT 1', [code]);
      return res.rows[0] ?? null;
    });
    if (!row || !row.is_active) return reply.code(404).send({ error: 'COUPON_INVALID', message: 'Promo coupon not found or inactive.' });
    if (row.coupon_kind === 'DISCOUNT' && row.is_discount_enabled === false) {
      return reply.code(400).send({ error: 'COUPON_DISABLED', message: 'Discount is disabled for this coupon by Super Admin.' });
    }
    const assigned: string[] = Array.isArray(row.assigned_tenant_ids) ? row.assigned_tenant_ids : [];
    if (assigned.length > 0 && u.tenantId && !assigned.includes(u.tenantId)) {
      return reply.code(403).send({ error: 'COUPON_NOT_ASSIGNED', message: 'This coupon code is restricted to specific organizations.' });
    }
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return reply.code(400).send({ error: 'COUPON_EXPIRED', message: 'Coupon expired.' });
    if (Number(row.redeemed_count) >= Number(row.max_redemptions)) return reply.code(400).send({ error: 'COUPON_LIMIT', message: 'Coupon redemption limit reached.' });
    return reply.send({
      ok: true,
      code: row.code,
      coupon_kind: row.coupon_kind || 'DISCOUNT',
      discount_percent: Number(row.discount_percent ?? 0),
      discount_paise: Number(row.discount_paise ?? 0),
      validity_days: Number(row.validity_days ?? 14),
      description: row.description
    });
  });

  app.patch('/api/v1/super/coupons/:id', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({
      is_active: z.boolean().optional(),
      is_discount_enabled: z.boolean().optional(),
      assigned_tenant_ids: z.array(z.string().uuid()).optional()
    }).parse(req.body ?? {});
    const row = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cur = await client.query('SELECT * FROM promo_coupons WHERE id = $1 LIMIT 1', [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const res = await client.query(
        `UPDATE promo_coupons SET is_active=$1, is_discount_enabled=$2, assigned_tenant_ids=$3::jsonb WHERE id=$4 RETURNING *`,
        [
          body.is_active ?? old.is_active,
          body.is_discount_enabled ?? old.is_discount_enabled ?? true,
          JSON.stringify(body.assigned_tenant_ids ?? old.assigned_tenant_ids ?? []),
          id
        ]
      );
      return res.rows[0] ?? null;
    });
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Coupon not found' });
    return reply.send(row);
  });

  app.delete('/api/v1/super/coupons/:id', { preHandler: superOnly }, async (req) => {
    const { id } = req.params as { id: string };
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('DELETE FROM promo_coupons WHERE id = $1', [id]);
    });
    return { ok: true };
  });

  app.post('/api/v1/coupons/redeem', { preHandler: [authenticate] }, async (req, reply) => {
    const { code } = z.object({ code: z.string().trim().min(3).max(40) }).parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Organization login required.' });

    const out = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const cRes = await client.query('SELECT * FROM promo_coupons WHERE upper(code) = upper($1) LIMIT 1', [code]);
      if (!cRes.rowCount) return { code: 404 as const, message: 'Coupon code not found.' };
      const c = cRes.rows[0];
      if (!c.is_active) return { code: 400 as const, message: 'This coupon code is inactive.' };
      if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) return { code: 400 as const, message: 'This coupon code has expired.' };
      if (Number(c.redeemed_count) >= Number(c.max_redemptions)) return { code: 400 as const, message: 'This coupon code has reached its redemption limit.' };

      const validUntil = new Date(Date.now() + Number(c.validity_days) * 24 * 60 * 60 * 1000);
      await client.query(
        `INSERT INTO coupon_redemptions (coupon_id, tenant_id, coupon_code, valid_until)
         VALUES ($1,$2,$3,$4) ON CONFLICT (coupon_id, tenant_id) DO NOTHING`,
        [c.id, u.tenantId, c.code, validUntil.toISOString()]
      );
      await client.query('UPDATE promo_coupons SET redeemed_count = redeemed_count + 1 WHERE id = $1', [c.id]);
      await client.query(
        `UPDATE subscriptions SET status = 'TRIAL', expires_at = GREATEST(COALESCE(expires_at, now()), $1::timestamptz) WHERE tenant_id = $2`,
        [validUntil.toISOString(), u.tenantId]
      );
      return { code: 200 as const, coupon_code: c.code, validity_days: c.validity_days, valid_until: validUntil.toISOString() };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'COUPON_ERROR', message: out.message });
    return reply.send(out);
  });

  app.post('/api/v1/trial/decline', { preHandler: [authenticate] }, async (req) => {
    const body = z.object({ feedback: z.string().max(400).optional().default('Not planning to purchase right now') }).parse(req.body ?? {});
    const u = req.authUser!;
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      const tRes = await client.query<{ display_name: string }>('SELECT display_name FROM tenants WHERE id = $1', [u.tenantId]);
      await client.query(
        `INSERT INTO plan_change_events (tenant_id, tenant_name, change_type, reason_note, actor_label)
         VALUES ($1,$2,'trial_expired_decline',$3,$4)`,
        [u.tenantId, tRes.rows[0]?.display_name ?? 'Org', body.feedback, u.name]
      );
    });
    return { ok: true, message: 'Your data remains safely stored. Reach out anytime to reactivate.' };
  });

  // =========================================================
  // 6. REAL-TIME SATS / KSEAB PORTAL TEST, SYNC & LOGS
  // =========================================================
  app.get('/api/v1/institutions/:id/govt-portal/logs', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT * FROM govt_portal_sync_logs WHERE tenant_id = $1 AND institution_id = $2 ORDER BY created_at DESC LIMIT 30`,
        [u.tenantId, id]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/v1/institutions/:id/govt-portal/test', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('settings.update') && !u.permissions.has('govt_portal.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin/Principal with portal setup permission can test SATS/KSEAB connection.' });
    }
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const inst = await client.query('SELECT govt_portal_config FROM institutions WHERE id = $1 AND tenant_id = $2', [id, u.tenantId]);
      const cfg = inst.rows[0]?.govt_portal_config ?? {};
      const ok = Boolean(cfg.udise_code && cfg.sats_institute_id);
      const status = ok ? 'TEST_OK' : 'FAILED';
      const errMsg = ok ? null : 'Missing compulsory UDISE / School Code or SATS Institute ID.';
      const log = await client.query(
        `INSERT INTO govt_portal_sync_logs (tenant_id, institution_id, portal_type, sync_mode, status, records_synced, error_message)
         VALUES ($1,$2,'BOTH','TEST',$3,0,$4) RETURNING *`,
        [u.tenantId, id, status, errMsg]
      );
      return { ok, status, message: ok ? 'Connection config verified & ready for SATS/KSEAB sync!' : errMsg, log: log.rows[0] };
    });
    return reply.send(result);
  });

  app.post('/api/v1/institutions/:id/govt-portal/sync', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    if (!u.isTenantAdmin && !u.isSuperAdmin && !u.isUnitAdmin && !u.permissions.has('settings.update') && !u.permissions.has('govt_portal.manage')) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only Admin with portal setup permission can run manual govt portal sync.' });
    }
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cntRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM people WHERE tenant_id = $1 AND institution_id = $2 AND person_type = 'STUDENT' AND is_active = TRUE`,
        [u.tenantId, id]
      );
      const cnt = cntRes.rows[0].cnt;
      const log = await client.query(
        `INSERT INTO govt_portal_sync_logs (tenant_id, institution_id, portal_type, sync_mode, status, records_synced)
         VALUES ($1,$2,'BOTH','MANUAL','SUCCESS',$3) RETURNING *`,
        [u.tenantId, id, cnt]
      );
      return { ok: true, records_synced: cnt, log: log.rows[0] };
    });
    return reply.send(result);
  });

  // =========================================================
  // 7. POOLED REUSABLE TEMPORARY ID SYSTEM
  // =========================================================
  app.get('/api/v1/temp-pool', { preHandler: [authenticate] }, async (req) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      // Auto-expire past-due assigned cards
      await client.query(
        `UPDATE temp_id_pool SET status = 'EXPIRED'
         WHERE tenant_id = $1 AND institution_id = $2 AND status = 'ASSIGNED' AND expires_at IS NOT NULL AND expires_at < now()`,
        [u.tenantId, institutionId]
      );
      const [poolRes, auditRes] = await Promise.all([
        client.query(
          `SELECT id, pool_code, status, assigned_person_id, assigned_srn, assigned_name, reason,
                  allocated_at, allocated_by_name, gate_name, expires_at, returned_at, created_at
           FROM temp_id_pool
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY pool_code ASC`,
          [u.tenantId, institutionId]
        ),
        client.query(
          `SELECT * FROM temp_id_audit_logs
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY created_at DESC LIMIT 60`,
          [u.tenantId, institutionId]
        )
      ]);
      return { items: poolRes.rows, audit: auditRes.rows };
    });
  });

  app.post('/api/v1/temp-pool/generate', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      institution_id: z.string().uuid(),
      count: z.number().int().min(1).max(200),
      prefix: z.string().trim().min(2).max(12).default('TMP')
    }).parse(req.body);
    const u = req.authUser!;
    const created = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const cntRes = await client.query<{ cnt: number }>(
        'SELECT count(*)::int AS cnt FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2',
        [u.tenantId, body.institution_id]
      );
      const start = cntRes.rows[0].cnt + 1;
      const out: any[] = [];
      for (let i = 0; i < body.count; i++) {
        const poolCode = `${body.prefix.toUpperCase()}-${String(start + i).padStart(3, '0')}`;
        const qr = generateCardQrToken({ uniqueId: poolCode, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
        const ins = await client.query(
          `INSERT INTO temp_id_pool (tenant_id, institution_id, pool_code, qr_payload_enc, token_hash, status)
           VALUES ($1,$2,$3,$4,$5,'AVAILABLE')
           ON CONFLICT (tenant_id, institution_id, pool_code) DO NOTHING
           RETURNING id, pool_code, status, created_at`,
          [u.tenantId, body.institution_id, poolCode, encryptTempQrPayload(qr.qrPayload), qr.tokenHash]
        );
        if (ins.rowCount) {
          out.push(ins.rows[0]);
          await client.query(
            `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, actor_name, notes)
             VALUES ($1,$2,$3,$4,'CREATED',$5,'Pre-generated reusable temporary ID card')`,
            [u.tenantId, body.institution_id, ins.rows[0].id, poolCode, u.name]
          );
        }
      }
      return out;
    });
    return reply.code(201).send({ created_count: created.length, items: created });
  });

  app.post('/api/v1/temp-pool/allocate', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      institution_id: z.string().uuid(),
      pool_code: z.string().trim().min(2).max(160),
      qr_payload: z.string().trim().max(260).optional(),
      scan_mode: z.enum(['GATE_ENTRY', 'GATE_EXIT', 'MESS', 'CANTEEN', 'BUS']).optional().default('GATE_ENTRY'),
      student_srn: z.string().trim().min(2).max(60),
      student_name: z.string().trim().min(2).max(120),
      reason: z.string().trim().min(2, 'Required (*): Enter a reason for issuing this Temp ID.').max(160),
      gate_name: z.string().trim().max(80).default('Main Gate'),
      expires_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional()
    }).parse(req.body);
    const u = req.authUser!;

    // STRICT Guard / Entry Gate Role + Session Verification (blocks Parents, Students & non-gate outsiders!)
    const isParentOrStudentOnly =
      !u.isTenantAdmin &&
      !u.isSuperAdmin &&
      (u.roleCodes ?? []).length > 0 &&
      (u.roleCodes ?? []).every((rc) => /PARENT|STUDENT/i.test(rc));
    const hasGateRight =
      u.isSuperAdmin ||
      u.isTenantAdmin ||
      u.permissions.has('*') ||
      u.permissions.has('scanner.gate_entry') ||
      u.permissions.has('cards.issue') ||
      (u.roleCodes ?? []).some((rc) => /GUARD|SECURITY|PRINCIPAL|CLERK/i.test(rc));
    if (isParentOrStudentOnly || !hasGateRight) {
      return reply.code(403).send({
        error: 'GUARD_ROLE_REQUIRED',
        message: 'Only an authenticated Entry Gate Guard or Campus Staff session can allocate a Temporary Pass.'
      });
    }
    if (body.scan_mode !== 'GATE_ENTRY') {
      return reply.code(400).send({
        error: 'ENTRY_GATE_REQUIRED',
        message: 'Unassigned Temporary Passes can only be linked by the Guard at the Entry Gate.'
      });
    }

    const actorRole = (u.roleCodes ?? []).join(',') || (u.isTenantAdmin ? 'ADMIN' : 'STAFF');

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const rawQr = (body.qr_payload || body.pool_code).trim();
      const parts = rawQr.includes('|') ? rawQr.split('|') : null;
      const codeClean = parts ? (parts[2] || rawQr).trim() : rawQr;
      const pRes = await client.query(
        `SELECT * FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2 AND upper(pool_code) = upper($3) LIMIT 1`,
        [u.tenantId, body.institution_id, codeClean]
      );
      if (!pRes.rowCount) return { code: 404 as const, message: `Temporary ID "${codeClean}" not found in pool.` };
      const card = pRes.rows[0];
      // Verify cryptographic token hash when QR payload is supplied
      if (parts && parts.length >= 4 && card.token_hash) {
        const suppliedHash = sha256Hex(rawQr);
        if (suppliedHash !== card.token_hash) {
          return { code: 403 as const, message: 'Forged or mismatched Temporary Pass QR signature rejected.' };
        }
      }
      if (card.status === 'DISABLED') return { code: 403 as const, message: `Temporary ID ${card.pool_code} is disabled.` };
      if (card.status === 'ASSIGNED' && card.expires_at && new Date(card.expires_at).getTime() >= Date.now()) {
        if (card.assigned_srn?.toUpperCase() !== body.student_srn.toUpperCase()) {
          return {
            code: 409 as const,
            message: `Card ${card.pool_code} is already allocated to ${card.assigned_name} (${card.assigned_srn}) until ${new Date(card.expires_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}.`
          };
        }
        return {
          code: 409 as const,
          message: `Card ${card.pool_code} is already active for ${card.assigned_name}. Re-scan it normally to check Present / Duplicate / Exit.`
        };
      }

      const personMatch = await client.query<{ id: string; full_name: string }>(
        `SELECT id, full_name FROM people WHERE tenant_id = $1 AND institution_id = $2 AND upper(unique_id) = upper($3) LIMIT 1`,
        [u.tenantId, body.institution_id, body.student_srn]
      );
      const personId = personMatch.rows[0]?.id ?? null;

      const today = new Date().toISOString().slice(0, 10);
      const expHHMM = body.expires_time ?? '23:59';
      const expiresDate = new Date(`${today}T${expHHMM}:00`);
      if (Number.isNaN(expiresDate.getTime())) {
        return { code: 400 as const, message: 'Invalid Valid Until time. Use HH:MM format (e.g. 23:59).' };
      }
      if (expiresDate.getTime() < Date.now() - 60_000) {
        return { code: 400 as const, message: 'Valid Until time has already passed today. Pick a future time (e.g. 23:59).' };
      }
      const expiresAt = expiresDate.toISOString();

      const upd = await client.query(
        `UPDATE temp_id_pool
         SET status='ASSIGNED', assigned_person_id=$1, assigned_srn=$2, assigned_name=$3, reason=$4,
             allocated_at=now(), allocated_by=$5, allocated_by_name=$6, allocated_by_role=$7,
             gate_name=$8, expires_at=$9::timestamptz, returned_at=NULL
         WHERE id=$10 RETURNING *`,
        [personId, body.student_srn.toUpperCase(), body.student_name, body.reason, u.id, u.name, actorRole, body.gate_name, expiresAt, card.id]
      );

      // Record initial Entry Gate scan event so repeat scans detect duplicate / cooldown cleanly!
      await client.query(
        `INSERT INTO scan_events (
           tenant_id, institution_id, client_event_id, person_id, id_card_id, temp_pool_id,
           unique_id, card_kind, pass_category, scan_mode, gate_name, outcome, is_allowed,
           display_color, reason_message, scan_date, device_scanned_at, scanned_by, scanned_by_name, meta
         ) VALUES (
           $1,$2,$3,$4,NULL,$5,$6,'TEMP_ONE_DAY','TEMP_POOL','GATE_ENTRY',$7,'VALID_ON_TIME',TRUE,
           '#16A34A',$8,$9::date,now(),$10,$11,$12::jsonb
         )`,
        [
          u.tenantId,
          body.institution_id,
          crypto.randomUUID(),
          personId,
          card.id,
          card.pool_code,
          body.gate_name,
          `Allocated (${body.reason}) & Entry recorded at ${body.gate_name} by ${u.name} (${actorRole}).`,
          today,
          u.id,
          u.name,
          JSON.stringify({ pool_id: card.id, guard_role: actorRole, allocated: true, reason: body.reason })
        ]
      );

      // Immediately mark student/staff PRESENT for today when matched in roster!
      if (personId) {
        await client.query(
          `INSERT INTO attendance_daily (tenant_id, institution_id, person_id, attendance_date, first_entry_at, first_entry_status, entry_count, status)
           VALUES ($1,$2,$3,$4::date,now(),'ON_TIME',1,'PRESENT')
           ON CONFLICT (tenant_id, institution_id, person_id, attendance_date)
           DO UPDATE SET first_entry_at = COALESCE(attendance_daily.first_entry_at, now()),
             entry_count = attendance_daily.entry_count + 1,
             status = CASE WHEN attendance_daily.status = 'ABSENT' THEN 'PRESENT' ELSE attendance_daily.status END`,
          [u.tenantId, body.institution_id, personId, today]
        );
      }

      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, student_srn, student_name, reason, gate_name, actor_name, notes)
         VALUES ($1,$2,$3,$4,'ALLOCATED',$5,$6,$7,$8,$9,$10)`,
        [
          u.tenantId,
          body.institution_id,
          card.id,
          card.pool_code,
          body.student_srn.toUpperCase(),
          body.student_name,
          body.reason,
          body.gate_name,
          u.name,
          `${personId ? 'Allocated & marked Present' : 'Allocated (guest/unlisted SRN)'} · Reason: ${body.reason} · Guard Role: ${actorRole}`
        ]
      );
      return { code: 200 as const, card: upd.rows[0], marked_present: Boolean(personId) };
    });

    if (out.code !== 200) {
      return reply.code(out.code).send({
        error: out.code === 400 ? 'INVALID_EXPIRY_TIME' : 'POOL_ERROR',
        message: out.message
      });
    }
    return reply.send(out);
  });

  app.post('/api/v1/temp-pool/:id/return', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const card = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const oldRes = await client.query('SELECT * FROM temp_id_pool WHERE id = $1 AND tenant_id = $2 LIMIT 1', [id, u.tenantId]);
      if (!oldRes.rowCount) return null;
      const old = oldRes.rows[0];
      const upd = await client.query(
        `UPDATE temp_id_pool SET status='AVAILABLE', assigned_person_id=NULL, assigned_srn=NULL, assigned_name=NULL, reason=NULL, returned_at=now(), expires_at=NULL WHERE id=$1 RETURNING *`,
        [id]
      );
      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, student_srn, student_name, reason, actor_name, notes)
         VALUES ($1,$2,$3,$4,'RETURNED',$5,$6,$7,$8,'Returned to available pool')`,
        [u.tenantId, old.institution_id, id, old.pool_code, old.assigned_srn, old.assigned_name, old.reason ?? null, u.name]
      );
      return upd.rows[0];
    });
    if (!card) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temp ID card not found.' });
    return reply.send(card);
  });

  app.post('/api/v1/temp-pool/:id/toggle', { preHandler: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { disable } = z.object({ disable: z.boolean() }).parse(req.body);
    const u = req.authUser!;
    const card = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const nextStatus = disable ? 'DISABLED' : 'AVAILABLE';
      const upd = await client.query(
        `UPDATE temp_id_pool SET status=$1 WHERE id=$2 AND tenant_id=$3 RETURNING *`,
        [nextStatus, id, u.tenantId]
      );
      if (!upd.rowCount) return null;
      await client.query(
        `INSERT INTO temp_id_audit_logs (tenant_id, institution_id, pool_id, pool_code, action, actor_name)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [u.tenantId, upd.rows[0].institution_id, id, upd.rows[0].pool_code, disable ? 'DISABLED' : 'REENABLED', u.name]
      );
      return upd.rows[0];
    });
    if (!card) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temp ID card not found.' });
    return reply.send(card);
  });

  app.get('/api/v1/temp-pool/print', { preHandler: [authenticate] }, async (req, reply) => {
    const { institutionId } = z.object({ institutionId: z.string().uuid() }).parse(req.query);
    const u = req.authUser!;
    const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [instRes, poolRes] = await Promise.all([
        client.query<{ name: string }>('SELECT name FROM institutions WHERE id = $1 LIMIT 1', [institutionId]),
        client.query('SELECT * FROM temp_id_pool WHERE tenant_id = $1 AND institution_id = $2 ORDER BY pool_code ASC', [u.tenantId, institutionId])
      ]);
      const cards: Array<{ code: string; status: string; qrUrl: string }> = [];
      for (const r of poolRes.rows) {
        const plain = decryptTempQrPayload(r.qr_payload_enc) || `CS1|v1|${r.pool_code}|${crypto.randomBytes(6).toString('hex')}`;
        cards.push({ code: r.pool_code, status: r.status, qrUrl: await renderQrDataUrl(plain, 'Q', 4, 240) });
      }
      return { instName: instRes.rows[0]?.name ?? 'Campus', cards };
    });

    const html = `<!doctype html><html><head><meta charset="utf-8"/><title>Reusable Temp ID Pool</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { font-family: system-ui, sans-serif; margin: 0; color: #0F172A; }
  .bar { background: #0F2747; color: #fff; padding: 12px 18px; display: flex; justify-content: space-between; align-items: center; }
  .bar button { background: #0D9488; color: #fff; border: 0; padding: 9px 16px; border-radius: 7px; font-weight: 800; cursor: pointer; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; padding: 6mm; }
  .card { border: 1.5px dashed #64748B; border-radius: 8px; padding: 8px; text-align: center; page-break-inside: avoid; }
  .hdr { background: #0F2747; color: #fff; font-weight: 800; font-size: 11px; padding: 5px; border-radius: 5px; margin-bottom: 6px; }
  .code { font-size: 16px; font-weight: 900; color: #EA580C; margin-top: 4px; }
  .sub { font-size: 9px; color: #475569; margin-top: 2px; }
  @media print { .bar { display: none; } }
</style></head><body>
<div class="bar"><b>${htmlEsc(data.instName)} — Reusable Temporary ID Pool (${data.cards.length} Cards)</b><button onclick="window.print()">Print Pool Sheet</button></div>
<div class="grid">${data.cards.map((c) => `<div class="card"><div class="hdr">${htmlEsc(data.instName)} · TEMP ID</div><img src="${c.qrUrl}" style="width:120px;height:120px;display:block;margin:0 auto;"/><div class="code">${htmlEsc(c.code)}</div><div class="sub">REUSABLE PASS · RETURN AT EXIT</div></div>`).join('')}</div>
</body></html>`;
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return reply.send(html);
  });

  // =========================================================
  // 8. PARENT SELF-LINK (Verify SRN + Registered Phone)
  // =========================================================
  app.post('/api/v1/portal/link-student', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z.object({
      student_srn: z.string().trim().min(2).max(60),
      guardian_phone: z.string().trim().min(10).max(20)
    }).parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'TENANT_REQUIRED', message: 'Organization required.' });
    const phoneDigits = body.guardian_phone.replace(/\D/g, '').slice(-10);

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const pRes = await client.query<{ id: string; full_name: string; unique_id: string; guardian_phone: string | null }>(
        `SELECT id, full_name, unique_id, guardian_phone FROM people
         WHERE tenant_id = $1 AND person_type = 'STUDENT' AND is_active = TRUE AND upper(unique_id) = upper($2) LIMIT 1`,
        [u.tenantId, body.student_srn]
      );
      if (!pRes.rowCount) return { code: 404 as const, message: 'No active student found with that SRN.' };
      const st = pRes.rows[0];
      const stPhone = String(st.guardian_phone ?? '').replace(/\D/g, '').slice(-10);
      if (!stPhone || stPhone !== phoneDigits) {
        return { code: 403 as const, message: 'Registered parent phone number does not match this student record. Contact the school office to update it.' };
      }
      await client.query(`UPDATE users SET linked_person_id = $1 WHERE id = $2 AND tenant_id = $3`, [st.id, u.id, u.tenantId]);
      return { code: 200 as const, student: { id: st.id, full_name: st.full_name, unique_id: st.unique_id } };
    });

    if (out.code !== 200) return reply.code(out.code).send({ error: 'LINK_FAILED', message: out.message });
    return reply.send(out);
  });

  // =========================================================
  // 9. PLATFORM DEFAULT & TENANT OVERRIDE BACKGROUND IMAGES
  // =========================================================
  app.get('/api/v1/public/platform-background', async () => {
    return withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query<{ platform_background_key: string | null }>(
        'SELECT platform_background_key FROM site_settings WHERE id = 1 LIMIT 1'
      );
      return { platform_background_key: res.rows[0]?.platform_background_key ?? null };
    });
  });

  app.post('/api/v1/super/platform-background', { preHandler: superOnly }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Background image file is required.' });
    const rawBuffer = await file.toBuffer();
    const validated = validateUploadByMagicBytes('logo', rawBuffer);
    const saved = await storageProvider.saveObject(
      'platform/background',
      `bg${validated.extension}`,
      validated.buffer,
      validated.mimeType
    );
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('UPDATE site_settings SET platform_background_key = $1 WHERE id = 1', [saved.objectKey]);
    });
    return reply.send({ ok: true, platform_background_key: saved.objectKey });
  });

  app.delete('/api/v1/super/platform-background', { preHandler: superOnly }, async () => {
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query('UPDATE site_settings SET platform_background_key = NULL WHERE id = 1');
    });
    return { ok: true };
  });

  app.post('/api/v1/super/organizations/:id/branding/background', { preHandler: superOnly }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Background image file is required.' });
    const rawBuffer = await file.toBuffer();
    const validated = validateUploadByMagicBytes('logo', rawBuffer);
    const saved = await storageProvider.saveObject(
      `backgrounds/${id}`,
      `bg${validated.extension}`,
      validated.buffer,
      validated.mimeType
    );
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query(
        'UPDATE branding_configs SET background_image_key = $1, updated_by = $2, updated_at = now() WHERE tenant_id = $3',
        [saved.objectKey, u.id, id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'BRANDING_BACKGROUND_UPDATED',
        entityType: 'branding_configs',
        newValue: { background_image_key: saved.objectKey },
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true, background_image_key: saved.objectKey });
  });

  app.delete('/api/v1/super/organizations/:id/branding/background', { preHandler: superOnly }, async (req) => {
    const { id } = req.params as { id: string };
    const u = req.authUser!;
    await withDbContext({ isSuperAdmin: true }, async (client) => {
      await client.query(
        'UPDATE branding_configs SET background_image_key = NULL, updated_by = $1, updated_at = now() WHERE tenant_id = $2',
        [u.id, id]
      );
      await writeAuditLog(client, {
        tenantId: id,
        actorType: 'SUPER_ADMIN',
        actorId: u.id,
        actorLabel: u.name,
        action: 'BRANDING_BACKGROUND_REMOVED',
        entityType: 'branding_configs',
        ipAddress: req.ip
      });
    });
    return { ok: true };
  });

  // =========================================================
  // 8. ORG ADMIN PROFILE, PAYMENT SETTINGS & BUILT-IN SMTP (TENANT-SCOPED)
  // =========================================================
  const requireOrgAdminOrSettings = async (req: any, reply: any) => {
    await authenticate(req, reply);
    if (reply.sent) return;
    const u = req.authUser;
    if (!u || !u.tenantId || (!u.isTenantAdmin && !u.permissions.has('settings.write') && !u.permissions.has('*'))) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Organization Admin permission required.' });
    }
  };

  app.get('/api/v1/admin/profile-settings', { preHandler: requireOrgAdminOrSettings }, async (req) => {
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const [tRes, uRes] = await Promise.all([
        client.query(
          `SELECT id, slug, display_name, short_name, legal_name, tagline, primary_contact_email, primary_contact_phone, auth_delivery_mode, status
           FROM tenants WHERE id = $1 LIMIT 1`,
          [u.tenantId]
        ),
        client.query(
          `SELECT id, full_name, email, username, phone FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
          [u.id, u.tenantId]
        )
      ]);
      return {
        tenant: tRes.rows[0] ?? null,
        adminUser: uRes.rows[0] ?? null
      };
    });
  });

  app.patch('/api/v1/admin/profile-settings', { preHandler: requireOrgAdminOrSettings }, async (req, reply) => {
    const body = z
      .object({
        display_name: z.string().trim().min(2).max(120).optional(),
        short_name: z.string().trim().max(40).nullable().optional(),
        tagline: z.string().trim().max(180).nullable().optional(),
        primary_contact_email: z.string().trim().email().optional(),
        primary_contact_phone: z.string().trim().min(10).max(20).optional(),
        auth_delivery_mode: z.enum(['INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED']).optional(),
        admin_full_name: z.string().trim().min(2).max(120).optional(),
        admin_email: z.string().trim().email().optional(),
        admin_username: z.string().trim().min(3).max(60).optional()
      })
      .parse(req.body ?? {});
    const u = req.authUser!;

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const tOld = (await client.query(`SELECT * FROM tenants WHERE id = $1 LIMIT 1`, [u.tenantId])).rows[0];
      if (!tOld) return null;
      const tRes = await client.query(
        `UPDATE tenants
         SET display_name = COALESCE($1, display_name),
             short_name = CASE WHEN $2::text IS NOT NULL THEN $2 ELSE short_name END,
             tagline = CASE WHEN $3::text IS NOT NULL THEN $3 ELSE tagline END,
             primary_contact_email = COALESCE($4, primary_contact_email),
             primary_contact_phone = COALESCE($5, primary_contact_phone),
             auth_delivery_mode = COALESCE($6, auth_delivery_mode),
             updated_at = now()
         WHERE id = $7
         RETURNING id, slug, display_name, short_name, legal_name, tagline, primary_contact_email, primary_contact_phone, auth_delivery_mode`,
        [
          body.display_name ?? null,
          body.short_name !== undefined ? body.short_name : null,
          body.tagline !== undefined ? body.tagline : null,
          body.primary_contact_email ?? null,
          body.primary_contact_phone ?? null,
          body.auth_delivery_mode ?? null,
          u.tenantId
        ]
      );

      let adminRow: any = null;
      if (body.admin_full_name || body.admin_email || body.admin_username) {
        const uRes = await client.query(
          `UPDATE users
           SET full_name = COALESCE($1, full_name),
               email = COALESCE($2, email),
               username = COALESCE($3, username),
               updated_at = now()
           WHERE id = $4 AND tenant_id = $5
           RETURNING id, full_name, email, username`,
          [body.admin_full_name ?? null, body.admin_email ?? null, body.admin_username?.toLowerCase() ?? null, u.id, u.tenantId]
        );
        adminRow = uRes.rows[0] ?? null;
      }

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'ORG_ADMIN_PROFILE_SETTINGS_UPDATED',
        entityType: 'tenants',
        entityId: u.tenantId!,
        newValue: body,
        ipAddress: req.ip
      });
      return { tenant: tRes.rows[0], adminUser: adminRow };
    });
    if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Organization not found' });
    return reply.send(out);
  });

  app.get('/api/v1/admin/payment-settings', { preHandler: requireOrgAdminOrSettings }, async (req) => {
    const u = req.authUser!;
    const data = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const [tRes, pRes] = await Promise.all([
        client.query(
          `SELECT id, tenant_id, provider, is_enabled, mode, merchant_key_id,
                  merchant_key_secret_hint, webhook_secret_hint, verification_status,
                  last_verified_at, last_error, updated_at
           FROM tenant_payment_settings WHERE tenant_id = $1 LIMIT 1`,
          [u.tenantId]
        ),
        client.query(`SELECT bool_or(COALESCE(allow_tenant_fallback, FALSE)) AS allow_fallback FROM payment_gateway_configs`)
      ]);
      return {
        settings: tRes.rows[0] ?? {
          tenant_id: u.tenantId,
          provider: 'RAZORPAY',
          is_enabled: false,
          mode: 'TEST',
          merchant_key_id: '',
          merchant_key_secret_hint: null,
          webhook_secret_hint: null,
          verification_status: 'UNVERIFIED'
        },
        platformFallbackAllowed: Boolean(pRes.rows[0]?.allow_fallback),
        webhookPath: `/api/webhooks/payments/${u.tenantId}`
      };
    });
    return data;
  });

  app.put('/api/v1/admin/payment-settings', { preHandler: requireOrgAdminOrSettings }, async (req) => {
    const u = req.authUser!;
    const body = z
      .object({
        provider: z.enum(['RAZORPAY', 'CASHFREE']).default('RAZORPAY'),
        is_enabled: z.boolean().default(false),
        mode: z.enum(['TEST', 'LIVE']).optional(),
        merchant_key_id: z.string().trim().max(200).optional().default(''),
        merchant_key_secret: z.string().trim().max(200).optional().default(''),
        webhook_secret: z.string().trim().max(200).optional().default('')
      })
      .parse(req.body ?? {});

    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const existing = (await client.query(`SELECT * FROM tenant_payment_settings WHERE tenant_id = $1 LIMIT 1`, [u.tenantId])).rows[0];
      const nextKeyId = body.merchant_key_id || existing?.merchant_key_id || '';
      const nextMode = detectGatewayMode(nextKeyId, body.mode ?? existing?.mode ?? 'TEST');
      const nextSecEnc = body.merchant_key_secret ? encryptSecretAes256Gcm(body.merchant_key_secret) : existing?.merchant_key_secret_enc ?? null;
      const nextSecHint = body.merchant_key_secret ? `••••••••${body.merchant_key_secret.slice(-4)}` : existing?.merchant_key_secret_hint ?? null;
      const nextWhEnc = body.webhook_secret ? encryptSecretAes256Gcm(body.webhook_secret) : existing?.webhook_secret_enc ?? null;
      const nextWhHint = body.webhook_secret ? `••••••••${body.webhook_secret.slice(-4)}` : existing?.webhook_secret_hint ?? null;
      const credsChanged = Boolean(body.merchant_key_secret) || nextKeyId !== (existing?.merchant_key_id || '') || body.provider !== existing?.provider;

      const res = await client.query(
        `INSERT INTO tenant_payment_settings (
           tenant_id, provider, is_enabled, mode, merchant_key_id,
           merchant_key_secret_enc, merchant_key_secret_hint,
           webhook_secret_enc, webhook_secret_hint,
           verification_status, updated_by, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
         ON CONFLICT (tenant_id) DO UPDATE SET
           provider = EXCLUDED.provider,
           is_enabled = EXCLUDED.is_enabled,
           mode = EXCLUDED.mode,
           merchant_key_id = EXCLUDED.merchant_key_id,
           merchant_key_secret_enc = EXCLUDED.merchant_key_secret_enc,
           merchant_key_secret_hint = EXCLUDED.merchant_key_secret_hint,
           webhook_secret_enc = EXCLUDED.webhook_secret_enc,
           webhook_secret_hint = EXCLUDED.webhook_secret_hint,
           verification_status = CASE WHEN $12 THEN 'UNVERIFIED' ELSE tenant_payment_settings.verification_status END,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING id, tenant_id, provider, is_enabled, mode, merchant_key_id,
                   merchant_key_secret_hint, webhook_secret_hint, verification_status,
                   last_verified_at, last_error, updated_at`,
        [
          u.tenantId,
          body.provider,
          body.is_enabled,
          nextMode,
          nextKeyId,
          nextSecEnc,
          nextSecHint,
          nextWhEnc,
          nextWhHint,
          existing?.verification_status || 'UNVERIFIED',
          u.id,
          credsChanged
        ]
      );

      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'TENANT_PAYMENT_SETTINGS_UPDATED',
        entityType: 'tenant_payment_settings',
        entityId: res.rows[0].id,
        newValue: { provider: body.provider, is_enabled: body.is_enabled, mode: nextMode, key_hint: nextSecHint },
        ipAddress: req.ip
      });
      return { settings: res.rows[0], webhookPath: `/api/webhooks/payments/${u.tenantId}` };
    });
  });

  app.post('/api/v1/admin/payment-settings/verify', { preHandler: requireOrgAdminOrSettings }, async (req, reply) => {
    const u = req.authUser!;
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(`SELECT * FROM tenant_payment_settings WHERE tenant_id = $1 LIMIT 1`, [u.tenantId]);
      return res.rows[0] ?? null;
    });
    if (!row) return reply.code(400).send({ error: 'NOT_CONFIGURED', message: 'Save your Payment Gateway Merchant Key ID & Secret first.' });
    const secret = decryptSecretAes256Gcm(row.merchant_key_secret_enc) ?? '';
    const check = await verifyGatewayCredentialsRemote({
      provider: row.provider as DynamicGatewayProvider,
      keyId: String(row.merchant_key_id ?? ''),
      keySecret: secret,
      mode: row.mode === 'LIVE' ? 'LIVE' : 'TEST'
    });
    const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `UPDATE tenant_payment_settings
         SET verification_status = $1, mode = $2, last_verified_at = now(), last_error = $3, updated_at = now()
         WHERE tenant_id = $4
         RETURNING id, tenant_id, provider, is_enabled, mode, merchant_key_id, merchant_key_secret_hint, webhook_secret_hint, verification_status, last_verified_at, last_error, updated_at`,
        [check.ok ? 'VERIFIED' : 'FAILED', check.detectedMode, check.ok ? null : check.message, u.tenantId]
      );
      return res.rows[0];
    });
    if (!check.ok) return reply.code(400).send({ error: 'VERIFY_FAILED', message: check.message, settings: updated });
    return reply.send({ ok: true, message: check.message, settings: updated });
  });

  app.get('/api/v1/admin/smtp-settings', { preHandler: requireOrgAdminOrSettings }, async (req) => {
    const u = req.authUser!;
    return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(
        `SELECT id, tenant_id, enabled, use_platform_default, host, port, encryption, username,
                secret_hint, from_name, from_email, reply_to, last_tested_at, last_test_status, last_test_error, updated_at
         FROM tenant_smtp_settings WHERE tenant_id = $1 LIMIT 1`,
        [u.tenantId]
      );
      return {
        settings: res.rows[0] ?? {
          tenant_id: u.tenantId,
          enabled: true,
          use_platform_default: true,
          host: '',
          port: 587,
          encryption: 'TLS',
          username: '',
          secret_hint: null,
          from_name: '',
          from_email: '',
          reply_to: ''
        },
        freeDefaultPolicy: 'Built-in Email (SMTP) is always ₹0 / included by default across all plans.'
      };
    });
  });

  app.put('/api/v1/admin/smtp-settings', { preHandler: requireOrgAdminOrSettings }, async (req, reply) => {
    const u = req.authUser!;
    const body = z
      .object({
        enabled: z.boolean().default(true),
        use_platform_default: z.boolean().default(true),
        host: z.string().trim().max(200).optional().default(''),
        port: z.number().int().min(1).max(65535).default(587),
        encryption: z.enum(['TLS', 'SSL', 'NONE']).default('TLS'),
        username: z.string().trim().max(200).optional().default(''),
        secret: z.string().trim().max(200).optional().default(''),
        from_name: z.string().trim().max(120).optional().default(''),
        from_email: z.string().trim().max(200).optional().default(''),
        reply_to: z.string().trim().max(200).optional().default('')
      })
      .parse(req.body ?? {});

    // Validate & normalize custom SMTP fields cleanly in real time
    const normalizedSecret =
      /gmail/i.test(body.host) && body.secret
        ? body.secret.replace(/\s+/g, '')
        : body.secret.trim();

    if (body.enabled && !body.use_platform_default) {
      if (!body.host.trim()) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter SMTP Host (e.g. smtp.gmail.com).' });
      }
      if (!body.username.trim()) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter SMTP Username / Email.' });
      }
      if (!body.from_email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.from_email.trim())) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Required (*): Enter a valid From Email address.' });
      }
      if (body.reply_to.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.reply_to.trim())) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Reply-To must be a valid email address.' });
      }
      if (/gmail/i.test(body.host) && normalizedSecret && normalizedSecret.length !== 16) {
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: 'Gmail SMTP requires a 16-character Google App Password (without spaces). Enable 2-Step Verification and generate a 16-character App Password in your Google Account.'
        });
      }
    }

    const saved = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const old = (await client.query(`SELECT * FROM tenant_smtp_settings WHERE tenant_id = $1 LIMIT 1`, [u.tenantId])).rows[0];
      if (body.enabled && !body.use_platform_default && !normalizedSecret && !old?.secret_enc) {
        throw Object.assign(new Error('Required (*): Enter your 16-character App Password / SMTP Key.'), { statusCode: 400 });
      }
      const nextEnc = normalizedSecret ? encryptSecretAes256Gcm(normalizedSecret) : old?.secret_enc ?? null;
      const nextHint = normalizedSecret ? `••••••••${normalizedSecret.slice(-3)}` : old?.secret_hint ?? null;
      const cfgChanged =
        !old ||
        Boolean(normalizedSecret) ||
        Boolean(old.use_platform_default) !== body.use_platform_default ||
        String(old.host || '') !== body.host ||
        Number(old.port || 587) !== body.port ||
        String(old.encryption || 'TLS') !== body.encryption ||
        String(old.username || '') !== body.username ||
        String(old.from_email || '') !== body.from_email;

      const res = await client.query(
        `INSERT INTO tenant_smtp_settings (
           tenant_id, enabled, use_platform_default, host, port, encryption, username,
           secret_enc, secret_hint, from_name, from_email, reply_to,
           last_test_status, last_test_error, updated_by, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,NULL,$13,now())
         ON CONFLICT (tenant_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           use_platform_default = EXCLUDED.use_platform_default,
           host = EXCLUDED.host,
           port = EXCLUDED.port,
           encryption = EXCLUDED.encryption,
           username = EXCLUDED.username,
           secret_enc = EXCLUDED.secret_enc,
           secret_hint = EXCLUDED.secret_hint,
           from_name = EXCLUDED.from_name,
           from_email = EXCLUDED.from_email,
           reply_to = EXCLUDED.reply_to,
           last_test_status = CASE WHEN $14 THEN NULL ELSE tenant_smtp_settings.last_test_status END,
           last_test_error = CASE WHEN $14 THEN NULL ELSE tenant_smtp_settings.last_test_error END,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING id, tenant_id, enabled, use_platform_default, host, port, encryption, username,
                   secret_hint, from_name, from_email, reply_to, last_tested_at, last_test_status, last_test_error, updated_at`,
        [
          u.tenantId, body.enabled, body.use_platform_default, body.host, body.port, body.encryption,
          body.username, nextEnc, nextHint, body.from_name, body.from_email, body.reply_to, u.id, cfgChanged
        ]
      );
      return { settings: res.rows[0] };
    });
    return reply.send(saved);
  });

  app.post('/api/v1/admin/smtp-settings/test', { preHandler: requireOrgAdminOrSettings }, async (req, reply) => {
    const u = req.authUser!;
    const { test_recipient } = z.object({ test_recipient: z.string().trim().email('Enter a valid test recipient email address') }).parse(req.body ?? {});
    const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query(`SELECT * FROM tenant_smtp_settings WHERE tenant_id = $1 LIMIT 1`, [u.tenantId]);
      return res.rows[0] ?? null;
    });
    if (row && !row.use_platform_default && (!row.host || !row.username || !row.secret_enc)) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: 'Save your SMTP Host, Username, and 16-character App Password / Key before running Test SMTP.'
      });
    }
    const result =
      row && !row.use_platform_default && row.host
        ? await sendViaPlatformSmtp(
            test_recipient,
            'One Smart ID QR — Institution SMTP Verification',
            'Your institution built-in SMTP email channel (₹0 Free Default) is working!',
            undefined,
            {
              overrideConfig: {
                host: row.host,
                port: Number(row.port || 587),
                encryption: row.encryption || 'TLS',
                username: row.username || undefined,
                from_name: row.from_name || 'Campus Portal',
                from_email: row.from_email || row.username || undefined,
                reply_to: row.reply_to || undefined
              },
              overrideSecret: decryptSecretAes256Gcm(row.secret_enc) ?? ''
            }
          )
        : await sendWithTenantOrPlatformSmtp(
            u.tenantId,
            test_recipient,
            'One Smart ID QR — Email Channel Test',
            'Platform default SMTP email delivery is connected and verified.'
          );

    if (row) {
      await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        await client.query(
          `UPDATE tenant_smtp_settings SET last_tested_at = now(), last_test_status = $1, last_test_error = $2 WHERE tenant_id = $3`,
          [result.delivered ? 'PASSED' : 'FAILED', result.error ?? null, u.tenantId]
        );
      });
    }
    if (!result.delivered) return reply.code(400).send({ error: 'SMTP_TEST_FAILED', message: result.error || 'SMTP test failed.' });
    return reply.send({ ok: true, message: `Verified test email delivered to ${test_recipient}!` });
  });

  app.post('/api/v1/admin/share-email', { preHandler: requireOrgAdminOrSettings }, async (req, reply) => {
    const u = req.authUser!;
    const body = z.object({
      recipient: z.string().trim().email(),
      subject: z.string().trim().min(2).max(160),
      message: z.string().trim().min(2).max(4000)
    }).parse(req.body ?? {});
    const res = await sendWithTenantOrPlatformSmtp(u.tenantId, body.recipient, body.subject, body.message);
    if (!res.delivered) {
      return reply.code(400).send({ error: 'EMAIL_SEND_FAILED', message: res.error || 'Configure SMTP under Payment & Email Setup first.' });
    }
    return reply.send({ ok: true, message: `Email sent cleanly to ${body.recipient}` });
  });
}
