import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputProps
} from 'react-native';
import { ClockTimePicker, getCurrentHHMM } from '@/components/ClockTimePicker';
import { useTheme } from '@/theme/ThemeContext';

export function Card({ children, style }: { children: React.ReactNode; style?: any }) {
  const { theme } = useTheme();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.card, borderColor: theme.border },
        style
      ]}
    >
      {children}
    </View>
  );
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled,
  loading,
  testID
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'accent' | 'outline' | 'danger';
  size?: 'md' | 'lg';
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
}) {
  const { theme } = useTheme();
  const bg =
    variant === 'primary'
      ? theme.primary
      : variant === 'accent'
        ? theme.accent
        : variant === 'danger'
          ? theme.danger
          : 'transparent';
  const fg = variant === 'outline' ? theme.primary : '#FFFFFF';
  const border = variant === 'outline' ? theme.primary : bg;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        size === 'lg' && styles.buttonLg,
        {
          backgroundColor: bg,
          borderColor: border,
          opacity: disabled ? 0.5 : pressed ? 0.85 : 1
        }
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} size="small" />
      ) : (
        <Text style={[styles.buttonText, size === 'lg' && styles.buttonTextLg, { color: fg }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function FormField({
  label,
  helper,
  error,
  required,
  secureTextEntry,
  ...props
}: TextInputProps & { label: string; helper?: string; error?: string; required?: boolean }) {
  const { theme } = useTheme();
  const [showPassword, setShowPassword] = useState(false);
  const isPasswordField = Boolean(secureTextEntry);

  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.label, { color: theme.text }]}>
        {label}
        {required ? <Text style={{ color: theme.danger, fontWeight: '800' }}> *</Text> : null}
      </Text>
      <View style={styles.inputRow}>
        <TextInput
          {...props}
          secureTextEntry={isPasswordField && !showPassword}
          placeholderTextColor="#94A3B8"
          style={[
            styles.input,
            isPasswordField && styles.inputWithEye,
            {
              color: props.editable === false ? '#475569' : theme.text,
              borderColor: error ? theme.danger : theme.border,
              borderWidth: error ? 1.5 : 1,
              backgroundColor: error ? '#FEF2F2' : props.editable === false ? '#F1F5F9' : '#FFFFFF'
            },
            props.style
          ]}
        />
        {isPasswordField ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
            onPress={() => setShowPassword((v) => !v)}
            style={styles.eyeBtn}
          >
            <Text style={{ fontSize: 13, fontWeight: '700', color: theme.mutedText }}>
              {showPassword ? 'Hide 🙈' : 'View 👁'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {helper ? <Text style={[styles.helper, { color: theme.mutedText }]}>{helper}</Text> : null}
      {error ? <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text> : null}
    </View>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

export function SelectField({
  label,
  value,
  options,
  onChangeValue,
  placeholder = 'Select...',
  helper,
  error,
  required,
  disabled
}: {
  label: string;
  value: string;
  options: ReadonlyArray<SelectOption | string>;
  onChangeValue: (val: string) => void;
  placeholder?: string;
  helper?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const { theme } = useTheme();
  const [modalOpen, setModalOpen] = useState(false);

  const normalized: SelectOption[] = options.map((opt) =>
    typeof opt === 'string' ? { value: opt, label: opt } : opt
  );
  const selectedLabel = normalized.find((o) => o.value === value)?.label ?? (value || '');

  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.label, { color: theme.text }]}>
        {label}
        {required ? <Text style={{ color: theme.danger, fontWeight: '800' }}> *</Text> : null}
      </Text>
      {Platform.OS === 'web' ? (
        React.createElement(
          'select',
          {
            value: value ?? '',
            disabled: Boolean(disabled),
            onChange: (e: any) => onChangeValue(String(e?.target?.value ?? '')),
            style: {
              minHeight: 48,
              width: '100%',
              boxSizing: 'border-box',
              borderWidth: error ? 1.5 : 1,
              borderStyle: 'solid',
              borderColor: error ? theme.danger : theme.border,
              borderRadius: 8,
              paddingLeft: 12,
              paddingRight: 28,
              fontSize: 15,
              color: value ? theme.text : '#94A3B8',
              backgroundColor: disabled ? '#F1F5F9' : error ? '#FEF2F2' : '#FFFFFF',
              cursor: disabled ? 'not-allowed' : 'pointer',
              outline: 'none'
            }
          },
          React.createElement('option', { value: '' }, placeholder),
          ...normalized.map((o) =>
            React.createElement('option', { key: o.value, value: o.value, style: { color: '#0F172A' } }, o.label)
          )
        )
      ) : (
        <>
          <Pressable
            disabled={disabled}
            onPress={() => setModalOpen(true)}
            style={[
              styles.input,
              {
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                borderColor: error ? theme.danger : theme.border,
                borderWidth: error ? 1.5 : 1,
                backgroundColor: disabled ? '#F1F5F9' : error ? '#FEF2F2' : '#FFFFFF'
              }
            ]}
          >
            <Text style={{ fontSize: 16, color: selectedLabel ? theme.text : '#94A3B8' }} numberOfLines={1}>
              {selectedLabel || placeholder}
            </Text>
            <Text style={{ fontSize: 12, color: theme.mutedText }}>▼</Text>
          </Pressable>
          <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => setModalOpen(false)}>
            <Pressable
              onPress={() => setModalOpen(false)}
              style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'center', padding: 20 }}
            >
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, maxHeight: 360, padding: 14, gap: 8 }}>
                <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F2747' }}>{label}</Text>
                <ScrollView style={{ maxHeight: 260 }}>
                  {!required ? (
                    <Pressable
                      onPress={() => {
                        onChangeValue('');
                        setModalOpen(false);
                      }}
                      style={{ paddingVertical: 11, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}
                    >
                      <Text style={{ fontSize: 14, color: '#64748B' }}>{placeholder}</Text>
                    </Pressable>
                  ) : null}
                  {normalized.map((o) => {
                    const active = o.value === value;
                    return (
                      <Pressable
                        key={o.value}
                        onPress={() => {
                          onChangeValue(o.value);
                          setModalOpen(false);
                        }}
                        style={{
                          paddingVertical: 11,
                          paddingHorizontal: 10,
                          borderRadius: 6,
                          backgroundColor: active ? '#EFF6FF' : '#FFFFFF',
                          borderBottomWidth: 1,
                          borderColor: '#E2E8F0'
                        }}
                      >
                        <Text style={{ fontSize: 15, fontWeight: active ? '800' : '500', color: active ? '#0F2747' : '#334155' }}>
                          {o.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            </Pressable>
          </Modal>
        </>
      )}
      {helper ? <Text style={[styles.helper, { color: theme.mutedText }]}>{helper}</Text> : null}
      {error ? <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text> : null}
    </View>
  );
}

/**
 * Standard 12-hour AM/PM clock time picker (emits 24h HH:MM for schema compatibility).
 */
export function TimePickerField({
  label,
  value,
  onChange,
  helper,
  required
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  helper?: string;
  required?: boolean;
  testID?: string;
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.fieldWrap}>
      <ClockTimePicker
        label={label}
        required={required}
        value={value || getCurrentHHMM()}
        onChange={onChange}
      />
      {helper ? <Text style={[styles.helper, { color: theme.mutedText }]}>{helper}</Text> : null}
    </View>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  helper,
  error,
  allowEmpty,
  allowDecimal = true,
  placeholder,
  required,
  testID
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  helper?: string;
  error?: string;
  allowEmpty?: boolean;
  allowDecimal?: boolean;
  placeholder?: string;
  required?: boolean;
  testID?: string;
}) {
  const [draft, setDraft] = useState<string>(value === null || value === undefined ? '' : String(value));

  useEffect(() => {
    const draftNum = draft.trim() === '' || draft === '.' ? null : Number(draft);
    const matches =
      (value === null || value === undefined)
        ? draft.trim() === ''
        : draftNum !== null && !Number.isNaN(draftNum) && draftNum === value;
    if (!matches) {
      setDraft(value === null || value === undefined ? '' : String(value));
    }
  }, [value]);

  return (
    <FormField
      label={label}
      helper={helper}
      error={error}
      required={required}
      testID={testID}
      keyboardType={allowDecimal ? 'decimal-pad' : 'numeric'}
      placeholder={placeholder}
      value={draft}
      onChangeText={(txt) => {
        // Keep only digits and optionally a single decimal point so typing "85." -> "85.6" works seamlessly!
        let cleaned = allowDecimal ? txt.replace(/[^\d.]/g, '') : txt.replace(/[^\d]/g, '');
        if (allowDecimal) {
          const dotIdx = cleaned.indexOf('.');
          if (dotIdx !== -1) {
            cleaned = cleaned.slice(0, dotIdx + 1) + cleaned.slice(dotIdx + 1).replace(/\./g, '');
          }
        }
        setDraft(cleaned);
        if (cleaned.trim() === '') {
          onChange(allowEmpty ? null : 0);
          return;
        }
        if (cleaned === '.' || cleaned.endsWith('.')) {
          const prefix = Number(cleaned.slice(0, -1));
          if (cleaned !== '.' && !Number.isNaN(prefix)) onChange(prefix);
          return;
        }
        const n = Number(cleaned);
        if (!Number.isNaN(n)) onChange(n);
      }}
    />
  );
}

export function ToggleRow({
  label,
  description,
  value,
  onChange,
  testID
}: {
  label: string;
  description?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID?: string;
}) {
  const { theme } = useTheme();
  return (
    <View style={[styles.toggleRow, { borderColor: '#E2E8F0' }]}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={[styles.toggleLabel, { color: theme.text }]}>{label}</Text>
        {description ? <Text style={[styles.helper, { color: theme.mutedText }]}>{description}</Text> : null}
      </View>
      <Switch
        testID={testID}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: '#CBD5E1', true: theme.accent }}
        thumbColor="#FFFFFF"
      />
    </View>
  );
}

export function Badge({ label, color = '#0D9488' }: { label: string; color?: string }) {
  return (
    <View style={[styles.badge, { backgroundColor: `${color}1A`, borderColor: `${color}55` }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

export function Banner({
  message,
  tone = 'info'
}: {
  message: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
}) {
  const map = {
    info: { bg: '#EFF6FF', border: '#93C5FD', text: '#1E3A8A' },
    success: { bg: '#F0FDF4', border: '#86EFAC', text: '#166534' },
    warning: { bg: '#FFF7ED', border: '#FDBA74', text: '#9A3412' },
    error: { bg: '#FEF2F2', border: '#FCA5A5', text: '#991B1B' }
  }[tone];
  return (
    <View style={[styles.banner, { backgroundColor: map.bg, borderColor: map.border }]}>
      <Text style={{ color: map.text, fontSize: 14, fontWeight: '500' }}>{message}</Text>
    </View>
  );
}

export function Toast({
  message,
  tone = 'success',
  durationMs = 3000,
  onDismiss
}: {
  message: string | null;
  tone?: 'success' | 'error';
  durationMs?: number;
  onDismiss?: () => void;
}) {
  useEffect(() => {
    if (!message || !onDismiss) return;
    const t = setTimeout(() => {
      onDismiss();
    }, durationMs);
    return () => clearTimeout(t);
  }, [message, durationMs, onDismiss]);

  if (!message) return null;
  const bg = tone === 'success' ? '#0F766E' : '#B91C1C';

  // Render on document.body on web so it ALWAYS floats visibly inside the live viewport
  // (never hidden behind scroll containers, top-right buttons, or bottom forms)
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createPortal } = require('react-dom');
    return createPortal(
      <div
        role="status"
        aria-live="polite"
        data-testid="app-toast"
        style={{
          position: 'fixed',
          top: 14,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 2147483647,
          pointerEvents: 'none',
          maxWidth: 'calc(100vw - 32px)'
        }}
      >
        <div
          style={{
            pointerEvents: 'auto',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            backgroundColor: bg,
            color: '#FFFFFF',
            padding: '10px 16px',
            borderRadius: 999,
            fontSize: 13,
            fontWeight: 700,
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.25)',
            fontFamily: 'system-ui, -apple-system, sans-serif'
          }}
        >
          <span>{tone === 'success' ? '✓' : '⚠'}</span>
          <span>{message}</span>
          {onDismiss ? (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close notification"
              style={{
                background: 'rgba(255,255,255,0.2)',
                border: 'none',
                color: '#FFFFFF',
                borderRadius: 999,
                width: 20,
                height: 20,
                cursor: 'pointer',
                fontWeight: 900,
                fontSize: 11,
                lineHeight: '20px',
                padding: 0,
                marginLeft: 2
              }}
            >
              ×
            </button>
          ) : null}
        </div>
      </div>,
      document.body
    );
  }

  return (
    <View style={styles.toastOuter} pointerEvents="box-none">
      <Pressable onPress={onDismiss} style={[styles.toast, { backgroundColor: bg }]} testID="app-toast">
        <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>
          {tone === 'success' ? '✓  ' : '⚠  '}
          {message}
        </Text>
        <Text style={{ color: '#FFFFFFCC', fontSize: 13, fontWeight: '900', marginLeft: 8 }}>×</Text>
      </Pressable>
    </View>
  );
}

export function LoadingView({ label = 'Loading...' }: { label?: string }) {
  const { theme } = useTheme();
  return (
    <View style={styles.centerBox}>
      <ActivityIndicator size="large" color={theme.accent} />
      <Text style={{ marginTop: 10, color: theme.mutedText }}>{label}</Text>
    </View>
  );
}

export function EmptyState({ title, subtitle }: { title: string; subtitle?: string }) {
  const { theme } = useTheme();
  return (
    <View style={styles.centerBox}>
      <Text style={{ fontSize: 16, fontWeight: '700', color: theme.text }}>{title}</Text>
      {subtitle ? <Text style={{ marginTop: 6, color: theme.mutedText, textAlign: 'center' }}>{subtitle}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 18,
    marginBottom: 16
  },
  button: {
    minHeight: 48,
    paddingHorizontal: 18,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  buttonLg: {
    minHeight: 54,
    paddingHorizontal: 28
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center'
  },
  buttonTextLg: {
    fontSize: 17
  },
  fieldWrap: {
    marginBottom: 14,
    flex: 1,
    minWidth: 160
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6
  },
  inputRow: {
    position: 'relative',
    justifyContent: 'center',
    width: '100%'
  },
  input: {
    minHeight: 48,
    width: '100%',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 15,
    minWidth: 0
  },
  inputWithEye: {
    paddingRight: 88
  },
  eyeBtn: {
    position: 'absolute',
    right: 6,
    minHeight: 38,
    minWidth: 74,
    paddingHorizontal: 10,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center'
  },
  helper: {
    fontSize: 12,
    marginTop: 4
  },
  errorText: {
    fontSize: 12,
    marginTop: 4,
    fontWeight: '600'
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1
  },
  toggleLabel: {
    fontSize: 15,
    fontWeight: '600'
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexShrink: 1
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 16,
    flexShrink: 1
  },
  banner: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginBottom: 14
  },
  toastOuter: {
    position: 'absolute',
    top: 14,
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 99999
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: 460,
    width: '100%',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8
  },
  centerBox: {
    padding: 40,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
