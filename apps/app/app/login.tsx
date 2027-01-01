import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { PublicLayout } from '@/components/PublicLayout';
import { Banner, Button, Card, FormField } from '@/components/ui';
import { resolveHomeRoute, useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

const SIGNIN_ROLES = [
  { icon: '🎓', label: 'Principal & Org Admin', desc: 'Dashboard, rules, roles, branding & audit' },
  { icon: '👩‍🏫', label: 'Teachers & Faculty', desc: 'Class rolls, gate passes & leave requests' },
  { icon: '🛡', label: 'Gate Security / Kiosk', desc: 'QR gate scanning & temporary day passes' },
  { icon: '🏠', label: 'Hostel Wardens & Mess', desc: 'Curfew logs, meal slots & wallet checks' }
];

export default function LoginScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isPhone = width < 768;
  const { login } = useAuth();
  const { theme } = useTheme();

  const [tenantSlug, setTenantSlug] = useState('');
  const [showWorkspaceField, setShowWorkspaceField] = useState(false);
  const [accessCode, setAccessCode] = useState('');
  const [showAccessCodeField, setShowAccessCodeField] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pendingPayUrl, setPendingPayUrl] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const qs = new URLSearchParams(window.location.search);
      const blk = qs.get('blocked');
      if (blk === 'hold') {
        setError('Your organization account is currently ON HOLD by Platform Admin. Please contact support to restore access.');
      } else if (blk === 'suspended') {
        setError('Your organization account has been suspended by Platform Admin.');
      }
    }
  }, []);

  const handleLogin = async () => {
    setError(null);
    setPendingPayUrl(null);
    const fe: Record<string, string> = {};
    if (!identifier.trim()) fe.identifier = 'Required (*): Please enter your email or username.';
    if (!password) fe.password = 'Required (*): Please enter your password.';
    if (showWorkspaceField && !tenantSlug.trim()) fe.tenantSlug = 'Required (*): Please enter your workspace slug.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setError('Please fill in all required (*) fields highlighted in red.');
      return;
    }
    setLoading(true);
    try {
      const res = await login({
        tenantSlug: tenantSlug.trim() || undefined,
        identifier: identifier.trim(),
        password,
        accessCode: accessCode.trim().toUpperCase() || undefined,
        loginAsSuperAdmin: false
      });
      if (res.user.mustChangePassword) {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
          window.location.replace('/change-password');
        } else {
          router.replace('/change-password' as any);
        }
        return;
      }
      const nextRoute = resolveHomeRoute(res.user, res.tenant?.slug);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.replace(nextRoute);
      } else {
        router.replace(nextRoute as any);
      }
    } catch (e: any) {
      if (e.code === 'WORKSPACE_REQUIRED') {
        setShowWorkspaceField(true);
      }
      if (e.code === 'ACCESS_CODE_REQUIRED' || e.code === 'INVALID_ACCESS_CODE') {
        setShowAccessCodeField(true);
      }
      if (e.code === 'PAYMENT_REQUIRED' && e.data?.paymentUrl) {
        setPendingPayUrl(String(e.data.paymentUrl));
      }
      setError(e.message ?? 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const infoPanelJsx = (
    <View style={isPhone ? styles.infoPanelMobile : styles.infoPanel}>
      <Text style={{ color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.2, marginBottom: 6 }}>
        UNIFIED CAMPUS ACCESS
      </Text>
      <Text style={{ color: '#FFFFFF', fontSize: isPhone ? 21 : 28, fontWeight: '900', lineHeight: isPhone ? 27 : 35, marginBottom: 8 }}>
        One Secure Sign-In for Every Campus Role
      </Text>
      <Text style={{ color: '#CBD5E1', fontSize: isPhone ? 13 : 14, lineHeight: 20, marginBottom: 16 }}>
        You are automatically routed to your organization&apos;s isolated workspace, branding, and permitted modules.
      </Text>

      <View style={{ gap: 8 }}>
        {SIGNIN_ROLES.map((r) => (
          <View key={r.label} style={styles.roleRow}>
            <Text style={{ fontSize: 18 }}>{r.icon}</Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>{r.label}</Text>
              <Text style={{ color: '#94A3B8', fontSize: 11.5 }}>{r.desc}</Text>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.secStrip}>
        <Text style={styles.secTxt}>🔒 Encrypted Auth</Text>
        <Text style={styles.secTxt}>🛡 Campus Isolated</Text>
        <Text style={styles.secTxt}>🔑 Code-Gated Trials</Text>
      </View>
    </View>
  );

  const loginCardJsx = (
    <Card style={isPhone ? styles.loginCardMobile : styles.loginCard}>
      <Text style={[styles.heading, { color: theme.primary }, isPhone && { fontSize: 21 }]}>Organization Login</Text>
      <Text style={{ color: theme.mutedText, fontSize: 13, marginBottom: 16 }}>
        Enter your registered email or username and password to open your portal.
      </Text>
      {error ? <Banner message={error} tone="error" /> : null}
      {pendingPayUrl ? (
        <View style={{ marginBottom: 12 }}>
          <Button
            label="Pay Invoice & Activate Workspace →"
            variant="accent"
            onPress={() => router.push(pendingPayUrl as any)}
          />
        </View>
      ) : null}

      <View style={{ width: '100%', flexDirection: 'column' }}>
        <FormField
          label="Email or Username"
          required
          autoComplete="username"
          error={fieldErrors.identifier}
          value={identifier}
          onChangeText={(v) => {
            setIdentifier(v);
            if (fieldErrors.identifier) setFieldErrors((c) => ({ ...c, identifier: '' }));
          }}
          autoCapitalize="none"
          placeholder="name@campus.edu"
          testID="login-identifier"
        />

        <FormField
          label="Password"
          required
          autoComplete="current-password"
          error={fieldErrors.password}
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            if (fieldErrors.password) setFieldErrors((c) => ({ ...c, password: '' }));
          }}
          secureTextEntry
          testID="login-password"
        />

        {showWorkspaceField ? (
          <FormField
            label="Workspace Slug"
            required
            helper="Multiple campuses share this username — enter your organization slug."
            value={tenantSlug}
            onChangeText={setTenantSlug}
            autoCapitalize="none"
            placeholder="e.g. nmc-campus"
            testID="login-tenant-slug"
          />
        ) : null}

        <Pressable
          onPress={() => setShowAccessCodeField((v) => !v)}
          style={{ alignSelf: 'flex-start', marginBottom: 10, paddingVertical: 4 }}
        >
          <Text style={{ color: '#0D9488', fontWeight: '800', fontSize: 13 }}>
            {showAccessCodeField ? '▾ Hide Access Code Field' : '🔑 Free Trial? Enter Code'}
          </Text>
        </Pressable>

        {showAccessCodeField ? (
          <FormField
            label="Access Code (Issued by Platform Admin)"
            required
            helper="Required once to unlock your approved Free Trial or newly onboarded workspace."
            value={accessCode}
            onChangeText={(v) => setAccessCode(v.toUpperCase())}
            autoCapitalize="characters"
            placeholder="e.g. OSID-7F4K-9M2P"
            testID="login-access-code"
          />
        ) : null}
      </View>

      <Button label="Sign In to Workspace →" onPress={handleLogin} size="lg" loading={loading} testID="login-submit" />

      <View style={{ marginTop: 18, alignItems: 'center', gap: 8 }}>
        <Pressable onPress={() => router.push('/forgot-password' as any)}>
          <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 14, textAlign: 'center' }}>
            Forgot password? Reset with 6-digit OTP
          </Text>
        </Pressable>
        <Text style={{ color: theme.mutedText, fontSize: 13, textAlign: 'center', marginTop: 6 }}>
          Don&apos;t have an account? Ask your Super Admin /{' '}
          <Text
            onPress={() => router.push('/enquiry' as any)}
            style={{ color: theme.primary, fontWeight: '700', textDecorationLine: 'underline' }}
          >
            contact us
          </Text>
        </Text>
      </View>
    </Card>
  );

  return (
    <PublicLayout>
      <View style={[styles.root, isPhone && { paddingHorizontal: 14, paddingVertical: 18 }]}>
        {isPhone ? (
          <View style={styles.mobileStack}>
            {loginCardJsx}
            {infoPanelJsx}
          </View>
        ) : (
          <View style={styles.split}>
            {infoPanelJsx}
            {loginCardJsx}
          </View>
        )}
      </View>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  root: { width: '100%', paddingHorizontal: 32, paddingVertical: 44, alignItems: 'center', justifyContent: 'center' },
  split: { width: '100%', maxWidth: 1020, flexDirection: 'row', gap: 24, alignItems: 'stretch' },
  mobileStack: { width: '100%', flexDirection: 'column', gap: 16 },
  infoPanel: {
    flex: 1.15,
    minWidth: 0,
    backgroundColor: '#0A192F',
    borderRadius: 16,
    padding: 28,
    borderWidth: 1.5,
    borderColor: '#1E3A5F',
    justifyContent: 'center'
  },
  infoPanelMobile: {
    width: '100%',
    backgroundColor: '#0A192F',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1.5,
    borderColor: '#1E3A5F'
  },
  roleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: 10, backgroundColor: '#112240', borderWidth: 1, borderColor: '#1E3A5F' },
  secStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 18, paddingTop: 14, borderTopWidth: 1, borderTopColor: '#1E293B' },
  secTxt: { color: '#5EEAD4', fontSize: 12, fontWeight: '700' },
  loginCard: { flex: 1, minWidth: 0, justifyContent: 'center' },
  loginCardMobile: { width: '100%', padding: 18 },
  heading: { fontSize: 24, fontWeight: '900', marginBottom: 4 }
});
