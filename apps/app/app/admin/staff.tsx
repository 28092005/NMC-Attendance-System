import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  BLOOD_GROUP_OPTIONS,
  extractIndianPhoneDigits,
  GENDER_OPTIONS,
  normalizeDobToIso,
  type StaffCategory
} from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AdminPasswordVerifyModal } from '@/components/AdminPasswordVerifyModal';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { getTodayISO } from '@/components/ClockTimePicker';
import { ConfirmActionModal } from '@/components/ConfirmActionModal';
import { DeactivateAccountModal } from '@/components/DeactivateAccountModal';
import { PhoneField } from '@/components/PhoneField';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, EmptyState, FormField, LoadingView, SelectField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatNumber } from '@/utils/format';

interface StaffDraft {
  staff_category: StaffCategory;
  unique_id: string;
  first_name: string;
  middle_name: string;
  last_name: string;
  phone: string;
  email: string;
  gender: string;
  blood_group: string;
  date_of_birth: string;
  joining_date: string;
  class_name: string;
  section: string;
  designation: string;
  subject_name: string;
  education_details: string;
  address: string;
}

const emptyDraft = (category: StaffCategory = 'TEACHING', prefilledId = ''): StaffDraft => ({
  staff_category: category,
  unique_id: prefilledId,
  first_name: '',
  middle_name: '',
  last_name: '',
  phone: '',
  email: '',
  gender: '',
  blood_group: '',
  date_of_birth: '',
  joining_date: getTodayISO(),
  class_name: '',
  section: '',
  designation: '',
  subject_name: '',
  education_details: '',
  address: ''
});

export default function StaffListScreen() {
  const { activeInstitution, user, hasPermission } = useAuth();
  const { theme } = useTheme();
  const canManage = Boolean(
    user?.isSuperAdmin ||
      user?.isTenantAdmin ||
      user?.isUnitAdmin ||
      hasPermission('users.manage') ||
      hasPermission('admissions.create') ||
      hasPermission('cards.issue')
  );

  const [categoryTab, setCategoryTab] = useState<'ALL' | 'TEACHING' | 'NON_TEACHING'>('ALL');
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('ALL');
  const [items, setItems] = useState<any[]>([]);
  const [designations, setDesignations] = useState<any[]>([]);
  const [classesList, setClassesList] = useState<string[]>([]);
  const [nextStaffIdPreview, setNextStaffIdPreview] = useState('');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [verifyEditTarget, setVerifyEditTarget] = useState<any | null>(null);
  const [statusTarget, setStatusTarget] = useState<any | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [draft, setDraft] = useState<StaffDraft>(() => emptyDraft('TEACHING'));
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Admin-configurable Designations manager state
  const [desigModalOpen, setDesigModalOpen] = useState(false);
  const [newDesigName, setNewDesigName] = useState('');
  const [newDesigCat, setNewDesigCat] = useState<'ALL' | 'TEACHING' | 'NON_TEACHING'>('ALL');
  const [editingDesig, setEditingDesig] = useState<{ id: string; name: string; staff_category: string } | null>(null);
  const [desigBusy, setDesigBusy] = useState(false);
  const [desigErr, setDesigErr] = useState<string | null>(null);

  const loadStaff = useCallback(async () => {
    if (!activeInstitution) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        category: 'ALL'
      });
      const [res, dRes, cRes, nRes] = await Promise.all([
        apiRequest<{ items: any[] }>(`/api/v1/staff?${qs.toString()}`),
        apiRequest<{ items: any[] }>(`/api/v1/institutions/${activeInstitution.id}/designations?includeDisabled=true`).catch(() => ({ items: [] })),
        apiRequest<{ items: Array<{ class_section: string }> }>(`/api/v1/attendance/classes?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] })),
        apiRequest<{ nextId: string }>(`/api/v1/staff/next-id?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ nextId: '' }))
      ]);
      setItems(res.items ?? []);
      setDesignations(dRes.items ?? []);
      setClassesList((cRes.items ?? []).map((c) => c.class_section).filter(Boolean));
      setNextStaffIdPreview(nRes.nextId || '');
    } catch (e: any) {
      setErr(e.message || 'Failed to load staff directory.');
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const counts = useMemo(
    () => ({
      all: items.length,
      teaching: items.filter((s) => s.staff_category !== 'NON_TEACHING').length,
      nonTeaching: items.filter((s) => s.staff_category === 'NON_TEACHING').length
    }),
    [items]
  );

  const staffClassOptions = useMemo(() => {
    const raw = new Set<string>(['VIII', 'IX', 'X', 'XI', 'XII', 'PU-1', 'PU-2']);
    for (const c of classesList) {
      const base = c.includes('-') ? c.split('-')[0].trim() : c.trim();
      if (base) raw.add(base);
    }
    for (const s of items) {
      const cls = String(s.class_name || s.department || '').trim();
      if (cls) raw.add(cls);
    }
    return Array.from(raw).sort();
  }, [classesList, items]);

  const activeDesignationOptions = useMemo(() => {
    const activeOnes = designations
      .filter((d) => d.is_active !== false && (d.staff_category === 'ALL' || d.staff_category === draft.staff_category))
      .map((d) => ({ value: d.name, label: d.name }));
    if (draft.designation && !activeOnes.some((o) => o.value === draft.designation)) {
      activeOnes.unshift({ value: draft.designation, label: `${draft.designation} (Current)` });
    }
    return activeOnes;
  }, [designations, draft.staff_category, draft.designation]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((s) => {
      const cat = s.staff_category === 'NON_TEACHING' ? 'NON_TEACHING' : 'TEACHING';
      if (categoryTab !== 'ALL' && cat !== categoryTab) return false;
      const activeAcc = s.is_active !== false;
      if (statusFilter === 'ACTIVE' && !activeAcc) return false;
      if (statusFilter === 'INACTIVE' && activeAcc) return false;
      const sCls = String(s.class_name || s.department || '').trim();
      if (classFilter !== 'ALL' && sCls.toLowerCase() !== classFilter.toLowerCase()) return false;
      if (!q) return true;
      const hay = [
        s.full_name,
        s.first_name,
        s.middle_name,
        s.last_name,
        s.unique_id,
        s.subject_name,
        s.education_details,
        s.designation,
        sCls,
        s.section,
        s.phone,
        s.email,
        s.blood_group,
        s.gender
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, categoryTab, statusFilter, classFilter, search]);

  const searchStaffAutocomplete = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const q = query.trim().toLowerCase();
      return items
        .filter((s) => {
          const name = [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ') || s.full_name || '';
          return (
            name.toLowerCase().includes(q) ||
            String(s.unique_id ?? '').toLowerCase().includes(q) ||
            String(s.designation ?? '').toLowerCase().includes(q) ||
            String(s.subject_name ?? '').toLowerCase().includes(q) ||
            String(s.class_name ?? s.department ?? '').toLowerCase().includes(q)
          );
        })
        .map((s) => {
          const fullName = [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ') || s.full_name;
          const clsDiv = [s.class_name || s.department, s.section].filter(Boolean).join('-');
          return {
            id: s.id,
            title: fullName,
            subtitle: `${s.unique_id}${s.designation ? ` · ${s.designation}` : ''}${clsDiv ? ` · Class ${clsDiv}` : ''}`,
            badge: s.staff_category === 'NON_TEACHING' ? 'Non-Teaching' : 'Teaching',
            raw: s
          };
        });
    },
    [items]
  );

  const openCreateModal = async (defaultCat?: StaffCategory) => {
    setEditingItem(null);
    let freshId = nextStaffIdPreview;
    if (activeInstitution) {
      try {
        const nextRes = await apiRequest<{ nextId: string }>(`/api/v1/staff/next-id?institutionId=${encodeURIComponent(activeInstitution.id)}`);
        if (nextRes?.nextId) freshId = nextRes.nextId;
      } catch {
        // Keep cached preview fallback
      }
    }
    setDraft(emptyDraft(defaultCat ?? (categoryTab === 'NON_TEACHING' ? 'NON_TEACHING' : 'TEACHING'), freshId));
    setFormErrors({});
    setModalErr(null);
    setModalOpen(true);
  };

  const openEditModal = (s: any) => {
    const dobParsed = normalizeDobToIso(s.date_of_birth || '');
    const joinParsed = normalizeDobToIso(s.joining_date || '');
    setEditingItem(s);
    setDraft({
      staff_category: s.staff_category === 'NON_TEACHING' ? 'NON_TEACHING' : 'TEACHING',
      unique_id: s.unique_id || '',
      first_name: s.first_name || '',
      middle_name: s.middle_name || '',
      last_name: s.last_name || '',
      phone: extractIndianPhoneDigits(s.phone),
      email: s.email || '',
      gender: (s.gender || '').toUpperCase(),
      blood_group: (s.blood_group || '').toUpperCase(),
      date_of_birth: dobParsed.iso || '',
      joining_date: joinParsed.iso || '',
      class_name: s.class_name || s.department || '',
      section: s.section || '',
      designation: s.designation || '',
      subject_name: s.subject_name || '',
      education_details: s.education_details || '',
      address: s.address || ''
    });
    setFormErrors({});
    setModalErr(null);
    setModalOpen(true);
  };

  const saveStaff = async () => {
    if (!activeInstitution) return;
    setModalErr(null);
    const fe: Record<string, string> = {};
    if (!draft.first_name.trim()) fe.first_name = 'First Name is required.';
    if (!draft.last_name.trim()) fe.last_name = 'Last Name is required.';
    const phoneDigits = extractIndianPhoneDigits(draft.phone);
    if (draft.phone.trim() && phoneDigits.length !== 10) {
      fe.phone = 'Enter exactly 10 digits (excluding +91).';
    }
    if (draft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
      fe.email = 'Enter a valid email address.';
    }
    if (draft.date_of_birth.trim()) {
      const dobRes = normalizeDobToIso(draft.date_of_birth);
      if (dobRes.error) fe.date_of_birth = dobRes.error;
    }
    setFormErrors(fe);
    if (Object.keys(fe).length > 0) {
      setModalErr('Please fix the highlighted fields above.');
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, any> = {
        institution_id: activeInstitution.id,
        staff_category: draft.staff_category,
        first_name: draft.first_name.trim(),
        middle_name: draft.middle_name.trim() || null,
        last_name: draft.last_name.trim(),
        phone: phoneDigits.length === 10 ? `+91-${phoneDigits}` : null,
        email: draft.email.trim() || null,
        gender: ['MALE', 'FEMALE', 'OTHER'].includes(draft.gender.toUpperCase()) ? draft.gender.toUpperCase() : null,
        blood_group: draft.blood_group.trim().toUpperCase() || null,
        date_of_birth: draft.date_of_birth.trim() || null,
        joining_date: draft.joining_date.trim() || null,
        class_name: draft.class_name.trim() || null,
        section: draft.section.trim() || null,
        designation: draft.designation.trim() || null,
        subject_name: draft.subject_name.trim() || null,
        education_details: draft.education_details.trim() || null,
        address: draft.address.trim() || null
      };

      if (editingItem) {
        await apiRequest(`/api/v1/staff/${editingItem.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        });
        setToast(`Updated ${draft.first_name.trim()} ${draft.last_name.trim()}`);
      } else {
        await apiRequest('/api/v1/staff', {
          method: 'POST',
          body: JSON.stringify({ ...payload, unique_id: draft.unique_id.trim() || null })
        });
        setToast(`Added ${draft.first_name.trim()} ${draft.last_name.trim()} to Staff List`);
      }
      setModalOpen(false);
      await loadStaff();
    } catch (e: any) {
      setModalErr(e.message || 'Could not save staff member.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDeactivateStaff = async (payload: { reason: string; notes: string; adminPassword: string }) => {
    if (!statusTarget) return;
    setStatusBusy(true);
    setStatusErr(null);
    try {
      await apiRequest(`/api/v1/staff/${statusTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          is_active: false,
          reason: payload.reason,
          notes: payload.notes || null,
          admin_password: payload.adminPassword
        })
      });
      setToast(`${statusTarget.full_name} deactivated (reason & audit logged).`);
      setStatusTarget(null);
      await loadStaff();
    } catch (e: any) {
      setStatusErr(e?.message || 'Verification failed or could not deactivate staff.');
    } finally {
      setStatusBusy(false);
    }
  };

  const confirmReactivateStaff = async () => {
    if (!statusTarget) return;
    setStatusBusy(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/staff/${statusTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: true })
      });
      setToast(`${statusTarget.full_name} account reactivated.`);
      setStatusTarget(null);
      await loadStaff();
    } catch (e: any) {
      setErr(e?.message || 'Failed to reactivate staff account.');
    } finally {
      setStatusBusy(false);
    }
  };

  const addDesignation = async () => {
    if (!activeInstitution || newDesigName.trim().length < 2) {
      setDesigErr('Enter a designation name (minimum 2 characters).');
      return;
    }
    setDesigBusy(true);
    setDesigErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/designations`, {
        method: 'POST',
        body: JSON.stringify({ name: newDesigName.trim(), staff_category: newDesigCat })
      });
      setNewDesigName('');
      await loadStaff();
      setToast('Designation added.');
    } catch (e: any) {
      setDesigErr(e?.message || 'Failed to add designation.');
    } finally {
      setDesigBusy(false);
    }
  };

  const saveDesignationEdit = async () => {
    if (!activeInstitution || !editingDesig || editingDesig.name.trim().length < 2) return;
    setDesigBusy(true);
    setDesigErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/designations/${editingDesig.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editingDesig.name.trim(), staff_category: editingDesig.staff_category })
      });
      setEditingDesig(null);
      await loadStaff();
      setToast('Designation updated.');
    } catch (e: any) {
      setDesigErr(e?.message || 'Failed to update designation.');
    } finally {
      setDesigBusy(false);
    }
  };

  const toggleDesignationActive = async (d: any) => {
    if (!activeInstitution) return;
    setDesigBusy(true);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/designations/${d.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: d.is_active === false })
      });
      await loadStaff();
    } catch (e: any) {
      setDesigErr(e?.message || 'Could not toggle designation status.');
    } finally {
      setDesigBusy(false);
    }
  };

  const formatGenderDisplay = (g?: string | null) => {
    if (!g) return '—';
    const match = GENDER_OPTIONS.find((x) => x.value === String(g).toUpperCase());
    return match ? match.label : g;
  };

  return (
    <AppShell
      title="Staff List"
      subtitle="Teaching & Non-Teaching staff directory · Names, subjects, qualifications, blood group & contact"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {canManage ? (
            <>
              <Button label="+ Add Staff Member" variant="accent" onPress={() => void openCreateModal()} />
              <Button label="Manage Designations" variant="outline" onPress={() => { setDesigErr(null); setDesigModalOpen(true); }} />
            </>
          ) : null}
          <Button label="Refresh" variant="outline" onPress={() => void loadStaff()} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}

      <Card style={{ overflow: 'visible' as any }}>
        <View style={{ gap: 10, marginBottom: 12 }}>
          <View style={{ position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
            <TypeaheadSearch
              label="Search Staff (Autocomplete)"
              value={search}
              onChangeText={setSearch}
              onFetch={searchStaffAutocomplete}
              onSelect={(item) => setSearch(item.title)}
              onSubmitQuery={(q) => setSearch(q)}
              placeholder="Type name, ID, subject, class, or designation..."
            />
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {[
                { key: 'ALL' as const, label: `All Staff (${formatNumber(counts.all)})` },
                { key: 'TEACHING' as const, label: `Teaching Staff (${formatNumber(counts.teaching)})` },
                { key: 'NON_TEACHING' as const, label: `Non-Teaching Staff (${formatNumber(counts.nonTeaching)})` }
              ].map((t) => {
                const active = categoryTab === t.key;
                return (
                  <Pressable
                    key={t.key}
                    onPress={() => setCategoryTab(t.key)}
                    style={[styles.tabChip, active && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {(['ALL', 'ACTIVE', 'INACTIVE'] as const).map((st) => (
                <Pressable
                  key={`st-${st}`}
                  onPress={() => setStatusFilter(st)}
                  style={[styles.tabChip, statusFilter === st && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: statusFilter === st ? '#FFFFFF' : '#334155' }}>
                    {st === 'ALL' ? 'All Status' : st === 'ACTIVE' ? 'Active' : 'Deactivated'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B' }}>Class:</Text>
            {['ALL', ...staffClassOptions].map((c) => (
              <Pressable
                key={`sc-${c}`}
                onPress={() => setClassFilter(c)}
                style={[styles.tabChip, { paddingVertical: 5 }, classFilter === c && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: classFilter === c ? '#FFFFFF' : '#334155' }}>
                  {c === 'ALL' ? 'All Classes' : c}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {loading ? (
          <LoadingView label="Loading staff directory..." />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No staff records match your filter"
            subtitle={canManage ? 'Click "+ Add Staff Member" above to add Teaching or Non-Teaching staff details.' : 'Ask your Admin to add staff records.'}
          />
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator>
            <View style={{ minWidth: 920, width: '100%' }}>
              <View style={styles.thead}>
                <Text style={[styles.th, { width: 185 }]}>STAFF MEMBER</Text>
                <Text style={[styles.th, { width: 155 }]}>SUBJECT / DESIGNATION</Text>
                <Text style={[styles.th, { width: 145 }]}>CLASS &amp; QUALIFICATION</Text>
                <Text style={[styles.th, { width: 145 }]}>CONTACT &amp; BIO</Text>
                <Text style={[styles.th, { width: 100 }]}>STATUS</Text>
                <Text style={[styles.th, { flex: 1, minWidth: 180, textAlign: 'right' }]}>ACTIONS</Text>
              </View>
              {filtered.map((s) => {
                const isTeaching = s.staff_category !== 'NON_TEACHING';
                const fullName = [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ') || s.full_name;
                const activeAcc = s.is_active !== false;
                const dobLabel = s.date_of_birth ? formatDate(s.date_of_birth) : '—';
                const classDivLabel = [s.class_name || s.department, s.section].filter(Boolean).join(' - Div ') || 'All / General';
                return (
                  <View key={s.id} style={styles.tr}>
                    <View style={{ width: 185, paddingRight: 8 }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>{fullName}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }} numberOfLines={1}>
                        {s.unique_id} · {isTeaching ? 'Teaching' : 'Non-Teaching'}
                      </Text>
                    </View>
                    <View style={{ width: 155, paddingRight: 8 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A' }} numberOfLines={1}>
                        {s.subject_name || '—'}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }} numberOfLines={1}>
                        {s.designation || '—'}
                      </Text>
                    </View>
                    <View style={{ width: 145, paddingRight: 8 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }} numberOfLines={1}>
                        {classDivLabel}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#334155' }} numberOfLines={2}>
                        {s.education_details || '—'}
                      </Text>
                    </View>
                    <View style={{ width: 145, paddingRight: 8 }}>
                      <Text style={{ fontSize: 12, color: '#334155' }} numberOfLines={1}>
                        {[s.phone, s.email].filter(Boolean).join(' · ') || '—'}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }} numberOfLines={1}>
                        {formatGenderDisplay(s.gender)} · {s.blood_group || '—'} · DOB: {dobLabel}
                      </Text>
                    </View>
                    <View style={{ width: 100, paddingRight: 8 }}>
                      <Badge label={activeAcc ? 'Active' : 'Deactivated'} color={activeAcc ? '#16A34A' : '#DC2626'} />
                    </View>
                    <View style={{ flex: 1, minWidth: 180, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
                      {canManage ? (
                        <>
                          <Button label="Edit" variant="outline" onPress={() => setVerifyEditTarget(s)} />
                          <Button
                            label={activeAcc ? 'Deactivate' : 'Reactivate'}
                            variant={activeAcc ? 'danger' : 'accent'}
                            onPress={() => {
                              setStatusErr(null);
                              setStatusTarget(s);
                            }}
                          />
                        </>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          </ScrollView>
        )}
      </Card>

      {/* Add / Edit Teaching or Non-Teaching Staff Modal */}
      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => setModalOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setModalOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F2747' }}>
                {editingItem ? `Edit Staff Member — ${editingItem.unique_id}` : 'Add Staff Member'}
              </Text>
              <Pressable onPress={() => setModalOpen(false)} style={styles.closeBtn}>
                <Text style={{ fontSize: 15, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
              {modalErr ? <Banner message={modalErr} tone="error" /> : null}

              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F172A' }}>Staff Category *</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 }}>
                {([
                  { key: 'TEACHING' as const, label: '👩‍🏫 Teaching Staff' },
                  { key: 'NON_TEACHING' as const, label: '🛠 Non-Teaching Staff' }
                ]).map((opt) => {
                  const active = draft.staff_category === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => setDraft((d) => ({ ...d, staff_category: opt.key }))}
                      style={[styles.tabChip, active && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.formGrid}>
                <View style={styles.gridCol}>
                  <FormField
                    label="First Name"
                    required
                    error={formErrors.first_name}
                    value={draft.first_name}
                    onChangeText={(v) => setDraft((d) => ({ ...d, first_name: v }))}
                    placeholder="First name"
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Middle Name"
                    value={draft.middle_name}
                    onChangeText={(v) => setDraft((d) => ({ ...d, middle_name: v }))}
                    placeholder="Middle name (optional)"
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Last Name"
                    required
                    error={formErrors.last_name}
                    value={draft.last_name}
                    onChangeText={(v) => setDraft((d) => ({ ...d, last_name: v }))}
                    placeholder="Last name"
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label={editingItem ? 'Staff ID (Locked)' : 'Staff ID (Auto-Generated Sequential)'}
                    value={draft.unique_id}
                    editable={false}
                    helper={editingItem ? 'Existing Staff ID is locked and cannot change.' : 'Auto-generated sequentially on save.'}
                    placeholder="Auto-generated (e.g. EMP2026101)"
                  />
                </View>
              </View>

              <View style={styles.formGrid}>
                <View style={styles.gridCol}>
                  <PhoneField
                    label="Phone Number"
                    error={formErrors.phone}
                    value={draft.phone}
                    onChangeDigits={(v) => setDraft((d) => ({ ...d, phone: v }))}
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Email"
                    error={formErrors.email}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    value={draft.email}
                    onChangeText={(v) => setDraft((d) => ({ ...d, email: v }))}
                    placeholder="staff@school.edu"
                  />
                </View>
                <View style={styles.gridCol}>
                  <SelectField
                    label="Gender"
                    value={draft.gender}
                    placeholder="Select Gender"
                    options={[...GENDER_OPTIONS]}
                    onChangeValue={(v) => setDraft((d) => ({ ...d, gender: v }))}
                  />
                </View>
                <View style={styles.gridCol}>
                  <SelectField
                    label="Blood Group"
                    value={draft.blood_group}
                    placeholder="Select Blood Group"
                    options={[...BLOOD_GROUP_OPTIONS]}
                    onChangeValue={(v) => setDraft((d) => ({ ...d, blood_group: v }))}
                  />
                </View>
              </View>

              <View style={styles.formGrid}>
                <View style={styles.gridCol}>
                  <FormField
                    label={draft.staff_category === 'TEACHING' ? 'Subject Name(s)' : 'Duty / Work Area'}
                    value={draft.subject_name}
                    onChangeText={(v) => setDraft((d) => ({ ...d, subject_name: v }))}
                    placeholder={draft.staff_category === 'TEACHING' ? 'e.g. Mathematics, Physics' : 'e.g. Accounts, Library, Lab, Security'}
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Education / Qualification Details"
                    value={draft.education_details}
                    onChangeText={(v) => setDraft((d) => ({ ...d, education_details: v }))}
                    placeholder="e.g. M.Sc. Physics, B.Ed. · 6 yrs experience"
                  />
                </View>
                <View style={styles.gridCol}>
                  <SelectField
                    label="Designation"
                    value={draft.designation}
                    placeholder="Select Designation..."
                    options={activeDesignationOptions}
                    helper={canManage ? 'Configurable via Manage Designations' : undefined}
                    onChangeValue={(v) => setDraft((d) => ({ ...d, designation: v }))}
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Class"
                    value={draft.class_name}
                    onChangeText={(v) => setDraft((d) => ({ ...d, class_name: v }))}
                    placeholder="e.g. Class X, PU-1 (optional)"
                  />
                </View>
                <View style={styles.gridCol}>
                  <FormField
                    label="Division"
                    value={draft.section}
                    onChangeText={(v) => setDraft((d) => ({ ...d, section: v.toUpperCase() }))}
                    placeholder="e.g. A, B (optional)"
                  />
                </View>
              </View>

              <View style={styles.formGrid}>
                <View style={styles.gridCol}>
                  <CalendarDatePickerField
                    label="Date of Birth (DD-MM-YYYY)"
                    value={draft.date_of_birth}
                    onChange={(v) => setDraft((d) => ({ ...d, date_of_birth: v }))}
                    displayFormat="dd-mm-yyyy"
                    minYear={1940}
                    maxYear={new Date().getFullYear()}
                    maxDate={getTodayISO()}
                    allowManualTyping
                    placeholder="DD-MM-YYYY"
                    error={formErrors.date_of_birth}
                  />
                </View>
                <View style={styles.gridCol}>
                  <CalendarDatePickerField
                    label="Joining Date (DD-MM-YYYY)"
                    value={draft.joining_date}
                    onChange={(v) => setDraft((d) => ({ ...d, joining_date: v }))}
                    displayFormat="dd-mm-yyyy"
                    minYear={1970}
                    maxYear={new Date().getFullYear() + 1}
                    allowManualTyping
                    placeholder="DD-MM-YYYY"
                  />
                </View>
              </View>

              <FormField
                label="Address"
                value={draft.address}
                onChangeText={(v) => setDraft((d) => ({ ...d, address: v }))}
                placeholder="Residential address"
              />

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10, paddingTop: 6 }}>
                <Button label="Cancel" variant="outline" onPress={() => setModalOpen(false)} />
                <Button label={editingItem ? 'Save Staff Details' : 'Save Staff Member'} variant="accent" loading={saving} onPress={() => void saveStaff()} />
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <AdminPasswordVerifyModal
        visible={Boolean(verifyEditTarget)}
        targetLabel={verifyEditTarget ? `${verifyEditTarget.full_name} (${verifyEditTarget.unique_id})` : undefined}
        onCancel={() => setVerifyEditTarget(null)}
        onVerified={() => {
          const target = verifyEditTarget;
          setVerifyEditTarget(null);
          if (target) openEditModal(target);
        }}
      />

      <DeactivateAccountModal
        visible={Boolean(statusTarget && statusTarget.is_active !== false)}
        entityLabel="Staff Account"
        targetName={statusTarget ? `${statusTarget.full_name} (${statusTarget.unique_id})` : undefined}
        busy={statusBusy}
        serverError={statusErr}
        onCancel={() => {
          setStatusTarget(null);
          setStatusErr(null);
        }}
        onConfirm={confirmDeactivateStaff}
      />

      <ConfirmActionModal
        visible={Boolean(statusTarget && statusTarget.is_active === false)}
        title="Reactivate Staff Account"
        message={`Are you sure you want to reactivate ${statusTarget?.full_name}'s account?`}
        confirmLabel="Reactivate"
        confirmVariant="accent"
        busy={statusBusy}
        onCancel={() => setStatusTarget(null)}
        onConfirm={() => void confirmReactivateStaff()}
      />

      {/* Admin-Configurable Designations Manager */}
      <Modal visible={desigModalOpen} transparent animationType="fade" onRequestClose={() => setDesigModalOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setDesigModalOpen(false)}>
          <Pressable style={[styles.modalCard, { maxWidth: 620 }]} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747' }}>
                Manage Staff Designations
              </Text>
              <Pressable onPress={() => setDesigModalOpen(false)} style={styles.closeBtn}>
                <Text style={{ fontSize: 15, fontWeight: '900', color: '#334155' }}>✕</Text>
              </Pressable>
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, gap: 12 }}>
              {desigErr ? <Banner message={desigErr} tone="error" /> : null}
              <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', gap: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>Add Designation</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <FormField label="Designation Name" required value={newDesigName} onChangeText={setNewDesigName} placeholder="e.g. Coordinator, Dean, Nurse" />
                  </View>
                  <View style={{ width: 155 }}>
                    <SelectField
                      label="Category"
                      value={newDesigCat}
                      options={[
                        { value: 'ALL', label: 'All Staff' },
                        { value: 'TEACHING', label: 'Teaching Only' },
                        { value: 'NON_TEACHING', label: 'Non-Teaching Only' }
                      ]}
                      onChangeValue={(v) => setNewDesigCat(v as any)}
                    />
                  </View>
                  <View style={{ marginBottom: 12 }}>
                    <Button label="+ Add" variant="accent" loading={desigBusy} onPress={() => void addDesignation()} />
                  </View>
                </View>
              </View>

              {designations.map((d) => {
                const isEditing = editingDesig?.id === d.id;
                const enabled = d.is_active !== false;
                return (
                  <View key={d.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                    {isEditing && editingDesig ? (
                      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                        <TextInput
                          value={editingDesig.name}
                          onChangeText={(v) => setEditingDesig((cur) => (cur ? { ...cur, name: v } : cur))}
                          style={[styles.searchInput, { minWidth: 160, height: 36 }]}
                        />
                        <Button label="Save" variant="primary" loading={desigBusy} onPress={() => void saveDesignationEdit()} />
                        <Button label="Cancel" variant="outline" onPress={() => setEditingDesig(null)} />
                      </View>
                    ) : (
                      <>
                        <View style={{ flex: 1, minWidth: 180 }}>
                          <Text style={{ fontWeight: '700', color: enabled ? '#0F172A' : '#94A3B8' }}>{d.name}</Text>
                          <Text style={{ fontSize: 11, color: '#64748B' }}>{d.staff_category}</Text>
                        </View>
                        <Badge label={enabled ? 'Enabled' : 'Disabled'} color={enabled ? '#16A34A' : '#64748B'} />
                        <Button label="Edit" variant="outline" onPress={() => setEditingDesig({ id: d.id, name: d.name, staff_category: d.staff_category })} />
                        <Button
                          label={enabled ? 'Disable' : 'Enable'}
                          variant={enabled ? 'outline' : 'accent'}
                          loading={desigBusy}
                          onPress={() => void toggleDesignationActive(d)}
                        />
                      </>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  thead: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  th: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: 0.5 },
  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  tabChip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  searchInput: {
    minWidth: 240,
    flex: 1,
    maxWidth: 420,
    height: 42,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 12,
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
    fontSize: 13.5
  },
  staffCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF'
  },
  boldVal: { fontWeight: '700', color: '#334155' },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10
  },
  detailCell: {
    minWidth: 185,
    flex: 1,
    padding: 8,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  detailLbl: { fontSize: 10.5, fontWeight: '800', color: '#64748B', textTransform: 'uppercase', marginBottom: 2 },
  detailVal: { fontSize: 12.5, fontWeight: '600', color: '#0F172A' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16
  },
  modalCard: {
    width: '100%',
    maxWidth: 820,
    maxHeight: '92%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#CBD5E1'
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC'
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center'
  },
  formGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  gridCol: { flex: 1, minWidth: 185 }
});
