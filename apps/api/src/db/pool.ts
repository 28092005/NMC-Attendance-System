import pg from 'pg';
import { env } from '../config/env.js';

// Return SQL DATE (OID 1082) verbatim as "YYYY-MM-DD" strings so local timezone offsets
// (e.g. IST UTC+05:30) never shift birth dates or calendar dates back by 1 day on JSON serialize.
pg.types.setTypeParser(1082, (val: string) => val);

const { Pool } = pg;

export const runtimePool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000
});

export interface DbContext {
  tenantId?: string | null;
  userId?: string | null;
  isSuperAdmin?: boolean;
}

/**
 * Executes a callback inside a transaction with PostgreSQL RLS session variables set locally.
 * Uses SET LOCAL so context NEVER leaks across pooled connections.
 */
export async function withDbContext<T>(
  ctx: DbContext,
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await runtimePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT
        set_config('app.current_tenant_id', $1, true),
        set_config('app.current_user_id', $2, true),
        set_config('app.is_super_admin', $3, true)`,
      [ctx.tenantId ?? '', ctx.userId ?? '', ctx.isSuperAdmin ? 'true' : 'false']
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function closePools(): Promise<void> {
  await runtimePool.end();
}
