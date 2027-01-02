import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ADDON_PACK_OPTIONS, PRODUCT_SKU_OPTIONS } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatBillingCycle, formatDate, formatNumber, formatStatusLabel, plural } from '@/utils/format';

export default function AdminDashboardScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isPhone = width < 700;
  const { tenant, activeInstitution, wsConnected, lastSettingsSyncAt, lastWsEvent, refreshInstitutions } = useAuth();
  const base = tenant?.slug ? `/${tenant.slug}` : '/admin';
  const { theme } = useTheme();
  const [billing, setBilling] = useState<any>(null);
  const [settingsMeta, setSettingsMeta] = useState<any>(null);
  const [pulse, setPulse] = useState<any>(null);
  const [rolesList, setRolesList] = useState<any[]>([]);
  const [selectedRoleKeys, setSelectedRoleKeys] = useState<string[]>([]);
  const [savingRoles, setSavingRoles] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retryingSync, setRetryingSync] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [b, p] = await Promise.all([
        apiRequest<any>('/api/v1/billing/current'),
        apiRequest<any>('/api/v1/dashboard/ops-pulse').catch(() => null)
      ]);
      setBilling(b);
      setPulse(p);
      if (activeInstitution) {
        const [s, r] = await Promise.all([
          apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/settings`).catch(() => ({ settings: null })),
          apiRequest<any>(`/api/v1/roles?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] }))
        ]);
        setSettingsMeta(s.settings);
        setRolesList(r.items ?? []);
        const unitMatch = (p?.units ?? []).find((u: any) => u.id === activeInstitution.id);
        setSelectedRoleKeys(Array.isArray(unitMatch?.dashboard_selected_roles) ? unitMatch.dashboard_selected_roles : []);
      }
    } catch {
      // graceful fallback for limited roles
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh dashboard ops pulse & Recent Audit Logs live on wallet / scan WS events
  useEffect(() => {
    if (!lastWsEvent) return;
    if (
      lastWsEvent.type === 'wallet.tx.created' ||
      lastWsEvent.type === 'wallet.balance.updated' ||
      lastWsEvent.type === 'wallet.status.changed' ||
      lastWsEvent.type === 'scan.recorded' ||
      lastWsEvent.type === 'alert.created'
    ) {
      void load();
    }
  }, [lastWsEvent?.timestamp]);

  const retrySync = async () => {
    setRetryingSync(true);
    try {
      await Promise.all([refreshInstitutions(), load()]);
      setToast('Dashboard & sync status refreshed!');
    } finally {
      setRetryingSync(false);
    }
  };

  const toggleDashboardRole = async (code: string) => {
    if (!activeInstitution) return;
    const next = selectedRoleKeys.includes(code)
      ? selectedRoleKeys.filter((k) => k !== code)
      : [...selectedRoleKeys, code];
    setSelectedRoleKeys(next);
    setSavingRoles(true);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/dashboard-roles`, {
        method: 'PUT',
        body: JSON.stringify({ role_keys: next })
      });
      setToast('Saved selected roles for this unit dashboard');
    } catch (e: any) {
      setToast(e.message || 'Could not save selected roles');
    } finally {
      setSavingRoles(false);
    }
  };

  const logoKey = activeInstitution?.branding?.logo_object_key ?? billing?.tenant?.logo_object_key ?? null;
  const logoUrl = logoKey ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(logoKey)}` : null;
  const skuInfo = PRODUCT_SKU_OPTIONS.find((s) => s.key === billing?.tenant?.product_sku);
  const addons = billing?.tenant?.addon_packs ?? {};
  const includedFeatures = (billing?.subscription?.features ?? []).filter((f: any) => f.is_included);

  const instUsed = Number(billing?.usage?.institutions ?? 0);
  const instLimit = billing?.subscription?.limits_snapshot?.max_institutions;
  const instOverLimit = instLimit != null && instUsed > Number(instLimit);

  const pendingTotal =
    Number(pulse?.pending?.gate_passes ?? 0) +
    Number(pulse?.pending?.leaves ?? 0) +
    Number(pulse?.pending?.unlocks ?? 0);

  return (
    <AppShell
      title="Campus Admin Dashboard"
      subtitle={activeInstitution ? `Active unit: ${activeInstitution.name}` : 'Multi-unit overview'}
    >
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 14 }}>
          {billing?.expiryWarning ? (
            <Banner
              tone="warning"
              message={`Plan expires in ${plural(billing.daysRemaining, 'day')}. ${billing.dataRetentionNote}`}
            />
          ) : null}

          {instOverLimit ? (
            <View style={styles.limitBanner}>
              <View style={{ flex: 1, minWidth: 200 }}>
                <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#991B1B' }}>
                  ⚠️ Institutions Limit Exceeded ({formatNumber(instUsed)} / {formatNumber(instLimit)})
                </Text>
                <Text style={{ fontSize: 12, color: '#7F1D1D', marginTop: 2 }}>
                  Your active campus count exceeds the current plan allowance. Upgrade to continue adding units.
                </Text>
              </View>
              <Button
                label="Upgrade in Plans & Billing →"
                variant="danger"
                onPress={() => router.push(`${base}/plans` as any)}
              />
            </View>
          ) : null}

          {/* Organization Welcome & Branding Banner */}
          <Card style={{ backgroundColor: theme.primary, borderColor: theme.primary }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
              {logoUrl ? (
                <Image
                  source={{ uri: logoUrl }}
                  style={{ width: isPhone ? 52 : 64, height: isPhone ? 52 : 64, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 2, borderColor: '#FFFFFF' }}
                  resizeMode="contain"
                />
              ) : (
                <View style={{ width: isPhone ? 52 : 64, height: isPhone ? 52 : 64, borderRadius: 12, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: isPhone ? 18 : 22 }}>
                    {(billing?.tenant?.display_name ?? tenant?.display_name ?? 'OR').slice(0, 2).toUpperCase()}
                  </Text>
                </View>
              )}
              <View style={{ flex: 1, minWidth: 180 }}>
                <Text style={{ color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.2 }}>
                  WELCOME TO YOUR ORGANIZATION PORTAL
                </Text>
                <Text style={{ color: '#FFFFFF', fontSize: isPhone ? 19 : 24, fontWeight: '900', marginTop: 2 }}>
                  {billing?.tenant?.display_name ?? tenant?.display_name ?? 'Your Campus'}
                </Text>
                <Text style={{ color: '#E2E8F0', fontSize: 12.5, marginTop: 2 }}>
                  {billing?.tenant?.tagline || 'Smart QR Attendance, Gate Safety, Hostel & Mess Management'}
                </Text>
              </View>
              <View style={{ gap: 6, flexDirection: isPhone ? 'row' : 'column', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {skuInfo ? <Badge label={skuInfo.label} color="#FCD34D" /> : null}
                <Badge label={billing?.subscription?.plan_name ?? 'No Plan'} color="#5EEAD4" />
              </View>
            </View>
          </Card>

          {/* Plan / Usage / Rules Version Summary */}
          <View style={styles.grid}>
            <Card style={[styles.statCard, isPhone && { minWidth: '100%' }]}>
              <Text style={{ color: theme.mutedText, fontSize: 13 }}>Current Plan (From Super Admin)</Text>
              <Text style={{ color: theme.primary, fontSize: 20, fontWeight: '900', marginTop: 4 }}>
                {billing?.subscription?.plan_name ?? 'No Plan'}
              </Text>
              <Text style={{ color: theme.mutedText, fontSize: 12, marginTop: 3 }}>
                Cycle: {formatBillingCycle(billing?.subscription?.billing_cycle, billing?.subscription?.starts_at, billing?.subscription?.expires_at, billing?.daysRemaining)} ·{' '}
                {billing?.subscription?.expires_at ? `Ends ${formatDate(billing.subscription.expires_at)}` : '—'}
              </Text>
              <View style={{ marginTop: 8 }}>
                <Badge
                  label={`${formatStatusLabel(billing?.subscription?.status)} · ${plural(billing?.daysRemaining ?? 0, 'day')} left`}
                  color={billing?.inGracePeriod ? '#EA580C' : billing?.subscription?.status === 'ACTIVE' ? '#16A34A' : '#D97706'}
                />
              </View>
            </Card>

            <Card style={[styles.statCard, isPhone && { minWidth: '100%' }]}>
              <Text style={{ color: theme.mutedText, fontSize: 13 }}>Active Usage vs Limits</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8 }}>
                <Text style={{ color: instOverLimit ? '#DC2626' : theme.text, fontSize: 14, fontWeight: '700' }}>
                  Institutions: {formatNumber(instUsed)} / {instLimit != null ? formatNumber(instLimit) : '—'}
                </Text>
                {instOverLimit ? (
                  <Pressable onPress={() => router.push(`${base}/plans` as any)}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#DC2626', textDecorationLine: 'underline' }}>
                      Upgrade →
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600', marginTop: 4 }}>
                Staff / Admins: {formatNumber(billing?.usage?.staff ?? 0)} / {billing?.subscription?.limits_snapshot?.max_staff != null ? formatNumber(billing.subscription.limits_snapshot.max_staff) : '—'}
              </Text>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600', marginTop: 4 }}>
                Devices: {formatNumber(billing?.usage?.devices ?? 0)} / {billing?.subscription?.limits_snapshot?.max_devices != null ? formatNumber(billing.subscription.limits_snapshot.max_devices) : '—'}
              </Text>
            </Card>

            <Card style={[styles.statCard, isPhone && { minWidth: '100%' }]}>
              <Text style={{ color: theme.mutedText, fontSize: 13 }}>Active Rules Version</Text>
              <Text style={{ color: theme.accent, fontSize: 22, fontWeight: '900', marginTop: 4 }}>
                v{settingsMeta?.version ?? '-'}
              </Text>
              <Text style={{ color: theme.mutedText, fontSize: 12, marginTop: 6 }}>
                Updated by: {settingsMeta?.updated_by_name ?? '—'}
              </Text>
              <Text style={{ color: theme.mutedText, fontSize: 12 }}>
                Last synced: {lastSettingsSyncAt ? new Date(lastSettingsSyncAt).toLocaleTimeString() : 'Live'}
              </Text>
            </Card>
          </View>

          {/* Package Features & Add-on Packs */}
          <Card>
            <Text style={{ fontSize: 16, fontWeight: '800', color: theme.text, marginBottom: 8 }}>
              Enabled Package Features &amp; Add-ons ({includedFeatures.length} active)
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {includedFeatures.map((f: any) => (
                <Badge key={f.key} label={`✓ ${f.name}`} color="#166534" />
              ))}
              {ADDON_PACK_OPTIONS.filter((a) => addons[a.key]).map((a) => (
                <Badge key={a.key} label={`+ ${a.label}`} color={theme.accent} />
              ))}
            </View>
            <Button label="View Full Package Details" variant="outline" onPress={() => router.push(`${base}/plans` as any)} />
          </Card>

          {/* COMPACT OPERATIONAL WIDGETS (replaces duplicate Role Dashboards & Modules grid) */}
          <View style={styles.grid}>
            {/* (1) Today's Attendance & QR Pulse comparing units */}
            <Card style={[styles.statCard, { minWidth: isPhone ? '100%' : 290, flex: 1.4 }]}>
              <Text style={styles.widgetTitle}>📊 Today&apos;s Attendance &amp; QR Pulse</Text>
              {(pulse?.units ?? []).length === 0 ? (
                <Text style={styles.muted}>No active campus units yet.</Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {(pulse?.units ?? []).map((u: any) => (
                    <View key={u.id} style={styles.unitPulseRow}>
                      <View style={{ flex: 1, minWidth: 130 }}>
                        <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13 }}>{u.name}</Text>
                        <Text style={{ fontSize: 11, color: '#64748B' }}>{u.unit_type.replace('_', ' ')}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                        <Badge label={`Present: ${formatNumber(u.present_today)}/${formatNumber(u.total_students)}`} color="#166534" />
                        <Badge label={`QR: ${formatNumber(u.scans_today)}`} color="#0F2747" />
                        {Number(u.late_today) > 0 ? <Badge label={`Late: ${formatNumber(u.late_today)}`} color="#C2410C" /> : null}
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </Card>

            {/* (2) Pending Approvals & Gate Passes */}
            <Card style={[styles.statCard, { minWidth: isPhone ? '100%' : 240 }]}>
              <Text style={styles.widgetTitle}>⏳ Pending Approvals ({formatNumber(pendingTotal)})</Text>
              <View style={{ gap: 8 }}>
                <Pressable style={styles.linkRow} onPress={() => router.push(`${base}/staff-attendance` as any)}>
                  <Text style={styles.linkTxt}>Student Leave / Gate Passes</Text>
                  <Badge label={String(pulse?.pending?.gate_passes ?? 0)} color="#D97706" />
                </Pressable>
                <Pressable style={styles.linkRow} onPress={() => router.push(`${base}/leave` as any)}>
                  <Text style={styles.linkTxt}>Staff Leave Requests</Text>
                  <Badge label={String(pulse?.pending?.leaves ?? 0)} color="#0F2747" />
                </Pressable>
                <Pressable style={styles.linkRow} onPress={() => router.push(`${base}/staff-attendance` as any)}>
                  <Text style={styles.linkTxt}>Roll Unlock / Alerts</Text>
                  <Badge label={String(pulse?.pending?.unlocks ?? 0)} color="#0D9488" />
                </Pressable>
                {Number(pulse?.pending?.scan_blocks ?? 0) > 0 ? (
                  <Pressable style={styles.linkRow} onPress={() => router.push(`${base}/staff-attendance` as any)}>
                    <Text style={[styles.linkTxt, { color: '#991B1B' }]}>Blocked Repeat QR Scans</Text>
                    <Badge label={String(pulse.pending.scan_blocks)} color="#DC2626" />
                  </Pressable>
                ) : null}
              </View>
            </Card>

            {/* (3) Sync & Offline Queue Status */}
            <Card style={[styles.statCard, { minWidth: isPhone ? '100%' : 220 }]}>
              <Text style={styles.widgetTitle}>🔄 Sync &amp; Offline Queue</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                <Badge label={wsConnected ? 'Live WS Connected' : 'Offline / Reconnecting'} color={wsConnected ? '#166534' : '#D97706'} />
                <Badge label="Pending Scans: 0" color="#0F2747" />
              </View>
              <Text style={styles.muted}>
                Last sync: {lastSettingsSyncAt ? new Date(lastSettingsSyncAt).toLocaleTimeString() : 'Live'}
              </Text>
              <View style={{ marginTop: 10 }}>
                <Button label="Retry Sync" variant="outline" loading={retryingSync} onPress={retrySync} />
              </View>
            </Card>
          </View>

          {/* (4) 3-item Recent Audit Logs feed */}
          <Card>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={[styles.widgetTitle, { marginBottom: 0 }]}>📋 Recent Audit Logs</Text>
              <Pressable onPress={() => router.push(`${base}/audit` as any)}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0D9488' }}>View All →</Text>
              </Pressable>
            </View>
            {(pulse?.recentAudit ?? []).length === 0 ? (
              <Text style={styles.muted}>No audit activity yet.</Text>
            ) : (
              (pulse?.recentAudit ?? []).slice(0, 3).map((a: any) => (
                <View key={a.id} style={styles.auditRow}>
                  <Text style={{ fontWeight: '800', color: '#0F172A', fontSize: 12.5 }}>
                    {formatStatusLabel(a.action)}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#64748B' }}>
                    {a.actor_label || 'System'} · {formatDate(a.created_at)}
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

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  statCard: { flex: 1, minWidth: 220, maxWidth: '100%' },
  widgetTitle: { fontSize: 14.5, fontWeight: '900', color: '#0F2747', marginBottom: 8 },
  muted: { fontSize: 12.5, color: '#64748B' },
  limitBanner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#FCA5A5',
    backgroundColor: '#FEF2F2'
  },
  unitPulseRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: 9,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC'
  },
  linkTxt: { fontSize: 13, fontWeight: '700', color: '#0F2747' },
  auditRow: {
    paddingVertical: 7,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  roleChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  }
});
