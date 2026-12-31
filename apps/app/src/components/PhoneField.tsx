import React from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '@/theme/ThemeContext';

/**
 * Standardized Indian mobile input:
 * - Fixed "+91" country code badge kept separate from the editable field
 * - Accepts digits only, strictly capped at 10 digits
 * - Displays inline validation if partially filled (< 10 digits)
 */
export function PhoneField({
  label,
  value,
  onChangeDigits,
  required,
  error,
  helper,
  placeholder = '9876543210'
}: {
  label: string;
  value: string;
  onChangeDigits: (digits10: string) => void;
  required?: boolean;
  error?: string;
  helper?: string;
  placeholder?: string;
}) {
  const { theme } = useTheme();
  const digits = String(value ?? '').replace(/\D/g, '');
  const clean10 = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.slice(0, 10);
  const partialError = clean10.length > 0 && clean10.length < 10 ? 'Enter exactly 10 digits (excluding +91).' : undefined;
  const shownError = error || partialError;

  return (
    <View style={styles.wrap}>
      <Text style={[styles.label, { color: theme.text }]}>
        {label}
        {required ? <Text style={{ color: theme.danger, fontWeight: '800' }}> *</Text> : null}
      </Text>
      <View
        style={[
          styles.row,
          {
            borderColor: shownError ? theme.danger : theme.border,
            borderWidth: shownError ? 1.5 : 1,
            backgroundColor: shownError ? '#FEF2F2' : '#FFFFFF'
          }
        ]}
      >
        <View style={styles.prefixBox}>
          <Text style={styles.prefixTxt}>+91</Text>
        </View>
        <TextInput
          keyboardType="number-pad"
          maxLength={10}
          value={clean10}
          onChangeText={(txt) => onChangeDigits(txt.replace(/\D/g, '').slice(0, 10))}
          placeholder={placeholder}
          placeholderTextColor="#94A3B8"
          style={[styles.input, { color: theme.text }]}
        />
        <Text style={[styles.counter, { color: clean10.length === 10 ? '#16A34A' : '#94A3B8' }]}>
          {clean10.length}/10
        </Text>
      </View>
      {helper ? <Text style={[styles.helper, { color: theme.mutedText }]}>{helper}</Text> : null}
      {shownError ? <Text style={[styles.errorText, { color: theme.danger }]}>{shownError}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 12, width: '100%' },
  label: { fontSize: 13, fontWeight: '700', marginBottom: 5 },
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, overflow: 'hidden', minHeight: 46 },
  prefixBox: { paddingHorizontal: 12, height: 46, backgroundColor: '#F1F5F9', borderRightWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  prefixTxt: { fontSize: 14, fontWeight: '800', color: '#0F2747' },
  input: { flex: 1, minWidth: 0, height: 44, paddingHorizontal: 12, fontSize: 15, fontWeight: '600' },
  counter: { fontSize: 11, fontWeight: '700', paddingRight: 10 },
  helper: { fontSize: 11.5, marginTop: 3 },
  errorText: { fontSize: 11.5, fontWeight: '700', marginTop: 3 }
});
