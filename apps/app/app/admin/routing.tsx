import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { WORKFLOW_TYPES } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

const WORKFLOW_LABELS: Record<string, string> = {
  GATE_PASS_CLASS: 'Class-Level Gate Pass Pre-Check (Optional)',
  GATE_PASS_FINAL: 'Gate Pass & Early Exit Final Approval',
  GATE_PASS_EMERGENCY: 'Emergency Gate Exit Override',
  STAFF_LEAVE: 'Staff Leave & Substitute Teacher Assignment',
  HALF_DAY_LEAVE: 'Half-Day / Short Leave Approval',
  ATTENDANCE_UNLOCK: 'Locked Attendance Unlock & Substitute Temp Code',
  TEMP_CARD_ISSUE: 'Temporary ID & Forgotten Card Issuance'
};

interface EditableRoute {
  workflow_type: (typeof WORKFLOW_TYPES)[number];
  step_order: number;
  approver_mode: 'ANY_ONE' | 'ALL';
  approver_role_id: string | null;
  backup_role_id: string | null;
  is_active: boolean;
}

export default function RoutingScreen() {
  const { activeInstitution, hasPermission, user, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const [approvals, setApprovals] = useState<EditableRoute[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [pendingLeaves, setPendingLeaves] = useState<any[]>([]);
  const [pendingPasses, setPendingPasses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingRoutes, setSavingRoutes] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [wfCaps, setWfCaps] = useState<{ canApprovePasses: boolean; canApproveLeaves: boolean }>({
    canApprovePasses: false,
    canApproveLeaves: false
  });

  const canManageRouting = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || hasPermission('routing.manage'));
  const canApprovePass = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || hasPermission('passes.approve_final') || wfCaps.canApprovePasses);
  const canApproveLeave = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || hasPermission('leave.approve') || wfCaps.canApproveLeaves);

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = `?institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [ap, al, rl, lv, gp, caps] = await Promise.all([
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/approval-routes`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/alert-routes`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/roles${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/leaves${qs}&status=PENDING_PRINCIPAL`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/gate-passes${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/me/workflow-capabilities${qs}`).catch(() => null)
      ]);
      if (caps) {
        setWfCaps({
          canApprovePasses: Boolean(caps.canApprovePasses),
          canApproveLeaves: Boolean(caps.canApproveLeaves)
        });
      }
      const existing: any[] = ap.items ?? [];
      const merged: EditableRoute[] = WORKFLOW_TYPES.map((wf, idx) => {
        const match = existing.find((x) => x.workflow_type === wf);
        return {
          workflow_type: wf,
          step_order: match?.step_order ?? idx + 1,
          approver_mode: match?.approver_mode === 'ALL' ? 'ALL' : 'ANY_ONE',
          approver_role_id: match?.approver_role_id ?? null,
          backup_role_id: match?.backup_role_id ?? null,
          is_active: match?.is_active ?? true
        };
      });
      setApprovals(merged);
      setAlerts(al.items ?? []);
      setRoles((rl.items ?? []).filter((r: any) => r.is_active !== false));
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

  const updateRouteField = (
    wf: (typeof WORKFLOW_TYPES)[number],
    patch: Partial<EditableRoute>
  ) => {
    setApprovals((cur) => cur.map((r) => (r.workflow_type === wf ? { ...r, ...patch } : r)));
  };

  const saveApprovalRoutes = async () => {
    if (!activeInstitution) return;
    setSavingRoutes(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/approval-routes`, {
        method: 'PUT',
        body: JSON.stringify({
          routes: approvals.map((r) => ({
            workflow_type: r.workflow_type,
            step_order: r.step_order,
            approver_mode: r.approver_mode,
            approver_role_id: r.approver_role_id,
            backup_role_id: r.backup_role_id,
            is_active: r.is_active
          }))
        })
      });
      setToast('Approval routing saved & enforced across all roles!');
      await loadAll();
    } catch (e: any) {
      setErr(e.message || 'Failed to save approval routing');
    } finally {
      setSavingRoutes(false);
    }
  };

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

  const roleName = (id: string | null) => roles.find((r) => r.id === id)?.name ?? 'Unassigned (Default Admin/Principal)';

  return (
    <AppShell
      title="Approval & Alert Routing"
      subtitle="Admin decides which roles approve early exit passes, staff leaves, attendance unlocks & alerts"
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
              <Text style={{ color: '#64748B', fontSize: 13 }}>No staff leave requests waiting for approval.</Text>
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
                  <Badge label="Pending Approval" color="#D97706" />
                  {canApproveLeave ? (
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
                  {canApprovePass ? (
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text }}>
                  Configure Approval Authority (By Role)
                </Text>
                <Text style={{ fontSize: 12, color: theme.mutedText }}>
                  Pick which campus role approves each request type instead of hardcoding. Selected roles gain live approval buttons &amp; backend authority immediately.
                </Text>
              </View>
              {canManageRouting ? (
                <Button label={savingRoutes ? 'Saving...' : 'Save Approval Routing'} variant="accent" loading={savingRoutes} onPress={saveApprovalRoutes} />
              ) : null}
            </View>

            {approvals.map((a) => (
              <View key={a.workflow_type} style={{ paddingVertical: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontWeight: '800', color: theme.text, fontSize: 14 }}>
                      {WORKFLOW_LABELS[a.workflow_type] ?? formatStatusLabel(a.workflow_type)}
                    </Text>
                    <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                      Primary: {roleName(a.approver_role_id)} · Backup: {roleName(a.backup_role_id)}
                    </Text>
                  </View>
                  {canManageRouting ? (
                    <Pressable
                      onPress={() => updateRouteField(a.workflow_type, { is_active: !a.is_active })}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: a.is_active ? '#0D9488' : '#CBD5E1',
                        backgroundColor: a.is_active ? '#F0FDFA' : '#F8FAFC'
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: a.is_active ? '#0F766E' : '#64748B' }}>
                        {a.is_active ? '✓ Active' : 'Disabled'}
                      </Text>
                    </Pressable>
                  ) : (
                    <Badge label={a.is_active ? 'Active' : 'Disabled'} color={a.is_active ? '#0D9488' : '#64748B'} />
                  )}
                </View>

                {canManageRouting ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569' }}>Primary Approver Role:</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      <Pressable
                        onPress={() => updateRouteField(a.workflow_type, { approver_role_id: null })}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: a.approver_role_id === null ? theme.primary : '#CBD5E1',
                          backgroundColor: a.approver_role_id === null ? theme.primary : '#FFFFFF'
                        }}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '700', color: a.approver_role_id === null ? '#FFFFFF' : '#334155' }}>
                          Default Admin / Principal
                        </Text>
                      </Pressable>
                      {roles.map((r) => {
                        const on = a.approver_role_id === r.id;
                        return (
                          <Pressable
                            key={`pri-${a.workflow_type}-${r.id}`}
                            onPress={() => updateRouteField(a.workflow_type, { approver_role_id: r.id })}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 999,
                              borderWidth: 1,
                              borderColor: on ? '#0D9488' : '#CBD5E1',
                              backgroundColor: on ? '#0D9488' : '#FFFFFF'
                            }}
                          >
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: on ? '#FFFFFF' : '#334155' }}>
                              {r.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569', marginTop: 2 }}>Backup Approver Role (Optional):</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      <Pressable
                        onPress={() => updateRouteField(a.workflow_type, { backup_role_id: null })}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: a.backup_role_id === null ? '#475569' : '#CBD5E1',
                          backgroundColor: a.backup_role_id === null ? '#475569' : '#FFFFFF'
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: a.backup_role_id === null ? '#FFFFFF' : '#334155' }}>
                          None
                        </Text>
                      </Pressable>
                      {roles.map((r) => {
                        const on = a.backup_role_id === r.id;
                        return (
                          <Pressable
                            key={`bak-${a.workflow_type}-${r.id}`}
                            onPress={() => updateRouteField(a.workflow_type, { backup_role_id: r.id })}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 999,
                              borderWidth: 1,
                              borderColor: on ? '#7C3AED' : '#CBD5E1',
                              backgroundColor: on ? '#7C3AED' : '#FFFFFF'
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '700', color: on ? '#FFFFFF' : '#334155' }}>
                              {r.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}
              </View>
            ))}

            {canManageRouting ? (
              <View style={{ marginTop: 10 }}>
                <Button label={savingRoutes ? 'Saving...' : 'Save Approval Routing'} variant="accent" loading={savingRoutes} onPress={saveApprovalRoutes} />
              </View>
            ) : null}
          </Card>

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 10 }}>Alert Routing</Text>
            {alerts.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No custom alert rules yet.</Text>
            ) : (
              alerts.map((a) => (
                <View key={a.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontWeight: '700', color: theme.text }}>{a.alert_type}</Text>
                  <Text style={{ color: theme.mutedText, fontSize: 13, marginTop: 4 }}>
                    Recipient: {roleName(a.recipient_role_id)} · Channels: {(a.channels ?? []).join(', ')}
                  </Text>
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
