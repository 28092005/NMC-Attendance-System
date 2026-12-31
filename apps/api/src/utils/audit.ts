import type pg from 'pg';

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
}

export async function writeAuditLog(client: pg.PoolClient, entry: AuditEntry): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (
      tenant_id, institution_id, actor_type, actor_id, actor_label,
      action, entity_type, entity_id, old_value, new_value,
      ip_address, user_agent, device_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13)`,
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
      entry.ipAddress ?? null,
      entry.userAgent ?? null,
      entry.deviceId ?? null
    ]
  );
}
