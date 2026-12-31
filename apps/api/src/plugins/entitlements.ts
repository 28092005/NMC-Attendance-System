import type { FastifyReply, FastifyRequest } from 'fastify';
import { withDbContext } from '../db/pool.js';
import { authenticate } from './auth.js';

/**
 * Checks effective feature entitlement for a tenant (plan_features + org_feature_overrides).
 * Enforces entitlements server-side — UI hiding alone is never enough.
 */
export async function getOrgEntitlements(tenantId: string): Promise<Record<string, { enabled: boolean; limit: number | null; name: string }>> {
  return withDbContext({ tenantId }, async (client) => {
    const res = await client.query<{
      key: string;
      name: string;
      plan_included: boolean | null;
      plan_limit: number | null;
      override_enabled: boolean | null;
      override_limit: number | null;
    }>(
      `SELECT
         f.key,
         f.name,
         pf.is_included AS plan_included,
         pf.limit_value AS plan_limit,
         ofo.is_enabled AS override_enabled,
         ofo.limit_value AS override_limit
       FROM features f
       LEFT JOIN subscriptions s
         ON s.tenant_id = $1 AND s.status IN ('ACTIVE', 'TRIAL', 'GRACE')
       LEFT JOIN plan_features pf
         ON pf.plan_id = s.plan_id AND pf.feature_id = f.id
       LEFT JOIN org_feature_overrides ofo
         ON ofo.tenant_id = $1 AND ofo.feature_id = f.id
       ORDER BY f.sort_order ASC`,
      [tenantId]
    );

    const map: Record<string, { enabled: boolean; limit: number | null; name: string }> = {};
    for (const row of res.rows) {
      const enabled = row.override_enabled !== null ? row.override_enabled : Boolean(row.plan_included);
      const limit = row.override_limit !== null ? row.override_limit : row.plan_limit;
      map[row.key] = { enabled, limit, name: row.name };
    }
    return map;
  });
}

export function requireEntitlement(featureKey: string) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    const u = request.authUser!;
    if (u.isSuperAdmin) return;
    if (!u.tenantId) {
      reply.code(403).send({ error: 'FORBIDDEN', message: 'Organization context required' });
      return;
    }
    const entitlements = await getOrgEntitlements(u.tenantId);
    const feat = entitlements[featureKey];
    if (!feat?.enabled) {
      reply.code(403).send({
        error: 'FEATURE_NOT_ENTITLED',
        message: `Your organization's current plan does not include "${feat?.name ?? featureKey}". Contact your Super Admin to enable or upgrade.`
      });
    }
  };
}
