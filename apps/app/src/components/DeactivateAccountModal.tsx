import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { DEACTIVATION_REASON_OPTIONS } from '@campus/shared';
import { Button, FormField, SelectField } from '@/components/ui';

interface DeactivateAccountModalProps {
  visible: boolean;
  entityLabel?: string;
  targetName?: string;
  busy?: boolean;
  serverError?: string | null;
  onConfirm: (payload: { reason: string; notes: string; adminPassword: string }) => Promise<void> | void;
  onCancel: () => void;
}

export function DeactivateAccountModal({
  visible,
  entityLabel = 'Account',
  targetName,
  busy = false,
  serverError,
  onConfirm,
  onCancel
}: DeactivateAccountModalProps) {
  const [reasonKey, setReasonKey] = useState<string>('');
  const [customReason, setCustomReason] = useState('');
  const [notes, setNotes] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setReasonKey('');
      setCustomReason('');
      setNotes('');
      setAdminPassword('');
      setConfirmed(false);
      setLocalErr(null);
    }
  }, [visible]);

  const resolvedReason =
    reasonKey === 'OTHER'
      ? customReason.trim()
      : DEACTIVATION_REASON_OPTIONS.find((o) => o.value === reasonKey)?.label ?? reasonKey.trim();

  const handleSubmit = async () => {
    setLocalErr(null);
    if (!reasonKey) {
      setLocalErr('Please select a reason for deactivation.');
      return;
    }
    if (reasonKey === 'OTHER' && customReason.trim().length < 3) {
      setLocalErr('Please specify the custom reason (minimum 3 characters).');
      return;
    }
    if (!adminPassword.trim()) {
      setLocalErr('Enter your current Admin password to authorize deactivation.');
      return;
    }
    if (!confirmed) {
      setLocalErr('Please tick the confirmation box to proceed.');
      return;
    }
    await onConfirm({
      reason: resolvedReason,
      notes: notes.trim(),
      adminPassword
    });
  };

  const errMsg = localErr || serverError || null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable
        onPress={onCancel}
        style={{
          flex: 1,
          backgroundColor: 'rgba(15, 23, 42, 0.56)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16
        }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '92%',
            backgroundColor: '#FFFFFF',
            borderRadius: 14,
            borderWidth: 1,
            borderColor: '#CBD5E1',
            overflow: 'hidden'
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingHorizontal: 18,
              paddingVertical: 14,
              borderBottomWidth: 1,
              borderColor: '#E2E8F0',
              backgroundColor: '#FEF2F2'
            }}
          >
            <Text style={{ fontSize: 16.5, fontWeight: '800', color: '#991B1B' }}>
              Deactivate {entityLabel}
            </Text>
            <Pressable
              onPress={onCancel}
              accessibilityLabel="Cancel deactivation"
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                backgroundColor: '#FFFFFF',
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1,
                borderColor: '#FECACA'
              }}
            >
              <Text style={{ fontWeight: '800', color: '#475569' }}>✕</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }}>
            <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>
              Deactivating{' '}
              <Text style={{ fontWeight: '800', color: '#0F172A' }}>{targetName || `this ${entityLabel.toLowerCase()}`}</Text>{' '}
              disables login and attendance marking immediately while preserving all historical records in the audit log.
            </Text>

            <SelectField
              label="Reason for Deactivation"
              required
              value={reasonKey}
              placeholder="Select deactivation reason..."
              options={DEACTIVATION_REASON_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChangeValue={(v) => {
                setReasonKey(v);
                if (localErr) setLocalErr(null);
              }}
            />

            {reasonKey === 'OTHER' ? (
              <FormField
                label="Specify Reason"
                required
                value={customReason}
                onChangeText={(v) => {
                  setCustomReason(v);
                  if (localErr) setLocalErr(null);
                }}
                placeholder="Enter specific reason for deactivation..."
              />
            ) : null}

            <FormField
              label="Additional Notes (Optional)"
              value={notes}
              onChangeText={setNotes}
              placeholder="Handover remark, effective date, or reference..."
              multiline
            />

            <FormField
              label="Confirm Admin Password"
              required
              secureTextEntry
              autoComplete="current-password"
              value={adminPassword}
              onChangeText={(v) => {
                setAdminPassword(v);
                if (localErr) setLocalErr(null);
              }}
              placeholder="Enter your current Admin password"
            />

            <Pressable
              onPress={() => {
                setConfirmed((v) => !v);
                if (localErr) setLocalErr(null);
              }}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 10,
                padding: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: confirmed ? '#0D9488' : '#CBD5E1',
                backgroundColor: confirmed ? '#F0FDFA' : '#F8FAFC'
              }}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  marginTop: 2,
                  borderRadius: 4,
                  borderWidth: 1.5,
                  borderColor: confirmed ? '#0D9488' : '#64748B',
                  backgroundColor: confirmed ? '#0D9488' : '#FFFFFF',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {confirmed ? <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>✓</Text> : null}
              </View>
              <Text style={{ flex: 1, fontSize: 12.5, color: '#334155', lineHeight: 18 }}>
                I confirm disabling access for{' '}
                <Text style={{ fontWeight: '700' }}>{targetName || 'this account'}</Text>. Historical data remains preserved and can be reactivated anytime.
              </Text>
            </Pressable>

            {errMsg ? (
              <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#B91C1C' }}>{errMsg}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
              <Button label="Cancel" variant="outline" onPress={onCancel} disabled={busy} />
              <Button
                label={busy ? 'Deactivating...' : 'Confirm Deactivate'}
                variant="danger"
                loading={busy}
                onPress={() => void handleSubmit()}
              />
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
