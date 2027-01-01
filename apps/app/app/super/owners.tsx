import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { evaluatePasswordStrength } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

export default function SuperOwnerScreen() {
  const { theme } = useTheme();
  const [owner, setOwner] = useState<any | null>(null);
  const [profileForm, setProfileForm] = useState({ full_name: '', email: '', phone: '' });
  const [savingProfile, setSavingProfile] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Prevent browser password managers from autofilling saved credentials on mount
  const [unlockInputs, setUnlockInputs] = useState(Platform.OS !== 'web');
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    apiRequest<{ items: any[] }>('/api/v1/super/owners')
      .then((res) => {
        const o = res.items[0] ?? null;
        setOwner(o);
        if (o) {
          setProfileForm({
            full_name: o.full_name || '',
            email: o.email || '',
            phone: o.phone || ''
          });
        }
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const saveProfile = async () => {
    setErr(null);
    if (profileForm.full_name.trim().length < 2) {
      setErr('Full Name must be at least 2 characters.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profileForm.email.trim())) {
      setErr('Enter a valid Platform Owner email address.');
      return;
    }
    setSavingProfile(true);
    try {
      const res = await apiRequest<{ ok: boolean; owner: any }>('/api/v1/super/owners/me', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: profileForm.full_name.trim(),
          email: profileForm.email.trim().toLowerCase(),
          phone: profileForm.phone.trim() || null
        })
      });
      setOwner(res.owner);
      setToast('Platform Owner Name, Email & Phone updated cleanly!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingProfile(false);
    }
  };

  const changePassword = async () => {
    setErr(null);
    const fe: Record<string, string> = {};
    if (!pwForm.currentPassword) fe.currentPassword = 'Required (*): Please enter your current password.';
    const strength = evaluatePasswordStrength(pwForm.newPassword, { currentPassword: pwForm.currentPassword });
    if (!pwForm.newPassword) fe.newPassword = 'Required (*): Please enter a new password.';
    else if (!strength.ok) fe.newPassword = strength.message || 'Please choose a stronger password.';
    if (!pwForm.confirmPassword) fe.confirmPassword = 'Required (*): Please confirm your new password.';
    else if (pwForm.newPassword && pwForm.confirmPassword !== pwForm.newPassword) {
      fe.confirmPassword = 'Passwords do not match.';
    }

    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) password fields highlighted in red.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/api/v1/super/owners/me/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: pwForm.currentPassword,
          newPassword: pwForm.newPassword
        })
      });
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setFieldErrors({});
      setToast('Your Platform Owner password was updated & audit logged!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell
      title="Platform Owner (Single SUPER_ADMIN)"
      subtitle="Manage your Platform Owner Email, Phone Number, Name & Password"
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          <Banner
            tone="info"
            message="Adding additional SUPER_ADMIN accounts is disabled by policy. This system allows strictly 1 Platform Owner."
          />

          <View style={styles.columns}>
            {owner ? (
              <Card style={{ flex: 1, minWidth: 260 }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1, marginBottom: 6 }}>
                  ACTIVE OWNER ACCOUNT
                </Text>
                <Text style={{ fontSize: 22, fontWeight: '900', color: theme.primary }}>{owner.full_name}</Text>
                <Text style={{ color: theme.mutedText, fontSize: 14, marginTop: 4 }}>{owner.email}</Text>
                <Text style={{ color: theme.mutedText, fontSize: 13, marginTop: 2 }}>
                  Phone: {owner.phone || 'Not set'}
                </Text>
                <Text style={{ color: theme.mutedText, fontSize: 12, marginTop: 6, marginBottom: 12 }}>
                  Last login: {owner.last_login_at ? new Date(owner.last_login_at).toLocaleString() : 'Never'}
                </Text>
                <View style={{ marginBottom: 14 }}>
                  <Badge label="SINGLE SUPER_ADMIN" color={theme.accent} />
                </View>

                <View style={{ paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0', gap: 4 }}>
                  <Text style={{ fontSize: 15, fontWeight: '900', color: theme.text, marginBottom: 4 }}>
                    Edit Email, Phone &amp; Name
                  </Text>
                  <FormField
                    label="Full Name"
                    required
                    value={profileForm.full_name}
                    onChangeText={(v) => setProfileForm((c) => ({ ...c, full_name: v }))}
                  />
                  <FormField
                    label="Platform Owner Email"
                    required
                    autoCapitalize="none"
                    value={profileForm.email}
                    onChangeText={(v) => setProfileForm((c) => ({ ...c, email: v }))}
                  />
                  <PhoneField
                    label="Owner Mobile Number (10 digits)"
                    value={profileForm.phone}
                    onChangeDigits={(d) => setProfileForm((c) => ({ ...c, phone: d }))}
                  />
                  <Button label="Save Owner Profile" variant="primary" loading={savingProfile} onPress={saveProfile} />
                </View>
              </Card>
            ) : null}

            <Card style={{ flex: 1.1, minWidth: 260 }}>
              <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text, marginBottom: 4 }}>
                Change My Password
              </Text>
              <Text style={{ fontSize: 12, color: theme.mutedText, marginBottom: 14 }}>
                Password fields are cleared and protected against browser autofill.
              </Text>

              <FormField
                label="Current Password"
                required
                autoComplete="new-password"
                editable={unlockInputs}
                onFocus={() => setUnlockInputs(true)}
                onPressIn={() => setUnlockInputs(true)}
                secureTextEntry
                error={fieldErrors.currentPassword}
                value={pwForm.currentPassword}
                onChangeText={(v) => {
                  setPwForm({ ...pwForm, currentPassword: v });
                  if (fieldErrors.currentPassword) setFieldErrors((cur) => ({ ...cur, currentPassword: '' }));
                }}
              />
              <FormField
                label="New Password"
                required
                autoComplete="new-password"
                editable={unlockInputs}
                onFocus={() => setUnlockInputs(true)}
                onPressIn={() => setUnlockInputs(true)}
                secureTextEntry
                error={fieldErrors.newPassword}
                value={pwForm.newPassword}
                onChangeText={(v) => {
                  setPwForm({ ...pwForm, newPassword: v });
                  if (fieldErrors.newPassword) setFieldErrors((cur) => ({ ...cur, newPassword: '' }));
                }}
              />
              <PasswordStrengthMeter password={pwForm.newPassword} currentPassword={pwForm.currentPassword} />
              <FormField
                label="Confirm New Password"
                required
                autoComplete="new-password"
                editable={unlockInputs}
                onFocus={() => setUnlockInputs(true)}
                onPressIn={() => setUnlockInputs(true)}
                secureTextEntry
                error={fieldErrors.confirmPassword}
                value={pwForm.confirmPassword}
                onChangeText={(v) => {
                  setPwForm({ ...pwForm, confirmPassword: v });
                  if (fieldErrors.confirmPassword) setFieldErrors((cur) => ({ ...cur, confirmPassword: '' }));
                }}
              />
              <Button label="Update Password" variant="accent" size="lg" loading={saving} onPress={changePassword} />
            </Card>
          </View>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, width: '100%' }
});
