import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { computeGatewayFeeBreakdown } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';
import { formatNumber } from '@/utils/format';

export default function SuperPaymentSettingsScreen() {
  const { theme } = useTheme();
  const [gateways, setGateways] = useState<any[]>([]);
  const [allowFallback, setAllowFallback] = useState(false);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [whSecrets, setWhSecrets] = useState<Record<string, string>>({});
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const origin =
    Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : API_BASE_URL.replace(/\/api.*$/, '');
  const platformWebhookUrl = `${origin}/api/v1/billing/webhooks/razorpay`;

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await apiRequest<{ items: any[]; allow_tenant_fallback?: boolean }>('/api/v1/super/payment-settings');
      setGateways(res.items ?? []);
      setAllowFallback(Boolean(res.allow_tenant_fallback));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleFallback = async (next: boolean) => {
    setErr(null);
    setAllowFallback(next);
    try {
      await apiRequest('/api/v1/super/payment-settings/fallback', {
        method: 'PUT',
        body: JSON.stringify({ allow_tenant_fallback: next })
      });
      setToast(
        next
          ? 'Platform Test/Fallback Gateway ENABLED for newly onboarded organizations without own keys.'
          : 'Platform Fallback DISABLED — each school/college must configure its own verified gateway for Parent Wallet Top-Ups.'
      );
    } catch (e: any) {
      setAllowFallback(!next);
      setErr(e.message);
    }
  };

  const saveGateway = async (gw: any) => {
    setSaving(gw.provider);
    setErr(null);
    try {
      const updated = await apiRequest<any>(`/api/v1/super/payment-settings/${gw.provider}`, {
        method: 'PUT',
        body: JSON.stringify({
          is_active: Boolean(gw.is_active),
          mode: gw.mode,
          public_key: gw.public_key ?? null,
          secret_key: secrets[gw.provider]?.trim() || undefined,
          webhook_secret: whSecrets[gw.provider]?.trim() || undefined,
          webhook_url: gw.webhook_url || platformWebhookUrl,
          routing_note: gw.routing_note ?? '',
          platform_fee_percent: Number(gw.platform_fee_percent ?? 0),
          gateway_fee_percent: Number(gw.gateway_fee_percent ?? 0),
          gateway_fixed_paise: Number(gw.gateway_fixed_paise ?? 0),
          pass_fee_to_payer: gw.pass_fee_to_payer !== false
        })
      });
      setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? updated : x)));
      setSecrets((cur) => ({ ...cur, [gw.provider]: '' }));
      setWhSecrets((cur) => ({ ...cur, [gw.provider]: '' }));
      setToast(`${gw.display_name} saved (AES-256-GCM encrypted at rest).`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(null);
    }
  };

  const verifyGateway = async (provider: string) => {
    setVerifying(provider);
    setErr(null);
    try {
      const res = await apiRequest<{ message: string; detectedMode: string }>(
        `/api/v1/super/payment-settings/${provider}/verify`,
        { method: 'POST', body: '{}' }
      );
      setToast(res.message);
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setVerifying(null);
    }
  };

  const copyText = (text: string, label: string) => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    setToast(`${label} copied to clipboard!`);
  };

  return (
    <AppShell
      title="Platform Payment Settings"
      subtitle="Master B2B SaaS subscription gateways, fee gross-up rules & optional fallback for unconfigured schools"
      headerRight={<Button label="Refresh" variant="outline" onPress={load} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 14 }}>
          <Banner
            tone="info"
            message="Strictly isolated to Platform Super Admin. Secrets are encrypted with AES-256-GCM at rest and never returned in plaintext. Built-in Email / SMTP remains ₹0 free default across all plans."
          />

          <Card style={{ borderColor: '#4F46E5', borderWidth: 1.5 }}>
            <Text style={[styles.secTitle, { color: theme.primary }]}>
              Platform Fallback &amp; Master Webhook URL
            </Text>
            <ToggleRow
              label="Allow Default Platform Test/Fallback Gateway for Parent M-Wallet Top-Ups"
              description="When ON, newly onboarded schools that have not connected their own Razorpay/Cashfree account can use the Platform Managed fallback gateway (clearly flagged). Keep OFF in strict production so each school collects directly into its own bank account."
              value={allowFallback}
              onChange={(v) => void toggleFallback(v)}
            />
            <View style={styles.webhookBox}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#475569' }}>AUTO-GENERATED PLATFORM WEBHOOK URL</Text>
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F2747', marginTop: 2 }} selectable>
                  {platformWebhookUrl}
                </Text>
              </View>
              <Button label="Copy Webhook URL" variant="outline" onPress={() => copyText(platformWebhookUrl, 'Platform Webhook URL')} />
            </View>
          </Card>

          {gateways.map((gw) => {
            const sample = computeGatewayFeeBreakdown(1_000_000, {
              platformFeePercent: Number(gw.platform_fee_percent ?? 0),
              gatewayFeePercent: Number(gw.gateway_fee_percent ?? 0),
              gatewayFixedPaise: Number(gw.gateway_fixed_paise ?? 0),
              passFeeToPayer: gw.pass_fee_to_payer !== false
            });
            const isExpanded = editingProvider === gw.provider;
            const supportsLiveVerify = gw.provider === 'RAZORPAY' || gw.provider === 'CASHFREE';
            return (
              <Card
                key={gw.provider}
                style={{
                  borderColor: sample.isZeroFee && gw.is_active ? '#16A34A' : gw.is_active ? '#4F46E5' : '#CBD5E1',
                  borderWidth: 1.5
                }}
              >
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, minWidth: 220, gap: 4 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747' }}>{gw.display_name}</Text>
                      <Badge label={gw.mode === 'LIVE' ? 'LIVE PRODUCTION' : 'TEST MODE'} color={gw.mode === 'LIVE' ? '#16A34A' : '#D97706'} />
                      {sample.isZeroFee ? <Badge label="₹0 FEE" color="#16A34A" /> : <Badge label={`+${sample.totalFeePercent}% Fee`} color="#D97706" />}
                      <Badge label={`Webhook: ${gw.webhook_status}`} color="#475569" />
                    </View>
                    <Text style={{ fontSize: 12, color: '#64748B' }}>{gw.routing_note}</Text>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: sample.isZeroFee ? '#166534' : '#334155' }}>
                      ₹10,000 net bill → Payer pays ₹{formatNumber(Math.round(sample.grossPaise / 100))} (fee ₹{formatNumber(Math.round(sample.feePaise / 100))}) → Platform settles exact ₹10,000 net.
                    </Text>
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {supportsLiveVerify ? (
                      <Button
                        label="Verify Credentials"
                        variant="outline"
                        loading={verifying === gw.provider}
                        onPress={() => void verifyGateway(gw.provider)}
                      />
                    ) : null}
                    <Button
                      label={isExpanded ? 'Hide Config' : 'Configure Keys'}
                      variant="outline"
                      onPress={() => setEditingProvider(isExpanded ? null : gw.provider)}
                    />
                    <Button
                      label={gw.is_active ? 'Enabled ✓' : 'Disabled'}
                      variant={gw.is_active ? 'accent' : 'outline'}
                      onPress={() => {
                        const next = { ...gw, is_active: !gw.is_active };
                        setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? next : x)));
                        void saveGateway(next);
                      }}
                    />
                  </View>
                </View>

                {isExpanded ? (
                  <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 8 }}>
                    <View style={styles.grid}>
                      <FormField
                        label="Key ID / Merchant Public Key"
                        required={Boolean(gw.is_active && supportsLiveVerify)}
                        value={gw.public_key ?? ''}
                        onChangeText={(v) => setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? { ...x, public_key: v } : x)))}
                        placeholder={gw.provider === 'RAZORPAY' ? 'rzp_live_... or rzp_test_...' : 'Merchant Key / App ID'}
                      />
                      <FormField
                        label={`Key Secret ${gw.secret_hint ? `(Saved: ${gw.secret_hint})` : '(Write-only)'}`}
                        required={Boolean(gw.is_active && supportsLiveVerify && !gw.secret_hint)}
                        secureTextEntry
                        value={secrets[gw.provider] ?? ''}
                        onChangeText={(v) => setSecrets((cur) => ({ ...cur, [gw.provider]: v }))}
                        placeholder="Enter Key Secret to set or rotate"
                      />
                      <FormField
                        label={`Webhook Secret ${gw.webhook_secret_hint ? `(Saved: ${gw.webhook_secret_hint})` : '(Write-only)'}`}
                        secureTextEntry
                        value={whSecrets[gw.provider] ?? ''}
                        onChangeText={(v) => setWhSecrets((cur) => ({ ...cur, [gw.provider]: v }))}
                        placeholder="Webhook signing secret"
                      />
                      <NumberField
                        label="Gateway Fee (%)"
                        value={Number(gw.gateway_fee_percent ?? 0)}
                        onChange={(v) => setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? { ...x, gateway_fee_percent: v ?? 0 } : x)))}
                      />
                      <NumberField
                        label="Platform Fee (%)"
                        value={Number(gw.platform_fee_percent ?? 0)}
                        onChange={(v) => setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? { ...x, platform_fee_percent: v ?? 0 } : x)))}
                      />
                    </View>
                    <FormField
                      label="Routing Note (shown on checkout)"
                      value={gw.routing_note ?? ''}
                      onChangeText={(v) => setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? { ...x, routing_note: v } : x)))}
                    />
                    <ToggleRow
                      label="Auto-add gateway fee on Client Pay Link (platform receives 100% net bill)"
                      value={gw.pass_fee_to_payer !== false}
                      onChange={(v) => setGateways((cur) => cur.map((x) => (x.provider === gw.provider ? { ...x, pass_fee_to_payer: v } : x)))}
                    />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button
                        label={`Save ${gw.provider}`}
                        variant="primary"
                        loading={saving === gw.provider}
                        onPress={() => void saveGateway(gw)}
                      />
                      <Button
                        label={`Mode: ${gw.mode} (Tap Switch)`}
                        variant="outline"
                        onPress={() =>
                          setGateways((cur) =>
                            cur.map((x) => (x.provider === gw.provider ? { ...x, mode: x.mode === 'LIVE' ? 'TEST' : 'LIVE' } : x))
                          )
                        }
                      />
                      <Button label="Close" variant="outline" onPress={() => setEditingProvider(null)} />
                    </View>
                  </View>
                ) : null}
              </Card>
            );
          })}
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16.5, fontWeight: '900', marginBottom: 6 },
  webhookBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    marginTop: 8
  },
  rowBetween: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12
  }
});
