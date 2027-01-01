import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';

export interface AuditRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  deviceSummary?: string | null;
}

const auditCtxStorage = new AsyncLocalStorage<AuditRequestContext>();

export function runWithAuditContext<T>(ctx: AuditRequestContext, fn: () => T): T {
  return auditCtxStorage.run(ctx, fn);
}

export function getAuditRequestContext(): AuditRequestContext | undefined {
  return auditCtxStorage.getStore();
}

export function parseDeviceSummary(ua?: string | null, explicitPlatform?: string | null): string {
  const raw = String(ua ?? '').trim();
  if (!raw) return explicitPlatform ? String(explicitPlatform) : 'API / CLI';

  let os = 'Unknown OS';
  if (/Windows NT/i.test(raw)) os = 'Windows';
  else if (/Android/i.test(raw)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(raw)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(raw)) os = 'macOS';
  else if (/Linux/i.test(raw)) os = 'Linux';

  let client = 'Browser';
  if (/Expo|ReactNative|okhttp|CFNetwork/i.test(raw)) client = 'Mobile App';
  else if (/Edg\//i.test(raw)) client = 'Edge';
  else if (/Chrome\//i.test(raw) && !/Edg\//i.test(raw)) client = 'Chrome';
  else if (/Firefox\//i.test(raw)) client = 'Firefox';
  else if (/Safari\//i.test(raw) && !/Chrome\//i.test(raw)) client = 'Safari';
  else if (/node|undici|curl|Postman/i.test(raw)) client = 'Server / API Client';

  const formFactor = /Mobile|Android|iPhone|Mobile App/i.test(raw) ? 'Phone/Tablet' : /Server|API/i.test(client) ? '' : 'Desktop';
  return [client, os, formFactor].filter(Boolean).join(' · ');
}

export interface AuditEntry {
  tenantId?: string | null;
  institutionId?: string | null;
  actorType: 'SUPER_ADMIN' | 'USER' | 'SYSTEM';
  actorId?: string | null;
  actorLabel?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  deviceSummary?: string | null;
}

export async function writeAuditLog(client: pg.PoolClient, entry: AuditEntry): Promise<void> {
  const ctx = auditCtxStorage.getStore();
  const ip = entry.ipAddress ?? ctx?.ipAddress ?? null;
  const ua = entry.userAgent ?? ctx?.userAgent ?? null;
  const devId = entry.deviceId ?? ctx?.deviceId ?? null;
  const devSummary = entry.deviceSummary ?? ctx?.deviceSummary ?? parseDeviceSummary(ua);

  await client.query(
    `INSERT INTO audit_logs (
      tenant_id, institution_id, actor_type, actor_id, actor_label,
      action, entity_type, entity_id, old_value, new_value,
      ip_address, user_agent, device_id, device_summary
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14)`,
    [
      entry.tenantId ?? null,
      entry.institutionId ?? null,
      entry.actorType,
      entry.actorId ?? null,
      entry.actorLabel ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.oldValue !== undefined ? JSON.stringify(entry.oldValue) : null,
      entry.newValue !== undefined ? JSON.stringify(entry.newValue) : null,
      ip,
      ua,
      devId,
      devSummary
    ]
  );
}
