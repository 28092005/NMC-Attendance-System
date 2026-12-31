import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, FormField } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

export default function SuperLoginScreen() {
  const router = useRouter();
  const { login } = useAuth();
  const { theme } = useTheme();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await login({
        identifier: email.trim(),
        password,
        loginAsSuperAdmin: true
      });
      router.replace('/super/tenants' as any);
    } catch (e: any) {
      setError(e.message ?? 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={[styles.root, { backgroundColor: '#0B172A' }]}>
      <View style={styles.wrap}>
        <View style={[styles.hero, { backgroundColor: theme.primary }]}>
          <Text style={styles.heroTitle}>Platform Owner Console</Text>
          <Text style={styles.heroSub}>Restricted sign-in for authorized platform administrators only.</Text>
        </View>

        <Card>
          <Text style={[styles.heading, { color: theme.text }]}>Platform Sign In</Text>
          {error ? <Banner message={error} tone="error" /> : null}

          <FormField
            label="Platform Owner Email"
            required
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            placeholder="owner@yourdomain.com"
            testID="super-login-email"
          />

          <FormField
            label="Password"
            required
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            testID="super-login-password"
          />

          <Button label="Sign In to Console" onPress={handleLogin} size="lg" variant="accent" loading={loading} testID="super-login-submit" />
        </Card>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  wrap: { width: '100%', maxWidth: 440 },
  hero: { borderRadius: 12, padding: 24, marginBottom: 16, borderWidth: 1, borderColor: '#1E3A5F' },
  heroTitle: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  heroSub: { color: '#94A3B8', fontSize: 13, marginTop: 6, lineHeight: 19 },
  heading: { fontSize: 19, fontWeight: '800', marginBottom: 12 }
});
