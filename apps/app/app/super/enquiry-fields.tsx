import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

const FIELD_TYPES = ['TEXT', 'EMAIL', 'PHONE', 'TEXTAREA', 'SELECT', 'NUMBER', 'DATE'] as const;

export default function SuperEnquiryFieldsScreen() {
  const { theme } = useTheme();
  const [fields, setFields] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [form, setForm] = useState({
    field_key: '',
    label: '',
    field_type: 'TEXT' as (typeof FIELD_TYPES)[number],
    placeholder: '',
    optionsText: '',
    sort_order: null as number | null,
    is_required: false,
    is_active: true
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: any[] }>('/api/v1/super/enquiry-fields');
      const items = res.items ?? [];
      setFields(items);
      if (!editingId) {
        const nextOrder = items.reduce((m, f) => Math.max(m, Number(f.sort_order ?? 0)), 0) + 1;
        setForm((cur) => (cur.sort_order === null ? { ...cur, sort_order: nextOrder } : cur));
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const resetForm = (list = fields) => {
    const nextOrder = list.reduce((m, f) => Math.max(m, Number(f.sort_order ?? 0)), 0) + 1;
    setEditingId(null);
    setShowAddForm(false);
    setFieldErrors({});
    setForm({
      field_key: '',
      label: '',
      field_type: 'TEXT',
      placeholder: '',
      optionsText: '',
      sort_order: nextOrder,
      is_required: false,
      is_active: true
    });
  };

  const saveField = async () => {
    setErr(null);
    const fe: Record<string, string> = {};
    if (!editingId && form.field_key.trim().length < 2) fe.field_key = 'Required (*): Enter a unique snake_case key.';
    if (form.label.trim().length < 2) fe.label = 'Required (*): Enter a field label (min 2 chars).';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }

    const parsedOptions =
      form.field_type === 'SELECT'
        ? form.optionsText
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];

    try {
      if (editingId) {
        await apiRequest(`/api/v1/super/enquiry-fields/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            label: form.label.trim(),
            field_type: form.field_type,
            placeholder: form.placeholder,
            options: parsedOptions,
            sort_order: form.sort_order ?? 1,
            is_required: form.is_required,
            is_active: form.is_active
          })
        });
        setToast(`Updated field "${form.label}" — live on Sales Enquiry page!`);
      } else {
        await apiRequest('/api/v1/super/enquiry-fields', {
          method: 'POST',
          body: JSON.stringify({
            field_key: form.field_key.trim().toLowerCase(),
            label: form.label.trim(),
            field_type: form.field_type,
            placeholder: form.placeholder,
            options: parsedOptions,
            sort_order: form.sort_order && form.sort_order > 0 ? form.sort_order : undefined,
            is_required: form.is_required,
            is_active: form.is_active
          })
        });
        setToast(`Added field "${form.label}" — live on Sales Enquiry page!`);
      }
      const res = await apiRequest<{ items: any[] }>('/api/v1/super/enquiry-fields');
      const items = res.items ?? [];
      setFields(items);
      resetForm(items);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const remove = async (id: string, label: string) => {
    setErr(null);
    await apiRequest(`/api/v1/super/enquiry-fields/${id}`, { method: 'DELETE' });
    setToast(`Deleted "${label}"`);
    const res = await apiRequest<{ items: any[] }>('/api/v1/super/enquiry-fields');
    const items = res.items ?? [];
    setFields(items);
    if (editingId === id) resetForm(items);
  };

  return (
    <AppShell
      title="Enquiry Form Fields"
      subtitle="Source of truth for the public Sales & Onboarding Enquiry form (/enquiry)"
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
            <Button
              label={showAddForm || editingId ? 'Close Field Editor' : '+ Add Enquiry Field'}
              variant={showAddForm || editingId ? 'outline' : 'accent'}
              onPress={() => {
                if (showAddForm || editingId) resetForm();
                else setShowAddForm(true);
              }}
            />
          </View>
          {(showAddForm || editingId) ? (
            <Card>
              <Text style={{ fontSize: 17, fontWeight: '800', color: theme.primary, marginBottom: 12 }}>
                {editingId ? `Edit Field (${form.field_key})` : 'New Enquiry Field'}
              </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <FormField
                label="Key"
                required
                autoComplete="off"
                error={fieldErrors.field_key}
                editable={!editingId}
                placeholder="e.g. contact_name"
                value={form.field_key}
                onChangeText={(v) => {
                  setForm({ ...form, field_key: v.toLowerCase().replace(/[^a-z0-9_]/g, '_') });
                  if (fieldErrors.field_key) setFieldErrors((c) => ({ ...c, field_key: '' }));
                }}
              />
              <FormField
                label="Label"
                required
                autoComplete="off"
                error={fieldErrors.label}
                placeholder="e.g. Contact person name"
                value={form.label}
                onChangeText={(v) => {
                  setForm({ ...form, label: v });
                  if (fieldErrors.label) setFieldErrors((c) => ({ ...c, label: '' }));
                }}
              />
              <NumberField label="Sort order" value={form.sort_order} onChange={(v) => setForm({ ...form, sort_order: v })} />
              <FormField label="Placeholder" autoComplete="off" value={form.placeholder} onChangeText={(v) => setForm({ ...form, placeholder: v })} />
            </View>
            <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>Field type</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {FIELD_TYPES.map((ft) => (
                <Pressable
                  key={ft}
                  onPress={() => setForm({ ...form, field_type: ft })}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: form.field_type === ft ? theme.primary : '#CBD5E1',
                    backgroundColor: form.field_type === ft ? theme.primary : '#FFFFFF'
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: form.field_type === ft ? '#FFFFFF' : '#334155' }}>
                    {ft}
                  </Text>
                </Pressable>
              ))}
            </View>
            {form.field_type === 'SELECT' ? (
              <FormField
                label="Dropdown / Choice Options (comma-separated)"
                autoComplete="off"
                placeholder="e.g. School, PU College, Hostel & Mess"
                value={form.optionsText}
                onChangeText={(v) => setForm({ ...form, optionsText: v })}
              />
            ) : null}
            <ToggleRow label="Required" value={form.is_required} onChange={(v) => setForm({ ...form, is_required: v })} />
            <ToggleRow label="Active (shown on /enquiry)" value={form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} />
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
              <Button label="Save Field" variant="accent" size="lg" onPress={saveField} />
              <Button label="Cancel" variant="outline" onPress={() => resetForm()} />
            </View>
          </Card>
          ) : null}

          <Card>
            <Text style={{ fontSize: 17, fontWeight: '800', color: theme.primary, marginBottom: 10 }}>
              Configured Fields ({fields.length})
            </Text>
            {fields.map((f) => (
              <View
                key={f.id}
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 10,
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderColor: '#E2E8F0'
                }}
              >
                <Text style={{ minWidth: 160, fontWeight: '700', color: theme.text }}>{f.field_key}</Text>
                <Text style={{ flex: 1, minWidth: 140, color: theme.mutedText }}>{f.label}</Text>
                <Badge label={f.field_type} color={theme.primary} />
                <Text style={{ color: theme.mutedText, fontSize: 12 }}>Order: {f.sort_order}</Text>
                <Badge
                  label={`${f.is_required ? 'Required' : 'Optional'} · ${f.is_active ? 'Active' : 'Hidden'}`}
                  color={f.is_required ? '#DC2626' : '#0D9488'}
                />
                <Button
                  label="Edit"
                  variant="outline"
                  onPress={() => {
                    setEditingId(f.id);
                    setFieldErrors({});
                    setForm({
                      field_key: f.field_key,
                      label: f.label,
                      field_type: f.field_type,
                      placeholder: f.placeholder ?? '',
                      optionsText: Array.isArray(f.options) ? f.options.join(', ') : '',
                      sort_order: f.sort_order,
                      is_required: f.is_required,
                      is_active: f.is_active
                    });
                  }}
                />
                <Button label="Delete" variant="danger" onPress={() => remove(f.id, f.label)} />
              </View>
            ))}
          </Card>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}
