import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CUSTOM_FIELD_FORMS } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast, ToggleRow } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

type EntityType = 'STUDENT' | 'STAFF' | 'GUARDIAN';

const ENTITY_OPTIONS: Array<{ value: EntityType; label: string; desc: string }> = [
  { value: 'STUDENT', label: 'Student', desc: 'Extra student details' },
  { value: 'STAFF', label: 'Staff / Faculty', desc: 'Extra staff details' },
  { value: 'GUARDIAN', label: 'Parent / Guardian', desc: 'Extra parent contact details' }
];

const DEFAULT_FORMS: Record<EntityType, string[]> = {
  STUDENT: ['ADD_STUDENT', 'ADMISSION_FORM', 'ID_CARD', 'EXCEL'],
  STAFF: ['STAFF_FORM', 'ID_CARD', 'EXCEL'],
  GUARDIAN: ['PARENT_PORTAL', 'EXCEL']
};

export default function CustomFieldsScreen() {
  const { user, hasPermission } = useAuth();
  const { theme } = useTheme();
  const canManageFields = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin || hasPermission('custom_fields.manage'));
  const [fields, setFields] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [editFieldLabel, setEditFieldLabel] = useState('');

  const [targetEntity, setTargetEntity] = useState<EntityType>('STUDENT');
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [required, setRequired] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [isVisible, setIsVisible] = useState(true);
  const [appearsIn, setAppearsIn] = useState<string[]>(DEFAULT_FORMS.STUDENT);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<any>('/api/v1/custom-fields');
      setFields(res.items ?? []);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleDraftForm = (formKey: string) => {
    setAppearsIn((cur) => (cur.includes(formKey) ? cur.filter((k) => k !== formKey) : [...cur, formKey]));
  };

  const toggleFlag = async (
    f: any,
    patch: { label?: string; is_required?: boolean; is_sensitive_pii?: boolean; is_visible?: boolean; appears_in?: string[] }
  ) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/custom-fields/${f.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      });
      setFields((cur) => cur.map((x) => (x.id === f.id ? { ...x, ...patch } : x)));
      setToast(`Updated "${f.label}"`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const toggleExistingForm = async (f: any, formKey: string) => {
    const curList: string[] = Array.isArray(f.appears_in) && f.appears_in.length > 0
      ? f.appears_in
      : DEFAULT_FORMS[(f.target_entity as EntityType) || 'STUDENT'] ?? [];
    const nextList = curList.includes(formKey) ? curList.filter((k) => k !== formKey) : [...curList, formKey];
    await toggleFlag(f, { appears_in: nextList });
  };

  const removeField = async (f: any) => {
    setErr(null);
    try {
      await apiRequest(`/api/v1/custom-fields/${f.id}`, { method: 'DELETE' });
      setFields((cur) => cur.filter((x) => x.id !== f.id));
      setToast(`Deleted "${f.label}"`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const add = async () => {
    setErr(null);
    const cleanLabel = label.trim();
    const cleanKey = (key.trim() || cleanLabel)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    const fe: Record<string, string> = {};
    if (cleanLabel.length < 2) fe.label = 'Required (*): Enter a display name (e.g. Blood Group or Bus Route).';
    if (cleanKey.length < 2) fe.key = 'Required (*): Enter at least 2 letters/numbers for the column key.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }

    try {
      await apiRequest('/api/v1/custom-fields', {
        method: 'POST',
        body: JSON.stringify({
          target_entity: targetEntity,
          field_key: cleanKey,
          label: cleanLabel,
          data_type: 'TEXT',
          is_required: required,
          is_sensitive_pii: sensitive,
          is_visible: isVisible,
          appears_in: appearsIn,
          include_in_export: appearsIn.includes('EXCEL'),
          sort_order: fields.length + 1
        })
      });
      setKey('');
      setLabel('');
      setRequired(false);
      setSensitive(false);
      setIsVisible(true);
      setAppearsIn(DEFAULT_FORMS[targetEntity]);
      setFieldErrors({});
      setToast(`Added "${cleanLabel}" with your selected form placements!`);
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <AppShell
      title="Extra Student, Staff & Parent Fields"
      subtitle="Choose exactly which forms show each extra field — nothing is hardcoded"
    >
      {err ? <Banner message={err} tone="error" /> : null}

      {loading ? (
        <LoadingView />
      ) : (
        <>
          {canManageFields ? (
          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 12 }}>
              + Add a New Extra Field
            </Text>

            <Text style={{ fontSize: 13, fontWeight: '700', color: theme.text, marginBottom: 6 }}>
              Who is this field for?
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {ENTITY_OPTIONS.map((opt) => {
                const active = targetEntity === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => {
                      setTargetEntity(opt.value);
                      setAppearsIn(DEFAULT_FORMS[opt.value]);
                    }}
                    style={{
                      paddingHorizontal: 13,
                      paddingVertical: 9,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: active ? theme.primary : theme.border,
                      backgroundColor: active ? theme.primary : '#FFFFFF'
                    }}
                  >
                    <Text style={{ fontWeight: '800', fontSize: 13, color: active ? '#FFFFFF' : theme.text }}>
                      {opt.label}
                    </Text>
                    <Text style={{ fontSize: 10, color: active ? '#CBD5E1' : theme.mutedText }}>
                      {opt.desc}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <FormField
                label="Field Name (What users see)"
                required
                error={fieldErrors.label}
                value={label}
                onChangeText={(v) => {
                  setLabel(v);
                  if (fieldErrors.label) setFieldErrors((c) => ({ ...c, label: '' }));
                }}
                placeholder={targetEntity === 'STAFF' ? 'e.g. Designation' : 'e.g. Bus Route'}
              />
              <FormField
                label="Excel Column Key (optional — auto-filled)"
                error={fieldErrors.key}
                value={key}
                onChangeText={(v) => {
                  setKey(v);
                  if (fieldErrors.key) setFieldErrors((c) => ({ ...c, key: '' }));
                }}
                placeholder={targetEntity === 'STAFF' ? 'designation' : 'bus_route'}
              />
            </View>

            <Text style={{ fontSize: 13, fontWeight: '700', color: theme.text, marginBottom: 6, marginTop: 4 }}>
              Where should this field appear? (Select one or more forms)
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {CUSTOM_FIELD_FORMS.map((fm) => {
                const on = appearsIn.includes(fm.key);
                return (
                  <Pressable
                    key={fm.key}
                    onPress={() => toggleDraftForm(fm.key)}
                    style={{
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: on ? '#0D9488' : '#CBD5E1',
                      backgroundColor: on ? '#F0FDFA' : '#FFFFFF'
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: on ? '#0F766E' : '#334155' }}>
                      {on ? '✓ ' : '+ '}
                      {fm.label}
                    </Text>
                    <Text style={{ fontSize: 10, color: '#64748B' }}>{fm.desc}</Text>
                  </Pressable>
                );
              })}
            </View>

            <ToggleRow label="Show this field (Visible)" value={isVisible} onChange={setIsVisible} />
            <ToggleRow label="Required Field (*) — must be filled when adding/importing" value={required} onChange={setRequired} />
            <ToggleRow label="Private / Protected Info (DPDP Sensitive Data Flag)" value={sensitive} onChange={setSensitive} />
            <View style={{ marginTop: 12 }}>
              <Button label={`Add ${targetEntity === 'STUDENT' ? 'Student' : targetEntity === 'STAFF' ? 'Staff' : 'Parent'} Field`} variant="accent" onPress={add} />
            </View>
          </Card>
          ) : null}

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.text, marginBottom: 4 }}>
              Your Saved Extra Fields ({fields.length})
            </Text>
            <Text style={{ fontSize: 12, color: theme.mutedText, marginBottom: 10 }}>
              Tap any form pill below to turn it ON/OFF for that form. All switches save immediately.
            </Text>
            {fields.length === 0 ? (
              <Text style={{ color: theme.mutedText, fontSize: 13 }}>No extra fields added yet.</Text>
            ) : (
              fields.map((f) => {
                const activeForms: string[] = Array.isArray(f.appears_in)
                  ? f.appears_in
                  : DEFAULT_FORMS[(f.target_entity as EntityType) || 'STUDENT'] ?? [];
                return (
                  <View key={f.id} style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Text style={{ fontWeight: '800', fontSize: 15, color: theme.text }}>
                          {f.label}
                          {f.is_required ? <Text style={{ color: theme.danger }}> *</Text> : null}
                        </Text>
                        <Badge label={f.target_entity} color={theme.primary} />
                        <Badge label={`Key: ${f.field_key}`} color={theme.mutedText} />
                        {f.is_visible === false ? <Badge label="Hidden" color="#64748B" /> : null}
                        {f.is_sensitive_pii ? <Badge label="Private / DPDP" color="#4F46E5" /> : null}
                      </View>
                      {canManageFields ? (
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          <Button
                            label={editingFieldId === f.id ? 'Cancel' : 'Edit'}
                            variant="outline"
                            onPress={() => {
                              if (editingFieldId === f.id) {
                                setEditingFieldId(null);
                              } else {
                                setEditingFieldId(f.id);
                                setEditFieldLabel(f.label || '');
                              }
                            }}
                          />
                          <Button label="Delete" variant="danger" onPress={() => void removeField(f)} />
                        </View>
                      ) : null}
                    </View>
                    {editingFieldId === f.id ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                        <View style={{ flex: 1, minWidth: 180 }}>
                          <FormField label="Field Label" value={editFieldLabel} onChangeText={setEditFieldLabel} />
                        </View>
                        <Button
                          label="Save Changes"
                          variant="primary"
                          onPress={async () => {
                            if (!editFieldLabel.trim()) return;
                            await toggleFlag(f, { label: editFieldLabel.trim() });
                            setEditingFieldId(null);
                          }}
                        />
                      </View>
                    ) : null}

                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569', marginBottom: 5 }}>
                      Appears in {canManageFields ? '(tap to add/remove)' : ''}:
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      {CUSTOM_FIELD_FORMS.map((fm) => {
                        const on = activeForms.includes(fm.key);
                        return (
                          <Pressable
                            key={fm.key}
                            disabled={!canManageFields}
                            onPress={() => canManageFields && void toggleExistingForm(f, fm.key)}
                            style={{
                              backgroundColor: on ? '#EFF6FF' : '#F8FAFC',
                              borderColor: on ? '#2563EB' : '#CBD5E1',
                              borderWidth: 1,
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 999
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '700', color: on ? '#1E3A8A' : '#64748B' }}>
                              {on ? '✓ ' : '+ '}
                              {fm.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <ToggleRow
                      label="Show Field (Visible)"
                      value={f.is_visible !== false}
                      onChange={(v) => toggleFlag(f, { is_visible: v })}
                    />
                    <ToggleRow
                      label="Required (*)"
                      value={Boolean(f.is_required)}
                      onChange={(v) => toggleFlag(f, { is_required: v })}
                    />
                    <ToggleRow
                      label="Private / Protected Info (DPDP Flag)"
                      value={Boolean(f.is_sensitive_pii)}
                      onChange={(v) => toggleFlag(f, { is_sensitive_pii: v })}
                    />
                  </View>
                );
              })
            )}
          </Card>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
