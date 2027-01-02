import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatStatusLabel, formatTime12h } from '@/utils/format';

const EXIT_TIMINGS = [
  { key: 'EARLY_EXIT', label: 'Early Exit' },
  { key: 'HALF_DAY', label: 'Half Day' }
] as const;

const PASS_REASON_CATEGORIES = [
  { key: 'SICK', label: 'Not Well / Sick', apiType: 'MEDICAL' as const },
  { key: 'MEDICAL', label: 'Medical Checkup', apiType: 'MEDICAL' as const },
  { key: 'EMERGENCY', label: 'Emergency', apiType: 'EMERGENCY' as const },
  { key: 'OFFICIAL', label: 'Official / Event', apiType: 'OFFICIAL' as const },
  { key: 'OTHER', label: 'Others', apiType: 'OTHER' as const }
] as const;

const FILTER_STATUSES = [
  { key: 'ALL', label: 'All' },
  { key: 'PENDING_FINAL', label: 'Pending Principal' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'CHECKED_OUT', label: 'Checked Out' },
  { key: 'REJECTED', label: 'Rejected' },
  { key: 'CANCELLED', label: 'Cancelled' }
];

export default function GatePassesScreen() {
  const { activeInstitution, user, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const canRequestPass = hasPermission('passes.request');
  const canDeletePass = hasPermission('passes.delete');
  const [wfCaps, setWfCaps] = useState<{ canApprovePasses: boolean; isUnrestrictedAdmin: boolean }>({
    canApprovePasses: false,
    isUnrestrictedAdmin: false
  });
  const canApproveFinal = Boolean(
    wfCaps.isUnrestrictedAdmin ||
    wfCaps.canApprovePasses ||
    user?.isSuperAdmin ||
    user?.isTenantAdmin ||
    user?.isUnitAdmin
  );
  const canCheckOut = hasPermission('scanner.gate_exit') || hasPermission('passes.forgotten_issue') || canApproveFinal;
  const isClassTeacherScoped =
    !user?.isSuperAdmin &&
    !user?.isTenantAdmin &&
    !user?.isUnitAdmin &&
    !canApproveFinal &&
    user?.teacherScope === 'CLASS_TEACHER';

  const [items, setItems] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Request form with instant auto-suggest!
  const [searchQ, setSearchQ] = useState('');
  const [selectedPerson, setSelectedPerson] = useState<any>(null);
  const [exitTiming, setExitTiming] = useState<(typeof EXIT_TIMINGS)[number]['key']>('EARLY_EXIT');
  const [passReasonCategory, setPassReasonCategory] = useState<(typeof PASS_REASON_CATEGORIES)[number]['key']>('SICK');
  const [otherPassType, setOtherPassType] = useState('');
  const [reason, setReason] = useState('');
  const [exitTime, setExitTime] = useState(getCurrentHHMM);
  const [submitting, setSubmitting] = useState(false);
  const [approveTarget, setApproveTarget] = useState<any | null>(null);
  const [schedDate, setSchedDate] = useState(getTodayISO);
  const [schedTime, setSchedTime] = useState(getCurrentHHMM);

  const loadPasses = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id, status: statusFilter });
      const [res, caps] = await Promise.all([
        apiRequest<any>(`/api/v1/gate-passes?${qs.toString()}`),
        apiRequest<any>(`/api/v1/me/workflow-capabilities?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => null)
      ]);
      setItems(res.items ?? []);
      if (caps) {
        setWfCaps({
          canApprovePasses: Boolean(caps.canApprovePasses),
          isUnrestrictedAdmin: Boolean(caps.isUnrestrictedAdmin)
        });
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, statusFilter]);

  useEffect(() => {
    void loadPasses();
  }, [loadPasses]);

  useEffect(() => {
    if (lastWsEvent?.type === 'alert.created') {
      void loadPasses();
    }
  }, [lastWsEvent?.timestamp]);

  const fetchPeopleSuggestions = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      if (!activeInstitution) return [];
      const qs = new URLSearchParams({ institutionId: activeInstitution.id, scope: 'passes', search: query });
      const res = await apiRequest<any>(`/api/v1/people-lookup?${qs.toString()}`);
      return (res.items ?? []).map((p: any) => ({
        id: p.id,
        title: p.full_name,
        subtitle: `${p.unique_id}${p.class_name ? ` · ${p.class_name}${p.section ? `-${p.section}` : ''}` : ''}`,
        badge: p.person_type,
        raw: p
      }));
    },
    [activeInstitution?.id]
  );

  const submitPass = async () => {
    if (!activeInstitution) return;
    if (!selectedPerson && !user?.linkedPersonId) {
      setErr('Type and select a student or staff member first.');
      return;
    }
    if (reason.trim().length < 3) {
      setErr('Please enter a reason (min 3 characters).');
      return;
    }
    if (passReasonCategory === 'OTHER' && !otherPassType.trim()) {
      setErr('Please specify the custom reason category for "Others".');
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const timingLabel = exitTiming === 'HALF_DAY' ? 'Half Day' : 'Early Exit';
      const reasonMeta = PASS_REASON_CATEGORIES.find((r) => r.key === passReasonCategory) ?? PASS_REASON_CATEGORIES[0];
      const categoryLabel = passReasonCategory === 'OTHER' ? otherPassType.trim() : reasonMeta.label;
      await apiRequest('/api/v1/gate-passes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selectedPerson?.id ?? user?.linkedPersonId,
          pass_type: reasonMeta.apiType,
          other_reason: `${timingLabel} · ${categoryLabel}`,
          reason: `[${timingLabel} - ${categoryLabel}] ${reason.trim()}`,
          requested_exit_at: new Date(`${today}T${exitTime}:00`).toISOString()
        })
      });
      setReason('');
      setOtherPassType('');
      setSelectedPerson(null);
      setSearchQ('');
      setToast('Gate pass sent directly for Principal approval');
      await loadPasses();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  const act = async (id: string, action: 'APPROVE_FINAL' | 'REJECT' | 'CHECK_OUT' | 'CANCEL', scheduledExitAt?: string) => {
    try {
      await apiRequest(`/api/v1/gate-passes/${id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, ...(scheduledExitAt ? { scheduled_exit_at: scheduledExitAt } : {}) })
      });
      setApproveTarget(null);
      setToast(`Gate pass updated: ${formatStatusLabel(action)}`);
      await loadPasses();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <AppShell
      title="Gate Pass Requests & Approvals"
      subtitle="Direct Principal flow: Request → Principal Approval → Gate Check-Out"
      headerRight={<Button label="Refresh" variant="outline" onPress={loadPasses} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {isClassTeacherScoped ? (
        <Banner
          tone="info"
          message={`Class Teacher scope active: showing gate passes for your assigned class(es): ${(user?.assignedClasses ?? []).join(', ') || 'None'}. Final approvals go to Principal.`}
        />
      ) : null}
      <View style={{ gap: 14 }}>
        {/* New Gate Pass Form */}
        {(canRequestPass || canApproveFinal) ? (
          <Card style={{ overflow: 'visible' as any, zIndex: 30 }}>
            <Text style={styles.secTitle}>Request New Gate Pass</Text>
            {!user?.linkedPersonId ? (
              <View style={{ gap: 8, marginBottom: 10, zIndex: 40 }}>
                <TypeaheadSearch
                  label="Search Student / Staff (auto-suggest as you type)"
                  value={searchQ}
                  onChangeText={(t) => {
                    setSearchQ(t);
                    if (!t.trim()) setSelectedPerson(null);
                  }}
                  onFetch={fetchPeopleSuggestions}
                  onSelect={(item) => {
                    setSelectedPerson(item.raw);
                    setSearchQ(`${item.title} (${item.raw.unique_id})`);
                  }}
                  placeholder="Type first letter, name, or SRN..."
                />
                {selectedPerson ? (
                  <Badge label={`Selected: ${selectedPerson.full_name} (${selectedPerson.unique_id})`} color="#0D9488" />
                ) : null}
              </View>
            ) : null}

            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Exit Timing</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {EXIT_TIMINGS.map((t) => (
                <Pressable
                  key={t.key}
                  onPress={() => setExitTiming(t.key)}
                  style={[styles.chip, exitTiming === t.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: exitTiming === t.key ? '#FFFFFF' : '#334155' }}>
                    {t.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Reason Category</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {PASS_REASON_CATEGORIES.map((r) => (
                <Pressable
                  key={r.key}
                  onPress={() => setPassReasonCategory(r.key)}
                  style={[styles.chip, passReasonCategory === r.key && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: passReasonCategory === r.key ? '#FFFFFF' : '#334155' }}>
                    {r.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {passReasonCategory === 'OTHER' ? (
              <FormField
                label="Specify Other Reason Category"
                required
                value={otherPassType}
                onChangeText={setOtherPassType}
                placeholder="e.g. Sports Event, Document Pickup, Family Visit"
              />
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 2, minWidth: 200 }}>
                <FormField label="Reason" required value={reason} onChangeText={setReason} placeholder="e.g. Doctor appointment" />
              </View>
              <View style={{ flex: 1, minWidth: 160 }}>
                <ClockTimePicker label="Exit Time" value={exitTime} onChange={setExitTime} />
              </View>
            </View>
            <Button label="Submit to Principal" variant="accent" loading={submitting} onPress={submitPass} />
          </Card>
        ) : null}

        {/* Approval Queue */}
        {approveTarget ? (
          <Card style={{ borderColor: '#0D9488', borderWidth: 2, backgroundColor: '#F0FDFA' }}>
            <Text style={styles.secTitle}>Schedule Pickup Date &amp; Time — {approveTarget.person_name}</Text>
            <Text style={{ fontSize: 12.5, color: '#334155', marginBottom: 10 }}>
              Set the exact date &amp; time the parent can pick up the student. Exit will be blocked before this scheduled time, and the Parent will be notified via Bell.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 180 }}>
                <CalendarDatePickerField label="Scheduled Date" required value={schedDate} onChange={setSchedDate} />
              </View>
              <View style={{ flex: 1, minWidth: 160 }}>
                <ClockTimePicker label="Scheduled Time" required value={schedTime} onChange={setSchedTime} />
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                label="Confirm Approval & Send Time to Parent"
                variant="accent"
                onPress={() => {
                  const iso = new Date(`${schedDate}T${schedTime}:00`).toISOString();
                  void act(approveTarget.id, 'APPROVE_FINAL', iso);
                }}
              />
              <Button label="Cancel" variant="outline" onPress={() => setApproveTarget(null)} />
            </View>
          </Card>
        ) : null}

        <Card>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: statusFilter === 'APPROVED' ? 6 : 12 }}>
            {FILTER_STATUSES.map((s) => (
              <Pressable
                key={s.key}
                onPress={() => setStatusFilter(s.key)}
                style={[styles.chip, statusFilter === s.key && { backgroundColor: theme.accent, borderColor: theme.accent }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: statusFilter === s.key ? '#FFFFFF' : '#334155' }}>
                  {s.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {statusFilter === 'APPROVED' ? (
            <Text style={{ fontSize: 11.5, color: '#64748B', marginBottom: 10 }}>
              Showing all Principal-approved gate passes (including those later checked out at the gate). Use &quot;Checked Out&quot; to see only exited passes.
            </Text>
          ) : null}

          {loading ? (
            <LoadingView />
          ) : items.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No gate pass requests found for this filter.</Text>
          ) : (
            items.map((p) => {
              const color =
                p.status === 'APPROVED' || p.status === 'CHECKED_OUT'
                  ? '#166534'
                  : p.status === 'REJECTED' || p.status === 'CANCELLED'
                    ? '#B91C1C'
                    : '#C2410C';
              const displayStatus =
                p.status === 'PENDING_FINAL' || p.status === 'PENDING_CLASS'
                  ? 'Pending Principal'
                  : formatStatusLabel(p.status);
              return (
                <View key={p.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {p.person_name} ({p.unique_id}) · {p.other_reason ? p.other_reason : formatStatusLabel(p.pass_type)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>{p.reason}</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      By {p.requested_by_name}
                      {p.requested_exit_at ? ` · Exit Req: ${formatTime12h(p.requested_exit_at)}` : ''}
                      {p.final_approved_by_name ? ` · Principal: ${p.final_approved_by_name}` : ''}
                      {p.scheduled_exit_at ? ` · Pickup: ${new Date(p.scheduled_exit_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}` : ''}
                      {p.checked_out_by_name ? ` · Out: ${p.checked_out_by_name}` : ''}
                    </Text>
                  </View>
                  <Badge label={displayStatus} color={color} />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(p.status === 'PENDING_CLASS' || p.status === 'PENDING_FINAL') && canApproveFinal ? (
                      <Button
                        label="Principal Approve"
                        variant="accent"
                        onPress={() => {
                          setApproveTarget(p);
                          const d = p.requested_exit_at ? new Date(p.requested_exit_at) : new Date();
                          setSchedDate(d.toISOString().slice(0, 10));
                          setSchedTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
                        }}
                      />
                    ) : null}
                    {p.status === 'APPROVED' && canCheckOut ? (
                      <Button label="Mark Checked Out" variant="primary" onPress={() => act(p.id, 'CHECK_OUT')} />
                    ) : null}
                    {(p.status === 'PENDING_CLASS' || p.status === 'PENDING_FINAL') && canApproveFinal ? (
                      <Button label="Reject" variant="danger" onPress={() => act(p.id, 'REJECT')} />
                    ) : null}
                    {canDeletePass ? (
                      <Button
                        label="Delete"
                        variant="danger"
                        onPress={async () => {
                          try {
                            await apiRequest(`/api/v1/gate-passes/${p.id}`, { method: 'DELETE' });
                            setToast('Gate pass deleted');
                            await loadPasses();
                          } catch (e: any) {
                            setErr(e.message);
                          }
                        }}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })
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
