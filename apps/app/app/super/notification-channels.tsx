import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';
import { formatDate } from '@/utils/format';

type ChannelKey = 'SMTP' | 'WHATSAPP' | 'SMS';

interface ChannelRecord {
  channel: ChannelKey;
  enabled: boolean;
  config_json: Record<string, any>;
  has_secret: boolean;
  last_tested_at: string | null;
  last_test_status: 'PASSED' | 'FAILED' | null;
  last_test_error: string | null;
}

const ENC_OPTS = ['TLS', 'SSL', 'NONE'] as const;

export default function NotificationChannelsScreen() {
  const [channels, setChannels] = useState<Record<ChannelKey, ChannelRecord | null>>({
    SMTP: null,
    WHATSAPP: null,
    SMS: null
  });
  const [secrets, setSecrets] = useState<Record<ChannelKey, string>>({ SMTP: '', WHATSAPP: '', SMS: '' });
  const [testRecipients, setTestRecipients] = useState<Record<ChannelKey, string>>({ SMTP: '', WHATSAPP: '', SMS: '' });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: ChannelRecord[] }>('/api/v1/super/notification-channels');
      const map: Record<ChannelKey, ChannelRecord | null> = { SMTP: null, WHATSAPP: null, SMS: null };
      for (const item of res.items ?? []) {
        map[item.channel] = item;
      }
      setChannels(map);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const updateField = (ch: ChannelKey, patch: Partial<ChannelRecord>) => {
    setChannels((cur) => {
      const existing = cur[ch];
      if (!existing) return cur;
      return { ...cur, [ch]: { ...existing, ...patch } };
    });
  };

  const updateCfg = (ch: ChannelKey, key: string, val: any) => {
    setChannels((cur) => {
      const existing = cur[ch];
      if (!existing) return cur;
      return {
        ...cur,
        [ch]: { ...existing, config_json: { ...(existing.config_json ?? {}), [key]: val } }
      };
    });
  };

  const saveChannel = async (ch: ChannelKey) => {
    const rec = channels[ch];
    if (!rec) return;
    setErr(null);
    const cfg = rec.config_json ?? {};
    const rawSec = secrets[ch].trim();
    const hostStr = String(cfg.host ?? '').trim();
    const cleanSec = ch === 'SMTP' && /gmail/i.test(hostStr) && rawSec ? rawSec.replace(/\s+/g, '') : rawSec;

    if (rec.enabled) {
      if (ch === 'SMTP') {
        if (!hostStr) return setErr('Required (*): Enter SMTP Host (e.g. smtp.gmail.com).');
        if (!String(cfg.username ?? '').trim()) return setErr('Required (*): Enter SMTP Username / Email.');
        if (!String(cfg.from_email ?? '').trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(cfg.from_email ?? '').trim())) {
          return setErr('Required (*): Enter a valid From Email address.');
        }
        if (!cleanSec && !rec.has_secret) return setErr('Required (*): Enter your 16-character App Password / SMTP Key.');
        if (/gmail/i.test(hostStr) && cleanSec && cleanSec.length !== 16) {
          return setErr('Gmail SMTP requires a 16-character Google App Password (without spaces).');
        }
      } else if (ch === 'WHATSAPP') {
        if (!String(cfg.provider ?? '').trim()) return setErr('Required (*): Enter WhatsApp Provider.');
        if (!String(cfg.phone_number_id ?? '').trim()) return setErr('Required (*): Enter Phone Number ID.');
        if (!cleanSec && !rec.has_secret) return setErr('Required (*): Enter WhatsApp API Token.');
      } else if (ch === 'SMS') {
        if (!String(cfg.gateway ?? '').trim()) return setErr('Required (*): Enter SMS Gateway.');
        if (!String(cfg.sender_id ?? '').trim()) return setErr('Required (*): Enter DLT Sender ID.');
        if (!cleanSec && !rec.has_secret) return setErr('Required (*): Enter SMS API Key.');
      }
    }

    setBusy(`save-${ch}`);
    try {
      const saved = await apiRequest<ChannelRecord>(`/api/v1/super/notification-channels/${ch}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: rec.enabled,
          config_json: rec.config_json,
          ...(cleanSec ? { secret: cleanSec } : {})
        })
      });
      setChannels((cur) => ({ ...cur, [ch]: saved }));
      setSecrets((cur) => ({ ...cur, [ch]: '' }));
      setToast(`${ch} settings saved (encrypted at rest). Run Test before enabling live delivery.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };

  const testChannel = async (ch: ChannelKey) => {
    const recipient = testRecipients[ch].trim();
    if (!recipient) {
      setErr(`Enter a test recipient ${ch === 'SMTP' ? 'email' : 'phone number'} first.`);
      return;
    }
    setBusy(`test-${ch}`);
    setErr(null);
    try {
      const res = await apiRequest<{ message: string; channel: ChannelRecord }>(
        `/api/v1/super/notification-channels/${ch}/test`,
        {
          method: 'POST',
          body: JSON.stringify({ test_recipient: recipient })
        }
      );
      setChannels((cur) => ({ ...cur, [ch]: res.channel }));
      setToast(res.message);
    } catch (e: any) {
      setErr(e.message);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const renderStatusBadge = (rec: ChannelRecord | null) => {
    if (!rec) return null;
    if (rec.enabled && rec.last_test_status === 'PASSED') {
      return <Badge label="ACTIVE & VERIFIED ✓" color="#166534" />;
    }
    if (rec.last_test_status === 'FAILED') {
      return <Badge label="TEST FAILED ✕" color="#DC2626" />;
    }
    if (rec.enabled) {
      return <Badge label="ENABLED · UNTESTED" color="#D97706" />;
    }
    return <Badge label="DISABLED" color="#64748B" />;
  };

  const smtp = channels.SMTP;
  const wa = channels.WHATSAPP;
  const sms = channels.SMS;

  return (
    <AppShell
      title="Notification Channels & SMTP"
      subtitle="Primary email (SMTP) & optional WhatsApp/SMS — OTPs & resets ONLY use enabled + PASSED channels"
      headerRight={<Button label="Refresh" variant="outline" onPress={load} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 16 }}>
          <Banner
            tone="info"
            message="Security policy: External OTP and password-reset delivery is strictly blocked unless the selected channel is Enabled AND passes its live connection test (PASSED). Raw OTP codes are never shown on screen."
          />

          {/* SMTP PRIMARY */}
          {smtp ? (
            <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
              <View style={styles.cardHeader}>
                <View>
                  <Text style={styles.cardTitle}>✉️ SMTP Email (Primary / Default)</Text>
                  <Text style={styles.cardSub}>
                    Works with Gmail App Password, Brevo, Zoho, Resend SMTP, AWS SES, or Outlook
                  </Text>
                </View>
                {renderStatusBadge(smtp)}
              </View>

              <ToggleRow
                label="Enable Platform SMTP"
                description="Allow OTP, password-reset, and onboarding email delivery once verified."
                value={smtp.enabled}
                onChange={(v) => updateField('SMTP', { enabled: v })}
              />

              <View style={styles.grid}>
                <FormField label="SMTP Host" required autoComplete="off" placeholder="e.g. smtp.gmail.com" value={String(smtp.config_json.host ?? '')} onChangeText={(v) => updateCfg('SMTP', 'host', v)} />
                <NumberField label="Port" required value={Number(smtp.config_json.port ?? 587)} onChange={(v) => updateCfg('SMTP', 'port', v ?? 587)} />
                <FormField label="SMTP Username" required autoComplete="off" placeholder="e.g. noreply@domain.com" value={String(smtp.config_json.username ?? '')} onChangeText={(v) => updateCfg('SMTP', 'username', v)} />
                <FormField
                  label={smtp.has_secret ? '16-Char App Password / Key (saved — leave blank to keep)' : '16-Char App Password / SMTP Key'}
                  required={!smtp.has_secret}
                  autoComplete="new-password"
                  secureTextEntry
                  placeholder={smtp.has_secret ? '••••••••••••' : 'Paste 16-char Gmail App Password or API Key'}
                  helper={/gmail/i.test(String(smtp.config_json.host ?? '')) ? 'Gmail requires 2-Step Verification + a 16-character App Password (spaces auto-trimmed).' : 'For Gmail, paste your 16-character App Password (AES-256 encrypted).'}
                  value={secrets.SMTP}
                  onChangeText={(v) => setSecrets((c) => ({ ...c, SMTP: v }))}
                />
                <FormField label="From Name" autoComplete="off" placeholder="Smart QR Attendance" value={String(smtp.config_json.from_name ?? '')} onChangeText={(v) => updateCfg('SMTP', 'from_name', v)} />
                <FormField label="From Email" required autoComplete="off" placeholder="noreply@domain.com" value={String(smtp.config_json.from_email ?? '')} onChangeText={(v) => updateCfg('SMTP', 'from_email', v)} />
                <FormField label="Reply-To (optional)" autoComplete="off" placeholder="support@domain.com" value={String(smtp.config_json.reply_to ?? '')} onChangeText={(v) => updateCfg('SMTP', 'reply_to', v)} />
              </View>

              <Text style={styles.miniLabel}>Encryption</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                {ENC_OPTS.map((enc) => {
                  const active = (smtp.config_json.encryption || 'TLS') === enc;
                  return (
                    <Pressable
                      key={enc}
                      onPress={() => updateCfg('SMTP', 'encryption', enc)}
                      style={[styles.chip, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>{enc}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {smtp.last_tested_at ? (
                <Text style={{ fontSize: 12, color: smtp.last_test_status === 'PASSED' ? '#166534' : '#B91C1C', marginBottom: 10 }}>
                  Last tested: {formatDate(smtp.last_tested_at)} · Status: {smtp.last_test_status}
                  {smtp.last_test_error ? ` · ${smtp.last_test_error}` : ''}
                </Text>
              ) : null}

              <View style={styles.testRow}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <FormField
                    label="Send Test Email To"
                    autoComplete="off"
                    placeholder="your-email@domain.com"
                    value={testRecipients.SMTP}
                    onChangeText={(v) => setTestRecipients((c) => ({ ...c, SMTP: v }))}
                  />
                </View>
                <Button label="Save SMTP" variant="primary" loading={busy === 'save-SMTP'} onPress={() => saveChannel('SMTP')} />
                <Button label="Test SMTP" variant="accent" loading={busy === 'test-SMTP'} onPress={() => testChannel('SMTP')} />
              </View>
            </Card>
          ) : null}

          {/* WHATSAPP OPTIONAL */}
          {wa ? (
            <Card>
              <View style={styles.cardHeader}>
                <View>
                  <Text style={styles.cardTitle}>💬 WhatsApp Business API (Optional — Off by default)</Text>
                  <Text style={styles.cardSub}>Only active for organizations that explicitly choose WhatsApp delivery</Text>
                </View>
                {renderStatusBadge(wa)}
              </View>
              <ToggleRow label="Enable WhatsApp Channel" value={wa.enabled} onChange={(v) => updateField('WHATSAPP', { enabled: v })} />
              <View style={styles.grid}>
                <FormField label="Provider" required={wa.enabled} autoComplete="off" placeholder="META_CLOUD / GUPSHUP / TWILIO" value={String(wa.config_json.provider ?? '')} onChangeText={(v) => updateCfg('WHATSAPP', 'provider', v)} />
                <FormField label="Phone Number ID" required={wa.enabled} autoComplete="off" value={String(wa.config_json.phone_number_id ?? '')} onChangeText={(v) => updateCfg('WHATSAPP', 'phone_number_id', v)} />
                <FormField label="Template Name" autoComplete="off" value={String(wa.config_json.template_name ?? '')} onChangeText={(v) => updateCfg('WHATSAPP', 'template_name', v)} />
                <FormField label={wa.has_secret ? 'API Token (saved — blank keeps current)' : 'API Token'} required={wa.enabled && !wa.has_secret} autoComplete="new-password" secureTextEntry value={secrets.WHATSAPP} onChangeText={(v) => setSecrets((c) => ({ ...c, WHATSAPP: v }))} />
              </View>
              <View style={styles.testRow}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <FormField label="Test Phone Number" autoComplete="off" placeholder="+919000000000" value={testRecipients.WHATSAPP} onChangeText={(v) => setTestRecipients((c) => ({ ...c, WHATSAPP: v }))} />
                </View>
                <Button label="Save WhatsApp" variant="outline" loading={busy === 'save-WHATSAPP'} onPress={() => saveChannel('WHATSAPP')} />
                <Button label="Test" variant="primary" loading={busy === 'test-WHATSAPP'} onPress={() => testChannel('WHATSAPP')} />
              </View>
            </Card>
          ) : null}

          {/* SMS OPTIONAL */}
          {sms ? (
            <Card>
              <View style={styles.cardHeader}>
                <View>
                  <Text style={styles.cardTitle}>📱 SMS Gateway (Optional — Off by default)</Text>
                  <Text style={styles.cardSub}>DLT-compliant SMS gateway for OTP & urgent gate alerts</Text>
                </View>
                {renderStatusBadge(sms)}
              </View>
              <ToggleRow label="Enable SMS Channel" value={sms.enabled} onChange={(v) => updateField('SMS', { enabled: v })} />
              <View style={styles.grid}>
                <FormField label="Gateway" required={sms.enabled} autoComplete="off" placeholder="MSG91 / FAST2SMS / TWILIO" value={String(sms.config_json.gateway ?? '')} onChangeText={(v) => updateCfg('SMS', 'gateway', v)} />
                <FormField label="Sender ID" required={sms.enabled} autoComplete="off" value={String(sms.config_json.sender_id ?? '')} onChangeText={(v) => updateCfg('SMS', 'sender_id', v)} />
                <FormField label="DLT Template ID" autoComplete="off" value={String(sms.config_json.dlt_template_id ?? '')} onChangeText={(v) => updateCfg('SMS', 'dlt_template_id', v)} />
                <FormField label={sms.has_secret ? 'API Key (saved — blank keeps current)' : 'API Key'} required={sms.enabled && !sms.has_secret} autoComplete="new-password" secureTextEntry value={secrets.SMS} onChangeText={(v) => setSecrets((c) => ({ ...c, SMS: v }))} />
              </View>
              <View style={styles.testRow}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <FormField label="Test Mobile Number" autoComplete="off" placeholder="+919000000000" value={testRecipients.SMS} onChangeText={(v) => setTestRecipients((c) => ({ ...c, SMS: v }))} />
                </View>
                <Button label="Save SMS" variant="outline" loading={busy === 'save-SMS'} onPress={() => saveChannel('SMS')} />
                <Button label="Test" variant="primary" loading={busy === 'test-SMS'} onPress={() => testChannel('SMS')} />
              </View>
            </Card>
          ) : null}
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 10 },
  cardTitle: { fontSize: 17, fontWeight: '900', color: '#0F2747' },
  cardSub: { fontSize: 12.5, color: '#64748B', marginTop: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 6 },
  miniLabel: { fontSize: 12.5, fontWeight: '700', color: '#334155', marginBottom: 6 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  testRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 8, marginTop: 6 }
});
