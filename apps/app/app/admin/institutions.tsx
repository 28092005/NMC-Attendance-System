import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { UNIT_TYPES } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

export default function InstitutionsScreen() {
  const { institutions, refreshInstitutions } = useAuth();
  const { theme } = useTheme();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [unitType, setUnitType] = useState<(typeof UNIT_TYPES)[number]>('SCHOOL');
  const [customUnitType, setCustomUnitType] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const create = async () => {
    setErr(null);
    const fe: Record<string, string> = {};
    if (code.trim().length < 2) fe.code = 'Required (*): Enter a unit code (min 2 characters).';
    if (name.trim().length < 2) fe.name = 'Required (*): Enter a unit name (min 2 characters).';
    if (unitType === 'OTHER' && customUnitType.trim().length < 2) {
      fe.customUnitType = 'Required (*): Enter the custom unit type name (e.g. Library, Sports Complex, Clinic).';
    }
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }
    try {
      await apiRequest('/api/v1/institutions', {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          unit_type: unitType,
          custom_unit_type: unitType === 'OTHER' ? customUnitType.trim() : null
        })
      });
      setCode('');
      setName('');
      setCustomUnitType('');
      setFieldErrors({});
      setToast('Institution unit created with version 1 default settings');
      await refreshInstitutions();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <AppShell title="Institutions & Units" subtitle="School, PU college, hostel, canteen, mess, or custom units inside your tenant">
      {err ? <Banner message={err} tone="error" /> : null}
      <Card>
        <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 10 }}>
          Existing Units ({institutions.length})
        </Text>
        {institutions.map((i: any) => (
          <View key={i.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
            <View>
              <Text style={{ fontWeight: '700', color: theme.text }}>{i.name}</Text>
              <Text style={{ fontSize: 12, color: theme.mutedText }}>Code: {i.code}</Text>
            </View>
            <Badge
              label={i.unit_type === 'OTHER' && i.custom_unit_type ? String(i.custom_unit_type).toUpperCase() : i.unit_type.replace('_', ' ')}
              color={theme.accent}
            />
          </View>
        ))}
      </Card>

      <Card>
        <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 12 }}>Add Institution / Unit</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <FormField
            label="Unit Code"
            required
            error={fieldErrors.code}
            value={code}
            onChangeText={(v) => { setCode(v); if (fieldErrors.code) setFieldErrors((c) => ({ ...c, code: '' })); }}
            placeholder="NMC-CANTEEN"
          />
          <FormField
            label="Unit Name"
            required
            error={fieldErrors.name}
            value={name}
            onChangeText={(v) => { setName(v); if (fieldErrors.name) setFieldErrors((c) => ({ ...c, name: '' })); }}
            placeholder="Main Campus Canteen"
          />
        </View>
        <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>Unit Type</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: unitType === 'OTHER' ? 10 : 14 }}>
          {UNIT_TYPES.map((ut) => (
            <Pressable
              key={ut}
              onPress={() => setUnitType(ut)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: unitType === ut ? theme.primary : theme.border,
                backgroundColor: unitType === ut ? theme.primary : '#FFFFFF'
              }}
            >
              <Text style={{ color: unitType === ut ? '#FFFFFF' : theme.text, fontWeight: '600', fontSize: 13 }}>
                {ut.replace('_', ' ')}
              </Text>
            </Pressable>
          ))}
        </View>
        {unitType === 'OTHER' ? (
          <View style={{ marginBottom: 12 }}>
            <FormField
              label="Custom Unit Type Name"
              required
              error={fieldErrors.customUnitType}
              value={customUnitType}
              onChangeText={(v) => {
                setCustomUnitType(v);
                if (fieldErrors.customUnitType) setFieldErrors((c) => ({ ...c, customUnitType: '' }));
              }}
              placeholder="e.g. Library, Sports Complex, Clinic, Research Lab"
            />
          </View>
        ) : null}
        <Button label="Create Unit" variant="accent" size="lg" onPress={create} />
      </Card>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
