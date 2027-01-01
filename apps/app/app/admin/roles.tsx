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
    key: 'principal',
    label: 'Principal Command Center',
    screens: ['principal.home'],
    subs: [
      {
        key: 'principal_cmd',
        label: 'Campus KPIs, Alerts & Unlocks',
        actions: {
          view: ['reports.read', 'attendance.read'],
          create: ['notices.send'],
          edit: ['passes.approve_final', 'leave.approve', 'attendance.unlock'],
          delete: ['leave.delete']
        }
      }
    ]
  },
  {
    key: 'teacher',
    label: 'Teacher & Class Attendance',
    screens: ['teacher.home', 'attendance.roll'],
    badge: 'Staff App',
    subs: [
      {
        key: 'class_roll',
        label: 'Class Attendance Roll',
        actions: {
          view: ['attendance.read'],
          create: ['attendance.mark'],
          edit: ['attendance.mark'],
          delete: ['attendance.delete']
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
    label: 'Gate & Temp Passes',
    screens: ['passes.manage'],
    badge: 'Staff App',
    subs: [
      {
        key: 'gate_passes',
        label: 'Gate Pass Requests & Approvals',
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
        label: 'Balances, Meal Plans & Charges',
        actions: {
          view: ['cards.read'],
          create: ['scanner.mess', 'scanner.canteen'],
          edit: ['scanner.mess', 'scanner.canteen'],
          delete: ['scanner.exceptions_review']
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
        key: 'transport_ops',
        label: 'Routes, Boarding & Live GPS',
        actions: {
          view: ['settings.read'],
          create: ['scanner.bus'],
          edit: ['scanner.bus', 'settings.update'],
          delete: ['settings.update']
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
        label: 'Reports Hub, Broadcasts & Exports',
        actions: {
          view: ['notices.read', 'reports.read'],
          create: ['notices.send'],
          edit: ['reports.export', 'exports.sats_kseab'],
          delete: ['notices.send']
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
          view: ['notices.read', 'attendance.read'],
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
        label: 'Timings, Rules & Calendar',
        actions: { view: ['settings.read', 'settings.history'], create: ['settings.update'], edit: ['settings.update'], delete: ['settings.update'] }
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
  branding: ['admin.branding'],
  rbac_roles: ['admin.roles'],
  user_mgmt: ['admin.users'],
  routing_cfg: ['admin.routing'],
  custom_fields_cfg: ['admin.custom_fields'],
  billing_audit: ['admin.plans', 'admin.audit'],
  admin_dash: ['admin.dashboard', 'admin.institutions'],
  adm_roster: ['admin.admissions']
};

const HOME_OPTIONS = [
  { key: 'admin.dashboard', label: 'Admin Dashboard' },
  { key: 'principal.home', label: 'Principal Home' },
  { key: 'teacher.home', label: 'Teacher & Roll' },
  { key: 'admin.admissions', label: 'Admissions & Roster' },
  { key: 'scanner.main', label: 'QR Scanner' },
  { key: 'passes.manage', label: 'Gate Passes' },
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
  const [defaultScreen, setDefaultScreen] = useState<string>('teacher.home');
  // Track explicit ticked actions by `${sub.key}.${action}` so every View/Create/Edit/Delete toggle stays independent!
  const [selectedActions, setSelectedActions] = useState<Set<string>>(new Set());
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

  const computePermsFromActions = (acts: Set<string>): string[] => {
    const out = new Set<string>();
    for (const grp of MODULE_GROUPS) {
      for (const sub of grp.subs) {
        (['view', 'create', 'edit', 'delete'] as PermAction[]).forEach((a) => {
          if (acts.has(`${sub.key}.${a}`)) {
            sub.actions[a].forEach((p) => out.add(p));
          }
        });
      }
    }
    return Array.from(out);
  };

  const openNewRole = () => {
    setModalErr(null);
    setEditingId(null);
    setName('');
    setCode('');
    setDescription('');
    setIsActive(true);
    setPlatforms(['WEB', 'MOBILE']);
    setDefaultScreen('teacher.home');
    setSelectedActions(new Set());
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
    setDefaultScreen(r.default_screen || (Array.isArray(r.allowed_screens) && r.allowed_screens[0]) || 'teacher.home');
    const perms = new Set<string>(Array.isArray(r.permission_keys) ? r.permission_keys : []);
    const screens = new Set<string>(Array.isArray(r.allowed_screens) ? r.allowed_screens : []);
    const nextActs = new Set<string>();
    for (const grp of MODULE_GROUPS) {
      for (const sub of grp.subs) {
        const subScreens = SUB_TO_SCREEN_MAP[sub.key] ?? grp.screens;
        if (subScreens.some((s) => screens.has(s))) {
          let matchedAny = false;
          (['view', 'create', 'edit', 'delete'] as PermAction[]).forEach((a) => {
            const reqs = sub.actions[a];
            if (reqs.length > 0 && reqs.every((p) => perms.has(p))) {
              if (grp.key === 'cards_designer' && !screens.has('cards.designer')) return;
              nextActs.add(`${sub.key}.${a}`);
              matchedAny = true;
            }
          });
          // Ensure roles like PARENT that already have a screen assigned show ticked View so editing never wipes their portal access
          if (!matchedAny && grp.key !== 'cards_designer') {
            nextActs.add(`${sub.key}.view`);
          }
        }
      }
    }
    setSelectedActions(nextActs);
    setSelectedScreens(screens);
    setModalOpen(true);
  };

  const togglePlatform = (p: 'WEB' | 'MOBILE') => {
    setPlatforms((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  };

  const syncScreensForActions = (acts: Set<string>): Set<string> => {
    const nextScreens = new Set<string>();
    for (const grp of MODULE_GROUPS) {
      for (const sub of grp.subs) {
        const anySub = (['view', 'create', 'edit', 'delete'] as PermAction[]).some((a) => acts.has(`${sub.key}.${a}`));
        if (anySub) {
          const targets = SUB_TO_SCREEN_MAP[sub.key] ?? grp.screens;
          targets.forEach((s) => nextScreens.add(s));
        }
      }
    }
    return nextScreens;
  };

  const toggleSubAction = (sub: SubModuleDef, action: PermAction) => {
    const key = `${sub.key}.${action}`;
    const next = new Set(selectedActions);
    // Strictly independent: toggling one action never auto-checks or unchecks View/siblings
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setSelectedActions(next);
    setSelectedScreens(syncScreensForActions(next));
  };

  const toggleSubAll = (sub: SubModuleDef) => {
    const actions: PermAction[] = ['view', 'create', 'edit', 'delete'];
    const allOn = actions.every((a) => selectedActions.has(`${sub.key}.${a}`));
    const next = new Set(selectedActions);
    actions.forEach((a) => (allOn ? next.delete(`${sub.key}.${a}`) : next.add(`${sub.key}.${a}`)));
    setSelectedActions(next);
    setSelectedScreens(syncScreensForActions(next));
  };

  const toggleGroupAll = (grp: ModuleGroupDef) => {
    const actions: PermAction[] = ['view', 'create', 'edit', 'delete'];
    const allOn = grp.subs.every((sub) => actions.every((a) => selectedActions.has(`${sub.key}.${a}`)));
    const next = new Set(selectedActions);
    for (const sub of grp.subs) {
      actions.forEach((a) => (allOn ? next.delete(`${sub.key}.${a}`) : next.add(`${sub.key}.${a}`)));
    }
    setSelectedActions(next);
    setSelectedScreens(syncScreensForActions(next));
  };

  const applyPreset = (preset: 'MOBILE_ONLY' | 'WEB_ONLY' | 'TEACHER_QR' | 'PRINCIPAL' | 'ALL' | 'CLEAR') => {
    const next = new Set<string>();
    if (preset === 'CLEAR') {
      setSelectedActions(next);
      setSelectedScreens(new Set());
      return;
    }
    if (preset === 'ALL') {
      MODULE_GROUPS.forEach((g) => g.subs.forEach((s) => (['view', 'create', 'edit', 'delete'] as PermAction[]).forEach((a) => next.add(`${s.key}.${a}`))));
      setPlatforms(['WEB', 'MOBILE']);
      setSelectedActions(next);
      setSelectedScreens(syncScreensForActions(next));
      return;
    }
    if (preset === 'MOBILE_ONLY') {
      setPlatforms(['MOBILE']);
      ['gate_scan', 'facility_scan', 'gate_passes'].forEach((k) => {
        next.add(`${k}.view`);
        next.add(`${k}.create`);
        next.add(`${k}.edit`);
      });
      setDefaultScreen('scanner.main');
    } else if (preset === 'WEB_ONLY') {
      setPlatforms(['WEB']);
      ['admin_dash', 'reports_hub', 'timings', 'branding', 'rbac_roles', 'user_mgmt', 'routing_cfg', 'custom_fields_cfg', 'billing_audit', 'card_design'].forEach((k) => {
        next.add(`${k}.view`);
        next.add(`${k}.create`);
        next.add(`${k}.edit`);
      });
      setDefaultScreen('admin.dashboard');
    } else if (preset === 'TEACHER_QR') {
      setPlatforms(['WEB', 'MOBILE']);
      // Notice: NO ID Card Designer (`card_design`) included for Teacher!
      ['class_roll', 'gate_scan', 'gate_passes', 'leave_sub'].forEach((k) => {
        next.add(`${k}.view`);
        next.add(`${k}.create`);
      });
      next.add('class_roll.edit');
      next.add('reports_hub.view');
      setDefaultScreen('teacher.home');
    } else if (preset === 'PRINCIPAL') {
      setPlatforms(['WEB', 'MOBILE']);
      ['principal_cmd', 'class_roll', 'gate_scan', 'gate_passes', 'leave_sub', 'transport_ops', 'reports_hub', 'timings'].forEach((k) => {
        next.add(`${k}.view`);
        next.add(`${k}.create`);
        next.add(`${k}.edit`);
      });
      setDefaultScreen('principal.home');
    }
    setSelectedActions(next);
    setSelectedScreens(syncScreensForActions(next));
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
      const permKeys = computePermsFromActions(selectedActions);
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

  const totalPermsSelected = selectedActions.size;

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
                  { k: 'MOBILE_ONLY' as const, label: 'Mobile Only Preset' },
                  { k: 'WEB_ONLY' as const, label: 'Web Only' },
                  { k: 'TEACHER_QR' as const, label: 'Teacher + QR Scan' },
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
                Tick each piece separately. View, create, edit, and delete apply independently — nothing is hardcoded.
              </Text>

              {/* Hierarchical Module Permission Cards */}
              <View style={{ gap: 10 }}>
                {MODULE_GROUPS.map((grp) => {
                  const totalGrpActions = grp.subs.length * 4;
                  const onGrpActions = grp.subs.reduce(
                    (sum, sub) => sum + (['view', 'create', 'edit', 'delete'] as PermAction[]).filter((a) => selectedActions.has(`${sub.key}.${a}`)).length,
                    0
                  );
                  const allGrpOn = onGrpActions === totalGrpActions;
                  const someGrpOn = onGrpActions > 0 && !allGrpOn;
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
                              {onGrpActions}/{totalGrpActions} partial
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
                      <View style={{ paddingLeft: 18, paddingTop: 6, gap: 8 }}>
                        {grp.subs.map((sub) => {
                          const onSubActions = (['view', 'create', 'edit', 'delete'] as PermAction[]).filter((a) =>
                            selectedActions.has(`${sub.key}.${a}`)
                          ).length;
                          const allSubOn = onSubActions === 4;
                          const someSubOn = onSubActions > 0 && !allSubOn;
                          return (
                            <View key={sub.key} style={{ borderLeftWidth: 2, borderColor: '#E2E8F0', paddingLeft: 10 }}>
                              <Checkbox
                                checked={allSubOn}
                                indeterminate={someSubOn}
                                label={`${sub.label}${someSubOn ? ` (${onSubActions}/4)` : ''}`}
                                onPress={() => toggleSubAll(sub)}
                              />
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, paddingLeft: 22, paddingTop: 2 }}>
                                <Checkbox
                                  checked={selectedActions.has(`${sub.key}.view`)}
                                  label="View"
                                  onPress={() => toggleSubAction(sub, 'view')}
                                />
                                <Checkbox
                                  checked={selectedActions.has(`${sub.key}.create`)}
                                  label="Create"
                                  onPress={() => toggleSubAction(sub, 'create')}
                                />
                                <Checkbox
                                  checked={selectedActions.has(`${sub.key}.edit`)}
                                  label="Edit"
                                  onPress={() => toggleSubAction(sub, 'edit')}
                                />
                                <Checkbox
                                  checked={selectedActions.has(`${sub.key}.delete`)}
                                  label="Delete"
                                  onPress={() => toggleSubAction(sub, 'delete')}
                                />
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
