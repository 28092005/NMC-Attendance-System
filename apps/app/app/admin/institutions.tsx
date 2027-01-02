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

  // Duplicate Unit state
  const [dupTarget, setDupTarget] = useState<any | null>(null);
  const [dupName, setDupName] = useState('');
  const [dupCode, setDupCode] = useState('');
  const [dupAddr, setDupAddr] = useState('');
  const [duplicating, setDuplicating] = useState(false);

  // Edit Unit state
  const [editTarget, setEditTarget] = useState<any | null>(null);
  const [editName, setEditName] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editType, setEditType] = useState<(typeof UNIT_TYPES)[number]>('SCHOOL');
  const [editCustomType, setEditCustomType] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete Unit state
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleteNeedsForce, setDeleteNeedsForce] = useState(false);
  const [deleteWarning, setDeleteWarning] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const openDuplicate = (inst: any) => {
    setDeleteTarget(null);
    setEditTarget(null);
    setDupTarget(inst);
    setDupName(`${inst.name} — Branch 2`);
    setDupCode(`${inst.code}_B2`);
    setDupAddr('');
  };

  const openEditUnit = (inst: any) => {
    setDeleteTarget(null);
    setDupTarget(null);
    setEditTarget(inst);
    setEditName(inst.name || '');
    setEditCode(inst.code || '');
    setEditType((inst.unit_type || 'SCHOOL') as (typeof UNIT_TYPES)[number]);
    setEditCustomType(inst.custom_unit_type || '');
  };

  const saveEditUnit = async () => {
    if (!editTarget || editName.trim().length < 2 || editCode.trim().length < 2) {
      setErr('Unit Name and Unit Code must be at least 2 characters.');
      return;
    }
    if (editType === 'OTHER' && editCustomType.trim().length < 2) {
      setErr('Enter Custom Unit Type Name (min 2 characters).');
      return;
    }
    setSavingEdit(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          code: editCode.trim().toUpperCase(),
          unit_type: editType,
          custom_unit_type: editType === 'OTHER' ? editCustomType.trim() : null
        })
      });
      setToast(`Updated unit "${editName.trim()}"`);
      setEditTarget(null);
      await refreshInstitutions();
    } catch (e: any) {
      setErr(e?.message || 'Failed to update unit.');
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleUnitActive = async (inst: any) => {
    setErr(null);
    try {
      const nextActive = inst.is_active === false;
      await apiRequest(`/api/v1/institutions/${inst.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive })
      });
      setToast(`${inst.name} ${nextActive ? 'reactivated' : 'deactivated'}.`);
      await refreshInstitutions();
    } catch (e: any) {
      setErr(e?.message || 'Failed to change unit status.');
    }
  };

  const confirmDeleteUnit = async (force = false) => {
    if (!deleteTarget) return;
    setDeleting(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${deleteTarget.id}${force ? '?force=true' : ''}`, {
        method: 'DELETE'
      });
      setToast(`Deleted unit "${deleteTarget.name}".`);
      setDeleteTarget(null);
      setDeleteNeedsForce(false);
      setDeleteWarning(null);
      await refreshInstitutions();
    } catch (e: any) {
      const msg = e?.message || 'Could not delete unit.';
      if (msg.toLowerCase().includes('force delete')) {
        setDeleteNeedsForce(true);
        setDeleteWarning(msg);
      } else {
        setErr(msg);
      }
    } finally {
      setDeleting(false);
    }
  };

  const confirmDuplicate = async () => {
    if (!dupTarget || dupName.trim().length < 2 || dupCode.trim().length < 2) {
      setErr('Enter a valid Unit Name and Unit Code (min 2 chars).');
      return;
    }
    setDuplicating(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${dupTarget.id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          name: dupName.trim(),
          code: dupCode.trim().toUpperCase(),
          address: dupAddr.trim()
        })
      });
      setToast(`Duplicated "${dupTarget.name}" as "${dupName.trim()}" (timings, branding & card templates cloned)!`);
      setDupTarget(null);
      await refreshInstitutions();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setDuplicating(false);
    }
  };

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
          <View key={i.id} style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
            <View style={{ flex: 1, minWidth: 180 }}>
              <Text style={{ fontWeight: '700', color: theme.text }}>{i.name}</Text>
              <Text style={{ fontSize: 12, color: theme.mutedText }}>Code: {i.code}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <Badge
                label={i.unit_type === 'OTHER' && i.custom_unit_type ? String(i.custom_unit_type).toUpperCase() : i.unit_type.replace('_', ' ')}
                color={theme.accent}
              />
              <Badge label={i.is_active === false ? 'Deactivated' : 'Active'} color={i.is_active === false ? '#DC2626' : '#16A34A'} />
              <Button label="Edit" variant="outline" onPress={() => openEditUnit(i)} />
              <Button label="Duplicate Unit" variant="outline" onPress={() => openDuplicate(i)} />
              <Button
                label={i.is_active === false ? 'Reactivate' : 'Deactivate'}
                variant={i.is_active === false ? 'accent' : 'danger'}
                onPress={() => void toggleUnitActive(i)}
              />
              {institutions.length > 1 ? (
                <Button
                  label="Delete"
                  variant="danger"
                  onPress={() => {
                    setDupTarget(null);
                    setEditTarget(null);
                    setDeleteNeedsForce(false);
                    setDeleteWarning(null);
                    setDeleteTarget(i);
                  }}
                />
              ) : null}
            </View>
          </View>
        ))}
      </Card>

      {deleteTarget ? (
        <Card style={{ borderColor: '#DC2626', borderWidth: 2 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: '#991B1B', marginBottom: 4 }}>
            Delete Unit: {deleteTarget.name} ({deleteTarget.code})?
          </Text>
          <Text style={{ fontSize: 12.5, color: '#334155', marginBottom: 10 }}>
            {deleteWarning ?? 'This will permanently delete this unit along with its settings, branding, and ID card templates. Units with assigned login accounts cannot be deleted.'}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button
              label={deleteNeedsForce ? 'Force Delete Unit & Records' : 'Confirm Delete Unit'}
              variant="danger"
              loading={deleting}
              onPress={() => void confirmDeleteUnit(deleteNeedsForce)}
            />
            <Button
              label="Cancel"
              variant="outline"
              onPress={() => {
                setDeleteTarget(null);
                setDeleteNeedsForce(false);
                setDeleteWarning(null);
              }}
            />
          </View>
        </Card>
      ) : null}

      {editTarget ? (
        <Card style={{ borderColor: theme.primary, borderWidth: 1.5 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: theme.primary, marginBottom: 8 }}>
            Edit Unit: {editTarget.name}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <FormField label="Unit Code" required value={editCode} onChangeText={(v) => setEditCode(v.toUpperCase())} />
            <FormField label="Unit Name" required value={editName} onChangeText={setEditName} />
          </View>
          <Text style={{ fontSize: 12.5, fontWeight: '700', color: theme.text, marginBottom: 6 }}>Unit Type</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            {UNIT_TYPES.map((ut) => (
              <Pressable
                key={`eu-${ut}`}
                onPress={() => setEditType(ut)}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: editType === ut ? theme.primary : theme.border,
                  backgroundColor: editType === ut ? theme.primary : '#FFFFFF'
                }}
              >
                <Text style={{ color: editType === ut ? '#FFFFFF' : theme.text, fontWeight: '600', fontSize: 12.5 }}>
                  {ut.replace('_', ' ')}
                </Text>
              </Pressable>
            ))}
          </View>
          {editType === 'OTHER' ? (
            <FormField label="Custom Unit Type Name" required value={editCustomType} onChangeText={setEditCustomType} />
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            <Button label="Save Changes" variant="primary" loading={savingEdit} onPress={() => void saveEditUnit()} />
            <Button label="Cancel" variant="outline" onPress={() => setEditTarget(null)} />
          </View>
        </Card>
      ) : null}

      {dupTarget ? (
        <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: '#0F766E', marginBottom: 4 }}>
            Duplicate Unit: {dupTarget.name}
          </Text>
          <Text style={{ fontSize: 12.5, color: theme.mutedText, marginBottom: 10 }}>
            Clones timings, rules, branding &amp; ID card templates into a new independent branch under your organization (zero student data copied).
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <FormField label="New Unit Name" required value={dupName} onChangeText={setDupName} placeholder="e.g. KLE College — Branch 2" />
            <FormField label="New Unit Code" required value={dupCode} onChangeText={(v) => setDupCode(v.toUpperCase())} placeholder="e.g. KLE_B2" />
          </View>
          <FormField label="Location / Address (optional)" value={dupAddr} onChangeText={setDupAddr} placeholder="Branch address" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button label="Create Duplicate Unit" variant="accent" loading={duplicating} onPress={() => void confirmDuplicate()} />
            <Button label="Cancel" variant="outline" onPress={() => setDupTarget(null)} />
          </View>
        </Card>
      ) : null}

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
