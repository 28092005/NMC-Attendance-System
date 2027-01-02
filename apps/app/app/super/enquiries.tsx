import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { SuperFlowGuide } from '@/components/SuperFlowGuide';
import { Badge, Banner, Button, Card, LoadingView, Toast } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

const ENQ_STATUSES = [
  { key: 'NEW', label: 'New', color: '#4F46E5' },
  { key: 'CONTACTED', label: 'Contacted', color: '#0284C7' },
  { key: 'ONBOARD', label: 'Onboard', color: '#16A34A' },
  { key: 'NOT_INTERESTED', label: 'Not Interested', color: '#64748B' }
] as const;

const DEMO_STATUSES = [
  { key: 'NEW', label: 'New', color: '#4F46E5' },
  { key: 'SCHEDULED', label: 'Scheduled', color: '#0284C7' },
  { key: 'COMPLETED', label: 'Completed', color: '#0F2747' },
  { key: 'ACCEPTED', label: 'Accepted', color: '#16A34A' },
  { key: 'DECLINED', label: 'Declined', color: '#DC2626' },
  { key: 'ONBOARD', label: 'Onboard', color: '#0D9488' }
] as const;

function enqColor(status: string): string {
  return ENQ_STATUSES.find((s) => s.key === status)?.color ?? '#0F2747';
}

function enqLabel(status: string): string {
  return ENQ_STATUSES.find((s) => s.key === status)?.label ?? status;
}

function demoColor(status: string): string {
  return DEMO_STATUSES.find((s) => s.key === status)?.color ?? '#0F2747';
}

function demoBadgeLabel(status: string): string {
  if (status === 'ACCEPTED') return 'PLAN ACCEPTED';
  if (status === 'DECLINED') return 'PLAN DECLINED';
  return DEMO_STATUSES.find((s) => s.key === status)?.label?.toUpperCase() ?? status;
}

export default function SuperEnquiriesScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const [enquiries, setEnquiries] = useState<any[]>([]);
  const [demos, setDemos] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [e, d] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/v1/super/enquiries'),
        apiRequest<{ items: any[] }>('/api/v1/super/demos')
      ]);
      setEnquiries(e.items);
      setDemos(d.items);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const navigateToOnboard = (item: any) => {
    const addonCodes = Array.isArray(item.selected_addons)
      ? item.selected_addons.map((a: any) => (typeof a === 'string' ? a : a?.code)).filter(Boolean)
      : [];
    const qs = new URLSearchParams({
      org: item.organization_name ?? '',
      name: item.name ?? '',
      email: item.email ?? '',
      phone: item.phone ?? '',
      ...(item.plan_interest_code ? { plan: item.plan_interest_code } : {}),
      ...(item.onboarding_mode ? { mode: item.onboarding_mode } : {}),
      ...(addonCodes.length > 0 ? { addons: addonCodes.join(',') } : {})
    });
    router.push(`/super/onboard?${qs.toString()}` as any);
  };

  const handleEnqAction = async (e: any, status: string) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/enquiries/${e.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      if (status === 'ONBOARD') {
        navigateToOnboard(e);
        return;
      }
      setToast(`Enquiry marked ${enqLabel(status)}`);
      await load();
    } catch (ex: any) {
      setErr(ex.message);
    }
  };

  const handleDemoAction = async (d: any, status: string) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/demos/${d.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      });
      if (status === 'ONBOARD') {
        navigateToOnboard(d);
        return;
      }
      setToast(`Demo request marked ${demoBadgeLabel(status)}`);
      await load();
    } catch (ex: any) {
      setErr(ex.message);
    }
  };

  return (
    <AppShell
      title="Enquiries & Demo Requests"
      subtitle="Track sales enquiries (New / Contacted / Onboard / Not Interested) and post-demo decisions (Accepted / Declined)"
      headerRight={<Button label="Refresh" variant="outline" onPress={load} />}
    >
      <SuperFlowGuide current="enquiries" />
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          <Card>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.primary, marginBottom: 10 }}>
              Sales Enquiries ({enquiries.length})
            </Text>
            {enquiries.length === 0 ? (
              <Text style={{ color: theme.mutedText }}>No enquiries submitted yet.</Text>
            ) : (
              enquiries.map((e) => (
                <View key={e.id} style={styles.row}>
                  <View style={styles.rowTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>
                        {e.organization_name} — {e.name}
                      </Text>
                      <Text style={styles.rowMeta}>
                        {e.email} · {e.phone}
                      </Text>
                      {e.plan_interest_code ? (
                        <View style={{ marginTop: 4, alignSelf: 'flex-start' }}>
                          <Badge label={`🎯 Plan: ${e.plan_interest_code}`} color="#0D9488" />
                        </View>
                      ) : null}
                      {e.message ? <Text style={styles.rowMsg}>{e.message}</Text> : null}
                    </View>
                    <Badge label={enqLabel(e.status).toUpperCase()} color={enqColor(e.status)} />
                  </View>

                  <View style={styles.btnRow}>
                    {ENQ_STATUSES.map((st) => {
                      const active = e.status === st.key;
                      return (
                        <Pressable
                          key={st.key}
                          onPress={() => handleEnqAction(e, st.key)}
                          style={[
                            styles.statusBtn,
                            active && { backgroundColor: st.color, borderColor: st.color },
                            st.key === 'ONBOARD' && !active && { borderColor: '#16A34A', backgroundColor: '#F0FDF4' }
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusTxt,
                              active && { color: '#FFFFFF' },
                              st.key === 'ONBOARD' && !active && { color: '#166534' }
                            ]}
                          >
                            {st.key === 'ONBOARD' ? 'Onboard →' : st.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))
            )}
          </Card>

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '900', color: theme.primary, marginBottom: 4 }}>
              Demo Requests ({demos.length})
            </Text>
            <Text style={{ fontSize: 12, color: theme.mutedText, marginBottom: 10 }}>
              Mark Accepted when an organization agrees to the plan after the demo, or Declined if they opt out. Click Onboard to open the onboarding page pre-filled with their details.
            </Text>
            {demos.length === 0 ? (
              <Text style={{ color: theme.mutedText }}>No demo requests yet.</Text>
            ) : (
              demos.map((d) => (
                <View key={d.id} style={styles.row}>
                  <View style={styles.rowTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>
                        {d.organization_name} — {d.name}
                      </Text>
                      <Text style={styles.rowMeta}>
                        {d.email} · {d.phone} · Preferred: {String(d.preferred_date).slice(0, 10)} at {d.preferred_time}
                      </Text>
                      {d.plan_interest_code ? (
                        <View style={{ marginTop: 4, alignSelf: 'flex-start' }}>
                          <Badge label={`🎯 Demo Plan: ${d.plan_interest_code}`} color="#4F46E5" />
                        </View>
                      ) : null}
                      {d.notes ? <Text style={styles.rowMsg}>{d.notes}</Text> : null}
                    </View>
                    <Badge label={demoBadgeLabel(d.status)} color={demoColor(d.status)} />
                  </View>

                  <View style={styles.btnRow}>
                    {DEMO_STATUSES.map((st) => {
                      const active = d.status === st.key;
                      return (
                        <Pressable
                          key={st.key}
                          onPress={() => handleDemoAction(d, st.key)}
                          style={[
                            styles.statusBtn,
                            active && { backgroundColor: st.color, borderColor: st.color },
                            st.key === 'ACCEPTED' && !active && { borderColor: '#16A34A' },
                            st.key === 'DECLINED' && !active && { borderColor: '#DC2626' },
                            st.key === 'ONBOARD' && !active && { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusTxt,
                              active && { color: '#FFFFFF' },
                              st.key === 'ACCEPTED' && !active && { color: '#166534' },
                              st.key === 'DECLINED' && !active && { color: '#991B1B' },
                              st.key === 'ONBOARD' && !active && { color: '#0F766E' }
                            ]}
                          >
                            {st.key === 'ONBOARD' ? 'Onboard →' : st.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))
            )}
          </Card>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 14, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' },
  rowTitle: { fontWeight: '800', fontSize: 15, color: '#0F172A' },
  rowMeta: { fontSize: 13, color: '#475569', marginTop: 2 },
  rowMsg: { fontSize: 13, color: '#1E293B', marginTop: 6, lineHeight: 19 },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' },
  statusBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  statusTxt: { fontSize: 12, fontWeight: '700', color: '#334155' }
});
