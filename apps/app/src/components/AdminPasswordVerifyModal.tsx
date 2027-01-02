import React, { useEffect, useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { Button, FormField } from '@/components/ui';

interface AdminPasswordVerifyModalProps {
  visible: boolean;
  targetLabel?: string;
  onVerified: () => void;
  onCancel: () => void;
}

export function AdminPasswordVerifyModal({
  visible,
  targetLabel,
  onVerified,
  onCancel
}: AdminPasswordVerifyModalProps) {
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) {
      setPassword('');
      setErr(null);
      setBusy(false);
    }
  }, [visible]);

  const handleVerify = async () => {
    if (!password.trim()) {
      setErr('Please enter your Admin password.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<{ verified?: boolean }>('/api/v1/auth/verify-password', {
        method: 'POST',
        body: JSON.stringify({ password })
      });
      if (!res?.verified) {
        setErr('Verification failed. Please check your password.');
        return;
      }
      setPassword('');
      onVerified();
    } catch (e: any) {
      setErr(e?.message || 'Incorrect password. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable
        onPress={onCancel}
        style={{
          flex: 1,
          backgroundColor: 'rgba(15, 23, 42, 0.55)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16
        }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: '100%',
            maxWidth: 420,
            backgroundColor: '#FFFFFF',
            borderRadius: 14,
            padding: 20,
            borderWidth: 1,
            borderColor: '#CBD5E1',
            gap: 12
          }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747' }}>
              Confirm Admin Password
            </Text>
            <Pressable
              onPress={onCancel}
              accessibilityLabel="Cancel password verification"
              style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontWeight: '800', color: '#475569' }}>✕</Text>
            </Pressable>
          </View>

          <Text style={{ fontSize: 13, color: '#475569', lineHeight: 19 }}>
            {targetLabel
              ? `Enter your current Admin password to unlock editing for ${targetLabel}.`
              : 'Enter your current Admin password to unlock record editing.'}
          </Text>

          <FormField
            label="Admin Password"
            required
            secureTextEntry
            autoComplete="current-password"
            value={password}
            onChangeText={(v) => {
              setPassword(v);
              if (err) setErr(null);
            }}
            onSubmitEditing={() => void handleVerify()}
            placeholder="Enter current password"
            error={err ?? undefined}
          />

          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
            <Button label="Cancel" variant="outline" onPress={onCancel} disabled={busy} />
            <Button label={busy ? 'Verifying...' : 'Verify & Unlock'} variant="primary" loading={busy} onPress={() => void handleVerify()} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
