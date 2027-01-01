import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { isReservedSlug } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { Badge, Banner, Button, Card, FormField, LoadingView } from '@/components/ui';
import { resolveHomeRoute, useAuth } from '@/state/AuthContext';

/**
 * Isolated, branded organization front page & login portal (/:slug/portal).
 * Each organization gets its own logo, favicon, theme colours, header layout, units, and login form.
 */
export default function OrganizationPortalPage() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();
  const router = useRouter();
  const { login } = useAuth();
  const cleanSlug = String(slug ?? '').trim().toLowerCase();

  const [data, setData] = useState<{ organization: any; branding: any; institutions: any[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [accessCode, setAccessCode] = useState('');
  const [showAccessCodeField, setShowAccessCodeField] = useState(false);
  const [platformBgKey, setPlatformBgKey] = useState<string | null>(null);
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [pendingPayUrl, setPendingPayUrl] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    apiRequest<{ platform_background_key: string | null }>('/api/v1/public/platform-background', { skipAuth: true })
      .then((r) => setPlatformBgKey(r.platform_background_key ?? null))
      .catch(() => null);
  }, []);

  useEffect(() => {
    if (!cleanSlug || isReservedSlug(cleanSlug)) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    apiRequest<{ organization: any; branding: any; institutions: any[] }>(
      `/api/v1/public/org-branding/${encodeURIComponent(cleanSlug)}`,
      { skipAuth: true }
    )
      .then((res) => {
        setData(res);
        // Only show the Access Code box automatically on FIRST sign-in for un-unlocked Free Trial / code-gated workspaces
        setShowAccessCodeField(Boolean(res.organization?.require_access_code));
        // Dynamically set browser tab title & favicon for this organization
        if (Platform.OS === 'web' && typeof document !== 'undefined') {
          document.title = `${res.organization.display_name} — Smart QR Attendance`;
          if (res.branding?.favicon_object_key) {
            const href = `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(res.branding.favicon_object_key)}`;
            let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement | null;
            if (!link) {
              link = document.createElement('link');
              link.rel = 'icon';
              document.head.appendChild(link);
            }
            link.href = href;
          }
        }
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [cleanSlug]);

  const handlePortalLogin = async () => {
    setLoginErr(null);
    setPendingPayUrl(null);
    setSigningIn(true);
    try {
      const res = await login({
        tenantSlug: cleanSlug,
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
      const nextRoute = resolveHomeRoute(res.user, cleanSlug);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.replace(nextRoute);
      } else {
        router.replace(nextRoute as any);
      }
    } catch (e: any) {
      if (e.code === 'ACCESS_CODE_REQUIRED' || e.code === 'INVALID_ACCESS_CODE') {
        setShowAccessCodeField(true);
      }
      if (e.code === 'PAYMENT_REQUIRED' && e.data?.paymentUrl) {
        setPendingPayUrl(String(e.data.paymentUrl));
      }
      setLoginErr(e.message ?? 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  };

  if (loading) return <LoadingView label={`Loading ${cleanSlug} portal...`} />;

  if (notFound || !data) {
    return (
      <View style={styles.center}>
        <Card style={{ maxWidth: 460, width: '100%' }}>
          <Text style={{ fontSize: 28, fontWeight: '900', color: '#0F2747' }}>404</Text>
          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 4 }}>Organization Portal Not Found</Text>
          <View style={{ marginVertical: 12 }}>
            <Banner tone="warning" message={`No organization portal exists for "/${cleanSlug}".`} />
          </View>
          <Button label="Go to Home" variant="accent" onPress={() => router.replace('/' as any)} />
        </Card>
      </View>
    );
  }

  const org = data.organization;
  const b = data.branding ?? {};
  const primary = b.primary_color || '#0F2747';
  const accent = b.accent_color || '#0D9488';
  const surface = b.surface_color || '#F8FAFC';
  const textColor = b.text_color || '#0F172A';
  const isCompact = b.layout_mode === 'COMPACT';
  const showLogo = b.show_logo_in_header !== false;
  const showName = b.show_name_in_header !== false;
  const logoUrl = b.logo_object_key
    ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(b.logo_object_key)}`
    : null;
  const activeBgKey = b.background_image_key || platformBgKey || null;
  const bgUrl = activeBgKey
    ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(activeBgKey)}`
    : null;
  const bgOpacity = Math.max(0.05, Math.min(1, Number(b.background_opacity ?? 0.18)));

  return (
    <ScrollView contentContainerStyle={[styles.page, { backgroundColor: surface, position: 'relative' }]}>
      {bgUrl ? (
        <Image
          source={{ uri: bgUrl }}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            width: '100%',
            height: '100%',
            opacity: bgOpacity
          }}
          resizeMode="cover"
        />
      ) : null}
      {/* Branded Organization Header */}
      <View style={[styles.header, { backgroundColor: primary, paddingVertical: isCompact ? 12 : 20 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {showLogo ? (
            logoUrl ? (
              <Image
                source={{ uri: logoUrl }}
                style={{ width: isCompact ? 34 : 48, height: isCompact ? 34 : 48, borderRadius: 8, backgroundColor: '#FFFFFF' }}
                resizeMode="contain"
              />
            ) : (
              <View style={[styles.avatar, { backgroundColor: accent, width: isCompact ? 34 : 48, height: isCompact ? 34 : 48 }]}>
                <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: isCompact ? 12 : 16 }}>
                  {org.display_name.slice(0, 2).toUpperCase()}
                </Text>
              </View>
            )
          ) : null}
          {showName ? (
            <View>
              <Text style={{ color: '#FFFFFF', fontSize: isCompact ? 18 : 24, fontWeight: '900' }}>
                {org.display_name}
              </Text>
              {org.tagline ? (
                <Text style={{ color: '#CBD5E1', fontSize: 12 }}>{org.tagline}</Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <Badge label={`/${org.slug}`} color="#FFFFFF" />
      </View>

      {org.status === 'HOLD' || org.status === 'SUSPENDED' ? (
        <View style={{ padding: 20 }}>
          <Banner
            tone="error"
            message={`This organization portal is currently on ${org.status}. Please contact your administrator or platform support.`}
          />
        </View>
      ) : null}

      {/* Main Split: Branded Welcome + Portal Login */}
      <View style={styles.mainGrid}>
        <View style={styles.welcomeCol}>
          <Text style={{ fontSize: 32, fontWeight: '900', color: textColor }}>
            Welcome to {org.display_name}
          </Text>
          <Text style={{ fontSize: 16, color: '#475569', marginTop: 10, lineHeight: 24 }}>
            {org.tagline || 'Official Smart QR Attendance Portal for students, staff, parents, and campus administrators.'}
          </Text>

          <Text style={{ fontSize: 14, fontWeight: '800', color: primary, marginTop: 24, marginBottom: 10 }}>
            CONNECTED CAMPUS UNITS ({data.institutions.length})
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {data.institutions.map((u) => (
              <View key={u.id} style={styles.unitCard}>
                <Text style={{ fontWeight: '800', color: primary, fontSize: 15 }}>{u.name}</Text>
                <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{u.unit_type.replace('_', ' ')} · {u.code}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.loginCol}>
          <Card>
            <Text style={{ fontSize: 20, fontWeight: '800', color: primary, marginBottom: 4 }}>
              Sign In to {org.short_name || org.display_name}
            </Text>
            <Text style={{ fontSize: 13, color: '#64748B', marginBottom: 14 }}>
              Authorized staff, teachers, guards & administrators only.
            </Text>
            {loginErr ? <Banner message={loginErr} tone="error" /> : null}
            {pendingPayUrl ? (
              <View style={{ marginBottom: 12 }}>
                <Button
                  label="Pay Plan Invoice & Activate Portal →"
                  variant="primary"
                  onPress={() => router.push(pendingPayUrl as any)}
                />
              </View>
            ) : null}
            <FormField
              label="Email or Username"
              required
              autoCapitalize="none"
              autoComplete="username"
              value={identifier}
              onChangeText={setIdentifier}
            />
            <FormField
              label="Password"
              required
              secureTextEntry
              autoComplete="current-password"
              value={password}
              onChangeText={setPassword}
            />
            <Pressable
              onPress={() => setShowAccessCodeField((v) => !v)}
              style={{ alignSelf: 'flex-start', marginBottom: 10, paddingVertical: 4 }}
            >
              <Text style={{ color: accent, fontWeight: '800', fontSize: 13 }}>
                {showAccessCodeField ? '▾ Hide Access Code Field' : '🔑 Free Trial? Enter Code'}
              </Text>
            </Pressable>
            {showAccessCodeField ? (
              <FormField
                label="First-Login Free Trial Access Code"
                helper="Required ONLY on your first sign-in to unlock the portal. Afterward use your password."
                value={accessCode}
                onChangeText={(v) => setAccessCode(v.toUpperCase())}
                autoCapitalize="characters"
                placeholder="e.g. OSID-7F4K-9M2P"
              />
            ) : null}
            <Button
              label="Sign In"
              size="lg"
              variant="accent"
              loading={signingIn}
              onPress={handlePortalLogin}
            />
            <Pressable onPress={() => router.push('/forgot-password' as any)} style={{ marginTop: 14, alignItems: 'center' }}>
              <Text style={{ color: accent, fontWeight: '700', fontSize: 13 }}>Forgot password?</Text>
            </Pressable>
          </Card>
        </View>
      </View>

      <View style={styles.footer}>
        <Text style={{ color: '#64748B', fontSize: 12 }}>
          Powered by Smart QR Attendance · Isolated Portal for {org.display_name} (`/{org.slug}`)
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, width: '100%' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: '#F8FAFC' },
  header: { width: '100%', paddingHorizontal: 28, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  avatar: { borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  mainGrid: { flex: 1, width: '100%', paddingHorizontal: 32, paddingVertical: 44, flexDirection: 'row', flexWrap: 'wrap', gap: 32, alignItems: 'center' },
  welcomeCol: { flex: 1.3, minWidth: 300 },
  loginCol: { flex: 0.9, minWidth: 300, maxWidth: 440 },
  unitCard: { backgroundColor: '#FFFFFF', borderRadius: 10, padding: 14, borderWidth: 1, borderColor: '#CBD5E1', minWidth: 180 },
  footer: { width: '100%', padding: 20, borderTopWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' }
});
