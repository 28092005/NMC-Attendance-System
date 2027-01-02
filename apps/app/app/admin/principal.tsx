import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { ClockTimePicker, getCurrentHHMM } from '@/components/ClockTimePicker';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { LiveBusMap } from '@/components/LiveBusMap';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatNumber, formatStatusLabel } from '@/utils/format';

export default function PrincipalHomeScreen() {
  const { activeInstitution, tenant, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isPhone = width < 700;
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';

  const [overview, setOverview] = useState<any>(null);
  const [passes, setPasses] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [unlocks, setUnlocks] = useState<any[]>([]);
  const [scanBlocks, setScanBlocks] = useState<any[]>([]);
  const [busRoutes, setBusRoutes] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [reviewLeaveTarget, setReviewLeaveTarget] = useState<any>(null);
  const [subUserId, setSubUserId] = useState('');
  const [subExpiresTime, setSubExpiresTime] = useState(getCurrentHHMM);
  const [leaveReviewNote, setLeaveReviewNote] = useState('');

  // Quick broadcast notice
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeBody, setNoticeBody] = useState('');
  const [noticeAudience, setNoticeAudience] = useState<'ALL' | 'PARENTS' | 'STAFF'>('ALL');
  const [sendingNotice, setSendingNotice] = useState(false);

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setErr(null);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [ov, gp, lv, ul, blk, br, st] = await Promise.all([
        apiRequest<any>(`/api/v1/dashboard/overview${qs}`),
        apiRequest<any>(`/api/v1/gate-passes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/leaves${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/attendance/unlock-requests${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/scanner/blocks${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/transport/routes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/staff-directory${qs}`).catch(() => ({ items: [] }))
      ]);
      setOverview(ov);
      setPasses((gp.items ?? []).filter((p: any) => p.status === 'PENDING_FINAL' || p.status === 'PENDING_CLASS'));
      setLeaves((lv.items ?? []).filter((l: any) => l.status === 'PENDING' || l.status === 'PENDING_PRINCIPAL'));
      setStaff(st.items ?? []);
      setUnlocks((ul.items ?? []).filter((u: any) => u.status === 'PENDING'));
      setScanBlocks((blk.items ?? []).filter((b: any) => !b.unblocked_at && new Date(b.block_until).getTime() > Date.now()));
      setBusRoutes((br.items ?? []).filter((r: any) => r.status !== 'INACTIVE'));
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

  const decidePass = async (id: string, action: 'APPROVE_FINAL' | 'REJECT') => {
    try {
      await apiRequest(`/api/v1/gate-passes/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
      setToast(action === 'APPROVE_FINAL' ? 'Gate pass approved' : 'Gate pass rejected');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const decideLeave = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    const subObj = staff.find((s) => s.id === subUserId);
    try {
      await apiRequest(`/api/v1/leaves/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          review_note: leaveReviewNote.trim() || undefined,
          substitute_user_id: subObj?.id ?? null,
          substitute_name: subObj?.full_name ?? null,
          substitute_expires_time: subExpiresTime,
          generate_access_code: decision === 'APPROVED' && Boolean(subObj?.id)
        })
      });
      setReviewLeaveTarget(null);
      setSubUserId('');
      setLeaveReviewNote('');
      setToast(
        decision === 'APPROVED' && subObj
          ? `Approved & temp code sent to ${subObj.full_name}'s 🔔 Bell (valid until ${subExpiresTime})`
          : decision === 'APPROVED'
            ? 'Leave request approved'
            : 'Leave request rejected'
      );
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const decideUnlock = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/attendance/unlock-requests/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
      setToast(decision === 'APPROVED' ? 'Class roll unlocked' : 'Unlock request rejected');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const unblockScan = async (id: string) => {
    try {
      await apiRequest(`/api/v1/scanner/blocks/${id}/unblock`, { method: 'POST', body: '{}' });
      setToast('QR cooldown unblocked & logged');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const markAllRead = async () => {
    if (!activeInstitution) return;
    try {
      await apiRequest('/api/v1/alerts/mark-read', {
        method: 'POST',
        body: JSON.stringify({ institution_id: activeInstitution.id })
      });
      setToast('All alerts marked read');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const sendNotice = async () => {
    if (!activeInstitution || !noticeTitle.trim() || !noticeBody.trim()) {
      setErr('Please enter both notice title and message.');
      return;
    }
    setSendingNotice(true);
    try {
      await apiRequest('/api/v1/notices', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          title: noticeTitle.trim(),
          body: noticeBody.trim(),
          audience: noticeAudience,
          priority: 'IMPORTANT'
        })
      });
      setNoticeTitle('');
      setNoticeBody('');
      setToast('Notice published to campus board');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSendingNotice(false);
    }
  };

  return (
    <AppShell
      title="Principal Command Center"
      subtitle={activeInstitution ? `${activeInstitution.name} · Live approvals, attendance, alerts & notices` : 'Loading campus...'}
      headerRight={<Button label="Refresh" variant="outline" onPress={loadAll} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading || !overview ? (
        <LoadingView label="Loading campus overview..." />
      ) : (
        <View style={{ gap: 16 }}>
          {/* KPI Summary Grid */}
          <View style={styles.kpiRow}>
            <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
              <Text style={styles.kpiLbl}>Present Today</Text>
              <Text style={[styles.kpiVal, { color: '#166534' }]}>{formatNumber(overview.attendance.present_today)}</Text>
              <Text style={styles.kpiSub}>of {formatNumber(overview.people.total_students)} students</Text>
            </Card>
            <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
              <Text style={styles.kpiLbl}>Late Arrivals</Text>
              <Text style={[styles.kpiVal, { color: '#C2410C' }]}>{formatNumber(overview.attendance.late_today)}</Text>
              <Text style={styles.kpiSub}>Exited: {formatNumber(overview.attendance.exited_today)}</Text>
            </Card>
            <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
              <Text style={styles.kpiLbl}>Pending Approvals</Text>
              <Text style={[styles.kpiVal, { color: theme.primary }]}>
                {formatNumber(passes.length + leaves.length + unlocks.length)}
              </Text>
              <Text style={styles.kpiSub}>{passes.length} passes · {leaves.length} leave · {unlocks.length} unlock</Text>
            </Card>
            <Card style={[styles.kpiCard, isPhone && { flexBasis: '46%', minWidth: 140 }]}>
              <Text style={styles.kpiLbl}>Alerts / Unreturned</Text>
              <Text style={[styles.kpiVal, { color: '#B91C1C' }]}>{formatNumber(overview.alerts.unread_alerts)}</Text>
              <Text style={styles.kpiSub}>{formatNumber(overview.tempPasses.unreturned_temp_passes)} temp pass out</Text>
            </Card>
          </View>

          {/* Quick Jump Strip */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button label="Class Attendance" variant="outline" onPress={() => router.push(`${base}/teacher` as any)} />
            <Button label="All Gate Passes" variant="outline" onPress={() => router.push(`${base}/passes` as any)} />
            <Button label="Leave & Substitutes" variant="outline" onPress={() => router.push(`${base}/leave` as any)} />
            <Button label="Reports & Exports" variant="outline" onPress={() => router.push(`${base}/reports` as any)} />
            <Button label="Bus & Transport" variant="outline" onPress={() => router.push(`${base}/transport` as any)} />
          </View>

          {/* Pending Gate Pass Approvals */}
          <Card>
            <Text style={styles.secTitle}>Pending Gate Pass Approvals ({passes.length})</Text>
            {passes.length === 0 ? (
              <Text style={styles.emptyTxt}>No gate passes waiting for approval.</Text>
            ) : (
              passes.map((p) => (
                <View key={p.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {p.person_name} ({p.unique_id}) · {formatStatusLabel(p.pass_type)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569', marginTop: 2 }}>{p.reason}</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                      Requested by {p.requested_by_name} · Exit {new Date(p.requested_exit_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </Text>
                  </View>
                  <Badge label={formatStatusLabel(p.status)} color="#D97706" />
                  {hasPermission('passes.approve_final') ? (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Button label="Approve" variant="accent" onPress={() => decidePass(p.id, 'APPROVE_FINAL')} />
                      <Button label="Reject" variant="danger" onPress={() => decidePass(p.id, 'REJECT')} />
                    </View>
                  ) : null}
                </View>
              ))
            )}
          </Card>

          {/* Pending Staff Leave Approvals */}
          <Card>
            <Text style={styles.secTitle}>Pending Staff Leave Requests ({leaves.length})</Text>
            {leaves.length === 0 ? (
              <Text style={styles.emptyTxt}>No pending staff leave requests.</Text>
            ) : (
              leaves.map((l) => (
                <View key={l.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {l.applicant_name}{l.class_section ? ` (${l.class_section})` : ''} · {formatStatusLabel(l.leave_type)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569', marginTop: 2 }}>
                      {formatDate(l.start_date)} to {formatDate(l.end_date)} — {l.reason}
                    </Text>
                    {l.substitute_note ? (
                      <Text style={{ fontSize: 11.5, color: '#0D9488', marginTop: 2 }}>
                        Suggested handover: {l.substitute_note}
                      </Text>
                    ) : null}
                    {!l.advance_notice_ok ? (
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#B91C1C', marginTop: 2 }}>
                        ⚠ Submitted below advance notice window
                      </Text>
                    ) : null}
                  </View>
                  {hasPermission('leave.approve') ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      <Button label="Assign Sub / Review" variant="outline" onPress={() => setReviewLeaveTarget(l)} />
                      <Button label="Approve" variant="accent" onPress={() => decideLeave(l.id, 'APPROVED')} />
                      <Button label="Reject" variant="danger" onPress={() => decideLeave(l.id, 'REJECTED')} />
                    </View>
                  ) : null}
                </View>
              ))
            )}
            {reviewLeaveTarget ? (
              <View style={{ marginTop: 12, padding: 12, borderRadius: 10, borderWidth: 1.5, borderColor: theme.accent, backgroundColor: '#F0FDFA', gap: 8 }}>
                <Text style={{ fontWeight: '800', color: '#0F2747' }}>
                  Review &amp; Assign Substitute for {reviewLeaveTarget.applicant_name}
                  {reviewLeaveTarget.class_section ? ` (${reviewLeaveTarget.class_section})` : ''}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {staff.map((s) => (
                    <Button
                      key={s.id}
                      label={s.full_name}
                      variant={subUserId === s.id ? 'accent' : 'outline'}
                      onPress={() => setSubUserId(s.id)}
                    />
                  ))}
                </View>
                <ClockTimePicker label="Temp Substitute Code Valid Until" value={subExpiresTime} onChange={setSubExpiresTime} />
                <FormField label="Optional Approval / Rejection Note" value={leaveReviewNote} onChangeText={setLeaveReviewNote} placeholder="e.g. Confirmed substitute for today" />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button label="Confirm Approve" variant="accent" onPress={() => decideLeave(reviewLeaveTarget.id, 'APPROVED')} />
                  <Button label="Reject with Note" variant="danger" onPress={() => decideLeave(reviewLeaveTarget.id, 'REJECTED')} />
                  <Button label="Cancel" variant="outline" onPress={() => setReviewLeaveTarget(null)} />
                </View>
              </View>
            ) : null}
          </Card>

          {/* Locked Roll Unlock Requests */}
          <Card>
            <Text style={styles.secTitle}>Class Roll Unlock Requests ({unlocks.length})</Text>
            {unlocks.length === 0 ? (
              <Text style={styles.emptyTxt}>No locked roll unlock requests right now.</Text>
            ) : (
              unlocks.map((u) => (
                <View key={u.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {u.class_section} ({u.period_label}) · {formatDate(u.roll_date)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>
                      By {u.requested_by_name}: {u.reason}
                    </Text>
                  </View>
                  {hasPermission('attendance.unlock') ? (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Button label="Unlock" variant="accent" onPress={() => decideUnlock(u.id, 'APPROVED')} />
                      <Button label="Reject" variant="danger" onPress={() => decideUnlock(u.id, 'REJECTED')} />
                    </View>
                  ) : null}
                </View>
              ))
            )}
          </Card>

          {/* Active Repeat-Scan Cooldown Blocks */}
          {scanBlocks.length > 0 ? (
            <Card style={{ borderColor: '#DC2626', borderWidth: 1.5 }}>
              <Text style={[styles.secTitle, { color: '#991B1B' }]}>⛔ Blocked Repeat QR Scans ({scanBlocks.length})</Text>
              {scanBlocks.map((b: any) => (
                <View key={b.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <Text style={{ fontWeight: '800', color: '#991B1B' }}>
                      {b.person_label} · {b.gate_name} ({b.scan_count} scans)
                    </Text>
                    <Text style={{ fontSize: 12, color: '#7F1D1D' }}>
                      Blocked until {new Date(b.block_until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · {b.report_status}
                    </Text>
                  </View>
                  <Button label="Unblock / Override" variant="outline" onPress={() => unblockScan(b.id)} />
                </View>
              ))}
            </Card>
          ) : null}

          {/* Live Bus GPS Snapshot (Unit-Scoped) */}
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>🚌 Live Bus GPS ({busRoutes.length} active)</Text>
              <Button label="Open Transport →" variant="outline" onPress={() => router.push(`${base}/transport` as any)} />
            </View>
            {busRoutes.length === 0 ? (
              <Text style={styles.emptyTxt}>No active bus routes configured for {activeInstitution?.name ?? 'this unit'}.</Text>
            ) : (
              busRoutes.slice(0, 2).map((rt: any) => (
                <View key={rt.id} style={{ marginBottom: 10 }}>
                  <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13, marginBottom: 4 }}>
                    {rt.route_code} — {rt.route_name} ({formatStatusLabel(rt.status)})
                  </Text>
                  <LiveBusMap
                    routeCode={rt.route_code}
                    routeName={rt.route_name}
                    lat={rt.last_lat}
                    lng={rt.last_lng}
                    speedKmph={rt.last_speed_kmph}
                    updatedAt={rt.gps_updated_at}
                    isLive={Boolean(rt.gps_sharing_active)}
                    height={160}
                  />
                </View>
              ))
            )}
          </Card>

          {/* Live Alerts Inbox */}
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={styles.secTitle}>Recent Alerts ({formatNumber(overview.alerts.unread_alerts)} unread)</Text>
              <Button label="Mark All Read" variant="outline" onPress={markAllRead} />
            </View>
            {(overview.recentAlerts ?? []).length === 0 ? (
              <Text style={styles.emptyTxt}>No campus alerts yet.</Text>
            ) : (
              overview.recentAlerts.map((a: any) => (
                <View key={a.id} style={[styles.rowItem, !a.is_read && { backgroundColor: '#FFF7ED', paddingHorizontal: 10, borderRadius: 8 }]}>
                  <View style={{ flex: 1, minWidth: 190 }}>
                    <Text style={{ fontWeight: '800', color: a.severity === 'CRITICAL' ? '#991B1B' : '#0F172A' }}>
                      {a.title}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#475569' }}>{a.message}</Text>
                  </View>
                  <Badge label={a.severity} color={a.severity === 'CRITICAL' ? '#DC2626' : '#D97706'} />
                </View>
              ))
            )}
          </Card>

          {/* Quick Campus Notice Broadcast */}
          {hasPermission('notices.send') ? (
            <Card>
              <Text style={styles.secTitle}>Broadcast Quick Notice</Text>
              <FormField label="Notice Title" required value={noticeTitle} onChangeText={setNoticeTitle} placeholder="e.g. Early Dismissal Today" />
              <FormField label="Message" required value={noticeBody} onChangeText={setNoticeBody} placeholder="Write announcement details..." multiline />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {(['ALL', 'PARENTS', 'STAFF'] as const).map((aud) => (
                  <Button
                    key={aud}
                    label={`Audience: ${formatStatusLabel(aud)}`}
                    variant={noticeAudience === aud ? 'accent' : 'outline'}
                    onPress={() => setNoticeAudience(aud)}
                  />
                ))}
              </View>
              <Button label="Publish Notice" variant="primary" loading={sendingNotice} onPress={sendNotice} />
            </Card>
          ) : null}
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  kpiCard: { flex: 1, minWidth: 180 },
  kpiLbl: { fontSize: 11.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  kpiVal: { fontSize: 28, fontWeight: '900', marginTop: 4 },
  kpiSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  emptyTxt: { fontSize: 13, color: '#64748B', paddingVertical: 6 },
  rowItem: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  }
});
