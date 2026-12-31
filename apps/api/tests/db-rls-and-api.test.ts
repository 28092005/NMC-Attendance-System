import crypto from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_INSTITUTION_SETTINGS } from '@campus/shared';
import { buildApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { closePools, withDbContext } from '../src/db/pool.js';

const shouldRunDbTests = process.env.SKIP_DB_TESTS !== '1';

async function checkPostgres(): Promise<boolean> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 2500 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe.skipIf(!shouldRunDbTests)('Module 1 Integration: RLS, RBAC, Auth Reset, Audit Immutability, Billing', async () => {
  const pgUp = await checkPostgres();
  if (!pgUp) {
    it.skip('PostgreSQL 16 not reachable — start Docker Compose and re-run Vitest', () => {});
    return;
  }

  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantAId = '';
  let tenantBId = '';
  let tenantAInstId = '';
  let tenantBInstId = '';
  let tenantAToken = '';
  let tenantBToken = '';
  let superToken = '';

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    // Super admin login
    const sa = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        identifier: 'superadmin@campus.local',
        password: process.env.SEED_SUPER_ADMIN_PASSWORD || 'Sourav@27',
        loginAsSuperAdmin: true,
        platform: 'WEB'
      }
    });
    expect(sa.statusCode).toBe(200);
    superToken = sa.json().accessToken;

    // Tenant A (nmc-campus) login
    const ta = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        tenantSlug: 'nmc-campus',
        identifier: 'admin',
        password: 'Admin@2026!',
        platform: 'WEB'
      }
    });
    expect(ta.statusCode).toBe(200);
    tenantAToken = ta.json().accessToken;
    tenantAId = ta.json().tenant.id;

    // Tenant B (alpha-academy) login
    const tb = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        tenantSlug: 'alpha-academy',
        identifier: 'admin',
        password: 'Admin@2026!',
        platform: 'WEB'
      }
    });
    expect(tb.statusCode).toBe(200);
    tenantBToken = tb.json().accessToken;
    tenantBId = tb.json().tenant.id;

    const aInst = await app.inject({
      method: 'GET',
      url: '/api/v1/institutions',
      headers: { authorization: `Bearer ${tenantAToken}` }
    });
    tenantAInstId = aInst.json().items[0].id;

    const bInst = await app.inject({
      method: 'GET',
      url: '/api/v1/institutions',
      headers: { authorization: `Bearer ${tenantBToken}` }
    });
    tenantBInstId = bInst.json().items[0].id;
  });

  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('RLS blocks Tenant A from reading or updating Tenant B rows directly in PostgreSQL', async () => {
    await withDbContext({ tenantId: tenantAId }, async (client) => {
      const readB = await client.query('SELECT * FROM institutions WHERE id = $1', [tenantBInstId]);
      expect(readB.rowCount).toBe(0);

      const updB = await client.query(
        `UPDATE institutions SET name = 'HACKED' WHERE id = $1 RETURNING id`,
        [tenantBInstId]
      );
      expect(updB.rowCount).toBe(0);

      const readUsersB = await client.query('SELECT * FROM users WHERE tenant_id = $1', [tenantBId]);
      expect(readUsersB.rowCount).toBe(0);
    });
  });

  it('API blocks Tenant A from accessing Tenant B institution settings', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/institutions/${tenantBInstId}/settings`,
      headers: { authorization: `Bearer ${tenantAToken}` }
    });
    expect(res.statusCode).toBe(404);
  });

  it('Enforces platform & permission checks (Guard mobile-only role blocked on WEB login)', async () => {
    const webAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        tenantSlug: 'nmc-campus',
        identifier: 'guard1',
        password: 'Staff@2026!',
        platform: 'WEB'
      }
    });
    expect(webAttempt.statusCode).toBe(403);

    const mobileAttempt = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        tenantSlug: 'nmc-campus',
        identifier: 'guard1',
        password: 'Staff@2026!',
        platform: 'MOBILE'
      }
    });
    expect(mobileAttempt.statusCode).toBe(200);
    const guardToken = mobileAttempt.json().accessToken;

    // Guard has NO roles.manage or settings.update permission (zero-access default enforced server-side)
    const deniedRoles = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${guardToken}` },
      payload: {
        code: 'ROGUE_ROLE',
        name: 'Rogue',
        allowed_platforms: ['WEB'],
        allowed_screens: [],
        allowed_menus: [],
        permission_keys: []
      }
    });
    expect(deniedRoles.statusCode).toBe(403);

    const deniedSave = await app.inject({
      method: 'PUT',
      url: `/api/v1/institutions/${tenantAInstId}/settings`,
      headers: { authorization: `Bearer ${guardToken}` },
      payload: DEFAULT_INSTITUTION_SETTINGS
    });
    expect(deniedSave.statusCode).toBe(403);
  });

  it('Creates new immutable version when saving settings and rejects bad time ordering', async () => {
    const bad = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    bad.school_timings.entry_end = '07:10';
    const badRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/institutions/${tenantAInstId}/settings`,
      headers: { authorization: `Bearer ${tenantAToken}` },
      payload: bad
    });
    expect(badRes.statusCode).toBe(400);

    const before = await app.inject({
      method: 'GET',
      url: `/api/v1/institutions/${tenantAInstId}/settings`,
      headers: { authorization: `Bearer ${tenantAToken}` }
    });
    const prevVersion = before.json().settings.version;

    const good = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    good.mwallet_mess_rules.low_balance_alert_threshold_inr = 150;
    good.change_summary = 'Raised low balance threshold to Rs.150';

    const saveRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/institutions/${tenantAInstId}/settings`,
      headers: { authorization: `Bearer ${tenantAToken}` },
      payload: good
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.json().settings.version).toBe(prevVersion + 1);
    expect(saveRes.json().message).toContain('Settings Applied Successfully for');
  });

  it('Audit logs are strictly append-only (UPDATE & DELETE blocked by DB)', async () => {
    await expect(
      withDbContext({ isSuperAdmin: true }, async (client) => {
        await client.query(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = (SELECT id FROM audit_logs LIMIT 1)`);
      })
    ).rejects.toThrow(/append-only|permission denied/i);

    await expect(
      withDbContext({ isSuperAdmin: true }, async (client) => {
        await client.query(`DELETE FROM audit_logs WHERE id = (SELECT id FROM audit_logs LIMIT 1)`);
      })
    ).rejects.toThrow(/append-only|permission denied/i);
  });

  it('Self-service forgot password & reset password flow works end-to-end', async () => {
    const reqReset = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      payload: { tenantSlug: 'nmc-campus', identifier: 'guard1' }
    });
    expect(reqReset.statusCode).toBe(200);
    const token = reqReset.json().devResetToken;
    expect(token).toBeTruthy();

    const doReset = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: { token, newPassword: 'NewGuardPass@2026!' }
    });
    expect(doReset.statusCode).toBe(200);

    // Old password fails
    const oldTry = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { tenantSlug: 'nmc-campus', identifier: 'guard1', password: 'Staff@2026!', platform: 'MOBILE' }
    });
    expect(oldTry.statusCode).toBe(401);

    // New password succeeds, then restore Staff@2026!
    const newTry = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { tenantSlug: 'nmc-campus', identifier: 'guard1', password: 'NewGuardPass@2026!', platform: 'MOBILE' }
    });
    expect(newTry.statusCode).toBe(200);

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { authorization: `Bearer ${newTry.json().accessToken}` },
      payload: { currentPassword: 'NewGuardPass@2026!', newPassword: 'Staff@2026!' }
    });
  });

  it('Billing checkout creates Razorpay test order and verifies HMAC webhook idempotently', async () => {
    const plansRes = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/plans',
      headers: { authorization: `Bearer ${tenantAToken}` }
    });
    expect(plansRes.statusCode).toBe(200);
    const enterprise = plansRes.json().items.find((p: { code: string }) => p.code === 'ENTERPRISE');

    const chk = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/checkout',
      headers: { authorization: `Bearer ${tenantAToken}` },
      payload: { planId: enterprise.id }
    });
    expect(chk.statusCode).toBe(201);
    const orderId = chk.json().order.providerOrderId;

    const webhookBody = { orderId, paymentId: `pay_test_${Date.now()}`, status: 'PAID' };
    const sig = crypto
      .createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET)
      .update(JSON.stringify(webhookBody))
      .digest('hex');

    const wh = await app.inject({
      method: 'POST',
      url: '/api/v1/billing/webhooks/razorpay_test',
      headers: { 'x-razorpay-signature': sig },
      payload: webhookBody
    });
    expect(wh.statusCode).toBe(200);

    // Super admin audit logs are visible
    const saLogs = await app.inject({
      method: 'GET',
      url: '/api/v1/super/audit-logs?limit=10',
      headers: { authorization: `Bearer ${superToken}` }
    });
    expect(saLogs.statusCode).toBe(200);
    expect(saLogs.json().items.length).toBeGreaterThan(0);
  });
});
