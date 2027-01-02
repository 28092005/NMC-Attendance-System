import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  composeFullName,
  evaluatePasswordStrength,
  extractIndianPhoneDigits,
  splitFullNameParts,
  type TeacherScope
} from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AdminPasswordVerifyModal } from '@/components/AdminPasswordVerifyModal';
import { AppShell } from '@/components/AppShell';
import { ConfirmActionModal } from '@/components/ConfirmActionModal';
import { DeactivateAccountModal } from '@/components/DeactivateAccountModal';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

const SCOPE_OPTIONS: Array<{ key: TeacherScope; label: string; desc: string }> = [
  {
    key: 'CLASS_TEACHER',
    label: 'Class Teacher (Assigned Class)',
    desc: 'Can view & take attendance / approve passes ONLY for assigned class(es).'
  },
  {
    key: 'NON_CLASS_VIEW_ALL',
    label: 'Non-Class Teacher (View All)',
    desc: 'Can view all classes status & take leave/substitution — cannot mark attendance unless assigned as substitute.'
  },
  {
    key: 'ALL_CLASSES',
    label: 'Unrestricted (All Classes)',
    desc: 'For Principal, Admin, Guard, Mess, or Transport staff.'
  }
];

function SplitPhoneInput({
  digits,
  error,
  onChangeDigits
}: {
  digits: string;
  error?: string;
  onChangeDigits: (next: string) => void;
}) {
  return (
    <View style={{ minWidth: 220, flex: 1 }}>
      <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 5 }}>
        Phone Number (10 digits)
      </Text>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: 1,
          borderColor: error ? '#DC2626' : '#CBD5E1',
          borderRadius: 8,
          backgroundColor: '#FFFFFF',
          overflow: 'hidden'
        }}
      >
        <View style={{ paddingHorizontal: 11, paddingVertical: 11, backgroundColor: '#F1F5F9', borderRightWidth: 1, borderColor: '#CBD5E1' }}>
          <Text style={{ fontWeight: '800', fontSize: 13.5, color: '#0F2747' }}>+91</Text>
        </View>
        <TextInput
          value={digits}
          onChangeText={(v) => onChangeDigits(v.replace(/\D/g, '').slice(0, 10))}
          keyboardType="number-pad"
          maxLength={10}
          autoComplete="off"
          placeholder="9876543210"
          placeholderTextColor="#94A3B8"
          style={{ flex: 1, paddingHorizontal: 11, paddingVertical: 10, fontSize: 14, color: '#0F172A', minWidth: 120 }}
        />
        <Text style={{ fontSize: 11, fontWeight: '700', color: digits.length === 10 ? '#16A34A' : '#94A3B8', paddingRight: 10 }}>
          {digits.length}/10
        </Text>
      </View>
      {error ? (
        <Text style={{ fontSize: 11.5, color: '#DC2626', fontWeight: '600', marginTop: 3 }}>{error}</Text>
      ) : null}
    </View>
  );
}

export default function UsersScreen() {
  const { user: currentUser, activeInstitution, institutions } = useAuth();
  const { theme } = useTheme();
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [classes, setClasses] = useState<Array<{ class_section: string; student_count: number }>>([]);
  const [peopleList, setPeopleList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [resetPreview, setResetPreview] = useState<{ username: string; token: string } | null>(null);

  // List filters (Platform + Role filtering!)
  const [platformFilter, setPlatformFilter] = useState<'ALL' | 'WEB' | 'MOBILE'>('ALL');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [userSearch, setUserSearch] = useState('');
  const [studentLinkSearch, setStudentLinkSearch] = useState('');

  // Modal state (shared for Create & Edit!)
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [verifyEditUser, setVerifyEditUser] = useState<any | null>(null);
  const [statusTargetUser, setStatusTargetUser] = useState<any | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [form, setForm] = useState({ first_name: '', middle_name: '', last_name: '', username: '', email: '', phoneDigits: '', password: '' });
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [teacherScope, setTeacherScope] = useState<TeacherScope>('ALL_CLASSES');
  const [assignedClasses, setAssignedClasses] = useState<string[]>([]);
  const [viewClasses, setViewClasses] = useState<string[]>([]);
  const [unitAdminIds, setUnitAdminIds] = useState<string[]>([]);
  const [customClassInput, setCustomClassInput] = useState('');
  const [linkedPersonId, setLinkedPersonId] = useState<string | null>(null);
  const [isActive, setIsActive] = useState(true);

  const load = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [uRes, rRes, cRes, pRes] = await Promise.all([
        apiRequest<any>(`/api/v1/users${qs}`),
        apiRequest<any>(`/api/v1/roles${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/attendance/classes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/people-lookup${qs}&personType=STUDENT`).catch(() => ({ items: [] }))
      ]);
      setUsers(uRes.items ?? []);
      setRoles(rRes.items ?? []);
      setClasses(cRes.items ?? []);
      setPeopleList(pRes.items ?? []);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const isTeacherRoleSelected = useMemo(() => {
    return roles
      .filter((r) => selectedRoleIds.includes(r.id))
      .some((r) => /TEACH|FACULTY/i.test(`${r.code ?? ''} ${r.name ?? ''}`));
  }, [roles, selectedRoleIds]);

  const isParentOrStudentRoleSelected = useMemo(() => {
    return roles
      .filter((r) => selectedRoleIds.includes(r.id))
      .some((r) => /PARENT|STUDENT|GUARDIAN/i.test(`${r.code ?? ''} ${r.name ?? ''}`));
  }, [roles, selectedRoleIds]);

  const isUnitAdminRoleSelected = useMemo(() => {
    return roles
      .filter((r) => selectedRoleIds.includes(r.id))
      .some((r) => /UNIT_ADMIN/i.test(`${r.code ?? ''}`));
  }, [roles, selectedRoleIds]);

  const filteredStudentLinks = useMemo(() => {
    const q = studentLinkSearch.trim().toLowerCase();
    if (!q) return peopleList.slice(0, 20);
    return peopleList
      .filter(
        (p) =>
          String(p.full_name ?? '').toLowerCase().includes(q) ||
          String(p.unique_id ?? '').toLowerCase().includes(q)
      )
      .slice(0, 20);
  }, [peopleList, studentLinkSearch]);

  const openCreateModal = () => {
    setModalErr(null);
    setEditingUser(null);
    setForm({ first_name: '', middle_name: '', last_name: '', username: '', email: '', phoneDigits: '', password: '' });
    setFormErrors({});
    setSelectedRoleIds([]);
    setTeacherScope('ALL_CLASSES');
    setAssignedClasses([]);
    setViewClasses([]);
    setUnitAdminIds(activeInstitution?.id ? [activeInstitution.id] : []);
    setCustomClassInput('');
    setLinkedPersonId(null);
    setIsActive(true);
    setModalOpen(true);
  };

  const openEditModal = (u: any) => {
    setModalErr(null);
    setEditingUser(u);
    const parsedName = splitFullNameParts(u.full_name ?? '', 'three');
    setForm({
      first_name: u.first_name ?? parsedName.first,
      middle_name: u.middle_name ?? parsedName.middle,
      last_name: u.last_name ?? parsedName.last,
      username: u.username ?? '',
      email: u.email ?? '',
      phoneDigits: extractIndianPhoneDigits(u.phone),
      password: ''
    });
    setFormErrors({});
    setSelectedRoleIds((u.roles ?? []).map((r: any) => r.id));
    setTeacherScope((u.teacher_scope as TeacherScope) || 'ALL_CLASSES');
    setAssignedClasses(Array.isArray(u.assigned_classes) ? [...u.assigned_classes] : []);
    setViewClasses(Array.isArray(u.view_classes) ? [...u.view_classes] : []);
    setUnitAdminIds(
      Array.isArray(u.unit_admin_institution_ids) && u.unit_admin_institution_ids.length > 0
        ? [...u.unit_admin_institution_ids]
        : u.institution_id
          ? [u.institution_id]
          : activeInstitution?.id
            ? [activeInstitution.id]
            : []
    );
    setCustomClassInput('');
    setLinkedPersonId(u.linked_person_id ?? null);
    setIsActive(u.is_active !== false);
    setModalOpen(true);
  };

  const toggleRoleId = (id: string) => {
    setSelectedRoleIds((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      const hasTeacher = roles.filter((r) => next.includes(r.id)).some((r) => /TEACH|FACULTY/i.test(`${r.code ?? ''} ${r.name ?? ''}`));
      if (hasTeacher && teacherScope === 'ALL_CLASSES' && !editingUser) {
        setTeacherScope('CLASS_TEACHER');
      }
      return next;
    });
  };

  const toggleClassChip = (cls: string) => {
    setAssignedClasses((cur) => (cur.includes(cls) ? cur.filter((c) => c !== cls) : [...cur, cls]));
  };

  const toggleViewClassChip = (cls: string) => {
    setViewClasses((cur) => (cur.includes(cls) ? cur.filter((c) => c !== cls) : [...cur, cls]));
  };

  const addCustomClass = () => {
    const clean = customClassInput.trim();
    if (!clean) return;
    if (!assignedClasses.includes(clean)) setAssignedClasses((cur) => [...cur, clean]);
    setCustomClassInput('');
  };

  const saveUser = async () => {
    setModalErr(null);
    const fe: Record<string, string> = {};
    const composedName = composeFullName(
      form.first_name,
      form.middle_name,
      form.last_name
    );
    if (form.first_name.trim().length < 1) fe.first_name = 'Enter first name.';
    if (form.last_name.trim().length < 1) fe.last_name = 'Enter last name.';
    if (!editingUser && form.username.trim().length < 3) fe.username = 'Enter username (min 3 characters).';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) fe.email = 'Enter a valid email address.';
    if (form.phoneDigits.length > 0 && form.phoneDigits.length !== 10) {
      fe.phone = 'Enter exactly 10 digits (excluding +91 country code).';
    }
    if (!editingUser) {
      const strength = evaluatePasswordStrength(form.password);
      if (!strength.ok) fe.password = strength.message || 'Choose a stronger password.';
    }
    if (!editingUser?.is_tenant_admin && isTeacherRoleSelected && teacherScope === 'CLASS_TEACHER' && assignedClasses.length === 0) {
      fe.classes = 'Assign at least one class/section (or select Non-Class Teacher — View All).';
    }
    if (!editingUser?.is_tenant_admin && isUnitAdminRoleSelected && unitAdminIds.length === 0) {
      fe.unitAdmin = 'Select at least one assigned unit for Unit Admin.';
    }
    setFormErrors(fe);
    if (Object.keys(fe).length > 0) {
      setModalErr('Please fix the highlighted fields above.');
      return;
    }

    setSaving(true);
    try {
      const phonePayload = form.phoneDigits.length === 10 ? `+91-${form.phoneDigits}` : null;
      if (editingUser) {
        await apiRequest(`/api/v1/users/${editingUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            first_name: form.first_name.trim(),
            middle_name: form.middle_name.trim() || null,
            last_name: form.last_name.trim(),
            full_name: composedName,
            email: form.email.trim() || null,
            phone: phonePayload,
            is_active: isActive,
            role_ids: selectedRoleIds,
            institution_id: isUnitAdminRoleSelected ? (unitAdminIds[0] ?? activeInstitution?.id ?? null) : (activeInstitution?.id ?? null),
            unit_admin_institution_ids: editingUser.is_tenant_admin ? [] : isUnitAdminRoleSelected ? unitAdminIds : [],
            linked_person_id: linkedPersonId,
            teacher_scope: editingUser.is_tenant_admin ? 'ALL_CLASSES' : teacherScope,
            assigned_classes: editingUser.is_tenant_admin ? [] : assignedClasses,
            view_classes: editingUser.is_tenant_admin ? [] : viewClasses
          })
        });
        setToast(`Updated ${composedName}`);
      } else {
        await apiRequest('/api/v1/users', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: isUnitAdminRoleSelected ? (unitAdminIds[0] ?? activeInstitution?.id ?? null) : (activeInstitution?.id ?? null),
            unit_admin_institution_ids: isUnitAdminRoleSelected ? unitAdminIds : [],
            first_name: form.first_name.trim(),
            middle_name: form.middle_name.trim() || null,
            last_name: form.last_name.trim(),
            full_name: composedName,
            username: form.username.trim(),
            email: form.email.trim() || null,
            phone: phonePayload,
            password: form.password,
            role_ids: selectedRoleIds,
            linked_person_id: linkedPersonId,
            teacher_scope: teacherScope,
            assigned_classes: assignedClasses,
            view_classes: viewClasses
          })
        });
        setToast('Staff login created (must change password on first login)');
      }
      setModalOpen(false);
      await load();
    } catch (e: any) {
      setModalErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const [statusErr, setStatusErr] = useState<string | null>(null);

  const confirmDeactivateUser = async (payload: { reason: string; notes: string; adminPassword: string }) => {
    if (!statusTargetUser) return;
    setStatusBusy(true);
    setStatusErr(null);
    try {
      await apiRequest(`/api/v1/users/${statusTargetUser.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          is_active: false,
          reason: payload.reason,
          notes: payload.notes || null,
          admin_password: payload.adminPassword
        })
      });
      setToast(`${statusTargetUser.full_name}'s account deactivated (reason & audit logged).`);
      setStatusTargetUser(null);
      await load();
    } catch (e: any) {
      setStatusErr(e?.message || 'Verification failed or could not deactivate account.');
    } finally {
      setStatusBusy(false);
    }
  };

  const confirmReactivateUser = async () => {
    if (!statusTargetUser) return;
    setStatusBusy(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/users/${statusTargetUser.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: true })
      });
      setToast(`${statusTargetUser.full_name}'s account reactivated.`);
      setStatusTargetUser(null);
      await load();
    } catch (e: any) {
      setErr(e?.message || 'Could not reactivate account.');
    } finally {
      setStatusBusy(false);
    }
  };

  const [resetTarget, setResetTarget] = useState<any | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  const generateReset = async (u: any, mode: 'GENERATE_TOKEN' | 'SET_TEMP_PASSWORD') => {
    setResetBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/admin/users/${u.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({
          mode,
          sendVia: mode === 'GENERATE_TOKEN' ? 'EMAIL' : 'MANUAL_DISPLAY'
        })
      });
      setResetTarget(null);
      if (res.temporaryPassword) {
        setResetPreview({ username: res.username, token: `TEMP PASS: ${res.temporaryPassword}` });
        setToast(`Admin-Assisted Temp Password generated for @${res.username}`);
      } else if (res.emailSent) {
        setToast(res.message || `Password reset link emailed to ${u.email || res.username}`);
      } else {
        setResetPreview({ username: res.username, token: res.resetToken });
        setToast(res.message || `Reset token generated for ${res.username}`);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setResetBusy(false);
    }
  };

  const searchUsers = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const q = query.trim().toLowerCase();
      return users
        .filter(
          (u) =>
            String(u.full_name ?? '').toLowerCase().includes(q) ||
            String(u.username ?? '').toLowerCase().includes(q) ||
            String(u.email ?? '').toLowerCase().includes(q)
        )
        .map((u) => ({
          id: u.id,
          title: u.full_name,
          subtitle: `@${u.username}${u.email ? ` · ${u.email}` : ''}`,
          badge: (u.roles ?? []).map((r: any) => r.name).join(', ') || (u.is_tenant_admin ? 'Admin' : 'Staff'),
          raw: u
        }));
    },
    [users]
  );

  const webUsersCount = users.filter((u) => u.is_tenant_admin || (u.roles ?? []).some((r: any) => (r.allowed_platforms ?? ['WEB']).includes('WEB'))).length;
  const mobileUsersCount = users.filter((u) => u.is_tenant_admin || (u.roles ?? []).some((r: any) => (r.allowed_platforms ?? []).includes('MOBILE'))).length;

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (platformFilter === 'WEB' && !u.is_tenant_admin && !(u.roles ?? []).some((r: any) => (r.allowed_platforms ?? []).includes('WEB'))) return false;
      if (platformFilter === 'MOBILE' && !u.is_tenant_admin && !(u.roles ?? []).some((r: any) => (r.allowed_platforms ?? []).includes('MOBILE'))) return false;
      if (roleFilter === 'ADMIN' && !u.is_tenant_admin) return false;
      if (roleFilter !== 'ALL' && roleFilter !== 'ADMIN') {
        if (!(u.roles ?? []).some((r: any) => r.id === roleFilter)) return false;
      }
      if (userSearch.trim()) {
        const q = userSearch.trim().toLowerCase();
        return (
          String(u.full_name ?? '').toLowerCase().includes(q) ||
          String(u.username ?? '').toLowerCase().includes(q) ||
          String(u.email ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [users, platformFilter, roleFilter, userSearch]);

  const scopeBadge = (u: any) => {
    if (u.is_tenant_admin) return <Badge label="Full Admin (All)" color={theme.primary} />;
    const roleNames = (u.roles ?? []).map((r: any) => String(r.code ?? r.name ?? '').toUpperCase());
    if (roleNames.includes('UNIT_ADMIN')) {
      const ids: string[] = Array.isArray(u.unit_admin_institution_ids) && u.unit_admin_institution_ids.length > 0
        ? u.unit_admin_institution_ids
        : u.institution_id ? [u.institution_id] : [];
      const names = ids.map((id) => institutions.find((i) => i.id === id)?.name).filter(Boolean);
      return <Badge label={`Unit Admin: ${names.join(', ') || 'Assigned Unit'}`} color="#4F46E5" />;
    }
    const isParentOnly = roleNames.length > 0 && roleNames.every((rn: string) => rn.includes('PARENT') || rn.includes('STUDENT'));
    if (isParentOnly) return <Badge label="Linked Child Only" color="#0F766E" />;
    if (u.teacher_scope === 'CLASS_TEACHER') {
      return <Badge label={`Class: ${(u.assigned_classes ?? []).join(', ') || 'Unassigned'}`} color="#0D9488" />;
    }
    if (u.teacher_scope === 'NON_CLASS_VIEW_ALL') {
      return <Badge label="Non-Class (View All)" color="#6366F1" />;
    }
    return <Badge label="All Classes" color="#475569" />;
  };

  return (
    <AppShell
      title="Staff Logins & Class Scoping"
      subtitle={
        activeInstitution
          ? `Scoped to: ${activeInstitution.name} · Strict +91 10-digit phone check & Class Teacher isolation`
          : 'Select an institution unit above'
      }
      headerRight={<Button label="+ New Staff Login" variant="accent" onPress={openCreateModal} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {resetPreview ? (
        <Banner tone="success" message={`One-time reset token for ${resetPreview.username} (valid 24h): ${resetPreview.token}`} />
      ) : null}

      {loading ? (
        <LoadingView />
      ) : (
        <Card style={{ overflow: 'visible' as any }}>
          <View style={styles.cardHeader}>
            <View style={{ flex: 1, minWidth: 200 }}>
              <Text style={styles.cardTitle}>Staff Logins</Text>
              <Text style={styles.cardSub}>Create logins per role &amp; assign Class Teacher sections. Admin can reset passwords anytime.</Text>
            </View>
            <View style={{ flexShrink: 0 }}>
              <Button label="New Staff Login" variant="accent" onPress={openCreateModal} />
            </View>
          </View>

          {/* Elevated search wrapper so autocomplete menu floats cleanly above pills & table */}
          <View style={{ marginBottom: 14, position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
            <TypeaheadSearch
              label="Instant Search Users (Name, Username, or Email)"
              value={userSearch}
              onChangeText={setUserSearch}
              onFetch={searchUsers}
              onSelect={(item) => {
                setUserSearch(item.title);
                if (item.raw) setVerifyEditUser(item.raw);
              }}
              placeholder="Type 1–2 letters to auto-suggest..."
            />
          </View>

          <View style={[styles.filterBar, { zIndex: 1 }]}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>Platform:</Text>
              {[
                { k: 'ALL' as const, label: `All (${users.length})` },
                { k: 'WEB' as const, label: `Web Staff (${webUsersCount})` },
                { k: 'MOBILE' as const, label: `Mobile Staff (${mobileUsersCount})` }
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>Role:</Text>
              <Pressable
                onPress={() => setRoleFilter('ALL')}
                style={[styles.filterPill, roleFilter === 'ALL' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: roleFilter === 'ALL' ? '#FFFFFF' : '#475569' }}>All Roles</Text>
              </Pressable>
              <Pressable
                onPress={() => setRoleFilter('ADMIN')}
                style={[styles.filterPill, roleFilter === 'ADMIN' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: roleFilter === 'ADMIN' ? '#FFFFFF' : '#475569' }}>Admin</Text>
              </Pressable>
              {roles.map((r) => (
                <Pressable
                  key={r.id}
                  onPress={() => setRoleFilter(r.id)}
                  style={[styles.filterPill, roleFilter === r.id && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: roleFilter === r.id ? '#FFFFFF' : '#475569' }}>{r.name}</Text>
                </Pressable>
              ))}
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator style={{ zIndex: 1 }}>
            <View style={{ minWidth: 940, width: '100%' }}>
              <View style={styles.thead}>
                <Text style={[styles.th, { width: 155 }]}>NAME</Text>
                <Text style={[styles.th, { width: 160 }]}>EMAIL / PHONE</Text>
                <Text style={[styles.th, { width: 115 }]}>ROLE &amp; ACCESS</Text>
                <Text style={[styles.th, { width: 130 }]}>CLASS / LINKED</Text>
                <Text style={[styles.th, { width: 100 }]}>STATUS</Text>
                <Text style={[styles.th, { flex: 1, minWidth: 280, textAlign: 'right' }]}>ACTIONS</Text>
              </View>
              {filteredUsers.map((u) => {
                const isSelf = u.id === currentUser?.id;
                const activeAcc = u.is_active !== false;
                return (
                  <View key={u.id} style={styles.tr}>
                    <View style={{ width: 155, paddingRight: 8 }}>
                      <Text style={{ fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>
                        {u.full_name} {isSelf ? '(You)' : ''}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }} numberOfLines={1}>@{u.username}</Text>
                    </View>
                    <View style={{ width: 160, paddingRight: 8 }}>
                      <Text style={{ fontSize: 12.5, color: '#334155' }} numberOfLines={1}>{u.email || '—'}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }} numberOfLines={1}>{u.phone || 'No phone'}</Text>
                    </View>
                    <View style={{ width: 115, paddingRight: 8 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F172A' }} numberOfLines={2}>
                        {(u.roles ?? []).map((r: any) => r.name).join(', ') || (u.is_tenant_admin ? 'ADMIN' : 'UNASSIGNED')}
                      </Text>
                    </View>
                    <View style={{ width: 130, paddingRight: 8, gap: 4 }}>
                      {scopeBadge(u)}
                      {(u.view_classes ?? []).length > 0 ? (
                        <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#4F46E5' }} numberOfLines={1}>
                          👁 View: {u.view_classes.join(', ')}
                        </Text>
                      ) : null}
                      {(() => {
                        const roleCodes = (u.roles ?? []).map((r: any) => String(r.code ?? r.name ?? '').toUpperCase());
                        const canSeeLinkedChild = roleCodes.some((rc: string) => rc.includes('PARENT') || rc.includes('STUDENT'));
                        return canSeeLinkedChild && u.linked_person ? (
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#0F766E' }} numberOfLines={1}>
                            👶 {u.linked_person.full_name}
                          </Text>
                        ) : null;
                      })()}
                    </View>
                    <View style={{ width: 100, paddingRight: 8 }}>
                      <Badge label={activeAcc ? 'Active' : 'Deactivated'} color={activeAcc ? '#16A34A' : '#DC2626'} />
                    </View>
                    <View style={{ flex: 1, minWidth: 280, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <Button label="Edit" variant="outline" onPress={() => setVerifyEditUser(u)} />
                      <Button label="Reset PW" variant="outline" onPress={() => setResetTarget(u)} />
                      {!isSelf && !u.is_tenant_admin ? (
                        <Button
                          label={activeAcc ? 'Deactivate' : 'Reactivate'}
                          variant={activeAcc ? 'danger' : 'accent'}
                          onPress={() => {
                            setStatusErr(null);
                            setStatusTargetUser(u);
                          }}
                        />
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          </ScrollView>
        </Card>
      )}

      {/* Create / Edit Staff Login Modal */}
      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => setModalOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setModalOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={{ fontSize: 19, fontWeight: '900', color: '#0F766E' }}>
                {editingUser ? `Edit Staff Login — @${editingUser.username}` : 'New Staff Login'}
              </Text>
              <Pressable onPress={() => setModalOpen(false)} style={styles.closeBtn}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 12 }}>
              {modalErr ? <Banner message={modalErr} tone="error" /> : null}

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 160 }}>
                  <FormField
                    label="First Name"
                    required
                    error={formErrors.first_name}
                    autoComplete="off"
                    value={form.first_name}
                    onChangeText={(v) => setForm({ ...form, first_name: v })}
                  />
                </View>
                <View style={{ flex: 1, minWidth: 150 }}>
                  <FormField
                    label="Middle Name"
                    autoComplete="off"
                    value={form.middle_name}
                    onChangeText={(v) => setForm({ ...form, middle_name: v })}
                    placeholder="Optional"
                  />
                </View>
                <View style={{ flex: 1, minWidth: 160 }}>
                  <FormField
                    label="Last Name"
                    required
                    error={formErrors.last_name}
                    autoComplete="off"
                    value={form.last_name}
                    onChangeText={(v) => setForm({ ...form, last_name: v })}
                  />
                </View>
                {!editingUser ? (
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <FormField
                      label="Username"
                      required
                      error={formErrors.username}
                      autoComplete="off"
                      autoCapitalize="none"
                      value={form.username}
                      onChangeText={(v) => setForm({ ...form, username: v })}
                    />
                  </View>
                ) : null}
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <FormField
                  label="Email"
                  error={formErrors.email}
                  autoComplete="off"
                  autoCapitalize="none"
                  keyboardType="email-address"
                  value={form.email}
                  onChangeText={(v) => setForm({ ...form, email: v })}
                />
                <SplitPhoneInput
                  digits={form.phoneDigits}
                  error={formErrors.phone}
                  onChangeDigits={(next) => {
                    setForm({ ...form, phoneDigits: next });
                    if (formErrors.phone) setFormErrors((c) => ({ ...c, phone: '' }));
                  }}
                />
              </View>

              {!editingUser ? (
                <>
                  <FormField
                    label="Initial Password"
                    required
                    error={formErrors.password}
                    autoComplete="new-password"
                    secureTextEntry
                    value={form.password}
                    onChangeText={(v) => setForm({ ...form, password: v })}
                  />
                  <PasswordStrengthMeter password={form.password} />
                </>
              ) : null}

              {!editingUser?.is_tenant_admin ? (
                <>
                  <Text style={styles.sectionLbl}>Assign Roles (select one or multiple)</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {roles.length === 0 ? (
                      <Text style={{ fontSize: 12, color: '#64748B' }}>No roles created yet. Create a role in Role Builder first.</Text>
                    ) : (
                      roles.map((r) => {
                        const active = selectedRoleIds.includes(r.id);
                        return (
                          <Pressable
                            key={r.id}
                            onPress={() => toggleRoleId(r.id)}
                            style={[styles.chip, active && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                          >
                            <Text style={{ fontSize: 12.5, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                              {r.name} ({(r.allowed_platforms ?? []).join('+')})
                            </Text>
                          </Pressable>
                        );
                      })
                    )}
                  </View>

                  {isUnitAdminRoleSelected ? (
                    <View style={{ gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: formErrors.unitAdmin ? '#DC2626' : '#C7D2FE', backgroundColor: '#EEF2FF' }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#3730A3' }}>
                        Assigned Unit(s) for Unit Admin * (Sub-Admin Scope)
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#475569' }}>
                        This Unit Admin gets full dashboard &amp; edit access ONLY inside the checked unit(s). Other units remain hidden and blocked.
                      </Text>
                      {formErrors.unitAdmin ? <Text style={{ fontSize: 11.5, color: '#DC2626', fontWeight: '700' }}>{formErrors.unitAdmin}</Text> : null}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {institutions.map((inst) => {
                          const on = unitAdminIds.includes(inst.id);
                          return (
                            <Pressable
                              key={`ua-${inst.id}`}
                              onPress={() =>
                                setUnitAdminIds((cur) => (on ? cur.filter((x) => x !== inst.id) : [...cur, inst.id]))
                              }
                              style={[styles.chip, on && { backgroundColor: '#4F46E5', borderColor: '#4F46E5' }]}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '700', color: on ? '#FFFFFF' : '#0F172A' }}>
                                {on ? '✓ ' : ''}{inst.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}

                  {isTeacherRoleSelected ? (
                    <>
                      <Text style={styles.sectionLbl}>
                        Teacher / Class Access Scope (Required for Teacher Role)
                      </Text>
                      <View style={{ gap: 8 }}>
                        {SCOPE_OPTIONS.map((opt) => {
                          const active = teacherScope === opt.key;
                          return (
                            <Pressable
                              key={opt.key}
                              onPress={() => setTeacherScope(opt.key)}
                              style={[styles.scopeCard, active && { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}
                            >
                              <Text style={{ fontWeight: '800', fontSize: 13, color: active ? '#0F766E' : '#0F172A' }}>
                                {active ? '● ' : '○ '}
                                {opt.label}
                              </Text>
                              <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>{opt.desc}</Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      {teacherScope === 'CLASS_TEACHER' ? (
                        <View style={{ gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: formErrors.classes ? '#DC2626' : '#99F6E4', backgroundColor: '#F0FDFA' }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F766E' }}>
                            Classes She Can EDIT / Mark Attendance *
                          </Text>
                          {formErrors.classes ? <Text style={{ fontSize: 11.5, color: '#DC2626', fontWeight: '700' }}>{formErrors.classes}</Text> : null}
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {Array.from(new Set([...classes.map((c) => c.class_section), ...assignedClasses])).map((cls) => {
                              const on = assignedClasses.includes(cls);
                              return (
                                <Pressable
                                  key={cls}
                                  onPress={() => toggleClassChip(cls)}
                                  style={[styles.chip, on && { backgroundColor: '#0F766E', borderColor: '#0F766E' }]}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: on ? '#FFFFFF' : '#0F172A' }}>
                                    {on ? '✓ ' : ''}{cls}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                            <TextInput
                              value={customClassInput}
                              onChangeText={setCustomClassInput}
                              placeholder="Or type class (e.g. X-A, XI-B)"
                              placeholderTextColor="#94A3B8"
                              style={{ flex: 1, minWidth: 160, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#FFFFFF', color: '#0F172A' }}
                            />
                            <Button label="+ Add Class" variant="primary" onPress={addCustomClass} />
                          </View>
                        </View>
                      ) : null}

                      {(teacherScope === 'CLASS_TEACHER' || teacherScope === 'NON_CLASS_VIEW_ALL') ? (
                        <View style={{ gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#C7D2FE', backgroundColor: '#EEF2FF' }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#3730A3' }}>
                            Classes She Can VIEW (Read-Only Subject Teacher Classes — optional)
                          </Text>
                          <Text style={{ fontSize: 11.5, color: '#475569' }}>
                            Select the subject classes she teaches (view status only). Leave empty for Non-Class Teachers to view all classes read-only.
                          </Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {Array.from(new Set([...classes.map((c) => c.class_section), ...viewClasses])).map((cls) => {
                              const on = viewClasses.includes(cls);
                              return (
                                <Pressable
                                  key={`view-${cls}`}
                                  onPress={() => toggleViewClassChip(cls)}
                                  style={[styles.chip, on && { backgroundColor: '#4F46E5', borderColor: '#4F46E5' }]}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: on ? '#FFFFFF' : '#0F172A' }}>
                                    {on ? '👁 ' : ''}{cls}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      ) : null}
                    </>
                  ) : null}

                  {editingUser ? (
                    <Pressable onPress={() => setIsActive((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4 }}>
                      <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: isActive ? '#0D9488' : '#94A3B8', backgroundColor: isActive ? '#0D9488' : '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
                        {isActive ? <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>✓</Text> : null}
                      </View>
                      <Text style={{ fontWeight: '700', color: '#0F172A' }}>Active Login Account</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : null}
            </ScrollView>

            <View style={styles.modalFooter}>
              <View style={{ flex: 1 }}>
                <Button label={editingUser ? 'Save Changes' : 'Create Login'} variant="accent" size="lg" loading={saving} onPress={saveUser} />
              </View>
              <View style={{ flex: 1 }}>
                <Button label="Cancel" variant="outline" size="lg" onPress={() => setModalOpen(false)} />
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={Boolean(resetTarget)} transparent animationType="fade" onRequestClose={() => setResetTarget(null)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setResetTarget(null)}>
          <Pressable style={[styles.modalCard, { maxWidth: 480, padding: 20, gap: 10 }]} onPress={() => {}}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747' }}>
              Reset Password — {resetTarget?.full_name} (@{resetTarget?.username})
            </Text>
            <Text style={{ fontSize: 12.5, color: '#475569', lineHeight: 18 }}>
              Choose how to issue the reset. Manual Temporary Password is only permitted when your organization&apos;s Recovery Delivery Mode is set to Admin Assisted (configured during onboarding / by Super Admin); otherwise the built-in ₹0 SMTP Email link is used.
            </Text>
            <View style={{ gap: 8, marginTop: 4 }}>
              <Button
                label="Send Password Reset Link via Email / Org SMTP"
                variant="primary"
                loading={resetBusy}
                onPress={() => resetTarget && void generateReset(resetTarget, 'GENERATE_TOKEN')}
              />
              <Button
                label="Issue Temp Password (Admin-Assisted Mode Only)"
                variant="accent"
                loading={resetBusy}
                onPress={() => resetTarget && void generateReset(resetTarget, 'SET_TEMP_PASSWORD')}
              />
              <Button label="Cancel" variant="outline" onPress={() => setResetTarget(null)} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <AdminPasswordVerifyModal
        visible={Boolean(verifyEditUser)}
        targetLabel={verifyEditUser ? `${verifyEditUser.full_name} (@${verifyEditUser.username})` : undefined}
        onCancel={() => setVerifyEditUser(null)}
        onVerified={() => {
          const target = verifyEditUser;
          setVerifyEditUser(null);
          if (target) openEditModal(target);
        }}
      />

      <DeactivateAccountModal
        visible={Boolean(statusTargetUser && statusTargetUser.is_active !== false)}
        entityLabel="Staff Login"
        targetName={statusTargetUser ? `${statusTargetUser.full_name} (@${statusTargetUser.username})` : undefined}
        busy={statusBusy}
        serverError={statusErr}
        onCancel={() => {
          setStatusTargetUser(null);
          setStatusErr(null);
        }}
        onConfirm={confirmDeactivateUser}
      />

      <ConfirmActionModal
        visible={Boolean(statusTargetUser && statusTargetUser.is_active === false)}
        title="Reactivate Account"
        message={`Are you sure you want to reactivate ${statusTargetUser?.full_name}'s account? They will be able to sign in again.`}
        confirmLabel="Reactivate"
        confirmVariant="accent"
        busy={statusBusy}
        onCancel={() => setStatusTargetUser(null)}
        onConfirm={() => void confirmReactivateUser()}
      />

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
  thead: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  th: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: 0.5 },
  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  activePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, alignSelf: 'flex-start' },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  scopeCard: { borderWidth: 1.5, borderColor: '#CBD5E1', borderRadius: 10, padding: 11, backgroundColor: '#FFFFFF' },
  sectionLbl: { fontSize: 13, fontWeight: '800', color: '#0F172A', marginTop: 2 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 14 },
  modalCard: { width: '100%', maxWidth: 650, maxHeight: '90%', backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 15, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  closeBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' },
  modalFooter: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }
});
