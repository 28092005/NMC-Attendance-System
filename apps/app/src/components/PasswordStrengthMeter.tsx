import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { evaluatePasswordStrength } from '@campus/shared';

export function PasswordStrengthMeter({
  password,
  currentPassword,
  minLength = 8
}: {
  password: string;
  currentPassword?: string;
  minLength?: number;
}) {
  if (!password) return null;
  const result = evaluatePasswordStrength(password, { currentPassword, minLength });

  const barColor =
    result.level === 'Strong' ? '#16A34A' : result.level === 'Fair' ? '#D97706' : '#DC2626';
  const fillPct = result.score === 0 ? 12 : result.score * 25;

  return (
    <View style={styles.wrap}>
      <View style={styles.topRow}>
        <Text style={styles.label}>Password Strength</Text>
        <Text style={[styles.level, { color: barColor }]}>{result.level}</Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${fillPct}%`, backgroundColor: barColor }]} />
      </View>
      <View style={styles.checks}>
        {result.checks.map((c) => (
          <Text key={c.id} style={[styles.checkTxt, { color: c.met ? '#166534' : '#64748B' }]}>
            {c.met ? '✓' : '○'} {c.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: -6,
    marginBottom: 12,
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0'
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 },
  label: { fontSize: 11.5, fontWeight: '700', color: '#475569' },
  level: { fontSize: 11.5, fontWeight: '900' },
  track: { height: 6, borderRadius: 999, backgroundColor: '#E2E8F0', overflow: 'hidden', marginBottom: 8 },
  fill: { height: '100%', borderRadius: 999 },
  checks: { gap: 2 },
  checkTxt: { fontSize: 11, fontWeight: '600' }
});
