import type { PoolClient } from 'pg';
import type { AuthUser } from '../plugins/auth.js';
import { verifySecret } from './crypto.js';
import { writeAuditLog } from './audit.js';

/**
 * Verifies the currently authenticated Admin/actor password directly against their
 * stored hash in PostgreSQL and records failed verification attempts.
 */
export async function verifyActingAdminPassword(
  client: PoolClient,
  actor: AuthUser,
  password: string | undefined | null,
  ipAddress?: string
): Promise<{ ok: true } | { ok: false; statusCode: number; message: string }> {
  const raw = String(password ?? '');
  if (!raw.trim()) {
    return { ok: false, statusCode: 400, message: 'Admin password verification is required.' };
  }

  const res = actor.isSuperAdmin
    ? await client.query<{ password_hash: string; is_active: boolean }>(
        'SELECT password_hash, is_active FROM platform_users WHERE id = $1 LIMIT 1',
        [actor.id]
      )
    : await client.query<{ password_hash: string; is_active: boolean }>(
        'SELECT password_hash, is_active FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1',
        [actor.id, actor.tenantId]
      );

  if (!res.rowCount || !res.rows[0].is_active) {
    return { ok: false, statusCode: 401, message: 'Acting admin account is not active.' };
  }

  const matched = await verifySecret(res.rows[0].password_hash, raw);
  if (!matched) {
    await writeAuditLog(client, {
      tenantId: actor.tenantId,
      actorType: actor.isSuperAdmin ? 'SUPER_ADMIN' : 'USER',
      actorId: actor.id,
      actorLabel: actor.name,
      action: 'ADMIN_PASSWORD_VERIFY_FAILED',
      entityType: actor.isSuperAdmin ? 'platform_users' : 'users',
      entityId: actor.id,
      ipAddress
    });
    return { ok: false, statusCode: 401, message: 'Incorrect Admin password. Action denied.' };
  }

  return { ok: true };
}
