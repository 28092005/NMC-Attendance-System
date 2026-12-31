import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { evaluatePasswordStrength } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { Banner, Button, Card, FormField } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

export default function ChangePasswordScreen() {
  const router = useRouter();
  const { user, tenant, logout } = useAuth();
  const { theme } = useTheme();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    setErr(null);
    setMsg(null);
    const fe: Record<string, string> = {};
    if (!currentPassword) fe.currentPassword = 'Required (*): Enter your current or temporary password.';
    const strength = evaluatePasswordStrength(newPassword, { currentPassword });
    if (!strength.ok) fe.newPassword = strength.message || 'Please choose a stronger password.';
    if (!confirmPassword) fe.confirmPassword = 'Required (*): Confirm your new password.';
    else if (newPassword !== confirmPassword) fe.confirmPassword = 'Passwords do not match.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }
    setLoading(true);
    try {
      await apiRequest('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword })
      });
      setMsg('Password updated! Redirecting you to sign in with your new password...');
      setTimeout(async () => {
        await logout();
        router.replace('/login' as any);
      }, 1000);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={[styles.root, { backgroundColor: theme.surface }]}>
      <View style={{ width: '100%', maxWidth: 460 }}>
        <Card>
          <Text style={{ fontSize: 22, fontWeight: '800', color: theme.primary, marginBottom: 6 }}>
            {user?.mustChangePassword ? 'Set New Password (Required)' : 'Change Password'}
          </Text>
          {user?.mustChangePassword ? (
            <Banner
              tone="warning"
              message="Your temporary password must be replaced before accessing any other page."
            />
          ) : null}
          {err ? <Banner message={err} tone="error" /> : null}
          {msg ? <Banner message={msg} tone="success" /> : null}

          <FormField
            label="Current / Temporary Password"
            required
            error={fieldErrors.currentPassword}
            secureTextEntry
            autoComplete="current-password"
            value={currentPassword}
            onChangeText={(v) => { setCurrentPassword(v); if (fieldErrors.currentPassword) setFieldErrors((c) => ({ ...c, currentPassword: '' })); }}
          />
          <FormField
            label="New Password"
            required
            error={fieldErrors.newPassword}
            secureTextEntry
            autoComplete="new-password"
            value={newPassword}
            onChangeText={(v) => { setNewPassword(v); if (fieldErrors.newPassword) setFieldErrors((c) => ({ ...c, newPassword: '' })); }}
          />
          <PasswordStrengthMeter password={newPassword} currentPassword={currentPassword} />
          <FormField
            label="Confirm New Password"
            required
            error={fieldErrors.confirmPassword}
            secureTextEntry
            autoComplete="new-password"
            value={confirmPassword}
            onChangeText={(v) => { setConfirmPassword(v); if (fieldErrors.confirmPassword) setFieldErrors((c) => ({ ...c, confirmPassword: '' })); }}
          />
          <Button label="Save New Password" variant="accent" size="lg" loading={loading} onPress={submit} />
          {!user?.mustChangePassword && tenant?.slug ? (
            <View style={{ marginTop: 12 }}>
              <Button label="Cancel" variant="outline" onPress={() => router.replace(`/${tenant.slug}/dashboard` as any)} />
            </View>
          ) : null}
        </Card>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24 }
});
