import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatNumber, formatStatusLabel, formatTime12h } from '@/utils/format';

type AttStatus = 'PRESENT' | 'LATE' | 'ABSENT' | 'ON_LEAVE';

const STUDENT_LEAVE_CATEGORIES = [
  { key: 'SICK', label: 'Sick Leave', apiType: 'MEDICAL' as const },
  { key: 'HALF_DAY', label: 'Half Day', apiType: 'HALF_DAY' as const },
  { key: 'EARLY_EXIT', label: 'Early Exit', apiType: 'EARLY_EXIT' as const },
  { key: 'MEDICAL', label: 'Medical Checkup', apiType: 'MEDICAL' as const },
  { key: 'EMERGENCY', label: 'Emergency', apiType: 'EMERGENCY' as const },
  { key: 'OFFICIAL', label: 'Official / Event', apiType: 'OFFICIAL' as const },
  { key: 'OTHER', label: 'Others', apiType: 'OTHER' as const }
] as const;

const PASS_FILTERS = [
  { key: 'ALL', label: 'All' },
  { key: 'PENDING_FINAL', label: 'Pending Principal' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'CHECKED_OUT', label: 'Checked Out' },
  { key: 'REJECTED', label: 'Rejected' },
  { key: 'CANCELLED', label: 'Cancelled' }
] as const;

export default function StaffAttendanceAndStudentLeaveScreen() {
  const { activeInstitution, user, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();

  // Class Attendance Roll State
  const [classes, setClasses] = useState<Array<{ class_section: string; student_count: number }>>([]);
  const [selectedClass, setSelectedClass] = useState('');
  const [canEditClass, setCanEditClass] = useState(true);
  const [activeSubInfo, setActiveSubInfo] = useState<any>(null);
  const [showAddClass, setShowAddClass] = useState(false);
  const [newClassName, setNewClassName] = useState('');
  const [showEditClass, setShowEditClass] = useState(false);
  const [editClassName, setEditClassName] = useState('');
  const [rollDate, setRollDate] = useState(getTodayISO);
  const period = 'DAILY';
  const [roll, setRoll] = useState<any>(null);
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Unlock + Substitute Access Codes + Blocked Scans
  const [unlockReason, setUnlockReason] = useState('');
  const [unlockRequests, setUnlockRequests] = useState<any[]>([]);
  const [scanBlocks, setScanBlocks] = useState<any[]>([]);
  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [codeExpiryTime, setCodeExpiryTime] = useState(getCurrentHHMM);
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [codeDeliveryMsg, setCodeDeliveryMsg] = useState<string | null>(null);
  const [activeCodes, setActiveCodes] = useState<any[]>([]);
  const [staffList, setStaffList] = useState<any[]>([]);
  const [selectedSubUserId, setSelectedSubUserId] = useState('');

  // Below-Roll Section: Student Leave & Gate Pass Requests for the Selected Class
  const [passes, setPasses] = useState<any[]>([]);
  const [passStatusFilter, setPassStatusFilter] = useState<string>('ALL');
  const [scopeToSelectedClass, setScopeToSelectedClass] = useState(true);
  const [searchQ, setSearchQ] = useState('');
  const [selectedStudent, setSelectedStudent] = useState<any>(null);
  const [leaveCategory, setLeaveCategory] = useState<(typeof STUDENT_LEAVE_CATEGORIES)[number]['key']>('SICK');
  const [otherLeaveLabel, setOtherLeaveLabel] = useState('');
  const [leaveReason, setLeaveReason] = useState('');
  const [leaveDate, setLeaveDate] = useState(getTodayISO);
  const [exitTime, setExitTime] = useState(getCurrentHHMM);
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // Principal Scheduled Exit picker when approving
  const [approveTarget, setApproveTarget] = useState<any | null>(null);
  const [schedDate, setSchedDate] = useState(getTodayISO);
  const [schedTime, setSchedTime] = useState(getCurrentHHMM);

  const isUnrestrictedAdmin = Boolean(
    user?.isSuperAdmin ||
      user?.isTenantAdmin ||
      user?.isUnitAdmin ||
      (user?.roleCodes ?? []).some((c) => /^(PRINCIPAL|VICE_PRINCIPAL|HEAD|DIRECTOR|SUPER_ADMIN|ORG_ADMIN|TENANT_ADMIN|UNIT_ADMIN)$/i.test(c))
  );
  const [wfCaps, setWfCaps] = useState<{
    canUnlockAttendance: boolean;
    canApproveLeaves: boolean;
    canApprovePasses: boolean;
    isUnrestrictedAdmin: boolean;
  }>({
    canUnlockAttendance: false,
    canApproveLeaves: false,
    canApprovePasses: false,
    isUnrestrictedAdmin: false
  });
  const isPrincipalOrAdmin = Boolean(isUnrestrictedAdmin || wfCaps.isUnrestrictedAdmin || wfCaps.canUnlockAttendance);
  const canApprovePass = Boolean(
    isUnrestrictedAdmin || wfCaps.isUnrestrictedAdmin || wfCaps.canApprovePasses || hasPermission('passes.approve_final')
  );
  const canRequestPass = Boolean(isPrincipalOrAdmin || hasPermission('passes.request') || hasPermission('attendance.mark'));
  const canDeletePass = Boolean(isPrincipalOrAdmin || hasPermission('passes.delete'));
  const canCheckOutPass = Boolean(hasPermission('scanner.gate_exit') || hasPermission('passes.forgotten_issue') || canApprovePass);

  const loadClassesAndOps = useCallback(async () => {
    if (!activeInstitution) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [res, caps] = await Promise.all([
        apiRequest<any>(`/api/v1/attendance/classes${qs}`),
        apiRequest<any>(`/api/v1/me/workflow-capabilities${qs}`).catch(() => null)
      ]);
      if (caps) {
        setWfCaps({
          canUnlockAttendance: Boolean(caps.canUnlockAttendance),
          canApproveLeaves: Boolean(caps.canApproveLeaves),
          canApprovePasses: Boolean(caps.canApprovePasses),
          isUnrestrictedAdmin: Boolean(caps.isUnrestrictedAdmin)
        });
      }
      const classItems: Array<{ class_section: string; student_count: number }> = res.items ?? [];
      setClasses(classItems);
      if (classItems.length && (!selectedClass || !classItems.some((c) => c.class_section === selectedClass))) {
        const preferred =
          (user?.assignedClasses ?? []).find((ac) => classItems.some((c) => c.class_section === ac)) ??
          (user?.activeSubClasses ?? []).find((sc) => classItems.some((c) => c.class_section === sc)) ??
          classItems[0].class_section;
        setSelectedClass(preferred);
      }

      const canSeeAdminOps = isUnrestrictedAdmin || Boolean(caps?.isUnrestrictedAdmin) || Boolean(caps?.canUnlockAttendance);
      if (canSeeAdminOps) {
        const [cRes, sRes, ulRes, blkRes] = await Promise.all([
          apiRequest<any>(`/api/v1/attendance/access-codes${qs}`).catch(() => ({ items: [] })),
          apiRequest<any>(`/api/v1/staff-directory${qs}`).catch(() => ({ items: [] })),
          apiRequest<any>(`/api/v1/attendance/unlock-requests${qs}`).catch(() => ({ items: [] })),
          apiRequest<any>(`/api/v1/scanner/blocks${qs}`).catch(() => ({ items: [] }))
        ]);
        setActiveCodes(cRes.items ?? []);
        setStaffList(sRes.items ?? []);
        setUnlockRequests((ulRes.items ?? []).filter((u: any) => u.status === 'PENDING'));
        setScanBlocks((blkRes.items ?? []).filter((b: any) => !b.unblocked_at && new Date(b.block_until).getTime() > Date.now()));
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
  }, [activeInstitution?.id, selectedClass, rollDate]);

  const loadPasses = useCallback(async () => {
    if (!activeInstitution) return;
    try {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        status: passStatusFilter
      });
      const res = await apiRequest<any>(`/api/v1/gate-passes?${qs.toString()}`);
      setPasses(res.items ?? []);
    } catch {
      // ignore if user lacks pass read perm
    }
  }, [activeInstitution?.id, passStatusFilter]);

  useEffect(() => {
    void loadClassesAndOps();
  }, [loadClassesAndOps]);

  useEffect(() => {
    void loadSheet();
  }, [loadSheet]);

  useEffect(() => {
    void loadPasses();
  }, [loadPasses]);

  useEffect(() => {
    if (lastWsEvent?.type === 'alert.created' || lastWsEvent?.type === 'scan.recorded') {
      void loadSheet();
      void loadPasses();
    }
  }, [lastWsEvent?.timestamp]);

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
      setToast('Unlock request sent');
      await loadClassesAndOps();
      await loadSheet();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const decideUnlock = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/attendance/unlock-requests/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision })
      });
      setToast(decision === 'APPROVED' ? 'Class roll unlocked' : 'Unlock request rejected');
      await loadClassesAndOps();
      await loadSheet();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const unblockScan = async (id: string) => {
    try {
      await apiRequest(`/api/v1/scanner/blocks/${id}/unblock`, { method: 'POST', body: '{}' });
      setToast('QR cooldown unblocked');
      await loadClassesAndOps();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const issueAccessCode = async () => {
    if (!activeInstitution || !selectedClass) return;
    if (!selectedSubUserId) {
      setErr('Select a substitute teacher to receive this daily class code in her Notification Bell.');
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
          ? `Sent to ${res.delivered_to}'s bell inbox! Code: ${res.plain_code} (valid until ${formatTime12h(codeExpiryTime)})`
          : `One-time Class Code: ${res.plain_code}`
      );
      setToast(`Code sent to ${res.delivered_to || 'substitute teacher'}`);
      await loadClassesAndOps();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const revokeCode = async (id: string) => {
    try {
      await apiRequest(`/api/v1/attendance/access-codes/${id}/revoke`, { method: 'POST', body: '{}' });
      setToast('Access code revoked');
      await loadClassesAndOps();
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
      await loadClassesAndOps();
      setSelectedClass(created.class_section);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const fetchStudentSuggestions = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      if (!activeInstitution) return [];
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        scope: 'passes',
        personType: 'STUDENT',
        search: query
      });
      const res = await apiRequest<any>(`/api/v1/people-lookup?${qs.toString()}`);
      const list = (res.items ?? []).filter((p: any) => p.person_type === 'STUDENT');
      const normalize = (v: string) => v.toUpperCase().replace(/[\s\-_]+/g, '');
      const selKey = normalize(selectedClass);
      const sorted = [...list].sort((a: any, b: any) => {
        const aClass = normalize(`${a.class_name ?? ''}${a.section ? `-${a.section}` : ''}`) === selKey ? 0 : 1;
        const bClass = normalize(`${b.class_name ?? ''}${b.section ? `-${b.section}` : ''}`) === selKey ? 0 : 1;
        return aClass - bClass;
      });
      return sorted.map((p: any) => ({
        id: p.id,
        title: p.full_name,
        subtitle: `${p.unique_id}${p.class_name ? ` · ${p.class_name}${p.section ? `-${p.section}` : ''}` : ''}`,
        badge: p.class_name ? `${p.class_name}${p.section ? `-${p.section}` : ''}` : 'STUDENT',
        raw: p
      }));
    },
    [activeInstitution?.id, selectedClass]
  );

  const submitStudentLeavePass = async () => {
    if (!activeInstitution) return;
    if (!selectedStudent) {
      setErr('Search and select a student first.');
      return;
    }
    if (leaveReason.trim().length < 3) {
      setErr('Please enter a reason (min 3 characters).');
      return;
    }
    if (leaveCategory === 'OTHER' && !otherLeaveLabel.trim()) {
      setErr('Specify the custom leave / gate pass type for "Others".');
      return;
    }
    setSubmittingLeave(true);
    setErr(null);
    try {
      const catMeta = STUDENT_LEAVE_CATEGORIES.find((c) => c.key === leaveCategory) ?? STUDENT_LEAVE_CATEGORIES[0];
      const catLabel = leaveCategory === 'OTHER' ? otherLeaveLabel.trim() : catMeta.label;
      await apiRequest('/api/v1/gate-passes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selectedStudent.id,
          pass_type: catMeta.apiType,
          other_reason: catLabel,
          reason: `[${catLabel}] ${leaveReason.trim()}`,
          requested_exit_at: new Date(`${leaveDate}T${exitTime}:00`).toISOString()
        })
      });
      setLeaveReason('');
      setOtherLeaveLabel('');
      setSelectedStudent(null);
      setSearchQ('');
      setToast('Student leave / gate pass request submitted');
      await loadPasses();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const actOnPass = async (id: string, action: 'APPROVE_FINAL' | 'REJECT' | 'CHECK_OUT' | 'CANCEL', scheduledExitAt?: string) => {
    try {
      await apiRequest(`/api/v1/gate-passes/${id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, ...(scheduledExitAt ? { scheduled_exit_at: scheduledExitAt } : {}) })
      });
      setApproveTarget(null);
      setToast(`Updated: ${formatStatusLabel(action)}`);
      await loadPasses();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const isLocked =
    (roll?.status === 'LOCKED' && !wfCaps.canUnlockAttendance && !isUnrestrictedAdmin && !wfCaps.isUnrestrictedAdmin) ||
    !canEditClass;

  const counts = {
    present: entries.filter((e) => e.status === 'PRESENT').length,
    late: entries.filter((e) => e.status === 'LATE').length,
    absent: entries.filter((e) => e.status === 'ABSENT').length,
    leave: entries.filter((e) => e.status === 'ON_LEAVE').length
  };

  const visiblePasses = useMemo(() => {
    const studentPasses = passes.filter((p) => (p.person_type ?? 'STUDENT') === 'STUDENT');
    if (!scopeToSelectedClass || !selectedClass) return studentPasses;
    const norm = (v: string) => v.toUpperCase().replace(/[\s\-_]+/g, '');
    const target = norm(selectedClass);
    return studentPasses.filter((p) => {
      const cls = norm(`${p.class_name ?? ''}${p.section ? `-${p.section}` : ''}`);
      return !cls || cls === target || norm(String(p.class_name ?? '')) === target;
    });
  }, [passes, scopeToSelectedClass, selectedClass]);

  return (
    <AppShell
      title="Attendance & Student Leave"
      subtitle="Mark class attendance & manage student leave / gate pass requests below"
      headerRight={<Button label="Refresh" variant="outline" onPress={() => { void loadClassesAndOps(); void loadSheet(); void loadPasses(); }} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {!isUnrestrictedAdmin && user?.teacherScope === 'NON_CLASS_VIEW_ALL' && !canEditClass ? (
        <Banner
          tone="info"
          message="Non-Class Teacher mode: view all class attendance & leave status, or enter a substitute access code to mark a class."
        />
      ) : null}
      {activeSubInfo ? (
        <Banner
          tone="warning"
          message={`Substitute coverage active: ${activeSubInfo.substitute_name} covering for ${activeSubInfo.applicant_name} (${formatDate(activeSubInfo.start_date)} to ${formatDate(activeSubInfo.end_date)}).`}
        />
      ) : null}

      {loading ? (
        <LoadingView label="Loading class attendance..." />
      ) : (
        <View style={{ gap: 16 }}>
          {/* 1. CLASS SELECTOR & DATE */}
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>1. Select Class &amp; Roll Date</Text>
              {(isUnrestrictedAdmin || wfCaps.isUnrestrictedAdmin) ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {selectedClass ? (
                    <Button
                      label={showEditClass ? 'Cancel Edit' : 'Edit Class'}
                      variant="outline"
                      onPress={() => {
                        setShowEditClass((v) => !v);
                        setEditClassName(selectedClass);
                      }}
                    />
                  ) : null}
                  <Button
                    label={showAddClass ? 'Cancel' : '+ Add Class'}
                    variant={showAddClass ? 'outline' : 'accent'}
                    onPress={() => setShowAddClass((v) => !v)}
                  />
                </View>
              ) : null}
            </View>
            {showEditClass && selectedClass ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', marginBottom: 12, padding: 10, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' }}>
                <View style={{ flex: 1, minWidth: 180 }}>
                  <FormField
                    label={`Rename Class "${selectedClass}"`}
                    value={editClassName}
                    onChangeText={setEditClassName}
                    placeholder="e.g. X-A"
                  />
                </View>
                <Button
                  label="Save Changes"
                  variant="primary"
                  onPress={async () => {
                    if (!activeInstitution || !editClassName.trim()) return;
                    setErr(null);
                    try {
                      await apiRequest('/api/v1/attendance/classes', {
                        method: 'PATCH',
                        body: JSON.stringify({
                          institution_id: activeInstitution.id,
                          old_class_section: selectedClass,
                          new_class_section: editClassName.trim()
                        })
                      });
                      const nextCls = editClassName.trim();
                      setShowEditClass(false);
                      setSelectedClass(nextCls);
                      setToast(`Renamed "${selectedClass}" to "${nextCls}"`);
                      await loadClassesAndOps();
                      await loadSheet();
                    } catch (e: any) {
                      setErr(e?.message || 'Could not rename class.');
                    }
                  }}
                />
              </View>
            ) : null}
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
                  No classes configured yet. Tap &quot;+ Add Class&quot; or admit students in Student Admissions.
                </Text>
              ) : (
                classes.map((c) => {
                  const active = selectedClass === c.class_section;
                  return (
                    <Pressable
                      key={c.class_section}
                      onPress={() => setSelectedClass(c.class_section)}
                      style={[styles.chip, active && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                        {c.class_section} ({formatNumber(c.student_count)})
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

          {/* 2. CLASS ATTENDANCE SHEET */}
          {selectedClass ? (
            <Card>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <View>
                  <Text style={styles.secTitle}>
                    {selectedClass} Attendance · {formatDate(rollDate)}
                  </Text>
                  <Text style={{ fontSize: 12, color: '#64748B' }}>
                    Present: {counts.present} · Late: {counts.late} · Absent: {counts.absent}
                    {counts.leave > 0 ? ` · Leave: ${counts.leave}` : ''}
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
                  placeholder="Enter 6-digit code sent to your Notification Bell"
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
                            ⚠ Scanned at gate — Principal notified if marked Absent
                          </Text>
                        ) : null}
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {(['PRESENT', 'LATE', 'ABSENT'] as AttStatus[]).map((st) => {
                          const on = e.status === st;
                          const canMutateRow = !isLocked && canEditClass && (hasPermission('attendance.mark') || accessCodeInput.trim().length >= 4);
                          const color = st === 'PRESENT' ? '#166534' : st === 'LATE' ? '#C2410C' : '#B91C1C';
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
                  <Button label="Save Draft / Update" variant="primary" loading={saving} onPress={() => void saveRoll(false)} />
                  <Button label="Submit & Lock Roll" variant="accent" loading={saving} onPress={() => void saveRoll(true)} />
                </View>
              ) : null}

              {isLocked ? (
                <View style={{ marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                  <Banner tone="warning" message="This roll is LOCKED. Request approval below to unlock." />
                  <FormField label="Reason for Unlock Request" value={unlockReason} onChangeText={setUnlockReason} placeholder="e.g. Late bus arrival correction" />
                  <Button label="Request Unlock" variant="primary" onPress={() => void sendUnlockRequest()} />
                </View>
              ) : null}
            </Card>
          ) : null}

          {/* 3. STUDENT LEAVE & GATE PASS REQUESTS (DIRECTLY BELOW CLASS ATTENDANCE!) */}
          <Card style={{ overflow: 'visible' as any, zIndex: 30 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <View>
                <Text style={[styles.secTitle, { marginBottom: 2 }]}>
                  2. Student Leave &amp; Gate Pass Requests {selectedClass ? `(${selectedClass})` : ''}
                </Text>
                <Text style={{ fontSize: 12, color: '#64748B' }}>
                  Request &amp; track Sick Leave, Medical Checkup, Half Day, Early Exit, or Emergency passes right below attendance.
                </Text>
              </View>
              {classes.length > 1 ? (
                <Pressable
                  onPress={() => setScopeToSelectedClass((v) => !v)}
                  style={[styles.chip, !scopeToSelectedClass && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: !scopeToSelectedClass ? '#FFFFFF' : '#334155' }}>
                    {scopeToSelectedClass ? `Showing ${selectedClass || 'Class'}` : 'Showing All Classes'}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {canRequestPass ? (
              <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 14, gap: 8, zIndex: 40, overflow: 'visible' as any }}>
                <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13.5 }}>+ Request Student Leave / Gate Pass</Text>
                <TypeaheadSearch
                  label="Search Student (Name or SRN)"
                  value={searchQ}
                  onChangeText={(t) => {
                    setSearchQ(t);
                    if (!t.trim()) setSelectedStudent(null);
                  }}
                  onFetch={fetchStudentSuggestions}
                  onSelect={(item) => {
                    setSelectedStudent(item.raw);
                    setSearchQ(`${item.title} (${item.raw.unique_id})`);
                  }}
                  placeholder={`Type student name in ${selectedClass || 'class'}...`}
                />
                {selectedStudent ? (
                  <Badge label={`Selected: ${selectedStudent.full_name} (${selectedStudent.unique_id})`} color="#0D9488" />
                ) : null}

                <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>Leave / Pass Type</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {STUDENT_LEAVE_CATEGORIES.map((c) => (
                    <Pressable
                      key={c.key}
                      onPress={() => setLeaveCategory(c.key)}
                      style={[styles.chip, leaveCategory === c.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: leaveCategory === c.key ? '#FFFFFF' : '#334155' }}>
                        {c.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {leaveCategory === 'OTHER' ? (
                  <FormField
                    label="Specify Other Leave / Pass Type"
                    required
                    value={otherLeaveLabel}
                    onChangeText={setOtherLeaveLabel}
                    placeholder="e.g. Family Function, Sports Competition"
                  />
                ) : null}

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <CalendarDatePickerField label="Leave / Exit Date" value={leaveDate} onChange={setLeaveDate} />
                  </View>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <ClockTimePicker label="Exit / Leave Time" value={exitTime} onChange={setExitTime} />
                  </View>
                </View>

                <FormField
                  label="Reason"
                  required
                  value={leaveReason}
                  onChangeText={setLeaveReason}
                  placeholder="e.g. Fever / stomach ache — parent coming to pick up"
                />
                <Button label="Submit Student Leave / Gate Pass" variant="accent" loading={submittingLeave} onPress={() => void submitStudentLeavePass()} />
              </View>
            ) : null}

            {/* Principal Scheduled Exit modal-inline card */}
            {approveTarget ? (
              <View style={{ padding: 12, borderRadius: 10, borderWidth: 2, borderColor: theme.accent, backgroundColor: '#F0FDFA', marginBottom: 12, gap: 8 }}>
                <Text style={{ fontWeight: '900', color: '#0F2747' }}>Schedule Allowed Exit for {approveTarget.person_name}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <View style={{ flex: 1, minWidth: 185 }}>
                    <CalendarDatePickerField label="Allowed Exit Date" value={schedDate} onChange={setSchedDate} />
                  </View>
                  <View style={{ flex: 1, minWidth: 185 }}>
                    <ClockTimePicker label="Allowed Exit Time" value={schedTime} onChange={setSchedTime} />
                  </View>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    label="Confirm & Approve"
                    variant="accent"
                    onPress={() => void actOnPass(approveTarget.id, 'APPROVE_FINAL', new Date(`${schedDate}T${schedTime}:00`).toISOString())}
                  />
                  <Button label="Cancel" variant="outline" onPress={() => setApproveTarget(null)} />
                </View>
              </View>
            ) : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {PASS_FILTERS.map((s) => (
                <Pressable
                  key={s.key}
                  onPress={() => setPassStatusFilter(s.key)}
                  style={[styles.chip, passStatusFilter === s.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: passStatusFilter === s.key ? '#FFFFFF' : '#334155' }}>
                    {s.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            {visiblePasses.length === 0 ? (
              <Text style={{ fontSize: 13, color: '#64748B' }}>
                No student leave or gate pass requests {scopeToSelectedClass && selectedClass ? `for ${selectedClass}` : ''} right now.
              </Text>
            ) : (
              visiblePasses.map((p) => (
                <View key={p.id} style={styles.passRow}>
                  <View style={{ flex: 1, minWidth: 210 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontWeight: '800', color: '#0F2747' }}>
                        {p.person_name} ({p.unique_id})
                      </Text>
                      {p.class_name ? <Badge label={`${p.class_name}${p.section ? `-${p.section}` : ''}`} color="#475569" /> : null}
                      <Badge
                        label={formatStatusLabel(p.status)}
                        color={p.status === 'APPROVED' || p.status === 'CHECKED_OUT' ? '#166534' : p.status === 'REJECTED' ? '#DC2626' : '#D97706'}
                      />
                    </View>
                    <Text style={{ fontSize: 12.5, color: '#334155', marginTop: 2 }}>{p.reason}</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                      Requested by {p.requested_by_name}
                      {p.scheduled_exit_at ? ` · Exit Allowed: ${formatDate(p.scheduled_exit_at)} ${formatTime12h(p.scheduled_exit_at)}` : ''}
                    </Text>
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {canApprovePass && (p.status === 'PENDING_CLASS' || p.status === 'PENDING_FINAL') ? (
                      <>
                        <Button
                          label="Approve"
                          variant="accent"
                          onPress={() => {
                            setApproveTarget(p);
                            setSchedDate(getTodayISO());
                            setSchedTime(getCurrentHHMM());
                          }}
                        />
                        <Button label="Reject" variant="danger" onPress={() => void actOnPass(p.id, 'REJECT')} />
                      </>
                    ) : null}
                    {canCheckOutPass && p.status === 'APPROVED' ? (
                      <Button label="Mark Checked Out" variant="primary" onPress={() => void actOnPass(p.id, 'CHECK_OUT')} />
                    ) : null}
                    {canDeletePass ? (
                      <Button label="Cancel" variant="outline" onPress={() => void actOnPass(p.id, 'CANCEL')} />
                    ) : null}
                  </View>
                </View>
              ))
            )}
          </Card>

          {/* 4. ADMIN / PRINCIPAL OPS: PENDING UNLOCKS, SUBSTITUTE DAILY CODE, BLOCKED SCANS */}
          {isPrincipalOrAdmin && selectedClass ? (
            <Card>
              <Text style={styles.secTitle}>3. Substitute Daily Class Code &amp; Roll Unlocks</Text>
              <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10 }}>
                Generate a 6-digit temporary code for {selectedClass} on {formatDate(rollDate)} and send it directly to a substitute teacher&apos;s Notification Bell.
              </Text>
              {codeDeliveryMsg || generatedCode ? (
                <Banner tone="success" message={codeDeliveryMsg || `One-time Class Code: ${generatedCode}`} />
              ) : null}

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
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
                  <Button label="Generate & Send Code" variant="accent" onPress={() => void issueAccessCode()} />
                </View>
              </View>

              {activeCodes.filter((c) => c.class_section === selectedClass).length > 0 ? (
                <View style={{ marginTop: 8 }}>
                  {activeCodes
                    .filter((c) => c.class_section === selectedClass)
                    .slice(0, 5)
                    .map((c) => (
                      <View key={c.id} style={styles.codeRow}>
                        <Text style={{ fontSize: 12.5, color: '#0F172A', flex: 1 }}>
                          ••••{c.code_last4} · {formatDate(c.valid_date)} · Used {c.used_count}x · {c.is_active ? 'Active' : 'Revoked'}
                        </Text>
                        {c.is_active ? <Button label="Revoke" variant="danger" onPress={() => void revokeCode(c.id)} /> : null}
                      </View>
                    ))}
                </View>
              ) : null}

              {unlockRequests.length > 0 ? (
                <View style={{ marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                  <Text style={{ fontWeight: '800', color: '#0F2747' }}>Pending Roll Unlock Requests ({unlockRequests.length})</Text>
                  {unlockRequests.map((u) => (
                    <View key={u.id} style={styles.passRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontWeight: '800', color: '#0F2747' }}>{u.class_section} · {formatDate(u.roll_date)}</Text>
                        <Text style={{ fontSize: 12, color: '#475569' }}>{u.reason} (by {u.requested_by_name})</Text>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <Button label="Approve Unlock" variant="accent" onPress={() => void decideUnlock(u.id, 'APPROVED')} />
                        <Button label="Reject" variant="danger" onPress={() => void decideUnlock(u.id, 'REJECTED')} />
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}

              {scanBlocks.length > 0 ? (
                <View style={{ marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                  <Text style={{ fontWeight: '800', color: '#991B1B' }}>Blocked Repeat QR Scans ({scanBlocks.length})</Text>
                  {scanBlocks.map((b) => (
                    <View key={b.id} style={styles.passRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontWeight: '800', color: '#991B1B' }}>{b.person_name || b.unique_id} · {b.event_type}</Text>
                        <Text style={{ fontSize: 12, color: '#475569' }}>Blocked until {formatTime12h(b.block_until)}</Text>
                      </View>
                      <Button label="Unblock Scan" variant="primary" onPress={() => void unblockScan(b.id)} />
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
  passRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  codeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderColor: '#E2E8F0' }
});
