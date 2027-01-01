import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

interface PlatformFieldRule {
  id: string;
  form_scope: string;
  field_key: string;
  label: string;
  is_required: boolean;
  is_visible: boolean;
}

const toFieldKey = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/^_+|_+$/g, '');

export default function SuperFieldRulesScreen() {
  const { theme } = useTheme();
  const [rules, setRules] = useState<PlatformFieldRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [newLabel, setNewLabel] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newRequired, setNewRequired] = useState(false);
  const [newVisible, setNewVisible] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: PlatformFieldRule[] }>('/api/v1/super/field-rules');
      setRules(res.items);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const updateLocal = (id: string, patch: Partial<PlatformFieldRule>) => {
    setRules((cur) => cur.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const modifyOne = async (r: PlatformFieldRule) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/field-rules/${r.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          label: r.label.trim(),
          is_required: r.is_required,
          is_visible: r.is_visible
        })
      });
      setToast(`Saved changes to "${r.label}"`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const deleteField = async (r: PlatformFieldRule) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/field-rules/${r.id}`, { method: 'DELETE' });
      setRules((cur) => cur.filter((x) => x.id !== r.id));
      setToast(`Deleted field "${r.label}"`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const addField = async () => {
    setErr(null);
    const cleanLabel = newLabel.trim();
    const cleanKey = toFieldKey(newKey || cleanLabel);
    if (cleanLabel.length < 2) {
      setErr('Display Label is required (*).');
      return;
    }
    if (cleanKey.length < 2) {
      setErr('Field Key must start with a letter and have at least 2 characters.');
      return;
    }
    try {
      const created = await apiRequest<PlatformFieldRule>('/api/v1/super/field-rules', {
        method: 'POST',
        body: JSON.stringify({
          field_key: cleanKey,
          label: cleanLabel,
          is_required: newRequired,
          is_visible: newVisible
        })
      });
      setRules((cur) => [...cur, created]);
      setNewLabel('');
      setNewKey('');
      setNewRequired(false);
      setNewVisible(true);
      setShowAddForm(false);
      setToast(`Added field "${cleanLabel}" (${cleanKey})`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const saveAll = async () => {
    setErr(null);
    setSaving(true);
    try {
      await apiRequest('/api/v1/super/field-rules', {
        method: 'PUT',
        body: JSON.stringify({
          items: rules.map((r) => ({
            form_scope: 'UNIFIED',
            field_key: r.field_key,
            label: r.label,
            is_required: r.is_required,
            is_visible: r.is_visible
          }))
        })
      });
      setToast('All compulsory (*) field rules saved & applied across Signup and Onboarding');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell
      title="Org Fields — Super Admin"
      subtitle="Single unified field list — add, modify, delete, and mark compulsory (*) for all organization registration forms"
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
            <Button
              label={showAddForm ? 'Close Add Field' : '+ Add New Field'}
              variant={showAddForm ? 'outline' : 'accent'}
              onPress={() => setShowAddForm((cur) => !cur)}
            />
          </View>
          {showAddForm ? (
            <Card style={{ borderColor: theme.accent, borderWidth: 2 }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 12 }}>
                + Add New Field
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <FormField
                  label="Display Label"
                  required
                  autoComplete="off"
                  placeholder="e.g. Board Affiliation Number"
                  value={newLabel}
                  onChangeText={setNewLabel}
                />
                <FormField
                  label="Field Key (auto-generated if blank)"
                  helper={`Will save as: ${toFieldKey(newKey || newLabel) || '—'}`}
                  autoComplete="off"
                  placeholder="e.g. board_affiliation_no"
                  value={newKey}
                  onChangeText={setNewKey}
                />
              </View>
              <ToggleRow
                label="Required (*)"
                value={newRequired}
                onChange={(v) => {
                  setNewRequired(v);
                  if (v) setNewVisible(true);
                }}
              />
              <ToggleRow label="Visible on form" value={newVisible} onChange={setNewVisible} />
              <View style={{ marginTop: 12, flexDirection: 'row', gap: 8 }}>
                <Button label="Add Field" variant="accent" size="lg" onPress={addField} />
                <Button label="Cancel" variant="outline" onPress={() => setShowAddForm(false)} />
              </View>
            </Card>
          ) : null}

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 10 }}>
              Organization Form Fields ({rules.length})
            </Text>
            {rules.map((r) => (
              <View
                key={r.id}
                style={{
                  padding: 12,
                  marginBottom: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: '#F8FAFC'
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 10 }}>
                  <FormField
                    label={`Label (${r.field_key})`}
                    required={r.is_required}
                    value={r.label}
                    onChangeText={(v) => updateLocal(r.id, { label: v })}
                  />
                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
                    <Button label="Save" variant="outline" onPress={() => modifyOne(r)} />
                    <Button label="Delete" variant="danger" onPress={() => deleteField(r)} />
                  </View>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <Badge label={r.field_key} color={theme.mutedText} />
                  {r.is_required ? (
                    <Badge label="COMPULSORY *" color={theme.danger} />
                  ) : (
                    <Badge label="Optional" color={theme.accent} />
                  )}
                </View>
                <ToggleRow
                  label="Required (*)"
                  description="Marks field with a red asterisk (*) and blocks submission if empty."
                  value={r.is_required}
                  onChange={(v) => updateLocal(r.id, { is_required: v, is_visible: v ? true : r.is_visible })}
                />
                <ToggleRow
                  label="Visible on form"
                  value={r.is_visible}
                  onChange={(v) => updateLocal(r.id, { is_visible: v, is_required: v ? r.is_required : false })}
                />
              </View>
            ))}
          </Card>

          <Button label="Save All Field Rules" variant="primary" size="lg" loading={saving} onPress={saveAll} />
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
