import type { FastifyReply, FastifyRequest } from 'fastify';
import { normalizeClassKey, permKey, type TeacherScope } from '@campus/shared';
import { withDbContext } from '../db/pool.js';
import { verifyAccessToken, type AccessTokenClaims } from '../utils/crypto.js';

export interface AuthUser {
  id: string;
  actorType: 'SUPER_ADMIN' | 'USER';
  tenantId: string | null;
  institutionId: string | null;
  allowedInstitutionIds: string[] | null;
  isSuperAdmin: boolean;
  isTenantAdmin: boolean;
  isUnitAdmin: boolean;
  mustChangePassword: boolean;
  platform: 'MOBILE' | 'WEB';
  name: string;
  linkedPersonId: string | null;
  teacherScope: TeacherScope;
  assignedClasses: string[];
  viewClasses: string[];
  activeSubClasses: string[];
  roleCodes: string[];
  roleIds: string[];
  defaultScreen: string | null;
  permissions: Set<string>;
  allowedScreens: Set<string>;
  allowedPlatforms: Set<'MOBILE' | 'WEB'>;
}

export function isUnrestrictedClassUser(u: AuthUser): boolean {
  if (u.isSuperAdmin || u.isTenantAdmin || u.permissions.has('*')) return true;
  if (u.roleCodes.some((c) => /PRINCIPAL|ADMIN|VICE_PRINCIPAL|HEAD/i.test(c))) return true;
  return u.teacherScope === 'ALL_CLASSES';
}

export function canViewClass(u: AuthUser, classSection: string): boolean {
  if (isUnrestrictedClassUser(u)) return true;
  if (u.teacherScope === 'NON_CLASS_VIEW_ALL' && u.viewClasses.length === 0) return true;
  const targetKey = normalizeClassKey(classSection);
  if (!targetKey) return true;
  const allowed = new Set([...u.assignedClasses, ...u.viewClasses, ...u.activeSubClasses].map(normalizeClassKey));
  return allowed.has(targetKey);
}

export function canEditClassAttendance(u: AuthUser, classSection: string): boolean {
  if (isUnrestrictedClassUser(u)) return true;
  const targetKey = normalizeClassKey(classSection);
  if (!targetKey) return false;
  const subKeys = new Set(u.activeSubClasses.map(normalizeClassKey));
  if (subKeys.has(targetKey)) return true;
  if (u.teacherScope === 'NON_CLASS_VIEW_ALL') return false;
  if (u.teacherScope === 'CLASS_TEACHER') {
    const assignedKeys = new Set(u.assignedClasses.map(normalizeClassKey));
    return assignedKeys.has(targetKey);
  }
  return true;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

export async function loadUserAccess(claims: AccessTokenClaims): Promise<AuthUser> {
  if (claims.isSuperAdmin && claims.actorType === 'SUPER_ADMIN') {
    return {
      id: claims.sub,
      actorType: 'SUPER_ADMIN',
      tenantId: null,
      institutionId: null,
      allowedInstitutionIds: null,
      isSuperAdmin: true,
      isTenantAdmin: false,
      isUnitAdmin: false,
      mustChangePassword: false,
      platform: claims.platform,
      name: claims.name,
      linkedPersonId: null,
      teacherScope: 'ALL_CLASSES',
      assignedClasses: [],
      viewClasses: [],
      activeSubClasses: [],
      roleCodes: ['SUPER_ADMIN'],
      roleIds: [],
      defaultScreen: 'super.tenants',
      permissions: new Set(['*']),
      allowedScreens: new Set(['*']),
      allowedPlatforms: new Set(['WEB', 'MOBILE'])
    };
  }

  return withDbContext({ tenantId: claims.tenantId, userId: claims.sub }, async (client) => {
    const tenantRes = await client.query<{ status: string; hold_reason: string | null }>(
      'SELECT status, hold_reason FROM tenants WHERE id = $1 LIMIT 1',
      [claims.tenantId]
    );
    const tRow = tenantRes.rows[0];
    if (!tRow) {
      throw Object.assign(new Error('Workspace not found'), { statusCode: 401 });
    }
    if (tRow.status === 'HOLD') {
      throw Object.assign(
        new Error(
          tRow.hold_reason
            ? `Organization access is currently ON HOLD: ${tRow.hold_reason}. Contact Platform Support.`
            : 'Organization access is currently ON HOLD. Contact Platform Support.'
        ),
        { statusCode: 403, errorCode: 'TENANT_ON_HOLD' }
      );
    }
    if (tRow.status === 'SUSPENDED') {
      throw Object.assign(
        new Error('Workspace is suspended. Contact Platform Support.'),
        { statusCode: 403, errorCode: 'TENANT_SUSPENDED' }
      );
    }

    const userRes = await client.query<{
      id: string;
      institution_id: string | null;
      unit_admin_institution_ids: string[] | null;
      full_name: string;
      is_tenant_admin: boolean;
      is_active: boolean;
      must_change_password: boolean;
      linked_person_id: string | null;
      teacher_scope: TeacherScope | null;
      assigned_classes: string[] | null;
      view_classes: string[] | null;
    }>(
      `SELECT id, institution_id, unit_admin_institution_ids, full_name, is_tenant_admin, is_active, must_change_password,
              linked_person_id, teacher_scope, assigned_classes, view_classes
       FROM users WHERE id = $1 AND tenant_id = $2`,
      [claims.sub, claims.tenantId]
    );
    if (!userRes.rowCount || !userRes.rows[0].is_active) {
      throw Object.assign(new Error('Account is inactive or not found'), { statusCode: 401 });
    }

    const user = userRes.rows[0];
    if (user.is_tenant_admin) {
      return {
        id: user.id,
        actorType: 'USER',
        tenantId: claims.tenantId,
        institutionId: user.institution_id ?? null,
        allowedInstitutionIds: null,
        isSuperAdmin: false,
        isTenantAdmin: true,
        isUnitAdmin: false,
        mustChangePassword: user.must_change_password,
        platform: claims.platform,
        name: user.full_name,
        linkedPersonId: user.linked_person_id ?? null,
        teacherScope: 'ALL_CLASSES',
        assignedClasses: [],
        viewClasses: [],
        activeSubClasses: [],
        roleCodes: ['TENANT_ADMIN'],
        roleIds: [],
        defaultScreen: 'admin.dashboard',
        permissions: new Set(['*']),
        allowedScreens: new Set(['*']),
        allowedPlatforms: new Set(['WEB', 'MOBILE'])
      };
    }

    // Zero access by default: aggregate ONLY currently active roles and permissions.
    const roleRes = await client.query<{
      id: string;
      code: string;
      default_screen: string | null;
      allowed_platforms: string[];
      allowed_screens: string[];
    }>(
      `SELECT r.id, r.code, r.default_screen, r.allowed_platforms, r.allowed_screens
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
       WHERE ur.tenant_id = $1
         AND ur.user_id = $2
         AND r.is_active = TRUE
         AND (ur.valid_from IS NULL OR ur.valid_from <= now())
         AND (ur.valid_until IS NULL OR ur.valid_until >= now())
       ORDER BY r.is_template_seed DESC, r.created_at ASC`,
      [claims.tenantId, user.id]
    );

    const allowedPlatforms = new Set<'MOBILE' | 'WEB'>();
    const allowedScreens = new Set<string>();
    const roleCodes: string[] = [];
    const roleIds: string[] = [];
    let defaultScreen: string | null = null;
    for (const row of roleRes.rows) {
      roleIds.push(row.id);
      roleCodes.push(row.code);
      if (!defaultScreen && row.default_screen) defaultScreen = row.default_screen;
      for (const p of row.allowed_platforms ?? []) {
        if (p === 'MOBILE' || p === 'WEB') allowedPlatforms.add(p);
      }
      for (const s of row.allowed_screens ?? []) {
        allowedScreens.add(s);
      }
    }

    const permRes = await client.query<{ module: string; action: string }>(
      `SELECT DISTINCT p.module, p.action
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
       JOIN role_permissions rp ON rp.role_id = r.id AND rp.tenant_id = ur.tenant_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ur.tenant_id = $1
         AND ur.user_id = $2
         AND r.is_active = TRUE
         AND (ur.valid_from IS NULL OR ur.valid_from <= now())
         AND (ur.valid_until IS NULL OR ur.valid_until >= now())`,
      [claims.tenantId, user.id]
    );

    // Compute active approved substitution class coverage for today (leave approvals + substitution matrix)
    const subRes = await client.query<{ class_section: string }>(
      `SELECT DISTINCT class_section FROM (
         SELECT class_section
         FROM staff_leave_requests
         WHERE tenant_id = $1
           AND substitute_user_id = $2
           AND status = 'APPROVED'
           AND CURRENT_DATE BETWEEN start_date AND end_date
           AND (substitute_expires_at IS NULL OR substitute_expires_at >= now())
           AND COALESCE(class_section, '') <> ''
         UNION
         SELECT class_section
         FROM substitution_matrix_assignments
         WHERE tenant_id = $1
           AND substitute_user_id = $2
           AND is_active = TRUE
           AND assignment_date = CURRENT_DATE
           AND COALESCE(class_section, '') <> ''
       ) subs`,
      [claims.tenantId, user.id]
    );

    const permissions = new Set(permRes.rows.map((r) => permKey(r.module, r.action)));
    const isUnitAdmin = roleCodes.some((c) => c.toUpperCase() === 'UNIT_ADMIN');
    const unitIdsRaw = Array.isArray(user.unit_admin_institution_ids) ? user.unit_admin_institution_ids : [];
    const mergedUnitIds = Array.from(
      new Set([...unitIdsRaw, ...(user.institution_id ? [user.institution_id] : [])].filter(Boolean))
    );
    // Strict unit isolation for ALL non-tenant-admin staff (Teachers, Principals, Guards, Unit Admins) assigned to specific unit(s)
    const allowedInstitutionIds =
      mergedUnitIds.length > 0
        ? mergedUnitIds
        : isUnitAdmin
          ? []
          : null;

    return {
      id: user.id,
      actorType: 'USER',
      tenantId: claims.tenantId,
      institutionId: (allowedInstitutionIds?.[0] ?? user.institution_id) ?? null,
      allowedInstitutionIds,
      isSuperAdmin: false,
      isTenantAdmin: false,
      isUnitAdmin,
      mustChangePassword: user.must_change_password,
      platform: claims.platform,
      name: user.full_name,
      linkedPersonId: user.linked_person_id ?? null,
      teacherScope: user.teacher_scope ?? 'ALL_CLASSES',
      assignedClasses: Array.isArray(user.assigned_classes) ? user.assigned_classes : [],
      viewClasses: Array.isArray(user.view_classes) ? user.view_classes : [],
      activeSubClasses: subRes.rows.map((r) => r.class_section),
      roleCodes,
      roleIds,
      defaultScreen,
      permissions,
      allowedScreens,
      allowedPlatforms
    };
  });
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  let token: string | null = null;
  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length).trim();
  } else if (typeof request.headers.cookie === 'string') {
    const match = request.headers.cookie.match(/(?:^|;\s*)campus_access=([^;]+)/);
    if (match) token = decodeURIComponent(match[1]);
  }
  if (!token) {
    reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Missing access token' });
    return;
  }
  try {
    const claims = await verifyAccessToken(token);
    const access = await loadUserAccess(claims);
    if (!access.isSuperAdmin && !access.isTenantAdmin && !access.allowedPlatforms.has(access.platform)) {
      reply.code(403).send({ error: 'PLATFORM_FORBIDDEN', message: `Your role cannot access ${access.platform}` });
      return;
    }

    // Hard server-side gate: no other API route is reachable until user replaces temporary password
    const pathOnly = request.url.split('?')[0];
    const allowedWhileMustChange = new Set([
      '/api/v1/auth/me',
      '/api/v1/auth/change-password',
      '/api/v1/auth/logout'
    ]);
    if (access.mustChangePassword && !allowedWhileMustChange.has(pathOnly)) {
      reply.code(403).send({
        error: 'MUST_CHANGE_PASSWORD',
        message: 'You must set a new password before accessing any other page.'
      });
      return;
    }

    request.authUser = access;

    // Enforce strict unit/institution boundary for Unit Admins across query, body, and /institutions/:id params
    if (access.allowedInstitutionIds !== null) {
      const allowedSet = new Set(access.allowedInstitutionIds);
      const pathClean = request.url.split('?')[0];
      const instPathMatch = pathClean.match(/^\/api\/v1\/institutions\/([0-9a-f-]{36})(?:\/|$)/i);
      const qObj = (request.query ?? {}) as Record<string, unknown>;
      const bObj = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
      const candidateInstId =
        instPathMatch?.[1] ||
        (typeof qObj.institutionId === 'string' ? qObj.institutionId : undefined) ||
        (typeof bObj.institution_id === 'string' ? bObj.institution_id : undefined);
      if (candidateInstId && !allowedSet.has(candidateInstId)) {
        reply.code(403).send({
          error: 'UNIT_FORBIDDEN',
          message: 'Your Unit Admin access is restricted to your assigned unit(s) only.'
        });
        return;
      }
    }

    // Optional workspace slug header verification: never trust URL/header slug alone
    const headerSlugRaw = request.headers['x-workspace-slug'];
    const headerSlug = typeof headerSlugRaw === 'string' ? headerSlugRaw.trim().toLowerCase() : '';
    if (headerSlug && !access.isSuperAdmin) {
      const targetTenantId = await withDbContext({ isSuperAdmin: true }, async (client) => {
        const direct = await client.query<{ id: string }>(
          'SELECT id FROM tenants WHERE lower(slug) = $1 LIMIT 1',
          [headerSlug]
        );
        if (direct.rowCount) return direct.rows[0].id;
        const alias = await client.query<{ tenant_id: string }>(
          'SELECT tenant_id FROM tenant_slug_aliases WHERE lower(old_slug) = $1 LIMIT 1',
          [headerSlug]
        );
        return alias.rows[0]?.tenant_id ?? null;
      });
      if (!targetTenantId) {
        reply.code(404).send({ error: 'WORKSPACE_NOT_FOUND', message: `Workspace "${headerSlug}" not found` });
        return;
      }
      if (targetTenantId !== access.tenantId) {
        reply.code(403).send({ error: 'WORKSPACE_FORBIDDEN', message: 'Access denied for this workspace slug' });
        return;
      }
    }
  } catch (err: any) {
    if (err?.statusCode === 403) {
      reply.code(403).send({
        error: err?.errorCode ?? 'FORBIDDEN',
        message: err?.message ?? 'Access denied'
      });
      return;
    }
    reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Invalid or expired access token' });
  }
}

export async function canApproveWorkflow(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: any[] }> },
  u: AuthUser,
  institutionId: string,
  workflowTypes: string[]
): Promise<boolean> {
  if (u.isSuperAdmin || u.isTenantAdmin || u.isUnitAdmin || u.permissions.has('*')) return true;
  if (!u.tenantId || !institutionId || workflowTypes.length === 0) return false;

  const isPrincipalRole = u.roleCodes.some((c) => /^(PRINCIPAL|VICE_PRINCIPAL|HEAD|DIRECTOR)$/i.test(c));
  const routesRes = await client.query(
    `SELECT approver_user_id, approver_role_id, backup_user_id, backup_role_id
     FROM approval_routes
     WHERE tenant_id = $1
       AND institution_id = $2
       AND workflow_type = ANY($3::text[])
       AND is_active = TRUE`,
    [u.tenantId, institutionId, workflowTypes]
  );

  // If Admin configured explicit role/user routing in Approval & Alert Routing, follow THAT strictly across all roles
  const configured = routesRes.rows;
  if (configured.length > 0) {
    const hasExplicitAssignment = configured.some(
      (r) => r.approver_user_id || r.approver_role_id || r.backup_user_id || r.backup_role_id
    );
    const roleSet = new Set(u.roleIds);
    const matchedExplicit = configured.some(
      (r) =>
        r.approver_user_id === u.id ||
        r.backup_user_id === u.id ||
        (r.approver_role_id && roleSet.has(r.approver_role_id)) ||
        (r.backup_role_id && roleSet.has(r.backup_role_id))
    );
    if (matchedExplicit) return true;
    // Any row set to NULL ("Default Admin / Principal") falls back to Principal role (never regular Teacher)
    const hasDefaultAdminFallback = configured.some((r) => !r.approver_user_id && !r.approver_role_id);
    return hasExplicitAssignment ? hasDefaultAdminFallback && isPrincipalRole : isPrincipalRole;
  }

  // No routing configured yet -> Default Admin / Principal only
  return isPrincipalRole;
}

export function requireSuperAdmin() {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (!request.authUser?.isSuperAdmin) {
      reply.code(403).send({ error: 'FORBIDDEN', message: 'SUPER_ADMIN access required' });
    }
  };
}

export function requireTenantUser() {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (!request.authUser?.tenantId) {
      reply.code(403).send({ error: 'FORBIDDEN', message: 'Tenant user session required' });
    }
  };
}

export function requirePermission(moduleName: string, action: string) {
  const needed = permKey(moduleName, action);
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    const u = request.authUser!;
    if (!u.tenantId) {
      reply.code(403).send({ error: 'FORBIDDEN', message: 'Tenant context required' });
      return;
    }
    if (u.isTenantAdmin || u.permissions.has('*') || u.permissions.has(needed)) {
      return;
    }
    reply.code(403).send({
      error: 'FORBIDDEN',
      message: `Missing required permission: ${needed}`
    });
  };
}

export function requireAnyPermission(permKeys: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    const u = request.authUser!;
    if (!u.tenantId) {
      reply.code(403).send({ error: 'FORBIDDEN', message: 'Tenant context required' });
      return;
    }
    if (
      u.isSuperAdmin ||
      u.isTenantAdmin ||
      u.isUnitAdmin ||
      u.permissions.has('*') ||
      permKeys.some((k) => u.permissions.has(k))
    ) {
      return;
    }
    reply.code(403).send({
      error: 'FORBIDDEN',
      message: `Missing required permission (${permKeys.join(' or ')})`
    });
  };
}
