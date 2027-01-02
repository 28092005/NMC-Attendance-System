import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { corsOrigins } from './config/env.js';
import { isRedisAvailable } from './db/redis.js';
import { registerAttendanceRoutes } from './modules/attendance/routes.js';
import { registerAdmissionsRoutes } from './modules/admissions/routes.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import { registerBillingRoutes } from './modules/billing/routes.js';
import { registerCampusOpsRoutes } from './modules/campus-ops/routes.js';
import { registerCardRoutes } from './modules/cards/routes.js';
import { registerCustomFieldAndAuditRoutes } from './modules/custom-fields/routes.js';
import { registerInstitutionRoutes } from './modules/institutions/routes.js';
import { registerPlatformExtrasRoutes } from './modules/platform-extras/routes.js';
import { registerPublicRoutes } from './modules/public/routes.js';
import { registerRbacRoutes } from './modules/rbac/routes.js';
import { registerScannerRoutes } from './modules/scanner/routes.js';
import { registerSettingsRoutes } from './modules/settings/routes.js';
import { registerStaffRoutes } from './modules/staff/routes.js';
import { registerSuperAdminRoutes } from './modules/super-admin/routes.js';
import { registerSuperConsoleRoutes } from './modules/super-console/routes.js';
import { registerWorkflowRoutes } from './modules/workflows/routes.js';
import { registerWorkspaceRoutes } from './modules/workspaces/routes.js';
import { registerWebSocketHub } from './ws/hub.js';
import { writeAuditLog, parseDeviceSummary, runWithAuditContext } from './utils/audit.js';

export async function buildApp() {
  const app = Fastify({
    trustProxy: true,
    ignoreTrailingSlash: true,
    logger: process.env.NODE_ENV !== 'test'
  });

  app.addHook('onRequest', (req, _reply, done) => {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    const realIp = fwd || String(req.headers['cf-connecting-ip'] ?? '').trim() || req.ip;
    const ua = String(req.headers['user-agent'] ?? '');
    const devId = String(req.headers['x-device-id'] ?? '').trim() || null;
    const plat = String(req.headers['x-client-platform'] ?? '').trim() || null;
    runWithAuditContext(
      {
        ipAddress: realIp,
        userAgent: ua || null,
        deviceId: devId,
        deviceSummary: parseDeviceSummary(ua, plat)
      },
      done
    );
  });

  app.decorateRequest('authUser', null);

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  });
  await app.register(cors, {
    origin: corsOrigins,
    credentials: true
  });
  await app.register(rateLimit, {
    max: 200,
    timeWindow: '1 minute'
  });
  await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024 } });
  await app.register(websocket);

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    if (err instanceof ZodError) {
      const prettifyKey = (path: Array<string | number>): string => {
        const last = String(path[path.length - 1] ?? 'field');
        return last
          .replace(/_/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
      };
      const fieldErrors: Record<string, string> = {};
      const friendlyList: string[] = [];
      for (const iss of err.issues) {
        const label = prettifyKey(iss.path);
        let msg = iss.message;
        if (/^String must contain at least (\d+)/i.test(msg)) {
          const n = msg.match(/(\d+)/)?.[1] ?? '1';
          msg = `Please fill in "${label}" (at least ${n} character${n === '1' ? '' : 's'}).`;
        } else if (/^Invalid email/i.test(msg)) {
          msg = `Please enter a valid email address for "${label}".`;
        } else if (/^Required$/i.test(msg)) {
          msg = `Required (*): Please fill in "${label}".`;
        } else if (/^Number must be greater than or equal to/i.test(msg)) {
          const n = msg.match(/[\d.]+/)?.[0] ?? '';
          msg = `"${label}" must be at least ${n}.`;
        } else if (/^Number must be less than or equal to/i.test(msg)) {
          const n = msg.match(/[\d.]+/)?.[0] ?? '';
          msg = `"${label}" must be at most ${n}.`;
        }
        const key = iss.path.join('.') || 'form';
        if (!fieldErrors[key]) fieldErrors[key] = msg;
        friendlyList.push(msg);
      }
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: friendlyList[0] ?? 'Please fill in all required (*) fields correctly.',
        fieldErrors,
        issues: err.issues
      });
    }
    if (err.code === '23505') {
      return reply.code(409).send({ error: 'DUPLICATE_ENTRY', message: 'Record already exists' });
    }
    if (err.statusCode) {
      return reply.code(err.statusCode).send({ error: 'REQUEST_ERROR', message: err.message });
    }
    app.log.error(err);
    return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Unexpected server error' });
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'campus-smart-attendance-api',
    redis: isRedisAvailable() ? 'connected' : 'in-memory-fallback',
    timestamp: new Date().toISOString()
  }));

  registerWebSocketHub(app);
  registerPublicRoutes(app);
  registerAuthRoutes(app);
  registerWorkspaceRoutes(app);
  registerSuperAdminRoutes(app);
  registerSuperConsoleRoutes(app);
  registerBillingRoutes(app);
  registerCardRoutes(app);
  registerAdmissionsRoutes(app);
  registerPlatformExtrasRoutes(app);
  registerInstitutionRoutes(app);
  registerRbacRoutes(app);
  registerStaffRoutes(app);
  registerScannerRoutes(app);
  registerAttendanceRoutes(app);
  registerWorkflowRoutes(app);
  registerCampusOpsRoutes(app);
  registerSettingsRoutes(app);
  registerCustomFieldAndAuditRoutes(app);

  return app;
}
