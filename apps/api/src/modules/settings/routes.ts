import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { holidayItemSchema, institutionSettingsPayloadSchema } from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { requireAnyPermission, requirePermission } from '../../plugins/auth.js';
import { writeAuditLog } from '../../utils/audit.js';

type CalendarTemplateItem = {
  date: string;
  name: string;
  type: 'PUBLIC' | 'INSTITUTION' | 'VACATION' | 'HALF_DAY' | 'EXAM_NO_CLASS';
};

const VARIABLE_EVENTS_BY_YEAR: Record<number, CalendarTemplateItem[]> = {
  2025: [
    { date: '2025-02-26', name: 'Maha Shivaratri', type: 'PUBLIC' },
    { date: '2025-03-30', name: 'Ugadi Festival', type: 'PUBLIC' },
    { date: '2025-03-31', name: 'Id-ul-Fitr (Ramzan)', type: 'PUBLIC' },
    { date: '2025-04-10', name: 'Mahavir Jayanti', type: 'PUBLIC' },
    { date: '2025-04-18', name: 'Good Friday', type: 'PUBLIC' },
    { date: '2025-06-07', name: 'Bakrid (Id-ul-Adha)', type: 'PUBLIC' },
    { date: '2025-08-27', name: 'Ganesh Chaturthi', type: 'PUBLIC' },
    { date: '2025-10-01', name: 'Mahanavami / Ayudha Puja', type: 'PUBLIC' },
    { date: '2025-10-02', name: 'Vijayadashami / Gandhi Jayanti', type: 'PUBLIC' },
    { date: '2025-10-20', name: 'Naraka Chaturdashi (Deepavali)', type: 'PUBLIC' },
    { date: '2025-10-22', name: 'Balipadyami (Deepavali)', type: 'PUBLIC' }
  ],
  2026: [
    { date: '2026-02-15', name: 'Maha Shivaratri', type: 'PUBLIC' },
    { date: '2026-03-03', name: 'Holi Festival', type: 'PUBLIC' },
    { date: '2026-03-19', name: 'Ugadi Festival', type: 'PUBLIC' },
    { date: '2026-03-21', name: 'Id-ul-Fitr (Ramzan)', type: 'PUBLIC' },
    { date: '2026-04-03', name: 'Good Friday', type: 'PUBLIC' },
    { date: '2026-05-27', name: 'Bakrid (Id-ul-Adha)', type: 'PUBLIC' },
    { date: '2026-08-26', name: 'Eid-e-Milad', type: 'PUBLIC' },
    { date: '2026-09-14', name: 'Ganesh Chaturthi', type: 'PUBLIC' },
    { date: '2026-10-20', name: 'Mahanavami / Ayudha Puja', type: 'PUBLIC' },
    { date: '2026-10-21', name: 'Vijayadashami (Dussehra)', type: 'PUBLIC' },
    { date: '2026-11-08', name: 'Deepavali (Diwali)', type: 'PUBLIC' },
    { date: '2026-11-27', name: 'Kanakadasa Jayanti', type: 'PUBLIC' }
  ],
  2027: [
    { date: '2027-03-06', name: 'Maha Shivaratri', type: 'PUBLIC' },
    { date: '2027-03-10', name: 'Id-ul-Fitr (Ramzan)', type: 'PUBLIC' },
    { date: '2027-03-22', name: 'Holi Festival', type: 'PUBLIC' },
    { date: '2027-03-26', name: 'Good Friday', type: 'PUBLIC' },
    { date: '2027-04-07', name: 'Ugadi Festival', type: 'PUBLIC' },
    { date: '2027-05-16', name: 'Bakrid (Id-ul-Adha)', type: 'PUBLIC' },
    { date: '2027-09-04', name: 'Ganesh Chaturthi', type: 'PUBLIC' },
    { date: '2027-10-09', name: 'Mahanavami / Ayudha Puja', type: 'PUBLIC' },
    { date: '2027-10-10', name: 'Vijayadashami (Dussehra)', type: 'PUBLIC' },
    { date: '2027-10-29', name: 'Deepavali (Diwali)', type: 'PUBLIC' }
  ]
};

const DEFAULT_INDIAN_HOLIDAY_TEMPLATE = (year: number): CalendarTemplateItem[] => {
  const fixed: CalendarTemplateItem[] = [
    { date: `${year}-01-01`, name: 'New Year Day', type: 'PUBLIC' },
    { date: `${year}-01-14`, name: 'Makar Sankranti / Pongal', type: 'PUBLIC' },
    { date: `${year}-01-26`, name: 'Republic Day', type: 'PUBLIC' },
    { date: `${year}-04-14`, name: 'Dr. B.R. Ambedkar Jayanti', type: 'PUBLIC' },
    { date: `${year}-04-20`, name: 'Summer Vacation Begins (Template)', type: 'VACATION' },
    { date: `${year}-05-01`, name: 'May Day / Labour Day', type: 'PUBLIC' },
    { date: `${year}-06-01`, name: 'Academic Year Reopens (Template)', type: 'INSTITUTION' },
    { date: `${year}-08-15`, name: 'Independence Day', type: 'PUBLIC' },
    { date: `${year}-09-05`, name: 'Teachers Day Celebration', type: 'INSTITUTION' },
    { date: `${year}-10-02`, name: 'Gandhi Jayanti', type: 'PUBLIC' },
    { date: `${year}-10-15`, name: 'Mid-Term Exam Window (Template)', type: 'EXAM_NO_CLASS' },
    { date: `${year}-11-01`, name: 'Karnataka Rajyotsava', type: 'PUBLIC' },
    { date: `${year}-11-14`, name: "Children's Day / Annual Event", type: 'INSTITUTION' },
    { date: `${year}-12-25`, name: 'Christmas Day', type: 'PUBLIC' },
    { date: `${year}-12-26`, name: 'Winter Break Starts (Template)', type: 'VACATION' }
  ];
  const variable = VARIABLE_EVENTS_BY_YEAR[year] ?? [];
  const merged = new Map<string, CalendarTemplateItem>();
  for (const item of [...fixed, ...variable]) {
    merged.set(item.date, item);
  }
  return Array.from(merged.values()).sort((a, b) => a.date.localeCompare(b.date));
};

export function registerSettingsRoutes(app: FastifyInstance): void {
  // Latest versioned settings for an institution
  app.get(
    '/api/v1/institutions/:id/settings',
    { preHandler: [requirePermission('settings', 'read')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const instRes = await client.query<{ id: string; name: string; code: string; unit_type: string }>(
          'SELECT id, name, code, unit_type FROM institutions WHERE id = $1 AND tenant_id = $2',
          [id, u.tenantId]
        );
        if (!instRes.rowCount) return null;

        const sRes = await client.query(
          `SELECT * FROM institution_settings
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY version DESC LIMIT 1`,
          [u.tenantId, id]
        );
        return {
          institution: instRes.rows[0],
          settings: sRes.rows[0] ?? null,
          serverTime: new Date().toISOString()
        };
      });
      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });
      return reply.send(out);
    }
  );

  // Version history (audit & offline reference)
  app.get(
    '/api/v1/institutions/:id/settings/history',
    { preHandler: [requirePermission('settings', 'history')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT id, version, effective_from, change_summary, updated_by, updated_by_name, created_at
           FROM institution_settings
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY version DESC LIMIT 50`,
          [u.tenantId, id]
        );
        return { items: res.rows };
      });
    }
  );

  // Save settings -> validates chronological order, inserts NEW immutable version, logs old/new diff, broadcasts via Redis/WS
  app.put(
    '/api/v1/institutions/:id/settings',
    { preHandler: [requirePermission('settings', 'update')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = institutionSettingsPayloadSchema.parse(req.body);
      const u = req.authUser!;

      const saved = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const instRes = await client.query<{ id: string; name: string }>(
          'SELECT id, name FROM institutions WHERE id = $1 AND tenant_id = $2',
          [id, u.tenantId]
        );
        if (!instRes.rowCount) return null;
        const inst = instRes.rows[0];

        const prevRes = await client.query(
          `SELECT * FROM institution_settings
           WHERE tenant_id = $1 AND institution_id = $2
           ORDER BY version DESC LIMIT 1`,
          [u.tenantId, id]
        );
        const prev = prevRes.rows[0] ?? null;
        const nextVersion = (prev?.version ?? 0) + 1;

        const insRes = await client.query(
          `INSERT INTO institution_settings (
            tenant_id, institution_id, version, effective_from,
            school_timings, gate_pass_rules, faculty_rules, attendance_rules,
            mwallet_mess_rules, transport_rules, security_rules,
            change_summary, updated_by, updated_by_name
          ) VALUES ($1,$2,$3,now(),$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13)
          RETURNING *`,
          [
            u.tenantId,
            id,
            nextVersion,
            JSON.stringify(body.school_timings),
            JSON.stringify(body.gate_pass_rules),
            JSON.stringify(body.faculty_rules),
            JSON.stringify(body.attendance_rules),
            JSON.stringify(body.mwallet_mess_rules),
            JSON.stringify(body.transport_rules),
            JSON.stringify(body.security_rules),
            body.change_summary ?? `Saved version ${nextVersion}`,
            u.id,
            u.name
          ]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'INSTITUTION_SETTINGS_SAVED',
          entityType: 'institution_settings',
          entityId: insRes.rows[0].id,
          oldValue: prev
            ? {
                version: prev.version,
                school_timings: prev.school_timings,
                gate_pass_rules: prev.gate_pass_rules,
                faculty_rules: prev.faculty_rules,
                attendance_rules: prev.attendance_rules,
                mwallet_mess_rules: prev.mwallet_mess_rules,
                transport_rules: prev.transport_rules,
                security_rules: prev.security_rules
              }
            : null,
          newValue: { version: nextVersion, ...body },
          ipAddress: req.ip
        });

        return { institution: inst, settings: insRes.rows[0] };
      });

      if (!saved) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });

      // Push immediately to online devices via Redis Pub/Sub -> WebSocket Hub
      await publishEvent(CHANNELS.SETTINGS_UPDATED, {
        tenantId: u.tenantId,
        institutionId: id,
        institutionName: saved.institution.name,
        version: saved.settings.version,
        updatedBy: u.name,
        effectiveFrom: saved.settings.effective_from
      });

      return reply.send({
        ...saved,
        message: `Settings Applied Successfully for ${saved.institution.name}`
      });
    }
  );

  // Holiday Calendar
  app.get(
    '/api/v1/institutions/:id/holidays',
    { preHandler: [requireAnyPermission(['settings.read', 'events.read', 'events.manage', 'attendance.read', 'notices.read', 'transport.read'])] },
    async (req) => {
      const { id } = req.params as { id: string };
      const { year } = req.query as { year?: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const params: unknown[] = [u.tenantId, id];
        let where = 'WHERE tenant_id = $1 AND institution_id = $2';
        if (year && /^\d{4}$/.test(year)) {
          params.push(Number(year));
          where += ' AND EXTRACT(YEAR FROM holiday_date) = $3';
        }
        const res = await client.query(
          `SELECT id, tenant_id, institution_id, holiday_date::text AS holiday_date, name, holiday_type,
                  is_auto_filled, half_day_end_time, disable_scanning, disable_parent_notifications, created_at
           FROM holiday_calendar ${where} ORDER BY holiday_date ASC`,
          params
        );
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/institutions/:id/holidays',
    { preHandler: [requireAnyPermission(['events.manage', 'settings.update'])] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = holidayItemSchema.parse(req.body);
      const u = req.authUser!;
      const row = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `INSERT INTO holiday_calendar (tenant_id, institution_id, holiday_date, name, holiday_type, is_auto_filled, half_day_end_time, disable_scanning, disable_parent_notifications)
           VALUES ($1,$2,$3,$4,$5,FALSE,$6,$7,$8)
           ON CONFLICT (tenant_id, institution_id, holiday_date)
           DO UPDATE SET name=EXCLUDED.name, holiday_type=EXCLUDED.holiday_type, half_day_end_time=EXCLUDED.half_day_end_time,
             disable_scanning=EXCLUDED.disable_scanning, disable_parent_notifications=EXCLUDED.disable_parent_notifications
           RETURNING id, tenant_id, institution_id, holiday_date::text AS holiday_date, name, holiday_type,
                     is_auto_filled, half_day_end_time, disable_scanning, disable_parent_notifications, created_at`,
          [
            u.tenantId,
            id,
            body.holiday_date,
            body.name,
            body.holiday_type,
            body.half_day_end_time ?? null,
            body.disable_scanning,
            body.disable_parent_notifications
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'HOLIDAY_UPSERTED',
          entityType: 'holiday_calendar',
          entityId: res.rows[0].id,
          newValue: res.rows[0],
          ipAddress: req.ip
        });
        return res.rows[0];
      });
      return reply.code(201).send(row);
    }
  );

  app.post(
    '/api/v1/institutions/:id/holidays/auto-fill',
    { preHandler: [requireAnyPermission(['events.manage', 'settings.update'])] },
    async (req) => {
      const { id } = req.params as { id: string };
      const { year } = z.object({ year: z.number().int().min(2024).max(2050) }).parse(req.body);
      const u = req.authUser!;
      const template = DEFAULT_INDIAN_HOLIDAY_TEMPLATE(year);
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        let added = 0;
        for (const h of template) {
          const blocksScan = h.type === 'PUBLIC' || h.type === 'VACATION';
          const r = await client.query(
            `INSERT INTO holiday_calendar (tenant_id, institution_id, holiday_date, name, holiday_type, is_auto_filled, disable_scanning, disable_parent_notifications)
             VALUES ($1,$2,$3,$4,$5,TRUE,$6,$6)
             ON CONFLICT (tenant_id, institution_id, holiday_date) DO NOTHING`,
            [u.tenantId, id, h.date, h.name, h.type, blocksScan]
          );
          added += r.rowCount ?? 0;
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'HOLIDAY_CALENDAR_AUTO_FILLED',
          entityType: 'holiday_calendar',
          entityId: id,
          newValue: { year, added },
          ipAddress: req.ip
        });
        return { ok: true, year, added };
      });
    }
  );

  app.delete(
    '/api/v1/institutions/:id/holidays/:holidayId',
    { preHandler: [requireAnyPermission(['events.manage', 'settings.update'])] },
    async (req, reply) => {
      const { id, holidayId } = req.params as { id: string; holidayId: string };
      const u = req.authUser!;
      const ok = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const r = await client.query(
          'DELETE FROM holiday_calendar WHERE id = $1 AND tenant_id = $2 AND institution_id = $3',
          [holidayId, u.tenantId, id]
        );
        return (r.rowCount ?? 0) > 0;
      });
      if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Holiday not found' });
      return reply.send({ ok: true });
    }
  );
}
