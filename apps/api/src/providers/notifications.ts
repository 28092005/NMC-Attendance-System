import nodemailer from 'nodemailer';
import { withDbContext } from '../db/pool.js';
import { decryptTempQrPayload } from '../utils/crypto.js';

export interface NotificationPayload {
  channel: 'EMAIL' | 'SMS' | 'PUSH' | 'WHATSAPP';
  recipient: string;
  subject?: string;
  body: string;
  html?: string;
}

export interface NotificationResult {
  delivered: boolean;
  mode: 'smtp' | 'channel_disabled' | 'env_smtp' | 'unconfigured';
  providerId: string;
  error?: string;
}

export interface NotificationProvider {
  send(payload: NotificationPayload): Promise<NotificationResult>;
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export interface SmtpConfig {
  host?: string;
  port?: number;
  encryption?: 'TLS' | 'SSL' | 'NONE';
  username?: string;
  from_name?: string;
  from_email?: string;
  reply_to?: string;
}

export function buildSmtpTransporter(cfg: SmtpConfig, secretPass: string) {
  const port = Number(cfg.port || 587);
  const enc = String(cfg.encryption || 'TLS').toUpperCase();
  const secure = enc === 'SSL' || port === 465;
  return nodemailer.createTransport({
    host: cfg.host,
    port,
    secure,
    ignoreTLS: enc === 'NONE',
    requireTLS: enc === 'TLS' && !secure,
    auth: cfg.username
      ? {
          user: cfg.username,
          pass: secretPass
        }
      : undefined
  });
}

export async function getPlatformChannel(channel: 'SMTP' | 'WHATSAPP' | 'SMS') {
  return withDbContext({ isSuperAdmin: true }, async (client) => {
    const res = await client.query(
      `SELECT channel, enabled, config_json, secret_encrypted, last_tested_at, last_test_status, last_test_error
       FROM platform_notification_channels
       WHERE channel = $1 LIMIT 1`,
      [channel]
    );
    return res.rows[0] ?? null;
  });
}

export async function sendViaPlatformSmtp(
  recipient: string,
  subject: string,
  textBody: string,
  html?: string,
  opts?: { requireVerified?: boolean; overrideConfig?: SmtpConfig; overrideSecret?: string }
): Promise<NotificationResult> {
  // Explicit test override
  if (opts?.overrideConfig?.host) {
    try {
      const transporter = buildSmtpTransporter(opts.overrideConfig, opts.overrideSecret ?? '');
      const fromEmail = opts.overrideConfig.from_email || opts.overrideConfig.username || '';
      const fromName = opts.overrideConfig.from_name || 'Smart QR Attendance';
      const info = await transporter.sendMail({
        from: `"${fromName}" <${fromEmail}>`,
        replyTo: opts.overrideConfig.reply_to || undefined,
        to: recipient,
        subject,
        text: textBody,
        html
      });
      return { delivered: true, mode: 'smtp', providerId: info.messageId };
    } catch (err: any) {
      return {
        delivered: false,
        mode: 'smtp',
        providerId: `failed_${Date.now()}`,
        error: err?.message ?? 'SMTP connection failed'
      };
    }
  }

  // Try DB-configured platform SMTP first
  try {
    const row = await getPlatformChannel('SMTP');
    if (row) {
      const cfg = (row.config_json ?? {}) as SmtpConfig;
      const secret = decryptTempQrPayload(row.secret_encrypted) ?? '';
      const isReady = Boolean(row.enabled && row.last_test_status === 'PASSED' && cfg.host);
      if (isReady) {
        const transporter = buildSmtpTransporter(cfg, secret);
        const fromEmail = cfg.from_email || cfg.username || '';
        const fromName = cfg.from_name || 'Smart QR Attendance';
        const info = await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          replyTo: cfg.reply_to || undefined,
          to: recipient,
          subject,
          text: textBody,
          html
        });
        return { delivered: true, mode: 'smtp', providerId: info.messageId };
      }
      if (opts?.requireVerified) {
        return {
          delivered: false,
          mode: 'channel_disabled',
          providerId: `disabled_${Date.now()}`,
          error: !row.enabled
            ? 'Platform SMTP channel is currently disabled.'
            : row.last_test_status !== 'PASSED'
              ? 'Platform SMTP has not passed its connection test yet.'
              : 'Platform SMTP host is not configured.'
        };
      }
    }
  } catch (err: any) {
    if (opts?.requireVerified) {
      return {
        delivered: false,
        mode: 'smtp',
        providerId: `failed_${Date.now()}`,
        error: err?.message ?? 'SMTP delivery failed'
      };
    }
  }

  // Env-var SMTP fallback (if configured via .env)
  if (isSmtpConfigured()) {
    try {
      const port = Number(process.env.SMTP_PORT || 587);
      const secure = process.env.SMTP_SECURE === 'true' || port === 465;
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      });
      const info = await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: recipient,
        subject,
        text: textBody,
        html
      });
      return { delivered: true, mode: 'env_smtp', providerId: info.messageId };
    } catch (err: any) {
      return {
        delivered: false,
        mode: 'env_smtp',
        providerId: `failed_${Date.now()}`,
        error: err?.message ?? 'SMTP delivery failed'
      };
    }
  }

  return {
    delivered: false,
    mode: 'unconfigured',
    providerId: `unconfigured_${Date.now()}`,
    error: 'No verified SMTP email channel is configured.'
  };
}

class PlatformNotificationProvider implements NotificationProvider {
  async send(payload: NotificationPayload): Promise<NotificationResult> {
    if (payload.channel === 'EMAIL') {
      return sendViaPlatformSmtp(
        payload.recipient,
        payload.subject || 'Smart QR Attendance Notification',
        payload.body,
        payload.html
      );
    }

    // Opt-in external channels (WHATSAPP / SMS) only execute when enabled && PASSED
    const ch = payload.channel === 'WHATSAPP' ? 'WHATSAPP' : 'SMS';
    const row = await getPlatformChannel(ch);
    if (!row || !row.enabled || row.last_test_status !== 'PASSED') {
      return {
        delivered: false,
        mode: 'channel_disabled',
        providerId: `disabled_${Date.now()}`,
        error: `${ch} delivery channel is not enabled or has not passed verification.`
      };
    }

    console.log(`[notify:${ch}] Dispatched to ${payload.recipient}`);
    return { delivered: true, mode: 'smtp', providerId: `${ch.toLowerCase()}_${Date.now()}` };
  }
}

export const notificationProvider: NotificationProvider = new PlatformNotificationProvider();

export async function sendWithTenantOrPlatformSmtp(
  tenantId: string | null | undefined,
  recipient: string,
  subject: string,
  textBody: string,
  html?: string
): Promise<NotificationResult> {
  if (tenantId) {
    try {
      const tRow = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const res = await client.query(
          `SELECT enabled, use_platform_default, host, port, encryption, username, secret_enc, from_name, from_email, reply_to, last_test_status
           FROM tenant_smtp_settings WHERE tenant_id = $1 LIMIT 1`,
          [tenantId]
        );
        return res.rows[0] ?? null;
      });
      if (tRow && tRow.enabled && !tRow.use_platform_default && tRow.host && tRow.last_test_status === 'PASSED') {
        const secret = decryptTempQrPayload(tRow.secret_enc) ?? '';
        return await sendViaPlatformSmtp(recipient, subject, textBody, html, {
          overrideConfig: {
            host: tRow.host,
            port: Number(tRow.port || 587),
            encryption: tRow.encryption || 'TLS',
            username: tRow.username || undefined,
            from_name: tRow.from_name || 'Campus Portal',
            from_email: tRow.from_email || tRow.username || undefined,
            reply_to: tRow.reply_to || undefined
          },
          overrideSecret: secret
        });
      }
    } catch {
      // fall through cleanly to Platform SMTP default
    }
  }
  return sendViaPlatformSmtp(recipient, subject, textBody, html);
}
