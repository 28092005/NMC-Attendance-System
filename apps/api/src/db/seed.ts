import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import pg from 'pg';
import { DEFAULT_INSTITUTION_SETTINGS, PERMISSION_CATALOG } from '@campus/shared';
import { env } from '../config/env.js';

const ROLE_TEMPLATES = [
  {
    code: 'PRINCIPAL',
    name: 'Principal',
    default_screen: 'principal.home',
    description: 'Editable template for campus head approving passes, leave, and locked rolls.',
    allowed_platforms: ['WEB', 'MOBILE'],
    allowed_screens: [
      'principal.home',
      'admin.settings.events',
      'admin.audit',
      'passes.manage',
      'attendance.roll',
      'leave.manage',
      'wallet.manage',
      'transport.home',
      'reports.hub'
    ],
    perms: [
      'institutions.read',
      'settings.read',
      'settings.history',
      'events.read',
      'users.read',
      'passes.read',
      'passes.approve_final',
      'attendance.read',
      'attendance.unlock',
      'leave.read',
      'leave.approve',
      'leave.substitute_assign',
      'availability.toggle',
      'transport.read',
      'notices.read',
      'notices.send',
      'reports.read',
      'reports.export',
      'audit.read',
      'devices.read'
    ]
  },
  {
    code: 'VICE_PRINCIPAL',
    name: 'Vice Principal',
    default_screen: 'principal.home',
    description: 'Editable template acting as co-approver or backup for Principal.',
    allowed_platforms: ['WEB', 'MOBILE'],
    allowed_screens: ['principal.home', 'admin.settings.events', 'passes.manage', 'attendance.roll', 'leave.manage', 'transport.home', 'reports.hub'],
    perms: [
      'institutions.read',
      'settings.read',
      'events.read',
      'passes.read',
      'passes.approve_final',
      'attendance.read',
      'leave.read',
      'leave.approve',
      'leave.substitute_assign',
      'transport.read',
      'notices.read',
      'notices.send',
      'reports.read',
      'reports.export'
    ]
  },
  {
    code: 'TEACHER',
    name: 'Teacher',
    default_screen: 'teacher.home',
    description: 'Editable template for class attendance roll, class passes, and staff leave.',
    allowed_platforms: ['MOBILE', 'WEB'],
    allowed_screens: ['teacher.home', 'attendance.roll', 'passes.manage', 'leave.manage', 'reports.hub', 'admin.settings.events'],
    perms: [
      'events.read',
      'passes.read',
      'passes.request',
      'attendance.mark',
      'attendance.read',
      'leave.read',
      'leave.request',
      'availability.toggle',
      'transport.read',
      'notices.read'
    ]
  },
  {
    code: 'BUS_DRIVER',
    name: 'Bus Driver',
    default_screen: 'transport.home',
    description: 'Dedicated Bus Driver login: streams GPS & scans Pickup/Drop ONLY for assigned bus route.',
    allowed_platforms: ['MOBILE', 'WEB'],
    allowed_screens: ['transport.home'],
    perms: ['transport.read', 'transport.operate', 'scanner.bus']
  },
  {
    code: 'GUARD',
    name: 'Gate Guard',
    default_screen: 'scanner.main',
    description: 'Editable template for gate entry/exit scanning and temporary forgotten-card passes.',
    allowed_platforms: ['MOBILE'],
    allowed_screens: ['scanner.main', 'passes.manage'],
    perms: ['settings.read', 'scanner.gate_entry', 'scanner.gate_exit', 'passes.forgotten_issue', 'cards.temp_issue']
  },
  {
    code: 'CLERK',
    name: 'Clerk',
    default_screen: 'reports.hub',
    description: 'Editable template for ID card exports and configurable SATS/KSEAB export.',
    allowed_platforms: ['WEB'],
    allowed_screens: ['admin.dashboard', 'reports.hub'],
    perms: ['institutions.read', 'cards.read', 'cards.issue', 'reports.read', 'reports.export', 'exports.sats_kseab']
  },
  {
    code: 'MESS_STAFF',
    name: 'Mess Staff',
    default_screen: 'wallet.manage',
    description: 'Editable template for mess and canteen QR scanning and m-Wallet.',
    allowed_platforms: ['MOBILE', 'WEB'],
    allowed_screens: ['wallet.manage', 'scanner.main'],
    perms: ['settings.read', 'cards.read', 'scanner.mess', 'scanner.canteen', 'mess.manage']
  },
  {
    code: 'PARENT',
    name: 'Parent',
    default_screen: 'parent.home',
    description: 'Editable template for parent notices and child gate pass requests.',
    allowed_platforms: ['MOBILE', 'WEB'],
    allowed_screens: ['parent.home', 'passes.manage', 'reports.hub', 'transport.home', 'admin.settings.events'],
    perms: ['passes.request', 'notices.read', 'attendance.read', 'transport.read', 'events.read']
  },
  {
    code: 'STUDENT',
    name: 'Student',
    default_screen: 'parent.home',
    description: 'Editable template for student view.',
    allowed_platforms: ['MOBILE', 'WEB'],
    allowed_screens: ['parent.home', 'passes.manage', 'reports.hub', 'transport.home', 'admin.settings.events'],
    perms: ['passes.request', 'notices.read', 'attendance.read', 'transport.read', 'events.read']
  },
  {
    code: 'UNIT_ADMIN',
    name: 'Unit Admin',
    default_screen: 'admin.dashboard',
    description: 'Full Admin capabilities (edit/manage everything) scoped strictly to assigned unit(s) only.',
    allowed_platforms: ['WEB', 'MOBILE'],
    allowed_screens: [
      'admin.dashboard', 'principal.home', 'teacher.home', 'admin.settings.timings_rules',
      'admin.settings.events', 'admin.settings.payment',
      'admin.branding', 'admin.roles', 'admin.users', 'admin.admissions', 'admin.routing',
      'admin.custom_fields', 'admin.audit', 'scanner.main', 'cards.designer', 'passes.manage',
      'attendance.roll', 'leave.manage', 'wallet.manage', 'transport.home', 'reports.hub'
    ],
    perms: PERMISSION_CATALOG
      .filter((p) => !(p.module === 'institutions' && p.action === 'create') && !(p.module === 'billing' && p.action === 'upgrade'))
      .map((p) => `${p.module}.${p.action}`)
  }
];

async function hashPw(pw: string): Promise<string> {
  return argon2.hash(pw, { type: argon2.argon2id });
}

export async function runSeed(connectionString = env.DB_MIGRATOR_URL): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_super_admin', 'true', true)`);

    // 1. Global Permissions Catalog
    const permIdMap = new Map<string, string>();
    for (const p of PERMISSION_CATALOG) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO permissions (module, action, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (module, action) DO UPDATE SET description = EXCLUDED.description
         RETURNING id`,
        [p.module, p.action, p.description]
      );
      permIdMap.set(`${p.module}.${p.action}`, res.rows[0].id);
    }

    // 2. Super Admin account (password comes from SEED_SUPER_ADMIN_PASSWORD env in production)
    const seedSuperPw = process.env.SEED_SUPER_ADMIN_PASSWORD || 'Sourav@27';
    const superHash = await hashPw(seedSuperPw);
    await client.query(
      `INSERT INTO platform_users (email, password_hash, full_name, is_super_admin)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (email) DO NOTHING`,
      ['superadmin@campus.local', superHash, 'Platform Super Admin']
    );

    // 3. SaaS Plans
    const plans = [
      {
        code: 'STARTER',
        name: 'Starter Campus',
        price_paise: 149900,
        validity_days: 30,
        grace_period_days: 7,
        max_students: 500,
        max_staff: 50,
        max_devices: 5,
        max_institutions: 1,
        enabled_modules: ['settings', 'branding', 'roles', 'cards', 'scanner', 'passes', 'attendance', 'reports']
      },
      {
        code: 'CAMPUS_PRO',
        name: 'Campus Pro (Multi-Unit)',
        price_paise: 499900,
        validity_days: 365,
        grace_period_days: 14,
        max_students: 3000,
        max_staff: 300,
        max_devices: 30,
        max_institutions: 6,
        enabled_modules: ['settings', 'branding', 'roles', 'cards', 'scanner', 'passes', 'attendance', 'reports', 'mwallet_mess']
      },
      {
        code: 'ENTERPRISE',
        name: 'Enterprise Trust',
        price_paise: 1299900,
        validity_days: 365,
        grace_period_days: 21,
        max_students: 15000,
        max_staff: 1500,
        max_devices: 150,
        max_institutions: 25,
        enabled_modules: [
          'settings',
          'branding',
          'roles',
          'cards',
          'scanner',
          'passes',
          'attendance',
          'reports',
          'mwallet_mess',
          'transport'
        ]
      }
    ];

    const planIdByCode = new Map<string, string>();
    for (const plan of plans) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO plans (code, name, price_paise, validity_days, grace_period_days, max_students, max_staff, max_devices, max_institutions, enabled_modules)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [
          plan.code,
          plan.name,
          plan.price_paise,
          plan.validity_days,
          plan.grace_period_days,
          plan.max_students,
          plan.max_staff,
          plan.max_devices,
          plan.max_institutions,
          JSON.stringify(plan.enabled_modules)
        ]
      );
      planIdByCode.set(plan.code, res.rows[0].id);
    }

    // 4. Seed Demo Tenant A (NMC Campus) & Tenant B (Alpha Academy) for RLS verification
    const adminHash = await hashPw('Admin@2026!');
    const staffHash = await hashPw('Staff@2026!');

    const seedTenant = async (cfg: {
      slug: string;
      legalName: string;
      displayName: string;
      email: string;
      phone: string;
      adminUsername: string;
      adminEmail: string;
      planCode: string;
      institutions: Array<{ code: string; name: string; unitType: string }>;
    }) => {
      const tRes = await client.query<{ id: string }>(
        `INSERT INTO tenants (slug, legal_name, display_name, status, primary_contact_email, primary_contact_phone)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $5)
         ON CONFLICT (slug) DO UPDATE SET display_name = EXCLUDED.display_name
         RETURNING id`,
        [cfg.slug, cfg.legalName, cfg.displayName, cfg.email, cfg.phone]
      );
      const tenantId = tRes.rows[0].id;

      // Subscription (if none exists yet)
      const subExists = await client.query(
        'SELECT 1 FROM subscriptions WHERE tenant_id = $1 LIMIT 1',
        [tenantId]
      );
      if (!subExists.rowCount) {
        const planId = planIdByCode.get(cfg.planCode)!;
        const planRow = await client.query('SELECT * FROM plans WHERE id = $1', [planId]);
        const p = planRow.rows[0];
        const expiresAt = new Date(Date.now() + p.validity_days * 86_400_000);
        const graceEndsAt = new Date(expiresAt.getTime() + p.grace_period_days * 86_400_000);
        await client.query(
          `INSERT INTO subscriptions (tenant_id, plan_id, status, starts_at, expires_at, grace_ends_at, limits_snapshot, modules_snapshot)
           VALUES ($1, $2, 'ACTIVE', now(), $3, $4, $5::jsonb, $6::jsonb)`,
          [
            tenantId,
            planId,
            expiresAt.toISOString(),
            graceEndsAt.toISOString(),
            JSON.stringify({
              max_students: p.max_students,
              max_staff: p.max_staff,
              max_devices: p.max_devices,
              max_institutions: p.max_institutions
            }),
            JSON.stringify(p.enabled_modules)
          ]
        );
      }

      // Admin user
      const uRes = await client.query<{ id: string }>(
        `INSERT INTO users (tenant_id, email, phone, username, password_hash, full_name, user_category, is_tenant_admin)
         VALUES ($1, $2, $3, $4, $5, $6, 'ADMIN', TRUE)
         ON CONFLICT (tenant_id, username) DO UPDATE SET full_name = EXCLUDED.full_name
         RETURNING id`,
        [tenantId, cfg.adminEmail, cfg.phone, cfg.adminUsername, adminHash, `${cfg.displayName} Admin`]
      );
      const adminUserId = uRes.rows[0].id;

      // Editable role templates (upsert safely against idx_roles_tenant_inst_code)
      const roleIdByCode = new Map<string, string>();
      for (const tpl of ROLE_TEMPLATES) {
        const existingRole = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE tenant_id = $1 AND institution_id IS NULL AND code = $2 LIMIT 1`,
          [tenantId, tpl.code]
        );
        let roleId: string;
        if (existingRole.rowCount) {
          roleId = existingRole.rows[0].id;
          await client.query(
            `UPDATE roles SET
               name = $1,
               default_screen = COALESCE($2, default_screen),
               allowed_platforms = $3::text[],
               allowed_screens = $4::jsonb,
               allowed_menus = $4::jsonb
             WHERE id = $5`,
            [
              tpl.name,
              (tpl as any).default_screen ?? null,
              tpl.allowed_platforms,
              JSON.stringify(tpl.allowed_screens),
              roleId
            ]
          );
        } else {
          const rRes = await client.query<{ id: string }>(
            `INSERT INTO roles (tenant_id, code, name, description, default_screen, is_template_seed, allowed_platforms, allowed_screens, allowed_menus)
             VALUES ($1, $2, $3, $4, $5, TRUE, $6::text[], $7::jsonb, $7::jsonb)
             RETURNING id`,
            [
              tenantId,
              tpl.code,
              tpl.name,
              tpl.description,
              (tpl as any).default_screen ?? null,
              tpl.allowed_platforms,
              JSON.stringify(tpl.allowed_screens)
            ]
          );
          roleId = rRes.rows[0].id;
        }
        roleIdByCode.set(tpl.code, roleId);

        for (const pk of tpl.perms) {
          const permId = permIdMap.get(pk);
          if (!permId) continue;
          await client.query(
            `INSERT INTO role_permissions (tenant_id, role_id, permission_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (role_id, permission_id) DO NOTHING`,
            [tenantId, roleId, permId]
          );
        }
      }

      // Seed sample users for every role so RBAC & dedicated dashboards work out of the box
      let firstInstId: string | null = null;
      const roleUserSpecs = [
        { username: 'principal1', email: `principal@${cfg.slug}.local`, name: `${cfg.displayName} Principal`, roleCode: 'PRINCIPAL', category: 'STAFF' },
        { username: 'teacher1', email: `teacher@${cfg.slug}.local`, name: `${cfg.displayName} Teacher`, roleCode: 'TEACHER', category: 'STAFF' },
        { username: 'guard1', email: `guard@${cfg.slug}.local`, name: `${cfg.displayName} Gate Guard`, roleCode: 'GUARD', category: 'STAFF' },
        { username: 'mess1', email: `mess@${cfg.slug}.local`, name: `${cfg.displayName} Mess Staff`, roleCode: 'MESS_STAFF', category: 'STAFF' },
        { username: 'clerk1', email: `clerk@${cfg.slug}.local`, name: `${cfg.displayName} Clerk`, roleCode: 'CLERK', category: 'STAFF' },
        { username: 'parent1', email: `parent@${cfg.slug}.local`, name: `${cfg.displayName} Parent`, roleCode: 'PARENT', category: 'PARENT' },
        { username: 'student1', email: `student@${cfg.slug}.local`, name: `${cfg.displayName} Student`, roleCode: 'STUDENT', category: 'STUDENT' }
      ];
      const seededUserIds = new Map<string, string>();
      for (const spec of roleUserSpecs) {
        const uRow = await client.query<{ id: string }>(
          `INSERT INTO users (tenant_id, email, phone, username, password_hash, full_name, user_category, is_tenant_admin, must_change_password)
           VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, FALSE)
           ON CONFLICT (tenant_id, username) DO UPDATE SET full_name = EXCLUDED.full_name, must_change_password = FALSE
           RETURNING id`,
          [tenantId, spec.email, cfg.phone, spec.username, staffHash, spec.name, spec.category]
        );
        const uid = uRow.rows[0].id;
        seededUserIds.set(spec.roleCode, uid);
        const rId = roleIdByCode.get(spec.roleCode);
        if (rId) {
          const urExists = await client.query(
            'SELECT 1 FROM user_roles WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3',
            [tenantId, uid, rId]
          );
          if (!urExists.rowCount) {
            await client.query(
              'INSERT INTO user_roles (tenant_id, user_id, role_id, granted_by) VALUES ($1, $2, $3, $4)',
              [tenantId, uid, rId, adminUserId]
            );
          }
        }
      }

      // Institutions, branding, version 1 settings, sample holidays, approval/alert routes
      for (const inst of cfg.institutions) {
        const iRes = await client.query<{ id: string }>(
          `INSERT INTO institutions (tenant_id, code, name, unit_type)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [tenantId, inst.code, inst.name, inst.unitType]
        );
        const instId = iRes.rows[0].id;
        if (!firstInstId) firstInstId = instId;

        await client.query(
          `INSERT INTO branding_configs (tenant_id, institution_id, primary_color, accent_color, surface_color, text_color, updated_by)
           VALUES ($1, $2, '#0F2747', '#0D9488', '#F8FAFC', '#0F172A', $3)
           ON CONFLICT (tenant_id, institution_id) DO NOTHING`,
          [tenantId, instId, adminUserId]
        );

        const sExists = await client.query(
          'SELECT 1 FROM institution_settings WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1',
          [tenantId, instId]
        );
        if (!sExists.rowCount) {
          await client.query(
            `INSERT INTO institution_settings (
              tenant_id, institution_id, version, school_timings, gate_pass_rules,
              faculty_rules, attendance_rules, mwallet_mess_rules, transport_rules,
              security_rules, change_summary, updated_by, updated_by_name
            ) VALUES ($1,$2,1,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,'Initial seeded defaults',$10,$11)`,
            [
              tenantId,
              instId,
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.school_timings),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.gate_pass_rules),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.faculty_rules),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.attendance_rules),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.mwallet_mess_rules),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.transport_rules),
              JSON.stringify(DEFAULT_INSTITUTION_SETTINGS.security_rules),
              adminUserId,
              `${cfg.displayName} Admin`
            ]
          );
        }

        // Default approval routes (template-backed, editable by Admin)
        const arExists = await client.query(
          'SELECT 1 FROM approval_routes WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1',
          [tenantId, instId]
        );
        if (!arExists.rowCount) {
          await client.query(
            `INSERT INTO approval_routes (tenant_id, institution_id, workflow_type, step_order, approver_mode, approver_role_id, backup_role_id)
             VALUES
               ($1, $2, 'GATE_PASS_CLASS', 1, 'ANY_ONE', $3, $4),
               ($1, $2, 'GATE_PASS_FINAL', 2, 'ANY_ONE', $4, $5),
               ($1, $2, 'STAFF_LEAVE', 1, 'ANY_ONE', $4, $5)`,
            [
              tenantId,
              instId,
              roleIdByCode.get('TEACHER') ?? null,
              roleIdByCode.get('PRINCIPAL') ?? null,
              roleIdByCode.get('VICE_PRINCIPAL') ?? null
            ]
          );
        }

        // Default alert routes
        const alExists = await client.query(
          'SELECT 1 FROM alert_routes WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1',
          [tenantId, instId]
        );
        if (!alExists.rowCount) {
          await client.query(
            `INSERT INTO alert_routes (tenant_id, institution_id, alert_type, recipient_role_id, channels)
             VALUES
               ($1, $2, 'REPEAT_SCAN_ABUSE', $3, ARRAY['IN_APP', 'PUSH']::text[]),
               ($1, $2, 'ENTERED_MISSING_IN_CLASS', $3, ARRAY['IN_APP', 'PUSH']::text[]),
               ($1, $2, 'FACULTY_WEEKLY_ABSENCE', $3, ARRAY['IN_APP', 'PUSH']::text[])`,
            [tenantId, instId, roleIdByCode.get('PRINCIPAL') ?? null]
          );
        }

        // Seed sample holiday
        const year = new Date().getFullYear();
        await client.query(
          `INSERT INTO holiday_calendar (tenant_id, institution_id, holiday_date, name, holiday_type, is_auto_filled)
           VALUES
             ($1, $2, $3, 'Republic Day', 'PUBLIC', TRUE),
             ($1, $2, $4, 'Independence Day', 'PUBLIC', TRUE),
             ($1, $2, $5, 'Gandhi Jayanti', 'PUBLIC', TRUE)
           ON CONFLICT (tenant_id, institution_id, holiday_date) DO NOTHING`,
          [tenantId, instId, `${year}-01-26`, `${year}-08-15`, `${year}-10-02`]
        );
      }

      // Seed configurable student personal-detail fields (DPDP data minimization)
      const defaultFields = [
        { key: 'srn', label: 'SRN / Student Unique ID', type: 'TEXT', req: true, pii: false, exp: true, order: 1 },
        { key: 'class_section', label: 'Class & Section', type: 'TEXT', req: true, pii: false, exp: true, order: 2 },
        { key: 'gender', label: 'Gender', type: 'SELECT', req: true, pii: false, exp: true, order: 3, options: ['Male', 'Female', 'Other'] },
        { key: 'parent_phone', label: 'Parent Mobile Number', type: 'PHONE', req: true, pii: true, exp: true, order: 4 }
      ];
      for (const f of defaultFields) {
        const exists = await client.query(
          `SELECT 1 FROM custom_field_definitions WHERE tenant_id = $1 AND institution_id IS NULL AND target_entity = 'STUDENT' AND field_key = $2`,
          [tenantId, f.key]
        );
        if (!exists.rowCount) {
          await client.query(
            `INSERT INTO custom_field_definitions (tenant_id, target_entity, field_key, label, data_type, options, is_required, is_sensitive_pii, include_in_export, sort_order)
             VALUES ($1, 'STUDENT', $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
            [tenantId, f.key, f.label, f.type, f.options ? JSON.stringify(f.options) : null, f.req, f.pii, f.exp, f.order]
          );
        }
      }

      // Ensure demo students, wallet, bus route, and notice exist so all role dashboards show live data on first visit
      if (firstInstId && cfg.slug === 'nmc-campus') {
        const stu1Res = await client.query<{ id: string }>(
          `INSERT INTO people (tenant_id, institution_id, unique_id, person_type, full_name, class_name, section, gender, blood_group, guardian_name, guardian_phone)
           VALUES ($1, $2, 'NMC2026-001', 'STUDENT', 'Aarav Kulkarni', 'X', 'A', 'MALE', 'O+', 'Ramesh Kulkarni', '+91-9845001122')
           ON CONFLICT (tenant_id, institution_id, unique_id) DO UPDATE SET full_name = EXCLUDED.full_name
           RETURNING id`,
          [tenantId, firstInstId]
        );
        await client.query(
          `INSERT INTO people (tenant_id, institution_id, unique_id, person_type, full_name, class_name, section, gender, blood_group, guardian_name, guardian_phone)
           VALUES ($1, $2, 'NMC2026-002', 'STUDENT', 'Diya Patil', 'X', 'A', 'FEMALE', 'B+', 'Sunita Patil', '+91-9845003344')
           ON CONFLICT (tenant_id, institution_id, unique_id) DO UPDATE SET full_name = EXCLUDED.full_name`,
          [tenantId, firstInstId]
        );
        const stu1Id = stu1Res.rows[0].id;
        // Link demo parent & student accounts to Aarav Kulkarni
        for (const rc of ['PARENT', 'STUDENT']) {
          const uid = seededUserIds.get(rc);
          if (uid) {
            await client.query('UPDATE users SET linked_person_id = $1 WHERE id = $2 AND tenant_id = $3', [stu1Id, uid, tenantId]);
          }
        }
        // Seed initial wallet balance (₹500)
        await client.query(
          `INSERT INTO wallets (tenant_id, institution_id, person_id, balance_paise, daily_limit_paise, low_balance_alert_paise)
           VALUES ($1, $2, $3, 50000, 30000, 5000)
           ON CONFLICT (tenant_id, person_id) DO NOTHING`,
          [tenantId, firstInstId, stu1Id]
        );
        // Seed a sample bus route
        await client.query(
          `INSERT INTO bus_routes (tenant_id, institution_id, route_code, route_name, vehicle_number, driver_name, driver_phone, stops, departure_time, arrival_time, status)
           VALUES ($1, $2, 'R-01', 'City Center Express', 'KA-22-G-1042', 'Mahesh Naik', '+91-9900112233', '["City Circle","Vidyanagar","Campus Gate"]'::jsonb, '07:30', '08:15', 'ON_TIME')
           ON CONFLICT (tenant_id, institution_id, route_code) DO NOTHING`,
          [tenantId, firstInstId]
        );
        // Seed one welcome notice if empty
        const nExists = await client.query('SELECT 1 FROM campus_notices WHERE tenant_id = $1 AND institution_id = $2 LIMIT 1', [tenantId, firstInstId]);
        if (!nExists.rowCount) {
          await client.query(
            `INSERT INTO campus_notices (tenant_id, institution_id, title, body, audience, priority, created_by, created_by_name)
             VALUES ($1, $2, 'Welcome to Smart QR Campus Portal', 'Daily QR entry/exit, class attendance rolls, gate passes, mess wallet & bus logs are now live for all roles.', 'ALL', 'IMPORTANT', $3, 'NMC Campus Admin')`,
            [tenantId, firstInstId, adminUserId]
          );
        }
      }

      // Seed audit entry
      await client.query(
        `INSERT INTO audit_logs (tenant_id, actor_type, actor_label, action, entity_type, entity_id, new_value)
         VALUES ($1, 'SYSTEM', 'seed', 'TENANT_SEEDED', 'tenants', $2, $3::jsonb)`,
        [tenantId, tenantId, JSON.stringify({ slug: cfg.slug, seedHash: crypto.randomBytes(4).toString('hex') })]
      );
    };

    await seedTenant({
      slug: 'nmc-campus',
      legalName: 'NMC Educational Trust',
      displayName: 'NMC Campus',
      email: 'admin@nmc-campus.local',
      phone: '+91-9000000001',
      adminUsername: 'admin',
      adminEmail: 'admin@nmc-campus.local',
      planCode: 'CAMPUS_PRO',
      institutions: [
        { code: 'NMC-SCH', name: 'NMC High School', unitType: 'SCHOOL' },
        { code: 'NMC-PU', name: 'NMC PU College', unitType: 'PU_COLLEGE' },
        { code: 'NMC-MESS', name: 'NMC Hostel & Mess', unitType: 'HOSTEL_RESIDENTIAL' }
      ]
    });

    await seedTenant({
      slug: 'alpha-academy',
      legalName: 'Alpha Educational Society',
      displayName: 'Alpha Academy',
      email: 'admin@alpha-academy.local',
      phone: '+91-9000000002',
      adminUsername: 'admin',
      adminEmail: 'admin@alpha-academy.local',
      planCode: 'STARTER',
      institutions: [{ code: 'ALPHA-SCH', name: 'Alpha Public School', unitType: 'SCHOOL' }]
    });

    await client.query('COMMIT');
    console.log('[seed] Completed cleanly.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exit(1);
    });
}
