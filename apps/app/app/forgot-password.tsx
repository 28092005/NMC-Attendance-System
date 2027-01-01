import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { evaluatePasswordStrength } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { PublicLayout } from '@/components/PublicLayout';
import { Banner, Button, Card, FormField } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

export default function ForgotPasswordScreen() {
  const { token: urlToken } = useLocalSearchParams<{ token?: string }>();
  const router = useRouter();
  const { theme } = useTheme();

  const [step, setStep] = useState<'REQUEST' | 'VERIFY'>(urlToken ? 'VERIFY' : 'REQUEST');
  const [identifier, setIdentifier] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [showWorkspaceField, setShowWorkspaceField] = useState(false);
  const [code, setCode] = useState('');
  const [linkToken, setLinkToken] = useState(urlToken ? String(urlToken) : '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (urlToken) {
      setLinkToken(String(urlToken));
      setStep('VERIFY');
    }
  }, [urlToken]);

  const requestCode = async () => {
    setErr(null);
    setMsg(null);
    if (!identifier.trim()) {
      setErr('Enter your registered email or username.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/forgot-password', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          identifier: identifier.trim(),
          tenantSlug: tenantSlug.trim() || undefined
        })
      });
      setMsg(res.message);
      if (res.mode !== 'ADMIN_ASSISTED') {
        setStep('VERIFY');
      }
    } catch (e: any) {
      if (e.code === 'WORKSPACE_REQUIRED') {
        setShowWorkspaceField(true);
      }
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  const submitReset = async () => {
    setErr(null);
    setMsg(null);
    const strength = evaluatePasswordStrength(newPassword);
    if (!strength.ok) {
      setErr(strength.message || 'Please choose a stronger password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErr('New password and confirm password do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/reset-password', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          identifier: identifier.trim(),
          code: linkToken ? undefined : code.trim(),
          token: linkToken ? linkToken.trim() : undefined,
          newPassword
        })
      });
      setMsg(res.message);
      setDone(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <PublicLayout>
      <View style={styles.root}>
        <View style={{ width: '100%', maxWidth: 480 }}>
          <Card>
            <Text style={{ fontSize: 22, fontWeight: '800', color: theme.primary, marginBottom: 6 }}>
              Forgot Password
            </Text>
            <Text style={{ color: theme.mutedText, fontSize: 13, marginBottom: 14, lineHeight: 20 }}>
              {step === 'REQUEST'
                ? 'Enter your registered email or username. We will send a 6-digit verification code via your organization’s verified delivery channel.'
                : linkToken
                  ? 'Verified via your email link. Choose a strong new password below.'
                  : 'Enter the 6-digit verification code sent to your registered channel, then set a strong new password.'}
            </Text>

            {err ? <Banner message={err} tone="error" /> : null}
            {msg ? <Banner message={msg} tone="success" /> : null}

            {done ? (
              <Button label="Go to Sign In" variant="accent" size="lg" onPress={() => router.replace('/login' as any)} />
            ) : step === 'REQUEST' ? (
              <>
                <FormField
                  label="Registered Email or Username"
                  required
                  autoCapitalize="none"
                  autoComplete="off"
                  placeholder="name@campus.edu"
                  value={identifier}
                  onChangeText={setIdentifier}
                />
                {showWorkspaceField ? (
                  <FormField
                    label="Organization Code / Slug"
                    required
                    autoCapitalize="none"
                    autoComplete="off"
                    placeholder="e.g. nmc-campus"
                    value={tenantSlug}
                    onChangeText={setTenantSlug}
                  />
                ) : null}
                <Button
                  label="Send 6-Digit Verification Code"
                  variant="accent"
                  size="lg"
                  loading={loading}
                  onPress={requestCode}
                />
              </>
            ) : (
              <>
                {!linkToken ? (
                  <FormField
                    label="6-Digit Verification Code"
                    required
                    keyboardType="numeric"
                    autoComplete="off"
                    maxLength={6}
                    placeholder="e.g. 482913"
                    helper="Check your email inbox (or spam folder). Expires in 15 minutes."
                    value={code}
                    onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                  />
                ) : null}
                <FormField
                  label="New Password"
                  required
                  autoComplete="new-password"
                  value={newPassword}
                  onChangeText={setNewPassword}
                  secureTextEntry
                />
                <PasswordStrengthMeter password={newPassword} />
                <FormField
                  label="Confirm New Password"
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  secureTextEntry
                />
                <Button
                  label="Verify & Set New Password"
                  variant="accent"
                  size="lg"
                  loading={loading}
                  onPress={submitReset}
                />
                {!linkToken ? (
                  <Pressable onPress={requestCode} style={{ marginTop: 12, alignItems: 'center' }}>
                    <Text style={{ color: theme.accent, fontWeight: '700' }}>Didn&apos;t get the code? Resend</Text>
                  </Pressable>
                ) : null}
              </>
            )}

            <Pressable onPress={() => router.replace('/login' as any)} style={{ marginTop: 16, alignItems: 'center' }}>
              <Text style={{ color: theme.primary, fontWeight: '700' }}>← Back to Sign In</Text>
            </Pressable>
          </Card>
        </View>
      </View>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  root: { width: '100%', minHeight: 540, justifyContent: 'center', alignItems: 'center', padding: 24 }
});
