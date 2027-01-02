import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

const LEAVE_DURATIONS = [
  { key: 'FULL_DAY', label: 'Full Day' },
  { key: 'HALF_DAY', label: 'Half Day' }
] as const;

const LEAVE_REASON_CATEGORIES = [
  { key: 'SICK', label: 'Sick / Not Well' },
  { key: 'CASUAL', label: 'Casual / Personal' },
  { key: 'EMERGENCY', label: 'Emergency' },
  { key: 'OFFICIAL', label: 'Official Duty' },
  { key: 'OTHER', label: 'Others' }
] as const;

export default function StaffLeaveScreen() {
  const { user, activeInstitution, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const canApplyLeave = hasPermission('leave.request');
  const [routedApproveLeaves, setRoutedApproveLeaves] = useState(false);
  const canApproveLeave =
    Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin) ||
    routedApproveLeaves;

  const [leaves, setLeaves] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [classes, setClasses] = useState<Array<{ class_section: string }>>([]);
  const [customFieldDefs, setCustomFieldDefs] = useState<any[]>([]);
  const [customVals, setCustomVals] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [activeTab, setActiveTab] = useState<'requests' | 'matrix'>('requests');
  const [leaveSearch, setLeaveSearch] = useState('');

  // Substitution Matrix State
  const [matrixDate, setMatrixDate] = useState(getTodayISO);
  const [matrixData, setMatrixData] = useState<{ teachers: any[]; classes: Array<{ class_name: string; division: string; class_section: string }>; assignments: any[] }>({ teachers: [], classes: [], assignments: [] });
  const [selectedAbsentTeacherId, setSelectedAbsentTeacherId] = useState<string>('');
  const [subSearch, setSubSearch] = useState('');
  const [matrixExpiresTime, setMatrixExpiresTime] = useState('17:00');
  // Map key `${substituteUserId}::${classSection}` -> slot metadata
  const [matrixSelections, setMatrixSelections] = useState<Record<string, { substitute_user_id: string; class_name: string; division: string; class_section: string }>>({});
  const [savingMatrix, setSavingMatrix] = useState(false);

  // Apply form (explicit Name field prefilled from logged-in profile!)
  const [applicantName, setApplicantName] = useState(user?.fullName ?? '');
  const [classSection, setClassSection] = useState(user?.assignedClasses?.[0] ?? '');
  const [leaveDuration, setLeaveDuration] = useState<(typeof LEAVE_DURATIONS)[number]['key']>('FULL_DAY');
  const [leaveType, setLeaveType] = useState<(typeof LEAVE_REASON_CATEGORIES)[number]['key']>('SICK');
  const [otherLeaveType, setOtherLeaveType] = useState('');
  const [startDate, setStartDate] = useState(getTodayISO);
  const [endDate, setEndDate] = useState(getTodayISO);
  const [reason, setReason] = useState('');
  const [subNote, setSubNote] = useState('');

  useEffect(() => {
    if (user?.fullName && !applicantName) setApplicantName(user.fullName);
    if (user?.assignedClasses?.[0] && !classSection) setClassSection(user.assignedClasses[0]);
  }, [user?.fullName, user?.assignedClasses]);

  // Approve/substitute panel
  const [assignTarget, setAssignTarget] = useState<any>(null);
  const [subUserId, setSubUserId] = useState<string>('');
  const [subExpires, setSubExpires] = useState(getCurrentHHMM);
  const [reviewNote, setReviewNote] = useState('');

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [lv, st, cf, cl, caps, mx] = await Promise.all([
        apiRequest<any>(`/api/v1/leaves${qs}`),
        apiRequest<any>(`/api/v1/staff-directory${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/custom-fields${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/attendance/classes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/me/workflow-capabilities${qs}`).catch(() => null),
        apiRequest<any>(`/api/v1/substitutions/matrix${qs}&date=${encodeURIComponent(matrixDate)}`).catch(() => null)
      ]);
      if (caps) setRoutedApproveLeaves(Boolean(caps.canApproveLeaves));
      setLeaves(lv.items ?? []);
      setStaff(st.items ?? []);
      setClasses(cl.items ?? []);
      if (mx) {
        setMatrixData({
          teachers: mx.teachers ?? [],
          classes: mx.classes ?? [],
          assignments: mx.assignments ?? []
        });
        const selMap: Record<string, { substitute_user_id: string; class_name: string; division: string; class_section: string }> = {};
        for (const a of mx.assignments ?? []) {
          selMap[`${a.substitute_user_id}::${a.class_section}`] = {
            substitute_user_id: a.substitute_user_id,
            class_name: a.class_name,
            division: a.division || '',
            class_section: a.class_section
          };
        }
        setMatrixSelections(selMap);
      }
      setCustomFieldDefs(
        (cf.items ?? []).filter(
          (f: any) =>
            f.is_active !== false &&
            (f.entity_scope === 'LEAVE' || f.target_entity === 'LEAVE') &&
            !String(f.field_key ?? '').toLowerCase().includes('blood') &&
            !String(f.label ?? '').toLowerCase().includes('blood group')
        )
      );
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, matrixDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (lastWsEvent?.type === 'alert.created') {
      void loadAll();
    }
  }, [lastWsEvent?.timestamp]);

  const applyLeave = async () => {
    if (!activeInstitution || !applicantName.trim()) {
      setErr('Please enter your Name.');
      return;
    }
    if (reason.trim().length < 3) {
      setErr('Please enter a leave reason.');
      return;
    }
    if (leaveType === 'OTHER' && !otherLeaveType.trim()) {
      setErr('Please specify the custom leave type for "Other".');
      return;
    }
    for (const def of customFieldDefs) {
      if (def.is_required && !(customVals[def.field_key] ?? '').trim()) {
        setErr(`Required (*): "${def.label}" cannot be left blank.`);
        return;
      }
    }
    setErr(null);
    try {
      await apiRequest('/api/v1/leaves', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          applicant_name: applicantName.trim(),
          class_section: classSection.trim() || null,
          leave_duration: leaveDuration,
          leave_type: leaveType,
          other_reason: leaveType === 'OTHER' ? otherLeaveType.trim() : null,
          start_date: startDate,
          end_date: endDate,
          reason: reason.trim(),
          substitute_note: subNote.trim() || null,
          custom_fields: customVals
        })
      });
      setReason('');
      setOtherLeaveType('');
      setSubNote('');
      setCustomVals({});
      setToast('Leave request sent for Principal approval');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const toggleAvailability = async () => {
    const next = !unavailable;
    try {
      await apiRequest('/api/v1/me/availability', { method: 'POST', body: JSON.stringify({ is_unavailable: next }) });
      setUnavailable(next);
      setToast(next ? 'Marked unavailable for backup routing' : 'Marked available');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const decide = async (id: string, decision: 'APPROVED' | 'REJECTED' | 'CANCELLED') => {
    const subObj = staff.find((s) => s.id === subUserId);
    try {
      await apiRequest(`/api/v1/leaves/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          review_note: reviewNote.trim() || undefined,
          substitute_user_id: subObj?.id ?? null,
          substitute_name: subObj?.full_name ?? null,
          substitute_expires_time: subExpires,
          generate_access_code: decision === 'APPROVED' && Boolean(subObj?.id)
        })
      });
      setAssignTarget(null);
      setSubUserId('');
      setReviewNote('');
      setToast(
        decision === 'APPROVED' && subObj
          ? `Leave approved & temp class code sent to ${subObj.full_name}'s Bell inbox (valid until ${subExpires})`
          : `Leave ${formatStatusLabel(decision)}`
      );
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const selectedAbsentTeacher = useMemo(
    () => matrixData.teachers.find((t) => t.id === selectedAbsentTeacherId) ?? null,
    [matrixData.teachers, selectedAbsentTeacherId]
  );

  const lockedClassTeacherOf = useMemo(() => {
    if (!selectedAbsentTeacher) return 'Select a teacher to view assigned class';
    const cls = selectedAbsentTeacher.assigned_classes ?? [];
    return cls.length > 0 ? cls.join(', ') : 'Non-Class Teacher (No fixed class)';
  }, [selectedAbsentTeacher]);

  const classAssignmentCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const sl of Object.values(matrixSelections)) {
      counts[sl.class_section] = (counts[sl.class_section] ?? 0) + 1;
    }
    return counts;
  }, [matrixSelections]);

  const filteredMatrixTeachers = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return matrixData.teachers.filter((t) => {
      if (!q) return true;
      return (
        String(t.full_name ?? '').toLowerCase().includes(q) ||
        String(t.username ?? '').toLowerCase().includes(q) ||
        (t.assigned_classes ?? []).join(' ').toLowerCase().includes(q)
      );
    });
  }, [matrixData.teachers, subSearch]);

  const toggleMatrixCell = (teacher: any, cls: { class_name: string; division: string; class_section: string }) => {
    if (!canApproveLeave) return;
    const key = `${teacher.id}::${cls.class_section}`;
    setMatrixSelections((cur) => {
      const next = { ...cur };
      if (next[key]) delete next[key];
      else {
        next[key] = {
          substitute_user_id: teacher.id,
          class_name: cls.class_name,
          division: cls.division,
          class_section: cls.class_section
        };
      }
      return next;
    });
  };

  const saveMatrixAssignments = async () => {
    if (!activeInstitution) return;
    setSavingMatrix(true);
    setErr(null);
    try {
      const slots = Object.values(matrixSelections).map((s) => ({
        ...s,
        expires_time: matrixExpiresTime || '17:00'
      }));
      await apiRequest('/api/v1/substitutions/matrix', {
        method: 'PUT',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          assignment_date: matrixDate,
          absent_teacher_user_id: selectedAbsentTeacher?.id ?? null,
          absent_teacher_name: selectedAbsentTeacher?.full_name ?? null,
          home_class_section: selectedAbsentTeacher?.assigned_classes?.[0] ?? null,
          slots
        })
      });
      setToast(`Saved ${slots.length} Substitution Matrix assignment(s) for ${formatDate(matrixDate)}.`);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || 'Failed to save substitution matrix.');
    } finally {
      setSavingMatrix(false);
    }
  };

  const searchLeavesAutocomplete = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const q = query.trim().toLowerCase();
      return leaves
        .filter(
          (l) =>
            String(l.applicant_name ?? '').toLowerCase().includes(q) ||
            String(l.class_section ?? '').toLowerCase().includes(q) ||
            String(l.substitute_name ?? '').toLowerCase().includes(q) ||
            String(l.reason ?? '').toLowerCase().includes(q)
        )
        .map((l) => ({
          id: l.id,
          title: l.applicant_name,
          subtitle: `${l.class_section || 'No Class'} · ${formatDate(l.start_date)}${l.substitute_name ? ` · Sub: ${l.substitute_name}` : ''}`,
          badge: formatStatusLabel(l.status),
          raw: l
        }));
    },
    [leaves]
  );

  const searchMatrixTeachersAutocomplete = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const q = query.trim().toLowerCase();
      return matrixData.teachers
        .filter(
          (t) =>
            String(t.full_name ?? '').toLowerCase().includes(q) ||
            String(t.username ?? '').toLowerCase().includes(q) ||
            (t.assigned_classes ?? []).join(' ').toLowerCase().includes(q)
        )
        .map((t) => ({
          id: t.id,
          title: t.full_name,
          subtitle: `@${t.username} · Class Teacher: ${(t.assigned_classes ?? []).join(', ') || 'None'}`,
          badge: t.on_leave_on_date ? 'On Leave' : t.is_unavailable ? 'Unavailable' : 'Available',
          raw: t
        }));
    },
    [matrixData.teachers]
  );

  const filteredLeaves = useMemo(() => {
    const q = leaveSearch.trim().toLowerCase();
    if (!q) return leaves;
    return leaves.filter((l) =>
      [l.applicant_name, l.class_section, l.substitute_name, l.reason, l.leave_type, l.status]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [leaves, leaveSearch]);

  return (
    <AppShell
      title="Staff Leave & Substitution"
      subtitle="Apply for leave, track notice rules, approve requests & manage the Substitution Matrix"
      headerRight={
        <Button
          label={unavailable ? 'Status: Unavailable' : 'Status: Available'}
          variant={unavailable ? 'danger' : 'outline'}
          onPress={toggleAvailability}
        />
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        <Pressable
          onPress={() => setActiveTab('requests')}
          style={[styles.chip, activeTab === 'requests' && { backgroundColor: theme.primary, borderColor: theme.primary }]}
        >
          <Text style={{ fontSize: 13, fontWeight: '800', color: activeTab === 'requests' ? '#FFFFFF' : '#334155' }}>
            Leave Requests ({leaves.length})
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveTab('matrix')}
          style={[styles.chip, activeTab === 'matrix' && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
        >
          <Text style={{ fontSize: 13, fontWeight: '800', color: activeTab === 'matrix' ? '#FFFFFF' : '#334155' }}>
            Substitution Matrix ({Object.keys(matrixSelections).length})
          </Text>
        </Pressable>
      </View>

      {activeTab === 'matrix' ? (
        <View style={{ gap: 14 }}>
          <Card style={{ overflow: 'visible' as any }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={styles.secTitle}>Substitution Matrix (Class &amp; Division Grid)</Text>
                <Text style={{ fontSize: 12.5, color: '#64748B' }}>
                  Select a Class Teacher to view their locked home class, then toggle multiple Class &amp; Division cells for any Substitution Teacher.
                </Text>
              </View>
              {canApproveLeave ? (
                <Button label="Save Matrix Assignments" variant="accent" loading={savingMatrix} onPress={() => void saveMatrixAssignments()} />
              ) : null}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
              <View style={{ flex: 1, minWidth: 180 }}>
                <CalendarDatePickerField label="Assignment Date" value={matrixDate} onChange={setMatrixDate} />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <ClockTimePicker label="Coverage Expires At" value={matrixExpiresTime} onChange={setMatrixExpiresTime} />
              </View>
            </View>

            <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A', marginBottom: 6 }}>
              1. Select Leave / Class Teacher (Auto-locks Assigned Class Teacher Of)
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {matrixData.teachers.map((t) => {
                const active = selectedAbsentTeacherId === t.id;
                return (
                  <Pressable
                    key={`abs-${t.id}`}
                    onPress={() => setSelectedAbsentTeacherId(active ? '' : t.id)}
                    style={[
                      styles.chip,
                      active && { backgroundColor: '#0F2747', borderColor: '#0F2747' },
                      t.on_leave_on_date && !active && { borderColor: '#D97706', backgroundColor: '#FFFBEB' }
                    ]}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#0F172A' }}>
                      {t.full_name}
                      {t.on_leave_on_date ? ' (On Leave)' : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <FormField
              label="Class Teacher Of (Locked)"
              value={lockedClassTeacherOf}
              editable={false}
              helper="Automatically populated and locked from the selected teacher's assigned class & division."
            />

            <View style={{ marginTop: 8, marginBottom: 10, position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
              <TypeaheadSearch
                label="2. Search Substitution Teacher (Autocomplete)"
                value={subSearch}
                onChangeText={setSubSearch}
                onFetch={searchMatrixTeachersAutocomplete}
                onSelect={(item) => setSubSearch(item.title)}
                onSubmitQuery={(q) => setSubSearch(q)}
                placeholder="Type teacher name or class..."
              />
            </View>

            {matrixData.classes.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No classes/divisions found yet for this unit. Admit students or add classes first.</Text>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator style={{ zIndex: 1 }}>
                <View style={{ minWidth: Math.max(700, 220 + matrixData.classes.length * 105), borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, overflow: 'hidden' }}>
                  <View style={{ flexDirection: 'row', backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderColor: '#CBD5E1' }}>
                    <View style={{ width: 220, padding: 10, borderRightWidth: 1, borderColor: '#CBD5E1', justifyContent: 'center' }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>SUBSTITUTION TEACHER</Text>
                      <Text style={{ fontSize: 10, color: '#64748B' }}>Tap cells to assign multi-class coverage</Text>
                    </View>
                    {matrixData.classes.map((cls) => (
                      <View
                        key={`col-${cls.class_section}`}
                        style={{
                          width: 105,
                          paddingVertical: 8,
                          paddingHorizontal: 6,
                          borderRightWidth: 1,
                          borderColor: '#E2E8F0',
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: (classAssignmentCounts[cls.class_section] ?? 0) > 1 ? '#FFFBEB' : '#F8FAFC'
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F2747' }}>{cls.class_name}</Text>
                        <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#0D9488' }}>
                          {cls.division ? `Div ${cls.division}` : 'All Div'}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {filteredMatrixTeachers.map((teacher) => {
                    const hasConflictState = teacher.is_unavailable || teacher.on_leave_on_date;
                    return (
                      <View key={`row-${teacher.id}`} style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' }}>
                        <View style={{ width: 220, padding: 10, borderRightWidth: 1, borderColor: '#CBD5E1', gap: 2 }}>
                          <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>
                            {teacher.full_name}
                          </Text>
                          <Text style={{ fontSize: 10.5, color: '#64748B' }} numberOfLines={1}>
                            Class Teacher: {(teacher.assigned_classes ?? []).join(', ') || 'None'}
                          </Text>
                          {hasConflictState ? (
                            <Badge
                              label={teacher.on_leave_on_date ? '⚠ On Approved Leave' : '⚠ Marked Unavailable'}
                              color="#D97706"
                            />
                          ) : null}
                        </View>
                        {matrixData.classes.map((cls) => {
                          const key = `${teacher.id}::${cls.class_section}`;
                          const checked = Boolean(matrixSelections[key]);
                          const multiConflict = checked && (classAssignmentCounts[cls.class_section] ?? 0) > 1;
                          const cellConflict = checked && (hasConflictState || multiConflict);
                          return (
                            <Pressable
                              key={`cell-${key}`}
                              disabled={!canApproveLeave}
                              onPress={() => toggleMatrixCell(teacher, cls)}
                              style={{
                                width: 105,
                                minHeight: 54,
                                borderRightWidth: 1,
                                borderColor: '#E2E8F0',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 6,
                                backgroundColor: cellConflict
                                  ? '#FEF2F2'
                                  : checked
                                    ? '#F0FDFA'
                                    : '#FFFFFF'
                              }}
                            >
                              <View
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 6,
                                  borderWidth: 1.5,
                                  borderColor: cellConflict ? '#DC2626' : checked ? '#0D9488' : '#CBD5E1',
                                  backgroundColor: cellConflict ? '#DC2626' : checked ? '#0D9488' : '#FFFFFF',
                                  alignItems: 'center',
                                  justifyContent: 'center'
                                }}
                              >
                                <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '900' }}>
                                  {checked ? (cellConflict ? '!' : '✓') : ''}
                                </Text>
                              </View>
                              {cellConflict ? (
                                <Text style={{ fontSize: 9.5, fontWeight: '700', color: '#B91C1C', marginTop: 2 }} numberOfLines={1}>
                                  {hasConflictState ? 'Leave/Unavail' : 'Double Booked'}
                                </Text>
                              ) : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            )}
          </Card>
        </View>
      ) : (
      <View style={{ gap: 14 }}>
        {(canApplyLeave || canApproveLeave) ? (
        <Card>
          <Text style={styles.secTitle}>Apply for Leave</Text>
          <FormField
            label="Name"
            required
            autoComplete="off"
            value={applicantName}
            onChangeText={setApplicantName}
            placeholder="e.g. Prabakar Kore"
          />
          <View style={{ marginBottom: 10 }}>
            <FormField
              label="Class / Section Needing Substitution (optional)"
              autoComplete="off"
              value={classSection}
              onChangeText={setClassSection}
              placeholder="e.g. X-A or PU-1 Science"
            />
            {classes.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(canApproveLeave || user?.teacherScope !== 'CLASS_TEACHER'
                  ? classes
                  : classes.filter(
                      (c) =>
                        (user?.assignedClasses ?? []).includes(c.class_section) ||
                        (user?.activeSubClasses ?? []).includes(c.class_section)
                    )
                )
                  .slice(0, 12)
                  .map((c) => (
                    <Pressable
                      key={c.class_section}
                      onPress={() => setClassSection(c.class_section)}
                      style={[styles.chip, classSection === c.class_section && { backgroundColor: theme.accent, borderColor: theme.accent }]}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: classSection === c.class_section ? '#FFFFFF' : '#334155' }}>
                        {c.class_section}
                      </Text>
                    </Pressable>
                  ))}
              </View>
            ) : null}
          </View>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Leave Duration</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {LEAVE_DURATIONS.map((d) => (
              <Pressable
                key={d.key}
                onPress={() => setLeaveDuration(d.key)}
                style={[styles.chip, leaveDuration === d.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: leaveDuration === d.key ? '#FFFFFF' : '#334155' }}>
                  {d.label}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Reason Category</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {LEAVE_REASON_CATEGORIES.map((r) => (
              <Pressable
                key={r.key}
                onPress={() => setLeaveType(r.key)}
                style={[styles.chip, leaveType === r.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: leaveType === r.key ? '#FFFFFF' : '#334155' }}>
                  {r.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {leaveType === 'OTHER' ? (
            <FormField
              label="Specify Other Reason Category"
              required
              value={otherLeaveType}
              onChangeText={setOtherLeaveType}
              placeholder="e.g. Bereavement, Study Leave, Family Function"
            />
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 180 }}>
              <CalendarDatePickerField label="Start Date" value={startDate} onChange={setStartDate} />
            </View>
            <View style={{ flex: 1, minWidth: 180 }}>
              <CalendarDatePickerField label="End Date" value={endDate} onChange={setEndDate} />
            </View>
          </View>
          <FormField label="Reason" required value={reason} onChangeText={setReason} placeholder="e.g. Medical checkup" />
          <FormField label="Suggested Substitute / Handover Note (optional)" autoComplete="off" value={subNote} onChangeText={setSubNote} placeholder="e.g. Class X-A covered by Prof. Sharma" />
          {customFieldDefs.map((def: any) => (
            <FormField
              key={def.field_key}
              label={def.label}
              required={Boolean(def.is_required)}
              autoComplete="off"
              value={customVals[def.field_key] ?? ''}
              onChangeText={(v) => setCustomVals((cur) => ({ ...cur, [def.field_key]: v }))}
              placeholder={def.placeholder || ''}
            />
          ))}
          <Button label="Submit Leave Request" variant="accent" onPress={applyLeave} />
        </Card>
        ) : null}

        {assignTarget && canApproveLeave ? (
          <Card style={{ borderColor: theme.accent, borderWidth: 2 }}>
            <Text style={styles.secTitle}>Approve &amp; Assign Substitute for {assignTarget.applicant_name}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {staff.map((s) => (
                <Pressable
                  key={s.id}
                  onPress={() => setSubUserId(s.id)}
                  style={[styles.chip, subUserId === s.id && { backgroundColor: theme.accent, borderColor: theme.accent }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: subUserId === s.id ? '#FFFFFF' : '#0F172A' }}>
                    {s.full_name}{s.is_unavailable ? ' (Unavailable)' : ''}
                  </Text>
                </Pressable>
              ))}
            </View>
            <ClockTimePicker label="Substitute Access Expires At" value={subExpires} onChange={setSubExpires} />
            <FormField label="Review / Rejection Note (optional)" value={reviewNote} onChangeText={setReviewNote} placeholder="e.g. Approved with Prof. Sharma covering X-A" />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button label="Approve Leave" variant="accent" onPress={() => decide(assignTarget.id, 'APPROVED')} />
              <Button label="Reject" variant="danger" onPress={() => decide(assignTarget.id, 'REJECTED')} />
              <Button label="Cancel" variant="outline" onPress={() => setAssignTarget(null)} />
            </View>
          </Card>
        ) : null}

        <Card style={{ overflow: 'visible' as any }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <Text style={[styles.secTitle, { marginBottom: 0 }]}>Leave Requests ({filteredLeaves.length})</Text>
          </View>
          <View style={{ marginBottom: 10, position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
            <TypeaheadSearch
              label="Search Leave & Substitution Records (Autocomplete)"
              value={leaveSearch}
              onChangeText={setLeaveSearch}
              onFetch={searchLeavesAutocomplete}
              onSelect={(item) => setLeaveSearch(item.title)}
              onSubmitQuery={(q) => setLeaveSearch(q)}
              placeholder="Type staff name, class, substitute, or reason..."
            />
          </View>
          {loading ? (
            <LoadingView />
          ) : filteredLeaves.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No leave requests match.</Text>
          ) : (
            filteredLeaves.map((l) => (
              <View key={l.id} style={styles.rowItem}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                    {l.applicant_name}
                    {l.class_section ? ` (${l.class_section})` : ''} · {l.custom_fields?.leave_duration ? `${formatStatusLabel(l.custom_fields.leave_duration)} · ` : ''}
                    {l.leave_type === 'OTHER' && l.other_reason ? `Other (${l.other_reason})` : formatStatusLabel(l.leave_type)}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: '#475569' }}>
                    {formatDate(l.start_date)} to {formatDate(l.end_date)} — {l.reason}
                  </Text>
                  {l.substitute_name ? (
                    <Text style={{ fontSize: 11.5, color: '#0D9488', fontWeight: '700' }}>
                      Substitute: {l.substitute_name}
                    </Text>
                  ) : null}
                  {l.review_note ? (
                    <Text style={{ fontSize: 11.5, color: '#475569', fontStyle: 'italic' }}>
                      Principal Note: {l.review_note}
                    </Text>
                  ) : null}
                  {l.custom_fields && typeof l.custom_fields === 'object' && Object.keys(l.custom_fields).length > 0 ? (
                    <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                      {Object.entries(l.custom_fields)
                        .filter(([k, v]) => k !== 'leave_duration' && String(v ?? '').trim() !== '')
                        .map(([k, v]) => `${formatStatusLabel(k)}: ${v}`)
                        .join(' · ')}
                    </Text>
                  ) : null}
                </View>
                <Badge
                  label={l.status === 'PENDING_PRINCIPAL' || l.status === 'PENDING' ? 'Pending Principal' : formatStatusLabel(l.status)}
                  color={l.status === 'APPROVED' ? '#166534' : l.status === 'REJECTED' ? '#B91C1C' : '#D97706'}
                />
                {(l.status === 'PENDING' || l.status === 'PENDING_PRINCIPAL') && canApproveLeave ? (
                  <Button label="Review / Assign Sub" variant="outline" onPress={() => setAssignTarget(l)} />
                ) : null}
              </View>
            ))
          )}
        </Card>
      </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  rowItem: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  }
});
