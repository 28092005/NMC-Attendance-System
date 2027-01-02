import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

const PROVIDERS = ['RAZORPAY', 'CASHFREE'] as const;
const ENCRYPTIONS = ['TLS', 'SSL', 'NONE'] as const;

export default function AdminPaymentAndEmailSettingsScreen() {
  const { theme } = useTheme();
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 1. Org Profile & Admin Account (no Temp Password exposed here)
  const [orgForm, setOrgForm] = useState({
    display_name: '',
    short_name: '',
    tagline: '',
    primary_contact_email: '',
    primary_contact_phone: '',
    auth_delivery_mode: 'INHERIT_PLATFORM',
    admin_full_name: '',
    admin_email: '',
    admin_username: ''
  });
  const [savingProfile, setSavingProfile] = useState(false);

  // 2. Institution Payment Gateway Settings (Parent M-Wallet Direct Settlement)
  const [gw, setGw] = useState<any>({
    provider: 'RAZORPAY',
    is_enabled: false,
    mode: 'TEST',
    merchant_key_id: '',
    merchant_key_secret_hint: null,
    webhook_secret_hint: null,
    verification_status: 'UNVERIFIED'
  });
  const [merchantSecret, setMerchantSecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookPath, setWebhookPath] = useState('');
  const [fallbackAllowed, setFallbackAllowed] = useState(false);
  const [savingGw, setSavingGw] = useState(false);
  const [verifyingGw, setVerifyingGw] = useState(false);

  // 3. Built-In SMTP Settings (₹0 Free Included Default)
  const [smtp, setSmtp] = useState<any>({
    enabled: true,
    use_platform_default: true,
    host: '',
    port: 587,
    encryption: 'TLS',
    username: '',
    secret_hint: null,
    from_name: '',
    from_email: '',
    reply_to: ''
  });
  const [smtpSecret, setSmtpSecret] = useState('');
  const [testEmail, setTestEmail] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);

  const [shareRecipient, setShareRecipient] = useState('');
  const [shareSubject, setShareSubject] = useState('');
  const [shareMessage, setShareMessage] = useState('');
  const [sendingShare, setSendingShare] = useState(false);

  const origin =
    Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : API_BASE_URL.replace(/\/api.*$/, '');
  const fullWebhookUrl = webhookPath ? `${origin}${webhookPath}` : '';

  const detectedMode: 'TEST' | 'LIVE' = String(gw.merchant_key_id || '').startsWith('rzp_live_') ||
    String(gw.merchant_key_id || '').startsWith('CF_LIVE_')
    ? 'LIVE'
    : String(gw.merchant_key_id || '').startsWith('rzp_test_') || String(gw.merchant_key_id || '').startsWith('CF_TEST_')
      ? 'TEST'
      : gw.mode === 'LIVE'
        ? 'LIVE'
        : 'TEST';

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const [profRes, gwRes, smtpRes] = await Promise.all([
        apiRequest<any>('/api/v1/admin/profile-settings'),
        apiRequest<any>('/api/v1/admin/payment-settings'),
        apiRequest<any>('/api/v1/admin/smtp-settings')
      ]);
      if (profRes?.tenant) {
        setOrgForm({
          display_name: profRes.tenant.display_name || '',
          short_name: profRes.tenant.short_name || '',
          tagline: profRes.tenant.tagline || '',
          primary_contact_email: profRes.tenant.primary_contact_email || '',
          primary_contact_phone: profRes.tenant.primary_contact_phone || '',
          auth_delivery_mode: profRes.tenant.auth_delivery_mode || 'INHERIT_PLATFORM',
          admin_full_name: profRes.adminUser?.full_name || '',
          admin_email: profRes.adminUser?.email || '',
          admin_username: profRes.adminUser?.username || ''
        });
      }
      if (gwRes?.settings) setGw(gwRes.settings);
      setWebhookPath(gwRes?.webhookPath || '');
      setFallbackAllowed(Boolean(gwRes?.platformFallbackAllowed));
      if (smtpRes?.settings) setSmtp(smtpRes.settings);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const saveProfile = async () => {
    setSavingProfile(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/admin/profile-settings', {
        method: 'PATCH',
        body: JSON.stringify(orgForm)
      });
      setToast('Organization & Admin profile updated cleanly.');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingProfile(false);
    }
  };

  const savePaymentSettings = async () => {
    setErr(null);
    if (gw.is_enabled && !fallbackAllowed) {
      if (!String(gw.merchant_key_id || '').trim()) {
        setErr('Required (*): Enter Merchant Key ID / App ID to enable Online Parent M-Wallet Top-Ups.');
        return;
      }
      if (!merchantSecret.trim() && !gw.merchant_key_secret_hint) {
        setErr('Required (*): Enter Merchant Key Secret.');
        return;
      }
    }
    setSavingGw(true);
    try {
      const res = await apiRequest<any>('/api/v1/admin/payment-settings', {
        method: 'PUT',
        body: JSON.stringify({
          provider: gw.provider,
          is_enabled: Boolean(gw.is_enabled),
          mode: detectedMode,
          merchant_key_id: gw.merchant_key_id?.trim() || '',
          merchant_key_secret: merchantSecret.trim() || '',
          webhook_secret: webhookSecret.trim() || ''
        })
      });
      if (res.settings) setGw(res.settings);
      setMerchantSecret('');
      setWebhookSecret('');
      setToast('Institution payment gateway saved (AES-256-GCM encrypted). Run Verify Credentials to activate live checks.');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingGw(false);
    }
  };

  const verifyPaymentSettings = async () => {
    setVerifyingGw(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/admin/payment-settings/verify', {
        method: 'POST',
        body: '{}'
      });
      if (res.settings) setGw(res.settings);
      setToast(res.message || 'Gateway credentials verified!');
    } catch (e: any) {
      setErr(e.message);
      await load();
    } finally {
      setVerifyingGw(false);
    }
  };

  const saveSmtp = async () => {
    setErr(null);
    if (smtp.enabled !== false && !smtp.use_platform_default) {
      if (!String(smtp.host || '').trim()) {
        setErr('Required (*): Enter SMTP Host (e.g. smtp.gmail.com).');
        return;
      }
      if (!String(smtp.username || '').trim()) {
        setErr('Required (*): Enter SMTP Username / Email.');
        return;
      }
      if (!String(smtp.from_email || '').trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(smtp.from_email || '').trim())) {
        setErr('Required (*): Enter a valid From Email address.');
        return;
      }
      const cleanSec = /gmail/i.test(String(smtp.host || '')) ? smtpSecret.replace(/\s+/g, '') : smtpSecret.trim();
      if (!cleanSec && !smtp.secret_hint) {
        setErr('Required (*): Enter your 16-character App Password / SMTP Key.');
        return;
      }
      if (/gmail/i.test(String(smtp.host || '')) && cleanSec && cleanSec.length !== 16) {
        setErr('Gmail SMTP requires a 16-character Google App Password (without spaces).');
        return;
      }
    }
    setSavingSmtp(true);
    try {
      const cleanSec = /gmail/i.test(String(smtp.host || '')) ? smtpSecret.replace(/\s+/g, '') : smtpSecret.trim();
      const res = await apiRequest<any>('/api/v1/admin/smtp-settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: Boolean(smtp.enabled),
          use_platform_default: Boolean(smtp.use_platform_default),
          host: smtp.host || '',
          port: Number(smtp.port || 587),
          encryption: smtp.encryption || 'TLS',
          username: smtp.username || '',
          secret: cleanSec,
          from_name: smtp.from_name || '',
          from_email: smtp.from_email || '',
          reply_to: smtp.reply_to || ''
        })
      });
      if (res.settings) setSmtp(res.settings);
      setSmtpSecret('');
      setToast('Built-in Email / SMTP settings saved (₹0 Included Free). Run "Send Test Email" to verify live delivery.');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingSmtp(false);
    }
  };

  const testSmtpConnection = async () => {
    if (!testEmail.trim()) {
      setErr('Enter a test recipient email address.');
      return;
    }
    setTestingSmtp(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/admin/smtp-settings/test', {
        method: 'POST',
        body: JSON.stringify({ test_recipient: testEmail.trim() })
      });
      setToast(res.message || 'Verified SMTP test email delivered!');
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setTestingSmtp(false);
    }
  };

  const sendShareEmail = async () => {
    if (!shareRecipient.trim() || !shareSubject.trim() || !shareMessage.trim()) {
      setErr('Enter recipient email, subject, and message to send via SMTP.');
      return;
    }
    setSendingShare(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/admin/share-email', {
        method: 'POST',
        body: JSON.stringify({
          recipient: shareRecipient.trim(),
          subject: shareSubject.trim(),
          message: shareMessage.trim()
        })
      });
      setShareMessage('');
      setToast(res.message || 'Email sent!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSendingShare(false);
    }
  };

  const copyWebhook = () => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard && fullWebhookUrl) {
      void navigator.clipboard.writeText(fullWebhookUrl);
    }
    setToast('Tenant Webhook URL copied to clipboard!');
  };

  return (
    <AppShell
      title="Payment Gateway, Profile & Email Setup"
      subtitle="Collect Parent m-Wallet recharges directly into your bank account, configure free ₹0 SMTP & edit Org Admin details"
      headerRight={<Button label="Refresh" variant="outline" onPress={load} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 16 }}>
          {/* 1. Institution Payment Gateway (B2C Parent Wallet Top-Ups) */}
          <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
            <View style={styles.rowBetween}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={[styles.secTitle, { color: theme.primary }]}>
                  1. School / College Payment Gateway (M-Wallet Top-Ups)
                </Text>
                <Text style={{ fontSize: 12.5, color: '#475569' }}>
                  Parents pay student m-Wallet recharges directly into your institution&apos;s own Razorpay or Cashfree merchant account.
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Badge
                  label={detectedMode === 'LIVE' ? 'Live Production' : 'Test Mode'}
                  color={detectedMode === 'LIVE' ? '#16A34A' : '#D97706'}
                />
                <Badge
                  label={gw.verification_status || 'UNVERIFIED'}
                  color={gw.verification_status === 'VERIFIED' ? '#16A34A' : gw.verification_status === 'FAILED' ? '#DC2626' : '#64748B'}
                />
              </View>
            </View>

            <Text style={styles.fieldLbl}>Gateway Provider</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              {PROVIDERS.map((p) => {
                const active = gw.provider === p;
                return (
                  <Pressable
                    key={p}
                    onPress={() => setGw((cur: any) => ({ ...cur, provider: p }))}
                    style={[styles.chip, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                      {p === 'RAZORPAY' ? 'Razorpay' : 'Cashfree Payments'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <ToggleRow
              label="Enable Online Parent M-Wallet Top-Ups"
              description={
                fallbackAllowed
                  ? 'Platform Managed fallback is allowed if your own keys are blank; connect your own verified merchant keys for direct bank settlement.'
                  : 'When disabled or unconfigured, Parent "Add Money" gracefully displays a setup notice.'
              }
              value={Boolean(gw.is_enabled)}
              onChange={(v) => setGw((cur: any) => ({ ...cur, is_enabled: v }))}
            />

            <Text style={styles.fieldLbl}>Environment Mode</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              {(['TEST', 'LIVE'] as const).map((m) => {
                const active = detectedMode === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => setGw((cur: any) => ({ ...cur, mode: m }))}
                    style={[
                      styles.chip,
                      active && {
                        backgroundColor: m === 'LIVE' ? '#16A34A' : '#D97706',
                        borderColor: m === 'LIVE' ? '#16A34A' : '#D97706'
                      }
                    ]}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: active ? '#FFFFFF' : '#334155' }}>
                      {m === 'LIVE' ? 'Live Production' : 'Test / Sandbox'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {gw.verification_status === 'FAILED' && gw.last_error ? (
              <Banner tone="error" message={`Verification Failed: ${gw.last_error}`} />
            ) : null}
            {String(gw.merchant_key_id || '').includes('@') ? (
              <Banner
                tone="warning"
                message="It looks like your browser autofilled an email address into Merchant Key ID. Replace it with your Razorpay Key ID (rzp_live_... or rzp_test_...) or Cashfree App ID, then re-enter Key Secret and click Save & Verify."
              />
            ) : null}

            <View style={styles.grid}>
              <FormField
                label="Merchant Key ID / App ID"
                required={Boolean(gw.is_enabled)}
                autoComplete="off"
                autoCapitalize="none"
                value={gw.merchant_key_id || ''}
                onChangeText={(v) => {
                  const trimmed = v.trim();
                  const nextMode = trimmed.startsWith('rzp_live_') || trimmed.startsWith('CF_LIVE_')
                    ? 'LIVE'
                    : trimmed.startsWith('rzp_test_') || trimmed.startsWith('CF_TEST_')
                      ? 'TEST'
                      : gw.mode;
                  setGw((cur: any) => ({ ...cur, merchant_key_id: v, mode: nextMode }));
                }}
                placeholder={gw.provider === 'RAZORPAY' ? 'rzp_live_... or rzp_test_...' : 'CF_TEST_... or App ID'}
                helper={
                  String(gw.merchant_key_id || '').startsWith('rzp_live_') || String(gw.merchant_key_id || '').startsWith('CF_LIVE_')
                    ? 'Auto-detected from key prefix: Live Production'
                    : `Current mode: ${detectedMode === 'LIVE' ? 'Live Production' : 'Test Mode (switch above for Live Cashfree App IDs or enter rzp_live_...)'}`
                }
              />
              <FormField
                label={`Merchant Key Secret ${gw.merchant_key_secret_hint ? `(Saved: ${gw.merchant_key_secret_hint})` : '(AES-256 Encrypted)'}`}
                required={Boolean(gw.is_enabled && !gw.merchant_key_secret_hint)}
                autoComplete="new-password"
                secureTextEntry
                value={merchantSecret}
                onChangeText={setMerchantSecret}
                placeholder={gw.merchant_key_secret_hint ? '•••••••••••• (leave blank to keep)' : 'Enter Key Secret'}
              />
              <FormField
                label={`Webhook Secret ${gw.webhook_secret_hint ? `(Saved: ${gw.webhook_secret_hint})` : '(For UPI / Closed-Browser Verification)'}`}
                autoComplete="new-password"
                secureTextEntry
                value={webhookSecret}
                onChangeText={setWebhookSecret}
                placeholder="Webhook secret from gateway dashboard"
              />
            </View>

            {fullWebhookUrl ? (
              <View style={styles.webhookBox}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F766E' }}>
                    YOUR INSTITUTION WEBHOOK URL (Paste in Razorpay / Cashfree Dashboard → Webhooks → order.paid / payment.captured)
                  </Text>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F2747', marginTop: 2 }} selectable>
                    {fullWebhookUrl}
                  </Text>
                  <Text style={{ fontSize: 11, color: '#475569', marginTop: 3 }}>
                    Receives signed POST webhooks automatically. For live Razorpay/Cashfree delivery, deploy or tunnel over public HTTPS (localhost is only reachable from this machine).
                  </Text>
                </View>
                <Button label="Copy Webhook URL" variant="outline" onPress={copyWebhook} />
              </View>
            ) : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
              <Button label="Save Gateway Settings" variant="primary" loading={savingGw} onPress={savePaymentSettings} />
              <Button label="Verify Gateway Credentials" variant="accent" loading={verifyingGw} onPress={verifyPaymentSettings} />
            </View>
          </Card>

          {/* 2. Built-In Email / SMTP Setup (₹0 Included Default) */}
          <Card style={{ borderColor: '#4F46E5', borderWidth: 1.5 }}>
            <View style={styles.rowBetween}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={[styles.secTitle, { color: theme.primary }]}>
                  2. Built-In Email / SMTP Sharing (₹0 Free Default Across All Plans)
                </Text>
                <Text style={{ fontSize: 12.5, color: '#475569' }}>
                  Works with Gmail 16-char App Password, Brevo, Zoho, Resend SMTP, AWS SES, or Outlook. Used for password resets, login credentials, receipts &amp; campus sharing.
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Badge label="₹0 INCLUDED" color="#16A34A" />
                {smtp.use_platform_default !== false ? (
                  <Badge label="PLATFORM DEFAULT" color="#0D9488" />
                ) : smtp.enabled && smtp.last_test_status === 'PASSED' ? (
                  <Badge label="ACTIVE & VERIFIED ✓" color="#166534" />
                ) : smtp.last_test_status === 'FAILED' ? (
                  <Badge label="TEST FAILED ✕" color="#DC2626" />
                ) : smtp.enabled ? (
                  <Badge label="ENABLED · UNTESTED" color="#D97706" />
                ) : (
                  <Badge label="DISABLED" color="#64748B" />
                )}
              </View>
            </View>

            <ToggleRow
              label="Enable Institution Email / SMTP"
              description="Allow outbound password-reset, credential & sharing emails through email (SMTP)."
              value={smtp.enabled !== false}
              onChange={(v) => setSmtp((cur: any) => ({ ...cur, enabled: v }))}
            />

            <ToggleRow
              label="Use Platform Default Email Delivery (Recommended / Zero Setup)"
              description="Keep ON for zero setup, OR turn OFF / edit the custom SMTP fields below to send via your school Gmail / Workspace / Zoho / Brevo server."
              value={smtp.use_platform_default !== false}
              onChange={(v) => setSmtp((cur: any) => ({ ...cur, use_platform_default: v }))}
            />

            {smtp.use_platform_default !== false ? (
              <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', marginBottom: 10 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }}>
                  Platform Default is ON. Editing any custom SMTP field below automatically prepares your custom server setup (for Gmail, a 16-character App Password is required *).
                </Text>
              </View>
            ) : null}

            <View style={styles.grid}>
              <FormField
                label="SMTP Host"
                required={!smtp.use_platform_default}
                autoComplete="off"
                autoCapitalize="none"
                value={smtp.host || ''}
                onChangeText={(v) => setSmtp((c: any) => ({ ...c, host: v, use_platform_default: false }))}
                placeholder="e.g. smtp.gmail.com"
              />
              <NumberField
                label="Port"
                required={!smtp.use_platform_default}
                allowDecimal={false}
                value={Number(smtp.port ?? 587)}
                onChange={(v) => setSmtp((c: any) => ({ ...c, port: v ?? 587 }))}
              />
              <FormField
                label="SMTP Username"
                required={!smtp.use_platform_default}
                autoComplete="off"
                autoCapitalize="none"
                value={smtp.username || ''}
                onChangeText={(v) => setSmtp((c: any) => ({ ...c, username: v, use_platform_default: false }))}
                placeholder="noreply@school.edu"
              />
              <FormField
                label={`16-Char App Password / Secret ${smtp.secret_hint ? `(Saved: ${smtp.secret_hint})` : ''}`}
                required={!smtp.use_platform_default && !smtp.secret_hint}
                autoComplete="new-password"
                secureTextEntry
                value={smtpSecret}
                onChangeText={(v) => {
                  setSmtpSecret(v);
                  if (v.trim()) setSmtp((c: any) => ({ ...c, use_platform_default: false }));
                }}
                placeholder={smtp.secret_hint ? '•••••••••••• (leave blank to keep)' : '16-char Google App Password or API Key'}
                helper={/gmail/i.test(String(smtp.host || '')) ? 'Gmail requires 2-Step Verification + a 16-character Google App Password (spaces auto-trimmed).' : 'For Gmail: enable 2-Step Verification and paste your 16-character Google App Password.'}
              />
              <FormField
                label="From Name"
                value={smtp.from_name || ''}
                onChangeText={(v) => setSmtp((c: any) => ({ ...c, from_name: v }))}
                placeholder="KLE Campus Portal"
              />
              <FormField
                label="From Email"
                required={!smtp.use_platform_default}
                autoComplete="off"
                autoCapitalize="none"
                value={smtp.from_email || ''}
                onChangeText={(v) => setSmtp((c: any) => ({ ...c, from_email: v, use_platform_default: false }))}
                placeholder="noreply@school.edu"
              />
              <FormField
                label="Reply-To (optional)"
                autoComplete="off"
                autoCapitalize="none"
                value={smtp.reply_to || ''}
                onChangeText={(v) => setSmtp((c: any) => ({ ...c, reply_to: v }))}
                placeholder="support@school.edu"
              />
            </View>
            <Text style={styles.fieldLbl}>Encryption</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {ENCRYPTIONS.map((enc) => (
                <Pressable key={enc} onPress={() => setSmtp((c: any) => ({ ...c, encryption: enc }))} style={[styles.chip, (smtp.encryption || 'TLS') === enc && { backgroundColor: '#4F46E5', borderColor: '#4F46E5' }]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: (smtp.encryption || 'TLS') === enc ? '#FFFFFF' : '#334155' }}>{enc}</Text>
                </Pressable>
              ))}
            </View>

            {smtp.last_tested_at ? (
              <Text style={{ fontSize: 12, color: smtp.last_test_status === 'PASSED' ? '#166534' : '#B91C1C', marginBottom: 8 }}>
                Last tested: {new Date(smtp.last_tested_at).toLocaleString()} · Status: {smtp.last_test_status}
                {smtp.last_test_error ? ` · ${smtp.last_test_error}` : ''}
              </Text>
            ) : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <View style={{ marginBottom: 12 }}>
                <Button label="Save SMTP Settings" variant="primary" loading={savingSmtp} onPress={saveSmtp} />
              </View>
              <View style={{ flex: 1, minWidth: 200 }}>
                <FormField label="Test Recipient Email" value={testEmail} onChangeText={setTestEmail} placeholder="admin@school.edu" />
              </View>
              <View style={{ marginBottom: 12 }}>
                <Button label="Send Test Email" variant="accent" loading={testingSmtp} onPress={testSmtpConnection} />
              </View>
            </View>

            <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 6 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                Share Credentials, Links or Notices via Email (SMTP)
              </Text>
              <View style={styles.grid}>
                <FormField label="Recipient Email" value={shareRecipient} onChangeText={setShareRecipient} placeholder="staff-or-parent@example.com" />
                <FormField label="Subject" value={shareSubject} onChangeText={setShareSubject} placeholder="Portal Login / Notice / Receipt" />
              </View>
              <FormField label="Message" multiline value={shareMessage} onChangeText={setShareMessage} placeholder="Write details to share via email..." />
              <Button label="Send Email via SMTP" variant="outline" loading={sendingShare} onPress={sendShareEmail} />
            </View>
          </Card>

          {/* 3. Organization Identity & Primary Admin Account Profile */}
          <Card>
            <Text style={[styles.secTitle, { color: theme.primary }]}>
              3. Organization Identity &amp; Admin Account Profile
            </Text>
            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 10 }}>
              Update your campus details and primary Admin contact profile directly (without temporary onboarding password clutter).
            </Text>
            <View style={styles.grid}>
              <FormField label="Organization Display Name" required value={orgForm.display_name} onChangeText={(v) => setOrgForm((c) => ({ ...c, display_name: v }))} />
              <FormField label="Short Name" value={orgForm.short_name} onChangeText={(v) => setOrgForm((c) => ({ ...c, short_name: v }))} />
              <FormField label="Portal Tagline" value={orgForm.tagline} onChangeText={(v) => setOrgForm((c) => ({ ...c, tagline: v }))} />
              <FormField label="Contact Email" value={orgForm.primary_contact_email} onChangeText={(v) => setOrgForm((c) => ({ ...c, primary_contact_email: v }))} />
              <PhoneField label="Contact Phone" value={orgForm.primary_contact_phone} onChangeDigits={(d) => setOrgForm((c) => ({ ...c, primary_contact_phone: d }))} />
              <FormField label="Admin Full Name" value={orgForm.admin_full_name} onChangeText={(v) => setOrgForm((c) => ({ ...c, admin_full_name: v }))} />
              <FormField label="Admin Email" value={orgForm.admin_email} onChangeText={(v) => setOrgForm((c) => ({ ...c, admin_email: v }))} />
              <FormField label="Admin Username" autoCapitalize="none" value={orgForm.admin_username} onChangeText={(v) => setOrgForm((c) => ({ ...c, admin_username: v }))} />
            </View>
            <Text style={styles.fieldLbl}>Default Password Reset Delivery Mode</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {(['INHERIT_PLATFORM', 'SMTP', 'ADMIN_ASSISTED', 'WHATSAPP', 'SMS'] as const).map((m) => (
                <Pressable
                  key={m}
                  onPress={() => setOrgForm((c) => ({ ...c, auth_delivery_mode: m }))}
                  style={[styles.chip, orgForm.auth_delivery_mode === m && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: orgForm.auth_delivery_mode === m ? '#FFFFFF' : '#334155' }}>
                    {m === 'INHERIT_PLATFORM' ? 'Use Platform Default (SMTP ₹0)' : m.replace(/_/g, ' ')}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Button label="Save Profile & Identity" variant="primary" loading={savingProfile} onPress={saveProfile} />
          </Card>
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16.5, fontWeight: '900', marginBottom: 4 },
  fieldLbl: { fontSize: 12.5, fontWeight: '700', color: '#334155', marginBottom: 6, marginTop: 4 },
  rowBetween: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  webhookBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#99F6E4',
    marginTop: 8
  }
});
