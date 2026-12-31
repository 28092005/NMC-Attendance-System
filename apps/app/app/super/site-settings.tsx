import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';

type Placement = 'HEADER' | 'HERO' | 'FOOTER' | 'CONTACT';
const PLACEMENTS: Placement[] = ['HEADER', 'HERO', 'FOOTER', 'CONTACT'];
const BUILTIN_KEYS = new Set(['brand_name', 'tagline', 'contact_email', 'contact_phone', 'contact_address', 'address', 'support_hours', 'hero_cta_label']);

interface CustomSiteField {
  key: string;
  label: string;
  value: string;
  placement: Placement;
  sort_order: number;
  is_active: boolean;
}

const toSnake = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/^_+|_+$/g, '');

export default function SuperSiteSettingsScreen() {
  const [form, setForm] = useState({
    brand_name: '',
    tagline: '',
    contact_email: '',
    contact_phone: '',
    contact_address: '',
    support_hours: '',
    hero_cta_label: 'Request a Demo'
  });
  const [customFields, setCustomFields] = useState<CustomSiteField[]>([]);
  const [showAddRow, setShowAddRow] = useState(false);
  const [draft, setDraft] = useState<CustomSiteField>({
    key: '',
    label: '',
    value: '',
    placement: 'CONTACT',
    sort_order: 1,
    is_active: true
  });
  const [editingIdx, setEditingIdx] = useState<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<any>('/api/v1/super/site-settings')
      .then((res) => {
        if (res) {
          setForm({
            brand_name: res.brand_name ?? '',
            tagline: res.tagline ?? '',
            contact_email: res.contact_email ?? '',
            contact_phone: res.contact_phone ?? '',
            contact_address: res.contact_address ?? '',
            support_hours: res.support_hours ?? '',
            hero_cta_label: res.hero_cta_label ?? 'Request a Demo'
          });
          setCustomFields(Array.isArray(res.custom_fields) ? res.custom_fields : []);
        }
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const openAdd = () => {
    const nextOrder = customFields.reduce((m, f) => Math.max(m, Number(f.sort_order ?? 0)), 0) + 1;
    setEditingIdx(null);
    setDraft({ key: '', label: '', value: '', placement: 'CONTACT', sort_order: nextOrder, is_active: true });
    setShowAddRow(true);
    setErr(null);
  };

  const commitDraft = () => {
    setErr(null);
    const label = draft.label.trim();
    const key = toSnake(draft.key || label);
    if (!label) {
      setErr('Enter a display label for the custom field.');
      return;
    }
    if (key.length < 2) {
      setErr('Field key must start with a letter and have at least 2 characters.');
      return;
    }
    if (BUILTIN_KEYS.has(key)) {
      setErr(`Key "${key}" conflicts with a built-in site setting. Choose a different key.`);
      return;
    }
    const dupIdx = customFields.findIndex((f, i) => f.key === key && i !== editingIdx);
    if (dupIdx >= 0) {
      setErr(`Key "${key}" already exists. Choose a unique key.`);
      return;
    }
    const nextEntry: CustomSiteField = {
      key,
      label,
      value: draft.value.trim(),
      placement: draft.placement,
      sort_order: draft.sort_order > 0 ? draft.sort_order : customFields.length + 1,
      is_active: draft.is_active
    };
    if (editingIdx !== null) {
      setCustomFields((cur) => cur.map((f, i) => (i === editingIdx ? nextEntry : f)));
    } else {
      setCustomFields((cur) => [...cur, nextEntry]);
    }
    setShowAddRow(false);
    setEditingIdx(null);
    setToast(`Staged "${label}" — click "Save Public Site Details" to publish live.`);
  };

  const save = async () => {
    setErr(null);
    const fe: Record<string, string> = {};
    if (!form.brand_name.trim()) fe.brand_name = 'Required (*): Brand Name is missing.';
    if (!form.contact_email.trim()) fe.contact_email = 'Required (*): Contact Email is missing.';
    if (!form.contact_phone.trim()) fe.contact_phone = 'Required (*): Contact Phone is missing.';
    if (!form.hero_cta_label.trim()) fe.hero_cta_label = 'Required (*): Hero CTA Label is missing.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }

    setSaving(true);
    try {
      const saved = await apiRequest<any>('/api/v1/super/site-settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          custom_fields: [...customFields].sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
        })
      });
      setCustomFields(Array.isArray(saved?.custom_fields) ? saved.custom_fields : customFields);
      setToast('Public website contact details & custom fields saved live!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell
      title="Site Contact Details"
      subtitle="Updates the public landing page header, hero CTA, contact footer & custom extra fields"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label="+ Add Field" variant="outline" onPress={openAdd} />
          <Button label="Save Public Site Details" variant="accent" loading={saving} onPress={save} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <View style={{ gap: 16 }}>
          <Card>
            <FormField
              label="Brand Name"
              required
              autoComplete="off"
              error={fieldErrors.brand_name}
              value={form.brand_name}
              onChangeText={(v) => {
                setForm({ ...form, brand_name: v });
                if (fieldErrors.brand_name) setFieldErrors((cur) => ({ ...cur, brand_name: '' }));
              }}
            />
            <FormField label="Tagline" autoComplete="off" value={form.tagline} onChangeText={(v) => setForm({ ...form, tagline: v })} />
            <FormField
              label="Contact Email"
              required
              autoComplete="off"
              error={fieldErrors.contact_email}
              value={form.contact_email}
              onChangeText={(v) => {
                setForm({ ...form, contact_email: v });
                if (fieldErrors.contact_email) setFieldErrors((cur) => ({ ...cur, contact_email: '' }));
              }}
            />
            <FormField
              label="Contact Phone"
              required
              autoComplete="off"
              error={fieldErrors.contact_phone}
              value={form.contact_phone}
              onChangeText={(v) => {
                setForm({ ...form, contact_phone: v });
                if (fieldErrors.contact_phone) setFieldErrors((cur) => ({ ...cur, contact_phone: '' }));
              }}
            />
            <FormField label="Address" autoComplete="off" value={form.contact_address} onChangeText={(v) => setForm({ ...form, contact_address: v })} />
            <FormField label="Support Hours" autoComplete="off" value={form.support_hours} onChangeText={(v) => setForm({ ...form, support_hours: v })} />
            <FormField
              label="Hero CTA Button Label"
              required
              autoComplete="off"
              error={fieldErrors.hero_cta_label}
              value={form.hero_cta_label}
              onChangeText={(v) => {
                setForm({ ...form, hero_cta_label: v });
                if (fieldErrors.hero_cta_label) setFieldErrors((cur) => ({ ...cur, hero_cta_label: '' }));
              }}
            />
          </Card>

          <Card style={{ borderColor: '#0D9488', borderWidth: 1.5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747' }}>
                Custom / Extra Landing-Page Fields ({customFields.length})
              </Text>
              <Button label="+ Add Field" variant="outline" onPress={openAdd} />
            </View>

            {showAddRow ? (
              <View style={styles.draftBox}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F2747', marginBottom: 8 }}>
                  {editingIdx !== null ? 'Edit Custom Field' : 'Add Custom Field'}
                </Text>
                <View style={styles.grid}>
                  <FormField label="Label" required autoComplete="off" placeholder="e.g. WhatsApp Number / GST" value={draft.label} onChangeText={(v) => setDraft({ ...draft, label: v })} />
                  <FormField
                    label="Key (auto from label if blank)"
                    autoComplete="off"
                    helper={`Saves as: ${toSnake(draft.key || draft.label) || '—'}`}
                    value={draft.key}
                    onChangeText={(v) => setDraft({ ...draft, key: v })}
                  />
                  <FormField label="Value" autoComplete="off" placeholder="e.g. +91-9876543210" value={draft.value} onChangeText={(v) => setDraft({ ...draft, value: v })} />
                  <NumberField label="Sort Order" value={draft.sort_order} onChange={(v) => setDraft({ ...draft, sort_order: v ?? 1 })} />
                </View>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#334155', marginBottom: 6 }}>Placement on Public Site</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                  {PLACEMENTS.map((pl) => {
                    const active = draft.placement === pl;
                    return (
                      <Pressable
                        key={pl}
                        onPress={() => setDraft({ ...draft, placement: pl })}
                        style={[styles.chip, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>{pl}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <ToggleRow label="Active (visible on landing page)" value={draft.is_active} onChange={(v) => setDraft({ ...draft, is_active: v })} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                  <Button label={editingIdx !== null ? 'Update Field' : 'Add Field to List'} variant="accent" onPress={commitDraft} />
                  <Button label="Cancel" variant="outline" onPress={() => { setShowAddRow(false); setEditingIdx(null); }} />
                </View>
              </View>
            ) : null}

            {customFields.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No custom fields added yet. Click &quot;+ Add Field&quot; to add WhatsApp, Secondary CTA, GST/CIN, etc.</Text>
            ) : (
              customFields.map((cf, idx) => (
                <View key={cf.key} style={styles.cfRow}>
                  <View style={{ flex: 1, minWidth: 180 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>{cf.label}: {cf.value || '—'}</Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>Key: {cf.key} · Order: {cf.sort_order}</Text>
                  </View>
                  <Badge label={cf.placement} color="#0F2747" />
                  <Badge label={cf.is_active ? 'Active' : 'Hidden'} color={cf.is_active ? '#166534' : '#64748B'} />
                  <Button
                    label="Edit"
                    variant="outline"
                    onPress={() => {
                      setEditingIdx(idx);
                      setDraft({ ...cf });
                      setShowAddRow(true);
                    }}
                  />
                  <Button
                    label={cf.is_active ? 'Hide' : 'Show'}
                    variant="outline"
                    onPress={() => setCustomFields((cur) => cur.map((x, i) => (i === idx ? { ...x, is_active: !x.is_active } : x)))}
                  />
                  <Button
                    label="Delete"
                    variant="danger"
                    onPress={() => setCustomFields((cur) => cur.filter((_, i) => i !== idx))}
                  />
                </View>
              ))
            )}
          </Card>

          <View style={{ alignItems: 'flex-end' }}>
            <Button label="Save Public Site Details" variant="accent" size="lg" loading={saving} onPress={save} />
          </View>
        </View>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  draftBox: { padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#0D9488', marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  cfRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  }
});
