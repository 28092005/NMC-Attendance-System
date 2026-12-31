import type { FastifyInstance } from 'fastify';
import { isReservedSlug } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { authenticate } from '../../plugins/auth.js';

export function registerWorkspaceRoutes(app: FastifyInstance): void {
  /**
   * Resolves a workspace slug for the authenticated user.
   * Security: ALWAYS validates membership against req.authUser.tenantId — never trusts URL slug alone.
   */
  app.get('/api/v1/workspaces/:slug', { preHandler: [authenticate] }, async (req, reply) => {
    const rawSlug = String((req.params as { slug?: string }).slug ?? '').trim().toLowerCase();
    if (!rawSlug || isReservedSlug(rawSlug)) {
      return reply.code(404).send({
        error: 'WORKSPACE_NOT_FOUND',
        message: 'Workspace not found.'
      });
    }

    const u = req.authUser!;
    const resolved = await withDbContext({ isSuperAdmin: true }, async (client) => {
      const direct = await client.query<{
        id: string;
        slug: string;
        display_name: string;
        legal_name: string;
        status: string;
      }>('SELECT id, slug, display_name, legal_name, status FROM tenants WHERE lower(slug) = $1 LIMIT 1', [rawSlug]);
      if (direct.rowCount) {
        return { tenant: direct.rows[0], redirectToSlug: null as string | null };
      }

      // Check alias table for renamed slugs so old bookmarks never 404
      const alias = await client.query<{
        id: string;
        slug: string;
        display_name: string;
        legal_name: string;
        status: string;
      }>(
        `SELECT t.id, t.slug, t.display_name, t.legal_name, t.status
         FROM tenant_slug_aliases a
         JOIN tenants t ON t.id = a.tenant_id
         WHERE lower(a.old_slug) = $1 LIMIT 1`,
        [rawSlug]
      );
      if (alias.rowCount) {
        return { tenant: alias.rows[0], redirectToSlug: alias.rows[0].slug };
      }
      return null;
    });

    if (!resolved) {
      return reply.code(404).send({
        error: 'WORKSPACE_NOT_FOUND',
        message: `Workspace "${rawSlug}" does not exist.`
      });
    }

    if (!u.isSuperAdmin && u.tenantId !== resolved.tenant.id) {
      return reply.code(403).send({
        error: 'WORKSPACE_FORBIDDEN',
        message: `Access denied. You do not belong to workspace "${resolved.tenant.slug}".`
      });
    }

    return reply.send(resolved);
  });
}
