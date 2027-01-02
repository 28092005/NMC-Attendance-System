import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatNumber, formatStatusLabel } from '@/utils/format';

type AttStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'ON_LEAVE';

export default function TeacherHomeScreen() {
  const { activeInstitution, tenant, user, hasPermission } = useAuth();
  const { theme } = useTheme();
  const router = useRouter();
  const { width } = { width: 1024 };
  void width;
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';

  const [classes, setClasses] = useState<Array<{ class_section: string; student_count: number }>>([]);
  const [selectedClass, setSelectedClass] = useState('');
  const [canEditClass, setCanEditClass] = useState(true);
  const [activeSubInfo, setActiveSubInfo] = useState<any>(null);
  const [showAddClass, setShowAddClass] = useState(false);
  const [newClassName, setNewClassName] = useState('');
  const [rollDate, setRollDate] = useState(getTodayISO);
  const period = 'DAILY';
  const [roll, setRoll] = useState<any>(null);
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Unlock request (if roll is locked)
  const [unlockReason, setUnlockReason] = useState('');

  // Substitute daily access code (strictly Principal / Admin)
  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [codeExpiryTime, setCodeExpiryTime] = useState(getCurrentHHMM);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [codeDeliveryMsg, setCodeDeliveryMsg] = useState<string | null>(null);
  const [activeCodes, setActiveCodes] = useState<any[]>([]);
  const [staffList, setStaffList] = useState<any[]>([]);
  const [selectedSubUserId, setSelectedSubUserId] = useState<string>('');

  const isUnrestrictedAdmin = Boolean(
    user?.isSuperAdmin ||
    user?.isTenantAdmin ||
    user?.isUnitAdmin ||
    (user?.roleCodes ?? []).some((c) => /^(PRINCIPAL|VICE_PRINCIPAL|HEAD|DIRECTOR|SUPER_ADMIN|ORG_ADMIN|TENANT_ADMIN|UNIT_ADMIN)$/i.test(c))
  );
  const [wfCaps, setWfCaps] = useState<{ canUnlockAttendance: boolean; canApproveLeaves: boolean; isUnrestrictedAdmin: boolean }>({
    canUnlockAttendance: false,
    canApproveLeaves: false,
    isUnrestrictedAdmin: false
  });
  const isPrincipalOrAdmin = Boolean(isUnrestrictedAdmin || wfCaps.isUnrestrictedAdmin || wfCaps.canUnlockAttendance);

  const loadClasses = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const [res, caps] = await Promise.all([
        apiRequest<any>(`/api/v1/attendance/classes?institutionId=${encodeURIComponent(activeInstitution.id)}`),
        apiRequest<any>(`/api/v1/me/workflow-capabilities?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => null)
      ]);
      if (caps) {
        setWfCaps({
          canUnlockAttendance: Boolean(caps.canUnlockAttendance),
          canApproveLeaves: Boolean(caps.canApproveLeaves),
          isUnrestrictedAdmin: Boolean(caps.isUnrestrictedAdmin)
        });
      }
      const classItems: Array<{ class_section: string; student_count: number }> = res.items ?? [];
      setClasses(classItems);
      if (classItems.length && (!selectedClass || !classItems.some((c) => c.class_section === selectedClass))) {
        const preferred = (user?.assignedClasses ?? []).find((ac) => classItems.some((c) => c.class_section === ac))
          ?? (user?.activeSubClasses ?? []).find((sc) => classItems.some((c) => c.class_section === sc))
          ?? classItems[0].class_section;
        setSelectedClass(preferred);
      }
      const canSeeCodes =
        isUnrestrictedAdmin ||
        Boolean(caps?.isUnrestrictedAdmin) ||
        Boolean(caps?.canUnlockAttendance);
      if (canSeeCodes) {
        const [cRes, sRes] = await Promise.all([
          apiRequest<any>(`/api/v1/attendance/access-codes?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] })),
          apiRequest<any>(`/api/v1/staff-directory?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] }))
        ]);
        setActiveCodes(cRes.items ?? []);
        setStaffList(sRes.items ?? []);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, isUnrestrictedAdmin]);

  const loadSheet = useCallback(async () => {
    if (!activeInstitution || !selectedClass) return;
    setErr(null);
    try {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        classSection: selectedClass,
        date: rollDate,
        periodLabel: period
      });
      const res = await apiRequest<any>(`/api/v1/attendance/rolls/sheet?${qs.toString()}`);
      setRoll(res.roll);
      setEntries(res.entries ?? []);
      setCanEditClass(res.can_edit !== false);
      setActiveSubInfo(res.active_substitute ?? null);
    } catch (e: any) {
      setCanEditClass(false);
      setEntries([]);
      setRoll(null);
      setErr(e.message || 'Not authorized for this class.');
    }
  }, [activeInstitution?.id, selectedClass, rollDate, period]);

  useEffect(() => {
    void loadClasses();
  }, [loadClasses]);

  useEffect(() => {
    void loadSheet();
  }, [loadSheet]);

  const setStudentStatus = (personId: string, status: AttStatus) => {
    setEntries((cur) => cur.map((e) => (e.person_id === personId ? { ...e, status } : e)));
  };

  const markAll = (status: AttStatus) => {
    setEntries((cur) => cur.map((e) => ({ ...e, status })));
  };

  const saveRoll = async (submitAndLock: boolean) => {
    if (!activeInstitution || !selectedClass || entries.length === 0) return;
    setSaving(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/attendance/rolls/save', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          class_section: selectedClass,
          roll_date: rollDate,
          period_label: period,
          submit_and_lock: submitAndLock,
          access_code: accessCodeInput.trim() || undefined,
          entries: entries.map((e) => ({
            person_id: e.person_id,
            status: e.status,
            gate_scan_status: e.gate_status,
            remark: e.remark || undefined
          }))
        })
      });
      setToast(submitAndLock ? 'Class roll submitted & locked' : 'Class roll saved');
      await loadSheet();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const sendUnlockRequest = async () => {
    if (!roll || !unlockReason.trim()) {
      setErr('Enter a reason to request unlock from Principal.');
      return;
    }
    try {
      await apiRequest(`/api/v1/attendance/rolls/${roll.id}/unlock-request`, {
        method: 'POST',
        body: JSON.stringify({ reason: unlockReason.trim() })
      });
      setUnlockReason('');
      setToast('Unlock request sent to Principal');
      await loadSheet();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const issueAccessCode = async () => {
    if (!activeInstitution || !selectedClass) return;
    if (!selectedSubUserId) {
      setErr('Please select the substitute teacher to receive this daily class code in her notification bell.');
      return;
    }
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/attendance/access-codes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          class_section: selectedClass,
          valid_date: rollDate,
          expires_time: codeExpiryTime,
          assigned_user_id: selectedSubUserId
        })
      });
      setGeneratedCode(res.plain_code);
      setCodeDeliveryMsg(
        res.delivered_to
          ? `Sent to ${res.delivered_to}'s notification bell! Code: ${res.plain_code} (valid until ${codeExpiryTime})`
          : `One-time Class Code: ${res.plain_code} (valid until ${codeExpiryTime})`
      );
      setToast(`Code sent to ${res.delivered_to || 'substitute teacher'}'s bell inbox`);
      await loadClasses();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const revokeCode = async (id: string) => {
    try {
      await apiRequest(`/api/v1/attendance/access-codes/${id}/revoke`, { method: 'POST', body: '{}' });
      setToast('Access code revoked');
      await loadClasses();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const addNewClass = async () => {
    if (!activeInstitution || !newClassName.trim()) {
      setErr('Enter a class & section name (e.g. XI-A or 10-B).');
      return;
    }
    try {
      const created = await apiRequest<any>('/api/v1/attendance/classes', {
        method: 'POST',
        body: JSON.stringify({ institution_id: activeInstitution.id, class_section: newClassName.trim() })
      });
      setNewClassName('');
      setShowAddClass(false);
      setToast(`Class "${created.class_section}" added`);
      await loadClasses();
      setSelectedClass(created.class_section);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const isLocked = (roll?.status === 'LOCKED' && !wfCaps.canUnlockAttendance && !isUnrestrictedAdmin && !wfCaps.isUnrestrictedAdmin) || !canEditClass;
  const counts = {
    present: entries.filter((e) => e.status === 'PRESENT').length,
    late: entries.filter((e) => e.status === 'LATE').length,
    absent: entries.filter((e) => e.status === 'ABSENT').length,
    leave: entries.filter((e) => e.status === 'ON_LEAVE').length
  };

  return (
    <AppShell
      title="Teacher & Class Attendance Roll"
      subtitle="Pre-filled from live QR gate scans · Submit, lock, or request Principal unlock"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label="Gate Passes" variant="outline" onPress={() => router.push(`${base}/passes` as any)} />
          <Button label="My Leave" variant="outline" onPress={() => router.push(`${base}/leave` as any)} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {!isUnrestrictedAdmin && user?.teacherScope === 'NON_CLASS_VIEW_ALL' && !canEditClass ? (
        <Banner
          tone="info"
          message="Non-Class Teacher mode: you can view status of all classes, but cannot edit attendance unless assigned as an approved substitute or given a daily class access code."
        />
      ) : null}
      {!isUnrestrictedAdmin && user?.teacherScope === 'CLASS_TEACHER' ? (
        <Banner
          tone="info"
          message={`Class Teacher scope: assigned to ${(user?.assignedClasses ?? []).join(', ') || 'None'}${(user?.activeSubClasses?.length ?? 0) > 0 ? ` · Covering as Substitute: ${user.activeSubClasses!.join(', ')}` : ''}.`}
        />
      ) : null}
      {activeSubInfo ? (
        <Banner
          tone="warning"
          message={`Substitute coverage active: ${activeSubInfo.substitute_name} is covering for ${activeSubInfo.applicant_name} (${formatDate(activeSubInfo.start_date)} to ${formatDate(activeSubInfo.end_date)}).`}
        />
      ) : null}
      {loading ? (
        <LoadingView label="Loading classes..." />
      ) : (
        <View style={{ gap: 14 }}>
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>1. Select Class &amp; Date</Text>
              {(isUnrestrictedAdmin || wfCaps.isUnrestrictedAdmin) ? (
                <Button
                  label={showAddClass ? 'Cancel' : '+ Add Class'}
                  variant={showAddClass ? 'outline' : 'accent'}
                  onPress={() => setShowAddClass((v) => !v)}
                />
              ) : null}
            </View>
            {showAddClass ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', marginBottom: 12, padding: 10, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4' }}>
                <View style={{ flex: 1, minWidth: 180 }}>
                  <FormField
                    label="New Class / Section Name"
                    value={newClassName}
                    onChangeText={setNewClassName}
                    placeholder="e.g. XI-A, 10-B, PUC-1 Science"
                  />
                </View>
                <Button label="Save Class" variant="primary" onPress={addNewClass} />
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {classes.length === 0 ? (
                <Text style={{ color: '#64748B', fontSize: 13 }}>
                  No classes yet. Tap &quot;+ Add Class&quot; above or import students in ID Cards &amp; QR.
                </Text>
              ) : (
                classes.map((c) => {
                  const active = selectedClass === c.class_section;
                  const editableChip =
                    isUnrestrictedAdmin ||
                    wfCaps.isUnrestrictedAdmin ||
                    (user?.assignedClasses ?? []).includes(c.class_section) ||
                    (user?.activeSubClasses ?? []).includes(c.class_section);
                  return (
                    <Pressable
                      key={c.class_section}
                      onPress={() => setSelectedClass(c.class_section)}
                      style={[styles.chip, active && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                        {c.class_section} ({formatNumber(c.student_count)}){!isUnrestrictedAdmin && !wfCaps.isUnrestrictedAdmin && !editableChip ? ' · View Only' : ''}
                      </Text>
                    </Pressable>
                  );
                })
              )}
            </View>
            <View style={{ maxWidth: 320, width: '100%' }}>
              <CalendarDatePickerField label="Roll Date" value={rollDate} onChange={setRollDate} />
            </View>
          </Card>

          {selectedClass ? (
            <Card>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <View>
                  <Text style={styles.secTitle}>
                    {selectedClass} · {formatDate(rollDate)} ({formatStatusLabel(period)})
                  </Text>
                  <Text style={{ fontSize: 12, color: '#64748B' }}>
                    Present: {counts.present} · Late: {counts.late} · Absent: {counts.absent}
                  </Text>
                </View>
                <Badge
                  label={roll ? formatStatusLabel(roll.status) : 'Draft (Unsaved)'}
                  color={roll?.status === 'LOCKED' ? '#DC2626' : roll?.status === 'SUBMITTED' ? '#166534' : '#D97706'}
                />
              </View>

              {!isLocked && canEditClass && (hasPermission('attendance.mark') || accessCodeInput.trim().length >= 4) ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                  <Button label="Mark All Present" variant="outline" onPress={() => markAll('PRESENT')} />
                  <Button label="Mark All Absent" variant="outline" onPress={() => markAll('ABSENT')} />
                </View>
              ) : null}

              {!canEditClass && !hasPermission('attendance.mark') ? (
                <FormField
                  label="Substitute Daily Class Access Code"
                  value={accessCodeInput}
                  onChangeText={setAccessCodeInput}
                  placeholder="Enter 6-digit code given by Admin"
                />
              ) : null}

              {entries.length === 0 ? (
                <Text style={{ color: '#64748B', fontSize: 13 }}>No active students found in {selectedClass}.</Text>
              ) : (
                entries.map((e) => {
                  const mismatch = ['PRESENT', 'LATE', 'EXITED'].includes(e.gate_status) && e.status === 'ABSENT';
                  return (
                    <View key={e.person_id} style={[styles.studentRow, mismatch && { backgroundColor: '#FEF2F2', borderRadius: 8, paddingHorizontal: 8 }]}>
                      <View style={{ flex: 1, minWidth: 180 }}>
                        <Text style={{ fontWeight: '800', color: '#0F172A' }}>{e.full_name}</Text>
                        <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                          {e.unique_id} · Gate: {formatStatusLabel(e.gate_status)}
                        </Text>
                        {mismatch ? (
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#B91C1C' }}>
                            ⚠ Scanned at gate — will alert Principal if marked Absent
                          </Text>
                        ) : null}
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {(['PRESENT', 'LATE', 'ABSENT'] as AttStatus[]).map((st) => {
                          const on = e.status === st;
                          const canMutateRow = !isLocked && canEditClass && (hasPermission('attendance.mark') || accessCodeInput.trim().length >= 4);
                          const color =
                            st === 'PRESENT' ? '#166534' : st === 'LATE' ? '#C2410C' : '#B91C1C';
                          return (
                            <Pressable
                              key={st}
                              disabled={!canMutateRow}
                              onPress={() => setStudentStatus(e.person_id, st)}
                              style={[
                                styles.statusBtn,
                                on && { backgroundColor: color, borderColor: color },
                                !canMutateRow && { opacity: 0.6 }
                              ]}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '800', color: on ? '#FFFFFF' : '#334155' }}>
                                {formatStatusLabel(st)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  );
                })
              )}

              {entries.length > 0 && !isLocked && canEditClass && (hasPermission('attendance.mark') || accessCodeInput.trim().length >= 4) ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                  <Button label="Save Draft / Update" variant="primary" loading={saving} onPress={() => saveRoll(false)} />
                  <Button label="Submit & Lock Roll" variant="accent" loading={saving} onPress={() => saveRoll(true)} />
                </View>
              ) : null}

              {isLocked ? (
                <View style={{ marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                  <Banner tone="warning" message="This roll is LOCKED. Request Principal approval below to make corrections." />
                  <FormField label="Reason for Unlock Request" value={unlockReason} onChangeText={setUnlockReason} placeholder="e.g. Late bus arrival correction" />
                  <Button label="Request Unlock from Principal" variant="primary" onPress={sendUnlockRequest} />
                </View>
              ) : null}
            </Card>
          ) : null}

          {/* Principal / Admin ONLY: Daily Temporary Class Access Code Panel (sent to Substitute's Bell!) */}
          {isPrincipalOrAdmin && selectedClass ? (
            <Card>
              <Text style={styles.secTitle}>Daily Temporary Class Access Code (Principal / Admin Only)</Text>
              <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10 }}>
                Generate a 6-digit password for {selectedClass} on {formatDate(rollDate)} and send it straight to the assigned substitute teacher&apos;s 🔔 Notification Bell.
              </Text>
              {codeDeliveryMsg || generatedCode ? (
                <Banner tone="success" message={codeDeliveryMsg || `One-time Class Code: ${generatedCode}`} />
              ) : null}
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 6 }}>
                Select Substitute Teacher *
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {staffList.filter((s) => s.id !== user?.id).map((s) => {
                  const active = selectedSubUserId === s.id;
                  return (
                    <Pressable
                      key={s.id}
                      onPress={() => setSelectedSubUserId(s.id)}
                      style={[styles.chip, active && { backgroundColor: theme.accent, borderColor: theme.accent }]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                        {s.full_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                <View style={{ width: 220 }}>
                  <ClockTimePicker label="Valid Until" value={codeExpiryTime} onChange={setCodeExpiryTime} />
                </View>
                <View style={{ marginBottom: 12 }}>
                  <Button label="Generate & Send Code" variant="accent" onPress={issueAccessCode} />
                </View>
              </View>
              {activeCodes.filter((c) => c.class_section === selectedClass).length > 0 ? (
                <View style={{ marginTop: 10 }}>
                  {activeCodes
                    .filter((c) => c.class_section === selectedClass)
                    .slice(0, 5)
                    .map((c) => (
                      <View key={c.id} style={styles.codeRow}>
                        <Text style={{ fontSize: 12.5, color: '#0F172A', flex: 1, minWidth: 160 }}>
                          ••••{c.code_last4} · {formatDate(c.valid_date)} · Used {c.used_count}x · {c.is_active ? 'Active' : 'Revoked'}
                        </Text>
                        {c.is_active ? <Button label="Revoke" variant="danger" onPress={() => revokeCode(c.id)} /> : null}
                      </View>
                    ))}
                </View>
              ) : null}
            </Card>
          ) : null}
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  studentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  statusBtn: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  codeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderColor: '#E2E8F0' }
});
