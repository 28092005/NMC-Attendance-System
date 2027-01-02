import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  adminResetPasswordSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  pinSetSchema,
  pinVerifySchema,
  resetPasswordSchema
} from '@campus/shared';
import { env } from '../../config/env.js';
import { withDbContext } from '../../db/pool.js';
import { authenticate, requirePermission } from '../../plugins/auth.js';
import { isSmtpConfigured, notificationProvider, sendWithTenantOrPlatformSmtp } from '../../providers/notifications.js';
import { writeAuditLog } from '../../utils/audit.js';
import {
  generateOpaqueToken,
  hashSecret,
  sha256Hex,
  signAccessToken,
  verifySecret
} from '../../utils/crypto.js';
import { generateSixDigitOtp, generateTemporaryPassword, validatePasswordStrength } from '../../utils/passwordPolicy.js';

export function registerAuthRoutes(app: FastifyInstance): void {
  // Unified Login (works for Platform Owners AND Tenant Users from ONE screen on Phone + Web)
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const trimmedSlug = body.tenantSlug?.trim() || '';
    const trimmedIdentifier = body.identifier.trim();

    // Helper: authenticate against platform_users (SUPER_ADMIN)
    const trySuperAdminLogin = async () => {
      return withDbContext({ isSuperAdmin: true }, async (client) => {
        const res = await client.query<{
          id: string;
          email: string;
          password_hash: string;
          full_name: string;
          is_active: boolean;
          failed_login_attempts: number;
          locked_until: Date | null;
        }>('SELECT * FROM platform_users WHERE lower(email) = lower($1)', [trimmedIdentifier]);

        if (!res.rowCount) return null; // Not a platform owner
        const admin = res.rows[0];
        if (!admin.is_active) return { code: 401 as const, error: 'Invalid credentials' };
        if (admin.locked_until && admin.locked_until > new Date()) {
          return { code: 429 as const, error: 'Account temporarily locked. Try again later.' };
        }

        const ok = await verifySecret(admin.password_hash, body.password);
        if (!ok) {
          const attempts = admin.failed_login_attempts + 1;
          await client.query(
            `UPDATE platform_users
             SET failed_login_attempts = $1,
                 locked_until = CASE WHEN $1 >= 5 THEN now() + interval '15 minutes' ELSE NULL END
             WHERE id = $2`,
            [attempts, admin.id]
          );
          return { code: 401 as const, error: 'Invalid credentials' };
        }

        await client.query(
          'UPDATE platform_users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
          [admin.id]
        );

        const refreshRaw = generateOpaqueToken(32);
        await client.query(
          `INSERT INTO refresh_tokens (platform_user_id, token_hash, platform, expires_at)
           VALUES ($1, $2, $3, now() + ($4 || ' days')::interval)`,
          [admin.id, sha256Hex(refreshRaw), body.platform, env.REFRESH_TOKEN_TTL_DAYS]
        );

        await writeAuditLog(client, {
          actorType: 'SUPER_ADMIN',
          actorId: admin.id,
          actorLabel: admin.email,
          action: 'SUPER_ADMIN_LOGIN',
          entityType: 'platform_users',
          entityId: admin.id,
          ipAddress: req.ip
        });

        const accessToken = await signAccessToken({
          sub: admin.id,
          actorType: 'SUPER_ADMIN',
          tenantId: null,
          isTenantAdmin: false,
          isSuperAdmin: true,
          platform: body.platform,
          name: admin.full_name
        });

        return {
          code: 200 as const,
          data: {
            accessToken,
            refreshToken: refreshRaw,
            user: {
              id: admin.id,
              fullName: admin.full_name,
              email: admin.email,
              actorType: 'SUPER_ADMIN',
              isSuperAdmin: true,
              isTenantAdmin: false,
              tenantId: null,
              mustChangePassword: false,
              permissions: ['*'],
              allowedScreens: ['*']
            }
          }
        };
      });
    };

    if (body.loginAsSuperAdmin) {
      const result = await trySuperAdminLogin();
      if (!result || result.code !== 200) {
        return reply
          .code(result?.code ?? 401)
          .send({ error: 'AUTH_FAILED', message: result?.error ?? 'Invalid credentials' });
      }
      return reply.send(result.data);
    }

    // Unified flow: if no workspace slug was entered, check platform_users first, then unique email/username match
    let resolvedTenantSlug = trimmedSlug;
    if (!resolvedTenantSlug) {
      const superResult = await trySuperAdminLogin();
      if (superResult) {
        if (superResult.code !== 200) {
          return reply.code(superResult.code).send({ error: 'AUTH_FAILED', message: superResult.error });
        }
        return reply.send(superResult.data);
      }

      const matches = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const m = await client.query<{ slug: string }>(
          `SELECT DISTINCT t.slug
           FROM users u
           JOIN tenants t ON t.id = u.tenant_id
           WHERE (lower(u.email) = lower($1) OR lower(u.username) = lower($1))
             AND u.is_active = TRUE`,
          [trimmedIdentifier]
        );
        return m.rows.map((r) => r.slug);
      });

      if (matches.length === 1) {
        resolvedTenantSlug = matches[0];
      } else if (matches.length > 1) {
        // Disambiguate automatically by checking password so users never get asked for a workspace slug unless password also collides
        const slugMatches = await withDbContext({ isSuperAdmin: true }, async (client) => {
          const candidates = await client.query<{ slug: string; password_hash: string }>(
            `SELECT t.slug, u.password_hash
             FROM users u
             JOIN tenants t ON t.id = u.tenant_id
             WHERE (lower(u.email) = lower($1) OR lower(u.username) = lower($1))
               AND u.is_active = TRUE
               AND t.status <> 'SUSPENDED'`,
            [trimmedIdentifier]
          );
          const matched: string[] = [];
          for (const c of candidates.rows) {
            if (await verifySecret(c.password_hash, body.password)) {
              matched.push(c.slug);
            }
          }
          return Array.from(new Set(matched));
        });
        if (slugMatches.length === 1) {
          resolvedTenantSlug = slugMatches[0];
        } else if (slugMatches.length > 1) {
          return reply.code(400).send({
            error: 'WORKSPACE_REQUIRED',
            message: 'Multiple organizations match this email/username and password. Please enter your Workspace Slug.'
          });
        } else {
          return reply.code(401).send({ error: 'AUTH_FAILED', message: 'Invalid credentials' });
        }
      } else {
        return reply.code(401).send({ error: 'AUTH_FAILED', message: 'Invalid credentials' });
      }
    }

    const tenantLookup = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const t = await client.query<{
        id: string;
        slug: string;
        display_name: string;
        short_name: string | null;
        tagline: string | null;
        status: string;
        hold_reason: string | null;
        require_access_code: boolean;
        access_code_hash: string | null;
        access_code_unlocked_at: Date | null;
      }>(
        'SELECT id, slug, display_name, short_name, tagline, status, hold_reason, require_access_code, access_code_hash, access_code_unlocked_at FROM tenants WHERE lower(slug) = lower($1)',
        [resolvedTenantSlug]
      );
      return t.rows[0] ?? null;
    });

    if (!tenantLookup) {
      return reply.code(401).send({ error: 'AUTH_FAILED', message: 'Invalid workspace or credentials' });
    }
    if (tenantLookup.status === 'HOLD') {
      return reply.code(403).send({
        error: 'TENANT_ON_HOLD',
        message: tenantLookup.hold_reason
          ? `Organization access is currently ON HOLD: ${tenantLookup.hold_reason}. Contact Platform Support.`
          : 'Organization access is currently ON HOLD. Contact Platform Support.'
      });
    }
    if (tenantLookup.status === 'SUSPENDED') {
      return reply.code(403).send({ error: 'TENANT_SUSPENDED', message: 'Workspace is suspended. Contact platform support.' });
    }
    if (tenantLookup.status === 'ONBOARDING') {
      const unpaidInv = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const inv = await client.query<{ invoice_number: string; payment_link_token: string | null; amount_paise: number }>(
          `SELECT invoice_number, payment_link_token, amount_paise
           FROM invoices
           WHERE tenant_id = $1 AND status IN ('ISSUED', 'OVERDUE')
           ORDER BY created_at DESC LIMIT 1`,
          [tenantLookup.id]
        );
        return inv.rows[0] ?? null;
      });
      return reply.code(403).send({
        error: 'PAYMENT_REQUIRED',
        paymentUrl: unpaidInv?.payment_link_token ? `/pay?token=${unpaidInv.payment_link_token}` : null,
        invoiceNumber: unpaidInv?.invoice_number ?? null,
        amountInr: unpaidInv ? Math.round(Number(unpaidInv.amount_paise ?? 0) / 100) : null,
        message: unpaidInv?.payment_link_token
          ? `Payment required (${unpaidInv.invoice_number} — ₹${Math.round(Number(unpaidInv.amount_paise ?? 0) / 100).toLocaleString('en-IN')}) to unlock portal access.`
          : 'Workspace is awaiting initial plan payment. Please complete checkout via your Payment Link or contact Platform Admin.'
      });
    }

    // Code-gated Free Trial / New Organization portal unlock check
    if (tenantLookup.require_access_code && !tenantLookup.access_code_unlocked_at) {
      const providedCode = (body.accessCode ?? '').trim().toUpperCase();
      if (!providedCode) {
        return reply.code(403).send({
          error: 'ACCESS_CODE_REQUIRED',
          message: 'Enter the Access Code issued by the Platform Admin to unlock this workspace portal.'
        });
      }
      const providedHash = sha256Hex(`${tenantLookup.id}:${providedCode}`);
      if (!tenantLookup.access_code_hash || providedHash !== tenantLookup.access_code_hash) {
        return reply.code(403).send({
          error: 'INVALID_ACCESS_CODE',
          message: 'Invalid Access Code. Please verify the code shared by the Platform Admin.'
        });
      }
      await withDbContext({ isSuperAdmin: true }, async (client) => {
        await client.query('UPDATE tenants SET access_code_unlocked_at = now() WHERE id = $1', [tenantLookup.id]);
      });
    }

    const outcome = await withDbContext({ tenantId: tenantLookup.id }, async (client) => {
      const res = await client.query<{
        id: string;
        email: string | null;
        username: string;
        password_hash: string;
        full_name: string;
        is_tenant_admin: boolean;
        is_active: boolean;
        must_change_password: boolean;
        temp_password_expires_at: Date | null;
        failed_login_attempts: number;
        locked_until: Date | null;
      }>(
        `SELECT * FROM users
         WHERE tenant_id = $1 AND (lower(username) = lower($2) OR lower(email) = lower($2))
         LIMIT 1`,
        [tenantLookup.id, body.identifier.trim()]
      );

      if (!res.rowCount || !res.rows[0].is_active) {
        return { code: 401 as const, error: 'Invalid credentials' };
      }

      const user = res.rows[0];
      if (user.locked_until && user.locked_until > new Date()) {
        return { code: 429 as const, error: 'Account temporarily locked due to failed attempts.' };
      }
      if (user.must_change_password && user.temp_password_expires_at && user.temp_password_expires_at < new Date()) {
        return {
          code: 401 as const,
          error: 'Temporary password has expired (72-hour limit). Ask your administrator to regenerate one.'
        };
      }

      const ok = await verifySecret(user.password_hash, body.password);
      if (!ok) {
        const attempts = user.failed_login_attempts + 1;
        await client.query(
          `UPDATE users
           SET failed_login_attempts = $1,
               locked_until = CASE WHEN $1 >= 5 THEN now() + interval '15 minutes' ELSE NULL END
           WHERE id = $2`,
          [attempts, user.id]
        );
        return { code: 401 as const, error: 'Invalid credentials' };
      }

      // Check platform access for non-admin roles
      let permissions = ['*'];
      let allowedScreens = ['*'];
      let allowedPlatforms = ['WEB', 'MOBILE'];
      let roleCodes: string[] = user.is_tenant_admin ? ['TENANT_ADMIN'] : [];
      let defaultScreen: string | null = user.is_tenant_admin ? 'admin.dashboard' : null;
      let activeSubClasses: string[] = [];

      if (!user.is_tenant_admin) {
        const subRes = await client.query<{ class_section: string }>(
          `SELECT DISTINCT class_section FROM (
             SELECT class_section
             FROM staff_leave_requests
             WHERE tenant_id = $1 AND substitute_user_id = $2 AND status = 'APPROVED'
               AND CURRENT_DATE BETWEEN start_date AND end_date
               AND (substitute_expires_at IS NULL OR substitute_expires_at >= now())
               AND COALESCE(class_section, '') <> ''
             UNION
             SELECT class_section
             FROM substitution_matrix_assignments
             WHERE tenant_id = $1 AND substitute_user_id = $2 AND is_active = TRUE
               AND assignment_date = CURRENT_DATE
               AND COALESCE(class_section, '') <> ''
           ) subs`,
          [tenantLookup.id, user.id]
        );
        activeSubClasses = subRes.rows.map((r) => r.class_section);
        const roleRes = await client.query<{
          code: string;
          default_screen: string | null;
          allowed_platforms: string[];
          allowed_screens: string[];
        }>(
          `SELECT r.code, r.default_screen, r.allowed_platforms, r.allowed_screens
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
           WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_active = TRUE
             AND (ur.valid_until IS NULL OR ur.valid_until >= now())
           ORDER BY r.is_template_seed DESC, r.created_at ASC`,
          [tenantLookup.id, user.id]
        );
        const platforms = new Set<string>();
        const screens = new Set<string>();
        roleCodes = [];
        for (const r of roleRes.rows) {
          roleCodes.push(r.code);
          if (!defaultScreen && r.default_screen) defaultScreen = r.default_screen;
          r.allowed_platforms.forEach((p) => platforms.add(p));
          (r.allowed_screens ?? []).forEach((s) => screens.add(s));
        }
        if (!platforms.has(body.platform)) {
          return {
            code: 403 as const,
            error: `Your role is not permitted to sign in on ${body.platform}`
          };
        }
        allowedPlatforms = Array.from(platforms);
        allowedScreens = Array.from(screens);

        const pRes = await client.query<{ module: string; action: string }>(
          `SELECT DISTINCT p.module, p.action
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
           JOIN role_permissions rp ON rp.role_id = r.id AND rp.tenant_id = ur.tenant_id
           JOIN permissions p ON p.id = rp.permission_id
           WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_active = TRUE
             AND (ur.valid_until IS NULL OR ur.valid_until >= now())`,
          [tenantLookup.id, user.id]
        );
        permissions = pRes.rows.map((p) => `${p.module}.${p.action}`);
      }

      await client.query(
        'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
        [user.id]
      );

      const refreshRaw = generateOpaqueToken(32);
      await client.query(
        `INSERT INTO refresh_tokens (tenant_id, user_id, token_hash, platform, expires_at)
         VALUES ($1, $2, $3, $4, now() + ($5 || ' days')::interval)`,
        [tenantLookup.id, user.id, sha256Hex(refreshRaw), body.platform, env.REFRESH_TOKEN_TTL_DAYS]
      );

      await writeAuditLog(client, {
        tenantId: tenantLookup.id,
        actorType: 'USER',
        actorId: user.id,
        actorLabel: user.username,
        action: 'USER_LOGIN',
        entityType: 'users',
        entityId: user.id,
        newValue: { platform: body.platform },
        ipAddress: req.ip
      });

      const accessToken = await signAccessToken({
        sub: user.id,
        actorType: 'USER',
        tenantId: tenantLookup.id,
        isTenantAdmin: user.is_tenant_admin,
        isSuperAdmin: false,
        platform: body.platform,
        name: user.full_name
      });

      const isUnitAdmin = !user.is_tenant_admin && roleCodes.some((c) => c.toUpperCase() === 'UNIT_ADMIN');
      const unitIdsRaw = Array.isArray((user as any).unit_admin_institution_ids) ? (user as any).unit_admin_institution_ids : [];
      const mergedUnitIds = Array.from(
        new Set([...unitIdsRaw, ...((user as any).institution_id ? [(user as any).institution_id] : [])].filter(Boolean))
      );
      const allowedInstitutionIds =
        !user.is_tenant_admin && mergedUnitIds.length > 0
          ? mergedUnitIds
          : isUnitAdmin
            ? []
            : null;

      return {
        code: 200 as const,
        data: {
          accessToken,
          refreshToken: refreshRaw,
          tenant: tenantLookup,
          user: {
            id: user.id,
            fullName: user.full_name,
            username: user.username,
            email: user.email,
            actorType: 'USER',
            isSuperAdmin: false,
            isTenantAdmin: user.is_tenant_admin,
            isUnitAdmin,
            tenantId: tenantLookup.id,
            mustChangePassword: user.must_change_password,
            linkedPersonId: (user as any).linked_person_id ?? null,
            institutionId: (allowedInstitutionIds?.[0] ?? (user as any).institution_id) ?? null,
            allowedInstitutionIds,
            teacherScope: (user as any).teacher_scope ?? 'ALL_CLASSES',
            assignedClasses: Array.isArray((user as any).assigned_classes) ? (user as any).assigned_classes : [],
            viewClasses: Array.isArray((user as any).view_classes) ? (user as any).view_classes : [],
            activeSubClasses,
            roleCodes,
            defaultScreen,
            permissions,
            allowedScreens,
            allowedPlatforms
          }
        }
      };
    });

    if (outcome.code !== 200) {
      return reply.code(outcome.code).send({ error: 'AUTH_FAILED', message: outcome.error });
    }
    // Set secure httpOnly session cookie for web clients alongside JSON token response for mobile
    const isProd = env.NODE_ENV === 'production';
    reply.header('Set-Cookie', [
      `campus_access=${encodeURIComponent(outcome.data.accessToken)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${env.ACCESS_TOKEN_TTL_MINUTES * 60}${isProd ? '; Secure' : ''}`
    ]);
    return reply.send(outcome.data);
  });

  // Rotating refresh token
  app.post('/api/v1/auth/refresh', async (req, reply) => {
    const { refreshToken } = (req.body ?? {}) as { refreshToken?: string };
    if (!refreshToken) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'refreshToken is required' });
    }

    const tokenHash = sha256Hex(refreshToken);
    const result = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string | null;
        user_id: string | null;
        platform_user_id: string | null;
        platform: 'MOBILE' | 'WEB';
        expires_at: Date;
        revoked_at: Date | null;
      }>('SELECT * FROM refresh_tokens WHERE token_hash = $1', [tokenHash]);

      if (!res.rowCount) return null;
      const rt = res.rows[0];
      if (rt.revoked_at || rt.expires_at < new Date()) return null;

      const nextRaw = generateOpaqueToken(32);
      const nextHash = sha256Hex(nextRaw);

      const ins = await client.query<{ id: string }>(
        `INSERT INTO refresh_tokens (tenant_id, user_id, platform_user_id, token_hash, platform, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' days')::interval)
         RETURNING id`,
        [rt.tenant_id, rt.user_id, rt.platform_user_id, nextHash, rt.platform, env.REFRESH_TOKEN_TTL_DAYS]
      );
      await client.query(
        'UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $1 WHERE id = $2',
        [ins.rows[0].id, rt.id]
      );

      if (rt.platform_user_id) {
        const p = await client.query<{ full_name: string }>(
          'SELECT full_name FROM platform_users WHERE id = $1 AND is_active = TRUE',
          [rt.platform_user_id]
        );
        if (!p.rowCount) return null;
        const accessToken = await signAccessToken({
          sub: rt.platform_user_id,
          actorType: 'SUPER_ADMIN',
          tenantId: null,
          isTenantAdmin: false,
          isSuperAdmin: true,
          platform: rt.platform,
          name: p.rows[0].full_name
        });
        return { accessToken, refreshToken: nextRaw };
      }

      if (rt.tenant_id) {
        const t = await client.query<{ status: string; hold_reason: string | null }>(
          'SELECT status, hold_reason FROM tenants WHERE id = $1 LIMIT 1',
          [rt.tenant_id]
        );
        const tRow = t.rows[0];
        if (!tRow) return null;
        if (tRow.status === 'HOLD') {
          return {
            errorStatus: 403 as const,
            errorCode: 'TENANT_ON_HOLD',
            errorMessage: tRow.hold_reason
              ? `Organization access is currently ON HOLD: ${tRow.hold_reason}.`
              : 'Organization access is currently ON HOLD.'
          };
        }
        if (tRow.status === 'SUSPENDED') {
          return {
            errorStatus: 403 as const,
            errorCode: 'TENANT_SUSPENDED',
            errorMessage: 'Workspace is suspended. Contact platform support.'
          };
        }
      }

      const u = await client.query<{ full_name: string; is_tenant_admin: boolean; is_active: boolean }>(
        'SELECT full_name, is_tenant_admin, is_active FROM users WHERE id = $1 AND tenant_id = $2',
        [rt.user_id, rt.tenant_id]
      );
      if (!u.rowCount || !u.rows[0].is_active) return null;
      if (!u.rows[0].is_tenant_admin) {
        const pRes = await client.query<{ allowed_platforms: string[] }>(
          `SELECT r.allowed_platforms
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
           WHERE ur.tenant_id = $1 AND ur.user_id = $2 AND r.is_active = TRUE
             AND (ur.valid_until IS NULL OR ur.valid_until >= now())`,
          [rt.tenant_id, rt.user_id]
        );
        const plats = new Set<string>();
        pRes.rows.forEach((r) => (r.allowed_platforms ?? []).forEach((p) => plats.add(p)));
        if (!plats.has(rt.platform)) {
          return {
            errorStatus: 403 as const,
            errorCode: 'PLATFORM_FORBIDDEN',
            errorMessage: `Your role cannot access ${rt.platform}`
          };
        }
      }
      const accessToken = await signAccessToken({
        sub: rt.user_id!,
        actorType: 'USER',
        tenantId: rt.tenant_id,
        isTenantAdmin: u.rows[0].is_tenant_admin,
        isSuperAdmin: false,
        platform: rt.platform,
        name: u.rows[0].full_name
      });
      return { accessToken, refreshToken: nextRaw };
    });

    if (!result) return reply.code(401).send({ error: 'INVALID_REFRESH', message: 'Refresh token invalid or expired' });
    if ('errorStatus' in result && result.errorStatus) {
      return reply.code(result.errorStatus).send({ error: result.errorCode, message: result.errorMessage });
    }
    return reply.send(result);
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const { refreshToken } = (req.body ?? {}) as { refreshToken?: string };
    if (refreshToken) {
      await withDbContext({ isSuperAdmin: true }, async (client) => {
        await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1', [
          sha256Hex(refreshToken)
        ]);
      });
    }
    return reply.send({ ok: true });
  });

  app.get('/api/v1/auth/me', { preHandler: [authenticate] }, async (req) => {
    const u = req.authUser!;
    return {
      id: u.id,
      actorType: u.actorType,
      tenantId: u.tenantId,
      institutionId: u.institutionId,
      allowedInstitutionIds: u.allowedInstitutionIds,
      isSuperAdmin: u.isSuperAdmin,
      isTenantAdmin: u.isTenantAdmin,
      isUnitAdmin: u.isUnitAdmin,
      platform: u.platform,
      fullName: u.name,
      linkedPersonId: u.linkedPersonId,
      teacherScope: u.teacherScope,
      assignedClasses: u.assignedClasses,
      viewClasses: u.viewClasses,
      activeSubClasses: u.activeSubClasses,
      roleCodes: u.roleCodes,
      defaultScreen: u.defaultScreen,
      permissions: Array.from(u.permissions),
      allowedScreens: Array.from(u.allowedScreens),
      allowedPlatforms: Array.from(u.allowedPlatforms)
    };
  });

  // Self-service Forgot Password — REAL 6-digit OTP code (15-min expiry, max 5 tries) + clickable email link
  app.post('/api/v1/auth/forgot-password', async (req, reply) => {
    const body = forgotPasswordSchema.parse(req.body);
    const trimmedIdentifier = body.identifier.trim();
    const trimmedSlug = body.tenantSlug?.trim() || '';
    const appBaseUrl = (process.env.APP_PUBLIC_URL || 'http://localhost:8081').replace(/\/$/, '');
    const smtpLive = isSmtpConfigured();

    const buildEmail = (recipientEmail: string, otp: string, rawToken: string) => {
      const link = `${appBaseUrl}/forgot-password?token=${encodeURIComponent(rawToken)}`;
      return {
        channel: 'EMAIL' as const,
        recipient: recipientEmail,
        subject: `Your Password Reset Code: ${otp}`,
        body: `Your 6-digit password reset verification code is: ${otp}\n\nThis code expires in 15 minutes and can only be used once.\n\nOr reset directly via this link:\n${link}\n\nIf you did not request this, ignore this email.`,
        html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #E2E8F0;border-radius:12px;">
          <h2 style="color:#0F2747;margin-top:0;">Password Reset Code</h2>
          <p style="color:#334155;">Use this 6-digit verification code within <strong>15 minutes</strong>:</p>
          <div style="font-size:32px;font-weight:900;letter-spacing:8px;color:#0D9488;background:#F8FAFC;padding:16px;border-radius:8px;text-align:center;">${otp}</div>
          <p style="margin-top:20px;text-align:center;">
            <a href="${link}" style="background:#0F2747;color:#FFFFFF;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;">Reset Password</a>
          </p>
          <p style="color:#64748B;font-size:12px;margin-top:20px;">If you did not request this, you can safely ignore this email.</p>
        </div>`
      };
    };

    // Check single SUPER_ADMIN (platform_users) first when no Workspace Slug is provided
    if (!trimmedSlug) {
      const superResult = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const pu = await client.query<{ id: string; email: string }>(
          'SELECT id, email FROM platform_users WHERE lower(email) = lower($1) AND is_active = TRUE LIMIT 1',
          [trimmedIdentifier]
        );
        if (!pu.rowCount) return null;
        const owner = pu.rows[0];
        const rawToken = generateOpaqueToken(24);
        const otp = generateSixDigitOtp();
        await client.query(
          `INSERT INTO password_reset_tokens (platform_user_id, token_hash, otp_hash, initiated_by, channel, expires_at)
           VALUES ($1, $2, $3, 'SELF', 'EMAIL', now() + interval '15 minutes')`,
          [owner.id, sha256Hex(rawToken), sha256Hex(otp)]
        );
        const delivery = await notificationProvider.send(buildEmail(owner.email, otp, rawToken));
        await client.query(
          `INSERT INTO notification_deliveries (channel, recipient, subject, status, attempts, last_error, sent_at)
           VALUES ('EMAIL', $1, 'Password Reset OTP', $2, 1, $3, now())`,
          [owner.email, delivery.delivered ? 'SENT' : 'FAILED', delivery.error ?? null]
        );
        await writeAuditLog(client, {
          actorType: 'SUPER_ADMIN',
          actorId: owner.id,
          actorLabel: owner.email,
          action: 'PLATFORM_OWNER_PASSWORD_RESET_REQUESTED',
          entityType: 'platform_users',
          entityId: owner.id,
          ipAddress: req.ip
        });
        return { delivered: delivery.delivered, error: delivery.error };
      });

      if (superResult !== null) {
        if (!superResult.delivered) {
          return reply.code(503).send({
            error: 'DELIVERY_UNAVAILABLE',
            message: superResult.error || 'Email delivery channel is not configured or tested yet. Configure & test SMTP in Notification Channels.'
          });
        }
        return reply.send({
          ok: true,
          message: 'If an account matches, a 6-digit verification code has been sent to your registered email.'
        });
      }
    }

    let tenant: { id: string } | null = null;
    if (trimmedSlug) {
      tenant = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const t = await client.query<{ id: string }>('SELECT id FROM tenants WHERE lower(slug) = lower($1)', [
          trimmedSlug
        ]);
        return t.rows[0] ?? null;
      });
    } else {
      const matches = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const m = await client.query<{ tenant_id: string }>(
          `SELECT DISTINCT tenant_id FROM users
           WHERE (lower(username) = lower($1) OR lower(email) = lower($1)) AND is_active = TRUE`,
          [trimmedIdentifier]
        );
        return m.rows;
      });

      if (matches.length === 1) {
        tenant = { id: matches[0].tenant_id };
      } else if (matches.length > 1) {
        return reply.code(400).send({
          error: 'WORKSPACE_REQUIRED',
          message: 'Multiple organizations share this username/email. Please enter your Organization Code / Slug.'
        });
      }
    }

    if (!tenant) {
      return reply.send({
        ok: true,
        message: 'If an account matches, a 6-digit verification code has been sent to your registered email.'
      });
    }

    const deliveryOutcome = await withDbContext({ tenantId: tenant.id }, async (client) => {
      const tRes = await client.query<{ auth_delivery_mode: string; status: string; hold_reason: string | null }>(
        'SELECT auth_delivery_mode, status, hold_reason FROM tenants WHERE id = $1 LIMIT 1',
        [tenant!.id]
      );
      if (tRes.rows[0]?.status === 'HOLD') {
        return {
          blocked: 403 as const,
          error: 'TENANT_ON_HOLD',
          message: tRes.rows[0].hold_reason
            ? `Organization access is currently ON HOLD: ${tRes.rows[0].hold_reason}. Contact Platform Support.`
            : 'Organization access is currently ON HOLD. Contact Platform Support.'
        };
      }
      if (tRes.rows[0]?.status === 'SUSPENDED') {
        return {
          blocked: 403 as const,
          error: 'TENANT_SUSPENDED',
          message: 'Workspace is suspended. Contact platform support.'
        };
      }
      const rawDeliveryMode = tRes.rows[0]?.auth_delivery_mode || 'INHERIT_PLATFORM';
      let deliveryMode = rawDeliveryMode;
      if (rawDeliveryMode === 'INHERIT_PLATFORM') {
        const chRes = await client.query<{ channel: string }>(
          `SELECT channel FROM platform_notification_channels WHERE enabled = TRUE ORDER BY channel ASC`
        );
        const enabledSet = new Set(chRes.rows.map((r) => String(r.channel).toUpperCase()));
        if (enabledSet.has('SMTP') || enabledSet.has('EMAIL') || isSmtpConfigured()) {
          deliveryMode = 'SMTP';
        } else if (enabledSet.has('WHATSAPP')) {
          deliveryMode = 'WHATSAPP';
        } else if (enabledSet.has('SMS')) {
          deliveryMode = 'SMS';
        } else {
          deliveryMode = 'ADMIN_ASSISTED';
        }
      }

      const u = await client.query<{
        id: string;
        email: string | null;
        phone: string | null;
        username: string;
        full_name: string;
        is_tenant_admin: boolean;
        institution_id: string | null;
      }>(
        `SELECT id, email, phone, username, full_name, is_tenant_admin, institution_id FROM users
         WHERE tenant_id = $1 AND (lower(username) = lower($2) OR lower(email) = lower($2)) AND is_active = TRUE
         LIMIT 1`,
        [tenant!.id, trimmedIdentifier]
      );
      if (!u.rowCount) return { ok: true, mode: deliveryMode };

      const user = u.rows[0];
      // 60-second resend cooldown
      const recent = await client.query(
        `SELECT 1 FROM password_reset_tokens
         WHERE user_id = $1 AND created_at > now() - interval '60 seconds'
         LIMIT 1`,
        [user.id]
      );
      if (recent.rowCount) {
        return { ok: false, status: 429, message: 'Please wait 60 seconds before requesting another verification code.' };
      }

      if (deliveryMode === 'ADMIN_ASSISTED') {
        if (user.is_tenant_admin) {
          await client.query(
            `INSERT INTO super_notifications (category, title, body, tenant_id)
             VALUES ('SYSTEM', $1, $2, $3)`,
            [
              `Admin Password Reset Requested (${user.full_name})`,
              `Organization Admin "${user.email || user.username}" clicked Forgot Password while Admin-Assisted reset is active. Reset their password in Organization Details -> Reset Admin Password.`,
              tenant!.id
            ]
          );
          await writeAuditLog(client, {
            tenantId: tenant!.id,
            actorType: 'USER',
            actorId: user.id,
            actorLabel: user.username,
            action: 'ADMIN_PASSWORD_RESET_TICKET_CREATED',
            entityType: 'users',
            entityId: user.id,
            ipAddress: req.ip
          });
          return {
            ok: true,
            mode: 'ADMIN_ASSISTED',
            assistedBy: 'SUPER_ADMIN',
            message: 'Admin-assisted reset is active. Your password reset request has been sent to the Platform Super Admin.'
          };
        }

        let targetInstId = user.institution_id;
        if (!targetInstId) {
          const iRes = await client.query<{ id: string }>(
            'SELECT id FROM institutions WHERE tenant_id = $1 AND is_active = TRUE ORDER BY created_at ASC LIMIT 1',
            [tenant!.id]
          );
          targetInstId = iRes.rows[0]?.id ?? null;
        }
        if (targetInstId) {
          await client.query(
            `INSERT INTO app_alerts (tenant_id, institution_id, alert_type, severity, title, message, entity_type, entity_id)
             VALUES ($1,$2,'PASSWORD_RESET_REQUEST','INFO',$3,$4,'users',$5)`,
            [
              tenant!.id,
              targetInstId,
              `Password Reset Requested — ${user.full_name}`,
              `${user.full_name} (${user.username}) requested a password reset. Open Users & Password Resets to issue a temporary password.`,
              user.id
            ]
          );
        }
        await writeAuditLog(client, {
          tenantId: tenant!.id,
          institutionId: targetInstId ?? undefined,
          actorType: 'USER',
          actorId: user.id,
          actorLabel: user.username,
          action: 'STAFF_PASSWORD_RESET_TICKET_CREATED',
          entityType: 'users',
          entityId: user.id,
          ipAddress: req.ip
        });
        return {
          ok: true,
          mode: 'ADMIN_ASSISTED',
          assistedBy: 'ORG_ADMIN',
          message: 'Admin-assisted reset is active. Your password reset request has been sent to your Organization Admin.'
        };
      }

      const rawToken = generateOpaqueToken(24);
      const otp = generateSixDigitOtp();
      const ch: 'EMAIL' | 'WHATSAPP' | 'SMS' =
        deliveryMode === 'WHATSAPP' ? 'WHATSAPP' : deliveryMode === 'SMS' ? 'SMS' : 'EMAIL';

      await client.query(
        `INSERT INTO password_reset_tokens (tenant_id, user_id, token_hash, otp_hash, initiated_by, channel, expires_at)
         VALUES ($1, $2, $3, $4, 'SELF', $5, now() + interval '15 minutes')`,
        [tenant!.id, user.id, sha256Hex(rawToken), sha256Hex(otp), ch]
      );

      const recipient = ch === 'EMAIL' ? user.email ?? '' : user.phone ?? '';
      const delivery =
        ch === 'EMAIL'
          ? await notificationProvider.send(buildEmail(recipient || user.username, otp, rawToken))
          : await notificationProvider.send({
              channel: ch,
              recipient: recipient || user.username,
              subject: 'Password Reset Code',
              body: `Your Smart QR Attendance password reset code is ${otp} (expires in 15 minutes).`
            });

      await client.query(
        `INSERT INTO notification_deliveries (tenant_id, channel, recipient, subject, status, attempts, last_error, sent_at)
         VALUES ($1, $2, $3, 'Password Reset OTP', $4, 1, $5, now())`,
        [tenant!.id, ch, recipient || user.username, delivery.delivered ? 'SENT' : 'FAILED', delivery.error ?? null]
      );

      await writeAuditLog(client, {
        tenantId: tenant!.id,
        actorType: 'USER',
        actorId: user.id,
        actorLabel: user.username,
        action: 'PASSWORD_RESET_REQUESTED_SELF',
        entityType: 'users',
        entityId: user.id,
        newValue: { channel: ch, delivered: delivery.delivered },
        ipAddress: req.ip
      });

      if (!delivery.delivered) {
        return {
          ok: false,
          status: 503,
          message:
            delivery.error ||
            `${ch} verification delivery is currently unavailable. Contact your Organization Admin or Platform Super Admin.`
        };
      }
      return { ok: true, mode: ch };
    });

    if (deliveryOutcome && 'blocked' in deliveryOutcome && deliveryOutcome.blocked) {
      return reply.code(deliveryOutcome.blocked).send({
        error: deliveryOutcome.error,
        message: deliveryOutcome.message
      });
    }

    if (deliveryOutcome && 'ok' in deliveryOutcome && deliveryOutcome.ok === false) {
      return reply.code(deliveryOutcome.status ?? 400).send({
        error: 'DELIVERY_BLOCKED',
        message: deliveryOutcome.message
      });
    }

    if (deliveryOutcome && 'mode' in deliveryOutcome && deliveryOutcome.mode === 'ADMIN_ASSISTED') {
      return reply.send({
        ok: true,
        mode: 'ADMIN_ASSISTED',
        assistedBy: (deliveryOutcome as any).assistedBy ?? 'ORG_ADMIN',
        message: (deliveryOutcome as any).message
      });
    }

    // Never return raw OTPs or reset tokens in API responses!
    return reply.send({
      ok: true,
      message: 'If an account matches, a 6-digit verification code has been sent via your organization verification channel.'
    });
  });

  // Reset password using EITHER a 6-digit OTP code (with identifier) OR a single-use email link token
  app.post('/api/v1/auth/reset-password', async (req, reply) => {
    const rawBody = (req.body ?? {}) as { token?: string; code?: string; identifier?: string; newPassword?: string };
    const newPassword = String(rawBody.newPassword ?? '');
    const strength = validatePasswordStrength(newPassword);
    if (!strength.ok) {
      return reply.code(400).send({ error: 'WEAK_PASSWORD', message: strength.message });
    }

    const tokenRaw = rawBody.token?.trim() || '';
    const otpRaw = rawBody.code?.trim() || '';
    if (!tokenRaw && !otpRaw) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Enter the 6-digit verification code from your email.' });
    }

    const ok = await withDbContext({ isSuperAdmin: true }, async (client) => {
      let rt: {
        id: string;
        tenant_id: string | null;
        user_id: string | null;
        platform_user_id: string | null;
        expires_at: Date;
        used_at: Date | null;
        attempts: number;
      } | null = null;

      if (tokenRaw) {
        const res = await client.query('SELECT * FROM password_reset_tokens WHERE token_hash = $1', [
          sha256Hex(tokenRaw)
        ]);
        rt = res.rows[0] ?? null;
      } else {
        const idClean = (rawBody.identifier ?? '').trim().toLowerCase();
        const res = await client.query(
          `SELECT prt.* FROM password_reset_tokens prt
           LEFT JOIN users u ON u.id = prt.user_id
           LEFT JOIN platform_users pu ON pu.id = prt.platform_user_id
           WHERE prt.otp_hash = $1
             AND prt.used_at IS NULL
             AND ($2 = '' OR lower(COALESCE(u.email,'')) = $2 OR lower(COALESCE(u.username,'')) = $2 OR lower(COALESCE(pu.email,'')) = $2)
           ORDER BY prt.created_at DESC LIMIT 1`,
          [sha256Hex(otpRaw), idClean]
        );
        rt = res.rows[0] ?? null;
      }

      if (!rt) return { status: 400, msg: 'Invalid verification code. Please check and try again.' };
      if (rt.attempts >= 5) return { status: 429, msg: 'Too many invalid attempts. Please request a new code.' };
      if (rt.used_at || rt.expires_at < new Date()) {
        return { status: 400, msg: 'Verification code has expired (15-minute limit) or was already used.' };
      }

      const newHash = await hashSecret(newPassword);
      if (rt.platform_user_id) {
        await client.query(
          'UPDATE platform_users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL WHERE id = $2',
          [newHash, rt.platform_user_id]
        );
        await client.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [rt.id]);
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = now() WHERE platform_user_id = $1 AND revoked_at IS NULL',
          [rt.platform_user_id]
        );
        await writeAuditLog(client, {
          actorType: 'SUPER_ADMIN',
          actorId: rt.platform_user_id,
          action: 'PLATFORM_OWNER_PASSWORD_RESET_COMPLETED',
          entityType: 'platform_users',
          entityId: rt.platform_user_id,
          ipAddress: req.ip
        });
        return { status: 200, msg: 'Password updated successfully! You can sign in now.' };
      }

      await client.query(
        'UPDATE users SET password_hash = $1, must_change_password = FALSE, temp_password_expires_at = NULL, password_changed_at = now(), failed_login_attempts = 0, locked_until = NULL WHERE id = $2',
        [newHash, rt.user_id]
      );
      await client.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [rt.id]);
      await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
        rt.user_id
      ]);

      await writeAuditLog(client, {
        tenantId: rt.tenant_id,
        actorType: 'USER',
        actorId: rt.user_id,
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'users',
        entityId: rt.user_id,
        ipAddress: req.ip
      });

      return { status: 200, msg: 'Password updated successfully! You can sign in now.' };
    });

    if (ok.status !== 200) return reply.code(ok.status).send({ error: 'RESET_FAILED', message: ok.msg });
    return reply.send({ ok: true, message: ok.msg });
  });

  // Change own password while signed in (also clears forced must_change_password gate)
  app.post('/api/v1/auth/change-password', { preHandler: [authenticate] }, async (req, reply) => {
    const body = changePasswordSchema.parse(req.body);
    const strength = validatePasswordStrength(body.newPassword, { currentPassword: body.currentPassword });
    if (!strength.ok) {
      return reply.code(400).send({ error: 'WEAK_PASSWORD', message: strength.message });
    }
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'UNSUPPORTED', message: 'Use platform owner console for Super Admin' });

    const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [u.id]);
      if (!res.rowCount || !(await verifySecret(res.rows[0].password_hash, body.currentPassword))) {
        return false;
      }
      const nextHash = await hashSecret(body.newPassword);
      await client.query(
        'UPDATE users SET password_hash = $1, must_change_password = FALSE, temp_password_expires_at = NULL, password_changed_at = now() WHERE id = $2',
        [nextHash, u.id]
      );
      await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [u.id]);
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'PASSWORD_CHANGED',
        entityType: 'users',
        entityId: u.id,
        ipAddress: req.ip
      });
      return true;
    });

    if (!out) return reply.code(400).send({ error: 'INVALID_PASSWORD', message: 'Current password is incorrect' });
    return reply.send({ ok: true, message: 'Password updated' });
  });

  // Admin-initiated Password Reset (set temporary password OR generate one-time reset link/token)
  app.post(
    '/api/v1/admin/users/:id/reset-password',
    { preHandler: [requirePermission('users', 'reset_password')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = adminResetPasswordSchema.parse(req.body);
      const u = req.authUser!;

      const out = await withDbContext({ isSuperAdmin: true, userId: u.id }, async (client) => {
        const tRes = await client.query<{ auth_delivery_mode: string; status: string }>(
          'SELECT auth_delivery_mode, status FROM tenants WHERE id = $1 LIMIT 1',
          [u.tenantId]
        );
        const deliveryRaw = String(tRes.rows[0]?.auth_delivery_mode || 'INHERIT_PLATFORM');
        const chRes = await client.query<{ channel: string }>(
          `SELECT channel FROM platform_notification_channels WHERE enabled = TRUE`
        );
        const enabledSet = new Set(chRes.rows.map((r) => String(r.channel).toUpperCase()));
        let resolvedMode = deliveryRaw;
        if (deliveryRaw === 'INHERIT_PLATFORM') {
          resolvedMode = (enabledSet.has('SMTP') || isSmtpConfigured()) ? 'SMTP' : 'ADMIN_ASSISTED';
        }

        if (body.mode === 'SET_TEMP_PASSWORD' && resolvedMode !== 'ADMIN_ASSISTED') {
          return {
            code: 403 as const,
            error: 'RESET_MODE_RESTRICTED',
            message: `This organization is configured for ${resolvedMode} password reset. Admin manual temporary password reset is allowed only when onboarding/org setting uses Admin Assisted mode — use Email/SMTP Reset Link instead.`
          };
        }

        const targetRes = await client.query<{ id: string; username: string; email: string | null; phone: string | null }>(
          'SELECT id, username, email, phone FROM users WHERE id = $1 AND tenant_id = $2',
          [id, u.tenantId]
        );
        if (!targetRes.rowCount) return null;
        const target = targetRes.rows[0];

        if (body.mode === 'SET_TEMP_PASSWORD') {
          const plainTemp = body.temporaryPassword?.trim() || generateTemporaryPassword(12);
          const newHash = await hashSecret(plainTemp);
          await client.query(
            `UPDATE users SET password_hash = $1, must_change_password = TRUE, temp_password_expires_at = now() + interval '72 hours', failed_login_attempts = 0, locked_until = NULL WHERE id = $2`,
            [newHash, target.id]
          );
          await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
            target.id
          ]);
          await writeAuditLog(client, {
            tenantId: u.tenantId,
            actorType: 'USER',
            actorId: u.id,
            actorLabel: u.name,
            action: 'ADMIN_SET_TEMP_PASSWORD',
            entityType: 'users',
            entityId: target.id,
            newValue: { sendVia: body.sendVia, mustChangePassword: true },
            ipAddress: req.ip
          });
          return {
            code: 200 as const,
            mode: 'SET_TEMP_PASSWORD',
            username: target.username,
            temporaryPassword: plainTemp,
            mustChangePassword: true
          };
        }

        const rawToken = generateOpaqueToken(24);
        await client.query(
          `INSERT INTO password_reset_tokens (tenant_id, user_id, token_hash, initiated_by, initiated_by_user_id, channel, expires_at)
           VALUES ($1, $2, $3, 'ADMIN', $4, $5, now() + interval '24 hours')`,
          [u.tenantId, target.id, sha256Hex(rawToken), u.id, body.sendVia]
        );
        let emailSent = false;
        if (body.sendVia === 'EMAIL' || resolvedMode === 'SMTP') {
          if (target.email) {
            const sentRes = await sendWithTenantOrPlatformSmtp(
              u.tenantId,
              target.email,
              'Password Reset Token — Campus Portal',
              `An administrator sent a one-time password reset token for ${target.username}.\nReset Token: ${rawToken}\nValid for 24 hours.`
            );
            emailSent = Boolean(sentRes?.delivered);
          }
        } else {
          await notificationProvider.send({
            channel: body.sendVia === 'SMS' ? 'SMS' : 'EMAIL',
            recipient: target.email ?? target.phone ?? target.username,
            subject: 'Admin Reset Your Campus Password',
            body: `One-time reset token: ${rawToken}`
          });
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'ADMIN_GENERATED_RESET_TOKEN',
          entityType: 'users',
          entityId: target.id,
          newValue: { sendVia: body.sendVia, emailSent },
          ipAddress: req.ip
        });
        return {
          code: 200 as const,
          mode: 'GENERATE_TOKEN',
          username: target.username,
          resetToken: rawToken,
          emailSent,
          message: emailSent ? `Password reset token emailed to ${target.email}` : `Reset token generated for ${target.username}`,
          expiresInHours: 24
        };
      });

      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
      if ('error' in out) return reply.code(out.code).send({ error: out.error, message: out.message });
      return reply.send(out);
    }
  );

  // Payment-like m-Wallet / App PIN setup & verify (Argon2id hashed)
  app.post('/api/v1/auth/pin/set', { preHandler: [authenticate] }, async (req, reply) => {
    const body = pinSetSchema.parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'UNSUPPORTED', message: 'Tenant user required' });
    const pinHash = await hashSecret(body.pin);
    await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      await client.query(
        'UPDATE users SET pin_hash = $1, pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = $2',
        [pinHash, u.id]
      );
      await writeAuditLog(client, {
        tenantId: u.tenantId,
        actorType: 'USER',
        actorId: u.id,
        actorLabel: u.name,
        action: 'USER_PIN_SET',
        entityType: 'users',
        entityId: u.id,
        ipAddress: req.ip
      });
    });
    return reply.send({ ok: true, message: 'PIN updated securely' });
  });

  app.post('/api/v1/auth/pin/verify', { preHandler: [authenticate] }, async (req, reply) => {
    const body = pinVerifySchema.parse(req.body);
    const u = req.authUser!;
    if (!u.tenantId) return reply.code(400).send({ error: 'UNSUPPORTED', message: 'Tenant user required' });
    const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
      const res = await client.query<{
        pin_hash: string | null;
        pin_failed_attempts: number;
        pin_locked_until: Date | null;
      }>('SELECT pin_hash, pin_failed_attempts, pin_locked_until FROM users WHERE id = $1', [u.id]);
      const row = res.rows[0];
      if (!row?.pin_hash) return { ok: false, code: 400, message: 'PIN not set yet' };
      if (row.pin_locked_until && row.pin_locked_until > new Date()) {
        return { ok: false, code: 429, message: 'PIN temporarily locked due to failed attempts' };
      }
      const match = await verifySecret(row.pin_hash, body.pin);
      if (!match) {
        const attempts = row.pin_failed_attempts + 1;
        await client.query(
          `UPDATE users SET pin_failed_attempts = $1,
             pin_locked_until = CASE WHEN $1 >= 5 THEN now() + interval '15 minutes' ELSE NULL END
           WHERE id = $2`,
          [attempts, u.id]
        );
        return { ok: false, code: 401, message: 'Incorrect PIN' };
      }
      await client.query('UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = $1', [u.id]);
      return { ok: true, code: 200, message: 'PIN verified' };
    });
    if (!result.ok) return reply.code(result.code).send({ error: 'PIN_FAILED', message: result.message });
    return reply.send({ ok: true, message: result.message });
  });

  // Verify currently logged-in Admin's password against their stored hash (used before opening Staff/Student Edit forms)
  app.post('/api/v1/auth/verify-password', { preHandler: [authenticate] }, async (req, reply) => {
    const body = z
      .object({
        password: z.string().min(1, 'Please enter your current password.')
      })
      .parse(req.body ?? {});
    const u = req.authUser!;

    const verified = await withDbContext(
      u.isSuperAdmin ? { isSuperAdmin: true } : { tenantId: u.tenantId, userId: u.id },
      async (client) => {
        const res = u.isSuperAdmin
          ? await client.query<{ password_hash: string; is_active: boolean }>(
              'SELECT password_hash, is_active FROM platform_users WHERE id = $1 LIMIT 1',
              [u.id]
            )
          : await client.query<{ password_hash: string; is_active: boolean }>(
              'SELECT password_hash, is_active FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1',
              [u.id, u.tenantId]
            );
        if (!res.rowCount || !res.rows[0].is_active) return false;
        const ok = await verifySecret(res.rows[0].password_hash, body.password);
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          actorType: u.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: ok ? 'ADMIN_PASSWORD_VERIFIED' : 'ADMIN_PASSWORD_VERIFY_FAILED',
          entityType: u.isSuperAdmin ? 'platform_users' : 'users',
          entityId: u.id,
          ipAddress: req.ip
        });
        return ok;
      }
    );

    if (!verified) {
      return reply.code(401).send({
        error: 'INVALID_PASSWORD',
        message: 'Incorrect password. Please check your Admin password and try again.'
      });
    }
    return reply.send({ verified: true });
  });
}
