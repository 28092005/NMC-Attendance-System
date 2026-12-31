import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

export default function RoutingScreen() {
  const { activeInstitution, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const [approvals, setApprovals] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [pendingLeaves, setPendingLeaves] = useState<any[]>([]);
  const [pendingPasses, setPendingPasses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [ap, al, rl, lv, gp] = await Promise.all([
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/approval-routes`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/alert-routes`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/roles${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/leaves${qs}&status=PENDING_PRINCIPAL`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/gate-passes${qs}`).catch(() => ({ items: [] }))
      ]);
      setApprovals(ap.items ?? []);
      setAlerts(al.items ?? []);
      setRoles(rl.items ?? []);
      setPendingLeaves(lv.items ?? []);
      setPendingPasses((gp.items ?? []).filter((p: any) => p.status === 'PENDING_CLASS' || p.status === 'PENDING_FINAL'));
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

  const decideLeave = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/leaves/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
      setToast(`Leave ${formatStatusLabel(decision)}`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const decidePass = async (id: string, action: 'APPROVE_FINAL' | 'REJECT') => {
    try {
      await apiRequest(`/api/v1/gate-passes/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
      setToast(`Gate pass ${action === 'APPROVE_FINAL' ? 'approved' : 'rejected'}`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const roleName = (id: string | null) => roles.find((r) => r.id === id)?.name ?? 'Unassigned';

  return (
    <AppShell
      title="Approval & Alert Routing"
      subtitle="Live pending Principal approvals + configurable primary & backup routing chains"
      headerRight={<Button label="Refresh" variant="outline" onPress={loadAll} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747', marginBottom: 10 }}>
              Pending Staff Leave Approvals ({pendingLeaves.length})
            </Text>
            {pendingLeaves.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No staff leave requests waiting for Principal approval.</Text>
            ) : (
              pendingLeaves.map((l) => (
                <View key={l.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {l.applicant_name}{l.class_section ? ` (${l.class_section})` : ''} · {formatStatusLabel(l.leave_type)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>
                      {formatDate(l.start_date)} to {formatDate(l.end_date)} — {l.reason}
                    </Text>
                  </View>
                  <Badge label="Pending Principal" color="#D97706" />
                  {hasPermission('leave.approve') ? (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Button label="Approve" variant="accent" onPress={() => decideLeave(l.id, 'APPROVED')} />
                      <Button label="Reject" variant="danger" onPress={() => decideLeave(l.id, 'REJECTED')} />
                    </View>
                  ) : null}
                </View>
              ))
            )}
          </Card>

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747', marginBottom: 10 }}>
              Pending Gate Pass Approvals ({pendingPasses.length})
            </Text>
            {pendingPasses.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No gate pass requests waiting for approval.</Text>
            ) : (
              pendingPasses.map((p) => (
                <View key={p.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                      {p.person_name} ({p.unique_id}) · {formatStatusLabel(p.pass_type)}
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>{p.reason}</Text>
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

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 10 }}>Approval Chains</Text>
            {approvals.map((a) => (
              <View key={a.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Badge label={`Step ${a.step_order}`} color={theme.primary} />
                  <Text style={{ fontWeight: '700', color: theme.text }}>{a.workflow_type}</Text>
                  <Badge label={a.approver_mode} color={theme.accent} />
                </View>
                <Text style={{ color: theme.mutedText, fontSize: 13, marginTop: 4 }}>
                  Primary: {roleName(a.approver_role_id)} · Backup: {roleName(a.backup_role_id)}
                </Text>
              </View>
            ))}
          </Card>

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 10 }}>Alert Routing</Text>
            {alerts.map((a) => (
              <View key={a.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                <Text style={{ fontWeight: '700', color: theme.text }}>{a.alert_type}</Text>
                <Text style={{ color: theme.mutedText, fontSize: 13, marginTop: 4 }}>
                  Recipient: {roleName(a.recipient_role_id)} · Channels: {(a.channels ?? []).join(', ')}
                </Text>
              </View>
            ))}
          </Card>
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
