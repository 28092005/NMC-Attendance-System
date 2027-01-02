import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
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
      const [lv, st, cf, cl, caps] = await Promise.all([
        apiRequest<any>(`/api/v1/leaves${qs}`),
        apiRequest<any>(`/api/v1/staff-directory${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/custom-fields${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/attendance/classes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/me/workflow-capabilities${qs}`).catch(() => null)
      ]);
      if (caps) setRoutedApproveLeaves(Boolean(caps.canApproveLeaves));
      setLeaves(lv.items ?? []);
      setStaff(st.items ?? []);
      setClasses(cl.items ?? []);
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
  }, [activeInstitution?.id]);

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

  return (
    <AppShell
      title="Staff Leave & Substitution"
      subtitle="Apply for leave, track notice rules, approve requests & assign substitutes"
      headerRight={
        <Button
          label={unavailable ? 'Status: Unavailable' : 'Status: Available'}
          variant={unavailable ? 'danger' : 'outline'}
          onPress={toggleAvailability}
        />
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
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

        <Card>
          <Text style={styles.secTitle}>Leave Requests ({leaves.length})</Text>
          {loading ? (
            <LoadingView />
          ) : leaves.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No leave requests yet.</Text>
          ) : (
            leaves.map((l) => (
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
