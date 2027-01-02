import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, EmptyState, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

type PermAction = 'view' | 'create' | 'edit' | 'delete';

interface SubModuleDef {
  key: string;
  label: string;
  actions: Record<PermAction, string[]>;
}

interface ModuleGroupDef {
  key: string;
  label: string;
  screens: string[];
  badge?: string;
  subs: SubModuleDef[];
}

/**
 * Full dynamic permission hierarchy — every View / Create / Edit / Delete checkbox
 * is freely configurable by the Admin (no hardcoded disabled actions).
 * ID Card Designer (`cards.designer`) is strictly separated from Gate Passes (`passes.manage`)
 * and QR Scanner (`scanner.main`).
 */
const MODULE_GROUPS: ModuleGroupDef[] = [
  {
    key: 'ops_home',
    label: 'Ops Home & Dashboards',
    screens: ['admin.dashboard'],
    subs: [
      {
        key: 'admin_dash',
        label: 'Admin Dashboard (live widgets)',
        actions: {
          view: ['institutions.read'],
          create: ['institutions.create'],
          edit: ['institutions.update'],
          delete: ['institutions.update']
        }
      }
    ]
  },
  {
    key: 'staff_mgmt',
    label: 'Staff (List, Leave & Attendance)',
    screens: ['staff.list', 'leave.manage', 'attendance.roll'],
    badge: 'Staff App',
    subs: [
      {
        key: 'staff_list',
        label: 'Staff List (Teaching & Non-Teaching)',
        actions: {
          view: ['users.read', 'admissions.read'],
          create: ['users.manage', 'admissions.create'],
          edit: ['users.manage', 'admissions.edit'],
          delete: ['users.manage', 'admissions.delete']
        }
      },
      {
        key: 'staff_leave',
        label: 'Leave & Substitution',
        actions: {
          view: ['leave.read'],
          create: ['leave.request'],
          edit: ['leave.approve', 'leave.substitute_assign', 'availability.toggle'],
          delete: ['leave.delete']
        }
      },
      {
        key: 'class_roll',
        label: 'Attendance & Student Leave',
        actions: {
          view: ['attendance.read', 'passes.read'],
          create: ['attendance.mark', 'passes.request'],
          edit: ['attendance.mark', 'attendance.unlock', 'passes.approve_final'],
          delete: ['attendance.delete', 'passes.delete']
        }
      }
    ]
  },
  {
    key: 'scanner',
    label: 'QR Scanner (Gate / Mess / Bus)',
    screens: ['scanner.main'],
    badge: 'Staff App',
    subs: [
      {
        key: 'gate_scan',
        label: 'Gate Entry & Exit Scan',
        actions: {
          view: ['cards.read', 'settings.read'],
          create: ['scanner.gate_entry', 'scanner.gate_exit'],
          edit: ['scanner.gate_entry', 'scanner.gate_exit', 'scanner.exceptions_review'],
          delete: ['scanner.exceptions_review']
        }
      },
      {
        key: 'facility_scan',
        label: 'Mess, Canteen & Bus Scan',
        actions: {
          view: ['cards.read'],
          create: ['scanner.mess', 'scanner.canteen', 'scanner.bus'],
          edit: ['scanner.mess', 'scanner.canteen', 'scanner.bus'],
          delete: ['scanner.exceptions_review']
        }
      }
    ]
  },
  {
    key: 'passes',
    label: 'Gate Exit & Temp Pass Permissions',
    screens: ['attendance.roll', 'scanner.main'],
    badge: 'Staff App',
    subs: [
      {
        key: 'gate_passes',
        label: 'Student Leave / Gate Pass Approvals & Temp Pass Issue',
        actions: {
          view: ['passes.read'],
          create: ['passes.request', 'passes.forgotten_issue', 'cards.temp_issue'],
          edit: ['passes.approve_class', 'passes.approve_final', 'passes.forgotten_issue'],
          delete: ['passes.delete']
        }
      }
    ]
  },
  {
    key: 'admissions',
    label: 'Student & Staff Admissions',
    screens: ['admin.admissions'],
    subs: [
      {
        key: 'adm_roster',
        label: 'Admissions, Roster & Excel Template',
        actions: {
          view: ['admissions.read'],
          create: ['admissions.create'],
          edit: ['admissions.edit'],
          delete: ['admissions.delete']
        }
      }
    ]
  },
  {
    key: 'cards_designer',
    label: 'ID Cards & QR Designer',
    screens: ['cards.designer'],
    subs: [
      {
        key: 'card_design',
        label: 'Card Templates, Bulk Excel & Print',
        actions: {
          view: ['cards.read'],
          create: ['cards.issue', 'cards.temp_issue'],
          edit: ['cards.design', 'cards.issue'],
          delete: ['cards.delete']
        }
      }
    ]
  },
  {
    key: 'leave',
    label: 'Leave & Substitution',
    screens: ['leave.manage'],
    badge: 'Staff App',
    subs: [
      {
        key: 'leave_sub',
        label: 'Leave Requests & Substitute Assignment',
        actions: {
          view: ['leave.read'],
          create: ['leave.request', 'availability.toggle'],
          edit: ['leave.approve', 'leave.substitute_assign'],
          delete: ['leave.delete']
        }
      }
    ]
  },
  {
    key: 'wallet',
    label: 'm-Wallet, Mess & Canteen',
    screens: ['wallet.manage'],
    badge: 'Staff App',
    subs: [
      {
        key: 'wallet_ops',
        label: 'Canteen / Mess / Shop POS (Scan & Refund)',
        actions: {
          view: ['cards.read'],
          create: ['scanner.mess', 'scanner.canteen'],
          edit: ['scanner.mess', 'scanner.canteen'],
          delete: ['scanner.exceptions_review']
        }
      },
      {
        key: 'wallet_oversight',
        label: 'Meal Plans & Daily Cap Oversight (Mess / Admin)',
        actions: {
          view: ['cards.read'],
          create: ['mess.manage'],
          edit: ['mess.manage', 'wallet.oversight'],
          delete: ['wallet.oversight']
        }
      }
    ]
  },
  {
    key: 'transport',
    label: 'Bus & Transport',
    screens: ['transport.home'],
    badge: 'Staff App',
    subs: [
      {
        key: 'transport_view',
        label: 'Route Viewing, Live GPS Map & Boarding Logs',
        actions: {
          view: ['transport.read'],
          create: [],
          edit: [],
          delete: []
        }
      },
      {
        key: 'transport_ops',
        label: 'Bus Driver Operations (GPS Broadcast & Pickup/Drop Scan)',
        actions: {
          view: ['transport.read'],
          create: ['transport.operate', 'scanner.bus'],
          edit: ['transport.operate', 'scanner.bus'],
          delete: []
        }
      },
      {
        key: 'transport_admin',
        label: 'Route Creation & Driver / GPS Hardware Binding (Admin)',
        actions: {
          view: ['transport.read'],
          create: ['transport.manage'],
          edit: ['transport.manage'],
          delete: ['transport.manage']
        }
      }
    ]
  },
  {
    key: 'reports',
    label: 'Notices & Reports / Exports',
    screens: ['reports.hub'],
    subs: [
      {
        key: 'reports_hub',
        label: 'Reports Hub, Broadcasts & CSV Exports',
        actions: {
          view: ['notices.read', 'reports.read'],
          create: ['notices.send'],
          edit: ['reports.export', 'exports.sats_kseab'],
          delete: ['notices.send']
        }
      },
      {
        key: 'govt_setup',
        label: 'KSEAB / SATS Portal Credentials Setup (Admin)',
        actions: {
          view: ['reports.read'],
          create: ['govt_portal.manage'],
          edit: ['govt_portal.manage'],
          delete: ['govt_portal.manage']
        }
      }
    ]
  },
  {
    key: 'parent',
    label: 'Parent / Student Portal',
    screens: ['parent.home'],
    badge: 'Staff App',
    subs: [
      {
        key: 'parent_portal',
        label: 'Child Status, PIN & Gate Passes',
        actions: {
          view: ['notices.read', 'attendance.read', 'transport.read', 'events.read'],
          create: ['passes.request'],
          edit: ['passes.request'],
          delete: ['passes.delete']
        }
      }
    ]
  },
  {
    key: 'settings_admin',
    label: 'Settings, Roles & Admin',
    screens: [
      'admin.settings.timings_rules',
      'admin.settings.events',
      'admin.settings.payment',
      'admin.institutions',
      'admin.branding',
      'admin.roles',
      'admin.users',
      'admin.routing',
      'admin.custom_fields',
      'admin.plans',
      'admin.audit'
    ],
    subs: [
      {
        key: 'timings',
        label: 'Timings & Rules Configuration',
        actions: { view: ['settings.read', 'settings.history'], create: ['settings.update'], edit: ['settings.update'], delete: ['settings.update'] }
      },
      {
        key: 'events_cal',
        label: 'Event & Holiday Calendar',
        actions: { view: ['events.read'], create: ['events.manage'], edit: ['events.manage'], delete: ['events.manage'] }
      },
      {
        key: 'payment_cfg',
        label: 'Payment & Email / SMTP Setup (Admin)',
        actions: { view: ['settings.read'], create: ['settings.update'], edit: ['settings.update'], delete: ['settings.update'] }
      },
      {
        key: 'branding',
        label: 'Branding & Preview',
        actions: { view: ['branding.read'], create: ['branding.update'], edit: ['branding.update'], delete: ['branding.update'] }
      },
      {
        key: 'rbac_roles',
        label: 'Role Builder & Permissions',
        actions: { view: ['roles.read'], create: ['roles.manage'], edit: ['roles.manage'], delete: ['roles.manage'] }
      },
      {
        key: 'user_mgmt',
        label: 'Users & Password Resets',
        actions: { view: ['users.read'], create: ['users.manage'], edit: ['users.manage', 'users.reset_password'], delete: ['users.manage'] }
      },
      {
        key: 'routing_cfg',
        label: 'Approval & Alert Routing',
        actions: { view: ['routing.read'], create: ['routing.manage'], edit: ['routing.manage'], delete: ['routing.manage'] }
      },
      {
        key: 'custom_fields_cfg',
        label: 'Custom Fields & DPDP',
        actions: { view: ['custom_fields.read', 'consents.read'], create: ['custom_fields.manage'], edit: ['custom_fields.manage', 'consents.manage'], delete: ['custom_fields.manage'] }
      },
      {
        key: 'billing_audit',
        label: 'Plans, Billing & Audit Logs',
        actions: { view: ['billing.read', 'audit.read', 'devices.read'], create: ['devices.manage'], edit: ['billing.upgrade', 'devices.manage'], delete: ['devices.manage'] }
      }
    ]
  }
];

const SUB_TO_SCREEN_MAP: Record<string, string[]> = {
  timings: ['admin.settings.timings_rules'],
  events_cal: ['admin.settings.events'],
  payment_cfg: ['admin.settings.payment'],
  branding: ['admin.branding'],
  rbac_roles: ['admin.roles'],
  user_mgmt: ['admin.users'],
  routing_cfg: ['admin.routing'],
  custom_fields_cfg: ['admin.custom_fields'],
  billing_audit: ['admin.plans', 'admin.audit'],
  admin_dash: ['admin.dashboard', 'admin.institutions'],
  adm_roster: ['admin.admissions'],
  transport_view: ['transport.home'],
  transport_ops: ['transport.home'],
  transport_admin: ['transport.home'],
  wallet_ops: ['wallet.manage'],
  staff_list: ['staff.list'],
  staff_leave: ['leave.manage'],
  class_roll: ['attendance.roll'],
  wallet_oversight: ['wallet.manage'],
  reports_hub: ['reports.hub'],
  govt_setup: ['reports.hub']
};

const HOME_OPTIONS = [
  { key: 'admin.dashboard', label: 'Admin Dashboard' },
  { key: 'staff.list', label: 'Staff List' },
  { key: 'leave.manage', label: 'Leave & Substitution' },
  { key: 'attendance.roll', label: 'Attendance & Student Leave' },
  { key: 'admin.admissions', label: 'Admissions & Roster' },
  { key: 'scanner.main', label: 'QR Scanner' },
  { key: 'wallet.manage', label: 'm-Wallet & Mess' },
  { key: 'transport.home', label: 'Bus & Transport' },
  { key: 'reports.hub', label: 'Reports & Notices' },
  { key: 'parent.home', label: 'Parent / Student' }
];

const toRoleCode = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

function Checkbox({
  checked,
  indeterminate = false,
  label,
  onPress,
  color = '#0D9488'
}: {
  checked: boolean;
  indeterminate?: boolean;
  label?: string;
  onPress: () => void;
  color?: string;
}) {
  const filled = checked || indeterminate;
  return (
    <Pressable onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 3 }}>
      <View
        style={{
          width: 17,
          height: 17,
          borderRadius: 4,
          borderWidth: 1.5,
          borderColor: filled ? color : '#94A3B8',
          backgroundColor: filled ? color : '#FFFFFF',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {checked ? (
          <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900', lineHeight: 13 }}>✓</Text>
        ) : indeterminate ? (
          <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '900', lineHeight: 13 }}>–</Text>
        ) : null}
      </View>
      {label ? <Text style={{ fontSize: 12.5, fontWeight: filled ? '700' : '500', color: '#0F172A' }}>{label}</Text> : null}
    </Pressable>
  );
}

export default function RolesScreen() {
  const { activeInstitution } = useAuth();
  const { theme } = useTheme();
  const [roles, setRoles] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // List filters
  const [platformFilter, setPlatformFilter] = useState<'ALL' | 'WEB' | 'MOBILE'>('ALL');
  const [searchQ, setSearchQ] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [platforms, setPlatforms] = useState<Array<'WEB' | 'MOBILE'>>(['WEB', 'MOBILE']);
  const [defaultScreen, setDefaultScreen] = useState<string>('attendance.roll');
  // Unified clickable permission set + module screen visibility (every View/Create/Edit/Delete & individual feature stays independent)
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(new Set());
  const [selectedScreens, setSelectedScreens] = useState<Set<string>>(new Set());
  const [modalErr, setModalErr] = useState<string | null>(null);

  const load = async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const r = await apiRequest<any>(`/api/v1/roles?institutionId=${encodeURIComponent(activeInstitution.id)}`);
      setRoles(r.items ?? []);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [activeInstitution?.id]);

  const getSubUniquePerms = (sub: SubModuleDef): string[] =>
    Array.from(new Set((['view', 'create', 'edit', 'delete'] as PermAction[]).flatMap((a) => sub.actions[a])));

  const openNewRole = () => {
    setModalErr(null);
    setEditingId(null);
    setName('');
    setCode('');
    setDescription('');
    setIsActive(true);
    setPlatforms(['WEB', 'MOBILE']);
    setDefaultScreen('attendance.roll');
    setSelectedPerms(new Set());
    setSelectedScreens(new Set());
    setModalOpen(true);
  };

  const openEditRole = (r: any) => {
    setModalErr(null);
    setEditingId(r.id);
    setName(r.name ?? '');
    setCode(r.code ?? '');
    setDescription(r.description ?? '');
    setIsActive(r.is_active !== false);
    setPlatforms(r.allowed_platforms?.length ? [...r.allowed_platforms] : []);
    setDefaultScreen(r.default_screen || (Array.isArray(r.allowed_screens) && r.allowed_screens[0]) || 'attendance.roll');
    const perms = new Set<string>(Array.isArray(r.permission_keys) ? r.permission_keys : []);
    const screens = new Set<string>(Array.isArray(r.allowed_screens) ? r.allowed_screens : []);
    setSelectedPerms(perms);
    setSelectedScreens(screens);
    setModalOpen(true);
  };

  const togglePlatform = (p: 'WEB' | 'MOBILE') => {
    setPlatforms((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  };

  const syncScreensForPerms = (perms: Set<string>, prevScreens: Set<string>): Set<string> => {
    const nextScreens = new Set<string>();
    for (const grp of MODULE_GROUPS) {
      for (const sub of grp.subs) {
        const subPerms = getSubUniquePerms(sub);
        const targets = SUB_TO_SCREEN_MAP[sub.key] ?? grp.screens;
        const hasPermMatch = subPerms.some((p) => perms.has(p));
        if (hasPermMatch) {
          targets.forEach((s) => nextScreens.add(s));
        }
      }
    }
    // Keep explicitly toggled screen if its sub had 0 matching perms yet
    prevScreens.forEach((s) => {
      if (s === 'parent.home' && perms.has('passes.request')) nextScreens.add(s);
    });
    return nextScreens;
  };

  const togglePermKey = (permKeyStr: string, sub: SubModuleDef, grp: ModuleGroupDef) => {
    const next = new Set(selectedPerms);
    if (next.has(permKeyStr)) next.delete(permKeyStr);
    else next.add(permKeyStr);
    const targets = SUB_TO_SCREEN_MAP[sub.key] ?? grp.screens;
    const nextScreens = new Set(selectedScreens);
    if (next.has(permKeyStr)) {
      targets.forEach((s) => nextScreens.add(s));
    } else {
      const stillActiveInScreen = targets.some((t) =>
        MODULE_GROUPS.some((g) =>
          g.subs.some(
            (sb) =>
              (SUB_TO_SCREEN_MAP[sb.key] ?? g.screens).includes(t) &&
              getSubUniquePerms(sb).some((p) => next.has(p))
          )
        )
      );
      if (!stillActiveInScreen) targets.forEach((s) => nextScreens.delete(s));
    }
    setSelectedPerms(next);
    setSelectedScreens(nextScreens);
  };

  const toggleSubAction = (sub: SubModuleDef, grp: ModuleGroupDef, action: PermAction) => {
    const reqs = sub.actions[action];
    if (reqs.length === 0) return;
    const allOn = reqs.every((p) => selectedPerms.has(p));
    const next = new Set(selectedPerms);
    reqs.forEach((p) => (allOn ? next.delete(p) : next.add(p)));
    const nextScreens = new Set(selectedScreens);
    const targets = SUB_TO_SCREEN_MAP[sub.key] ?? grp.screens;
    if (!allOn) {
      targets.forEach((s) => nextScreens.add(s));
    } else {
      const stillAny = getSubUniquePerms(sub).some((p) => next.has(p));
      if (!stillAny) {
        targets.forEach((t) => {
          const otherNeeds = MODULE_GROUPS.some((g) =>
            g.subs.some(
              (sb) =>
                sb.key !== sub.key &&
                (SUB_TO_SCREEN_MAP[sb.key] ?? g.screens).includes(t) &&
                getSubUniquePerms(sb).some((p) => next.has(p))
            )
          );
          if (!otherNeeds) nextScreens.delete(t);
        });
      }
    }
    setSelectedPerms(next);
    setSelectedScreens(nextScreens);
  };

  const toggleSubAll = (sub: SubModuleDef, grp: ModuleGroupDef) => {
    const allPerms = getSubUniquePerms(sub);
    const allOn = allPerms.length > 0 && allPerms.every((p) => selectedPerms.has(p));
    const next = new Set(selectedPerms);
    allPerms.forEach((p) => (allOn ? next.delete(p) : next.add(p)));
    setSelectedPerms(next);
    setSelectedScreens(syncScreensForPerms(next, selectedScreens));
  };

  const toggleGroupAll = (grp: ModuleGroupDef) => {
    const allPerms = Array.from(new Set(grp.subs.flatMap(getSubUniquePerms)));
    const allOn = allPerms.length > 0 && allPerms.every((p) => selectedPerms.has(p));
    const next = new Set(selectedPerms);
    allPerms.forEach((p) => (allOn ? next.delete(p) : next.add(p)));
    setSelectedPerms(next);
    setSelectedScreens(syncScreensForPerms(next, selectedScreens));
  };

  const applyPreset = (preset: 'MOBILE_ONLY' | 'WEB_ONLY' | 'TEACHER_QR' | 'BUS_DRIVER' | 'PRINCIPAL' | 'ALL' | 'CLEAR') => {
    const next = new Set<string>();
    const nextScreens = new Set<string>();
    if (preset === 'CLEAR') {
      setSelectedPerms(next);
      setSelectedScreens(nextScreens);
      return;
    }
    if (preset === 'ALL') {
      MODULE_GROUPS.forEach((g) => {
        g.screens.forEach((s) => nextScreens.add(s));
        g.subs.forEach((sb) => getSubUniquePerms(sb).forEach((p) => next.add(p)));
      });
      setPlatforms(['WEB', 'MOBILE']);
      setSelectedPerms(next);
      setSelectedScreens(nextScreens);
      return;
    }
    if (preset === 'MOBILE_ONLY') {
      setPlatforms(['MOBILE']);
      ['cards.read', 'settings.read', 'scanner.gate_entry', 'scanner.gate_exit', 'passes.read', 'passes.forgotten_issue', 'cards.temp_issue'].forEach((p) => next.add(p));
      ['scanner.main', 'passes.manage'].forEach((s) => nextScreens.add(s));
      setDefaultScreen('scanner.main');
    } else if (preset === 'BUS_DRIVER') {
      setPlatforms(['MOBILE', 'WEB']);
      ['transport.read', 'transport.operate', 'scanner.bus'].forEach((p) => next.add(p));
      nextScreens.add('transport.home');
      setDefaultScreen('transport.home');
    } else if (preset === 'WEB_ONLY') {
      setPlatforms(['WEB']);
      ['institutions.read', 'reports.read', 'notices.read', 'notices.send', 'reports.export', 'exports.sats_kseab', 'govt_portal.manage', 'settings.read', 'settings.history', 'settings.update', 'events.read', 'events.manage', 'branding.read', 'branding.update', 'roles.read', 'roles.manage', 'users.read', 'users.manage', 'users.reset_password', 'routing.read', 'routing.manage', 'custom_fields.read', 'custom_fields.manage', 'consents.read', 'consents.manage', 'billing.read', 'audit.read', 'devices.read', 'devices.manage', 'cards.read', 'cards.design', 'cards.issue'].forEach((p) => next.add(p));
      ['admin.dashboard', 'reports.hub', 'admin.settings.timings_rules', 'admin.settings.events', 'admin.settings.payment', 'admin.branding', 'admin.roles', 'admin.users', 'admin.routing', 'admin.custom_fields', 'admin.plans', 'admin.audit', 'cards.designer'].forEach((s) => nextScreens.add(s));
      setDefaultScreen('admin.dashboard');
    } else if (preset === 'TEACHER_QR') {
      setPlatforms(['WEB', 'MOBILE']);
      ['attendance.read', 'attendance.mark', 'passes.read', 'passes.request', 'leave.read', 'leave.request', 'availability.toggle', 'cards.read', 'scanner.gate_entry', 'scanner.gate_exit', 'notices.read', 'reports.read', 'transport.read', 'events.read'].forEach((p) => next.add(p));
      ['staff.list', 'attendance.roll', 'scanner.main', 'passes.manage', 'leave.manage', 'reports.hub', 'transport.home', 'admin.settings.events'].forEach((s) => nextScreens.add(s));
      setDefaultScreen('attendance.roll');
    } else if (preset === 'PRINCIPAL') {
      setPlatforms(['WEB', 'MOBILE']);
      ['institutions.read', 'reports.read', 'reports.export', 'notices.read', 'notices.send', 'attendance.read', 'attendance.unlock', 'passes.read', 'passes.approve_final', 'leave.read', 'leave.approve', 'leave.substitute_assign', 'availability.toggle', 'transport.read', 'events.read', 'settings.read', 'settings.history', 'audit.read', 'devices.read'].forEach((p) => next.add(p));
      ['staff.list', 'attendance.roll', 'passes.manage', 'leave.manage', 'transport.home', 'reports.hub', 'admin.settings.events', 'admin.audit'].forEach((s) => nextScreens.add(s));
      setDefaultScreen('attendance.roll');
    }
    setSelectedPerms(next);
    setSelectedScreens(nextScreens);
  };

  const saveRole = async () => {
    setModalErr(null);
    const cleanName = name.trim();
    const cleanCode = toRoleCode(code || cleanName);
    if (cleanName.length < 2) {
      setModalErr('Enter a role Name (minimum 2 characters).');
      return;
    }
    if (cleanCode.length < 2) {
      setModalErr('Role code must contain at least 2 letters or numbers.');
      return;
    }
    if (platforms.length === 0) {
      setModalErr('Enable Web Portal or Staff Mobile App above before saving.');
      return;
    }
    setSaving(true);
    try {
      const permKeys = Array.from(selectedPerms);
      const screens = Array.from(selectedScreens);
      const payload: Record<string, any> = {
        institution_id: activeInstitution?.id ?? null,
        name: cleanName,
        description: description.trim(),
        default_screen: screens.includes(defaultScreen) ? defaultScreen : (screens[0] ?? defaultScreen ?? null),
        is_active: isActive,
        allowed_platforms: platforms,
        allowed_screens: screens,
        allowed_menus: screens,
        permission_keys: permKeys
      };
      if (editingId) {
        await apiRequest(`/api/v1/roles/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
        setToast(`Role "${cleanName}" updated`);
      } else {
        await apiRequest('/api/v1/roles', { method: 'POST', body: JSON.stringify({ ...payload, code: cleanCode }) });
        setToast(`Role "${cleanName}" created`);
      }
      setModalOpen(false);
      await load();
    } catch (e: any) {
      setModalErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleRoleActive = async (r: any) => {
    try {
      await apiRequest(`/api/v1/roles/${r.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: r.is_active === false })
      });
      setToast(`Role "${r.name}" marked ${r.is_active === false ? 'Active' : 'Inactive'}`);
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const deleteRole = async (r: any) => {
    try {
      await apiRequest(`/api/v1/roles/${r.id}`, { method: 'DELETE' });
      setToast(`Role "${r.name}" deleted`);
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const webCount = roles.filter((r) => (r.allowed_platforms ?? []).includes('WEB')).length;
  const mobileCount = roles.filter((r) => (r.allowed_platforms ?? []).includes('MOBILE')).length;

  const filteredRoles = useMemo(() => {
    return roles.filter((r) => {
      if (platformFilter !== 'ALL' && !(r.allowed_platforms ?? []).includes(platformFilter)) return false;
      if (searchQ.trim()) {
        const q = searchQ.trim().toLowerCase();
        return (
          String(r.name ?? '').toLowerCase().includes(q) ||
          String(r.code ?? '').toLowerCase().includes(q) ||
          String(r.description ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [roles, platformFilter, searchQ]);

  const totalPermsSelected = selectedPerms.size;

  return (
    <AppShell
      title="Staff Roles & Role Builder"
      subtitle={
        activeInstitution
          ? `Scoped to: ${activeInstitution.name} · Every module & View / Create / Edit / Delete action is admin-controlled`
          : 'Select an institution unit above'
      }
      headerRight={<Button label="+ New Role" variant="accent" onPress={openNewRole} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <Card>
          <View style={styles.cardHeader}>
            <View style={{ flex: 1, minWidth: 200 }}>
              <Text style={styles.cardTitle}>Staff Roles</Text>
              <Text style={styles.cardSub}>
                Roles with module View · Create · Edit · Delete permissions. Zero hardcoded restrictions.
              </Text>
            </View>
            <Button label="New Role" variant="accent" onPress={openNewRole} />
          </View>

          <View style={styles.filterBar}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '600' }}>Filter Roles:</Text>
              {[
                { k: 'ALL' as const, label: `All (${roles.length})` },
                { k: 'WEB' as const, label: `Web Portal (${webCount})` },
                { k: 'MOBILE' as const, label: `Staff App (${mobileCount})` }
              ].map((f) => (
                <Pressable
                  key={f.k}
                  onPress={() => setPlatformFilter(f.k)}
                  style={[styles.filterPill, platformFilter === f.k && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: platformFilter === f.k ? '#0F766E' : '#475569' }}>
                    {f.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={searchQ}
              onChangeText={setSearchQ}
              placeholder="Search roles by name or description..."
              placeholderTextColor="#94A3B8"
              style={styles.searchInput}
            />
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator>
            <View style={{ minWidth: 780, width: '100%' }}>
              <View style={styles.thead}>
                <Text style={[styles.th, { width: 230 }]}>ROLE NAME</Text>
                <Text style={[styles.th, { width: 150 }]}>PLATFORM ACCESS</Text>
                <Text style={[styles.th, { width: 180 }]}>FEATURES</Text>
                <Text style={[styles.th, { width: 90 }]}>ACTIVE</Text>
                <Text style={[styles.th, { width: 160 }]}>ACTIONS</Text>
              </View>
              {filteredRoles.length === 0 ? (
                <EmptyState title="No roles match" subtitle="Tap 'New Role' to create a custom campus role." />
              ) : (
                filteredRoles.map((r) => (
                  <View key={r.id} style={styles.tr}>
                    <View style={{ width: 230, paddingRight: 8 }}>
                      <Text style={{ fontWeight: '800', fontSize: 14, color: '#0F2747' }}>{r.name}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                        {r.code}
                        {r.description ? ` · ${r.description}` : ''}
                      </Text>
                    </View>
                    <View style={{ width: 150, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                      {(r.allowed_platforms ?? []).map((p: string) => (
                        <Badge key={p} label={p === 'WEB' ? 'Web Portal' : 'Staff App'} color={p === 'WEB' ? theme.primary : '#0D9488'} />
                      ))}
                    </View>
                    <View style={{ width: 180 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#334155' }}>
                        {(r.allowed_screens ?? []).length} module(s) · {(r.permission_keys ?? []).length} perms
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>
                        {r.member_count ?? 0} user(s) assigned
                      </Text>
                    </View>
                    <View style={{ width: 90 }}>
                      <Pressable
                        onPress={() => toggleRoleActive(r)}
                        style={[
                          styles.activePill,
                          { backgroundColor: r.is_active === false ? '#FEE2E2' : '#DCFCE7' }
                        ]}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '800', color: r.is_active === false ? '#991B1B' : '#166534' }}>
                          {r.is_active === false ? 'NO' : 'YES'}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={{ width: 160, flexDirection: 'row', gap: 6 }}>
                      <Button label="Edit" variant="outline" onPress={() => openEditRole(r)} />
                      <Button label="Delete" variant="danger" onPress={() => deleteRole(r)} />
                    </View>
                  </View>
                ))
              )}
            </View>
          </ScrollView>
        </Card>
      )}

      {/* Clean Reference-Style New / Edit Role Modal Popup */}
      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => setModalOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setModalOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            {/* Modal Header */}
            <View style={styles.modalHeader}>
              <Text style={{ fontSize: 19, fontWeight: '900', color: '#0F766E' }}>
                {editingId ? `Edit Role — ${code}` : 'New Role'}
              </Text>
              <Pressable onPress={() => setModalOpen(false)} style={styles.closeBtn}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>

            {/* Scrollable Body */}
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 12 }}>
              {modalErr ? <Banner message={modalErr} tone="error" /> : null}

              <FormField
                label="Name"
                required
                autoComplete="off"
                value={name}
                onChangeText={setName}
                placeholder="e.g. Class Teacher, Gate Guard, Exam Coordinator"
              />
              <FormField
                label="Description (optional)"
                autoComplete="off"
                value={description}
                onChangeText={setDescription}
                placeholder="Brief description of this role's purpose (e.g. Manages class attendance, passes & leave requests)"
                multiline
              />
              <FormField
                label="Role Code (auto-generated if blank)"
                autoComplete="off"
                editable={!editingId}
                value={code}
                onChangeText={setCode}
                placeholder="e.g. CLASS_TEACHER"
                helper={`Saves as: ${toRoleCode(code || name) || '—'}`}
              />

              {/* Platform Access Toggle Cards */}
              <Text style={styles.sectionLbl}>Platform Access &amp; Logins</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Pressable
                  onPress={() => togglePlatform('WEB')}
                  style={[styles.platformCard, platforms.includes('WEB') && { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A', fontSize: 13.5 }}>Web Portal</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>Desktop operations</Text>
                  </View>
                  <Checkbox checked={platforms.includes('WEB')} onPress={() => togglePlatform('WEB')} />
                </Pressable>
                <Pressable
                  onPress={() => togglePlatform('MOBILE')}
                  style={[styles.platformCard, platforms.includes('MOBILE') && { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A', fontSize: 13.5 }}>Staff Mobile App</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>Phone app &amp; scanner</Text>
                  </View>
                  <Checkbox checked={platforms.includes('MOBILE')} onPress={() => togglePlatform('MOBILE')} />
                </Pressable>
              </View>

              {platforms.length === 0 ? (
                <View style={styles.noPlatformWarn}>
                  <Text style={{ fontSize: 12.5, color: '#991B1B' }}>
                    <Text style={{ fontWeight: '900' }}>No Platform Access: </Text>
                    Enable Web Portal or Staff Mobile App above to assign permissions.
                  </Text>
                </View>
              ) : null}

              {/* Presets */}
              <Text style={styles.sectionLbl}>Module &amp; Action Permissions</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {[
                  { k: 'MOBILE_ONLY' as const, label: 'Mobile Guard Preset' },
                  { k: 'WEB_ONLY' as const, label: 'Web Admin Preset' },
                  { k: 'TEACHER_QR' as const, label: 'Teacher + QR Scan' },
                  { k: 'BUS_DRIVER' as const, label: '🚌 Bus Driver' },
                  { k: 'PRINCIPAL' as const, label: 'Principal' },
                  { k: 'ALL' as const, label: 'Select all' },
                  { k: 'CLEAR' as const, label: 'Clear' }
                ].map((p) => (
                  <Pressable key={p.k} onPress={() => applyPreset(p.k)} style={styles.presetBtn}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }}>{p.label}</Text>
                  </Pressable>
                ))}
              </View>

              <Text style={{ fontSize: 12, color: '#64748B' }}>
                Tick View / Create / Edit / Delete or tap any individual feature permission chip below. View-only roles never see Admin edit/add forms.
              </Text>

              {/* Hierarchical Module Permission Cards */}
              <View style={{ gap: 10 }}>
                {MODULE_GROUPS.map((grp) => {
                  const grpPerms = Array.from(new Set(grp.subs.flatMap(getSubUniquePerms)));
                  const onGrpPerms = grpPerms.filter((p) => selectedPerms.has(p)).length;
                  const allGrpOn = grpPerms.length > 0 && onGrpPerms === grpPerms.length;
                  const someGrpOn = onGrpPerms > 0 && !allGrpOn;
                  return (
                    <View key={grp.key} style={styles.permGroupCard}>
                      <View style={styles.permGroupHead}>
                        <Checkbox
                          checked={allGrpOn}
                          indeterminate={someGrpOn}
                          label={grp.label}
                          onPress={() => toggleGroupAll(grp)}
                        />
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {someGrpOn ? (
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#0D9488' }}>
                              {onGrpPerms}/{grpPerms.length} perms
                            </Text>
                          ) : null}
                          {grp.badge ? (
                            <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                              <Text style={{ fontSize: 10.5, fontWeight: '800', color: '#92400E' }}>{grp.badge}</Text>
                            </View>
                          ) : null}
                          <Text style={{ fontSize: 11.5, color: '#64748B' }}>(select all)</Text>
                        </View>
                      </View>
                      <View style={{ paddingLeft: 18, paddingTop: 6, gap: 10 }}>
                        {grp.subs.map((sub) => {
                          const subPerms = getSubUniquePerms(sub);
                          const onSubPerms = subPerms.filter((p) => selectedPerms.has(p)).length;
                          const allSubOn = subPerms.length > 0 && onSubPerms === subPerms.length;
                          const someSubOn = onSubPerms > 0 && !allSubOn;
                          const actionList: Array<{ key: PermAction; label: string }> = [
                            { key: 'view', label: 'View' },
                            { key: 'create', label: 'Create' },
                            { key: 'edit', label: 'Edit' },
                            { key: 'delete', label: 'Delete' }
                          ];
                          return (
                            <View key={sub.key} style={{ borderLeftWidth: 2, borderColor: '#E2E8F0', paddingLeft: 10, gap: 4 }}>
                              <Checkbox
                                checked={allSubOn}
                                indeterminate={someSubOn}
                                label={`${sub.label}${someSubOn ? ` (${onSubPerms}/${subPerms.length})` : ''}`}
                                onPress={() => toggleSubAll(sub, grp)}
                              />
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, paddingLeft: 22 }}>
                                {actionList.map((a) => {
                                  const reqs = sub.actions[a.key];
                                  if (reqs.length === 0) return null;
                                  const onCount = reqs.filter((p) => selectedPerms.has(p)).length;
                                  return (
                                    <Checkbox
                                      key={a.key}
                                      checked={onCount === reqs.length}
                                      indeterminate={onCount > 0 && onCount < reqs.length}
                                      label={a.label}
                                      onPress={() => toggleSubAction(sub, grp, a.key)}
                                    />
                                  );
                                })}
                              </View>
                              {/* Individual clickable feature / permission chips */}
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, paddingLeft: 22, paddingTop: 2 }}>
                                {subPerms.map((pKey) => {
                                  const activeChip = selectedPerms.has(pKey);
                                  return (
                                    <Pressable
                                      key={`${sub.key}-${pKey}`}
                                      onPress={() => togglePermKey(pKey, sub, grp)}
                                      style={{
                                        paddingHorizontal: 8,
                                        paddingVertical: 3,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: activeChip ? '#0D9488' : '#CBD5E1',
                                        backgroundColor: activeChip ? '#ECFDF5' : '#F8FAFC'
                                      }}
                                    >
                                      <Text style={{ fontSize: 10.5, fontWeight: '700', color: activeChip ? '#065F46' : '#64748B' }}>
                                        {activeChip ? '✓ ' : '+ '}
                                        {pKey}
                                      </Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  );
                })}
              </View>

              {/* Default Landing Dashboard */}
              <Text style={[styles.sectionLbl, { marginTop: 4 }]}>Default Landing Dashboard (after login)</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {HOME_OPTIONS.map((opt) => {
                  const active = defaultScreen === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => setDefaultScreen(opt.key)}
                      style={[
                        styles.presetBtn,
                        active && { backgroundColor: '#0F766E', borderColor: '#0F766E' }
                      ]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
                {totalPermsSelected} permission(s) selected.
              </Text>
              <Checkbox checked={isActive} label="Active Role" onPress={() => setIsActive((v) => !v)} />
            </ScrollView>

            {/* Sticky Modal Footer */}
            <View style={styles.modalFooter}>
              <View style={{ flex: 1 }}>
                <Button label="Save" variant="accent" size="lg" loading={saving} onPress={saveRole} />
              </View>
              <View style={{ flex: 1 }}>
                <Button label="Cancel" variant="outline" size="lg" onPress={() => setModalOpen(false)} />
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 },
  cardTitle: { fontSize: 19, fontWeight: '900', color: '#0F766E' },
  cardSub: { fontSize: 12.5, color: '#64748B', marginTop: 2 },
  filterBar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 },
  filterPill: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  searchInput: { minWidth: 220, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: '#0F172A', backgroundColor: '#FFFFFF' },
  thead: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  th: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: 0.5 },
  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  activePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, alignSelf: 'flex-start' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 14 },
  modalCard: { width: '100%', maxWidth: 650, maxHeight: '90%', backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 15, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  closeBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' },
  sectionLbl: { fontSize: 13.5, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  platformCard: { flex: 1, minWidth: 210, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1.5, borderColor: '#CBD5E1', borderRadius: 10, padding: 12, backgroundColor: '#FFFFFF' },
  noPlatformWarn: { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 8, padding: 10 },
  presetBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#0D9488', backgroundColor: '#FFFFFF' },
  permGroupCard: { borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, padding: 12, backgroundColor: '#FFFFFF' },
  permGroupHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  modalFooter: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }
});
