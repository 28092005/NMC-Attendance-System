import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';
import { formatNumber, plural } from '@/utils/format';

const emptyForm = {
  code: '',
  name: '',
  price_inr: 2999 as number | null,
  validity_days: 365 as number | null,
  grace_period_days: 14 as number | null,
  max_students: 1000 as number | null,
  max_staff: 100 as number | null,
  max_devices: 15 as number | null,
  max_institutions: 3 as number | null,
  is_active: true
};

export default function SuperPlansScreen() {
  const { theme } = useTheme();
  const [plans, setPlans] = useState<any[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [featureDraft, setFeatureDraft] = useState<Record<string, boolean>>({});
  const [savingFeatures, setSavingFeatures] = useState(false);
  const [showAddFeature, setShowAddFeature] = useState(false);
  const [newFeatName, setNewFeatName] = useState('');
  const [newFeatKey, setNewFeatKey] = useState('');
  const [newFeatDesc, setNewFeatDesc] = useState('');
  const [newFeatCat, setNewFeatCat] = useState<'core' | 'module' | 'dashboard' | 'addon'>('addon');
  const [addingFeat, setAddingFeat] = useState(false);

  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);

  const load = async (keepSelectedId?: string | null) => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: any[] }>('/api/v1/super/plans');
      setPlans(res.items);
      const targetId = keepSelectedId ?? selectedPlanId ?? res.items[0]?.id ?? null;
      if (targetId) {
        const p = res.items.find((x) => x.id === targetId);
        if (p) {
          setSelectedPlanId(p.id);
          const map: Record<string, boolean> = {};
          for (const f of p.features ?? []) map[f.key] = Boolean(f.is_included);
          setFeatureDraft(map);
        }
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

  const selectPlan = (p: any) => {
    setSelectedPlanId(p.id);
    const map: Record<string, boolean> = {};
    for (const f of p.features ?? []) map[f.key] = Boolean(f.is_included);
    setFeatureDraft(map);
  };

  const startEdit = (p: any) => {
    selectPlan(p);
    setEditingId(p.id);
    setFieldErrors({});
    setForm({
      code: p.code,
      name: p.name,
      price_inr: Number(p.price_paise) / 100,
      validity_days: p.validity_days,
      grace_period_days: p.grace_period_days,
      max_students: p.max_students,
      max_staff: p.max_staff,
      max_devices: p.max_devices,
      max_institutions: p.max_institutions,
      is_active: p.is_active
    });
  };

  const savePlanFeatures = async () => {
    if (!selectedPlanId) return;
    setErr(null);
    setSavingFeatures(true);
    try {
      const features = Object.entries(featureDraft).map(([key, is_included]) => ({ key, is_included }));
      await apiRequest(`/api/v1/super/plans/${selectedPlanId}/features`, {
        method: 'PUT',
        body: JSON.stringify({ features })
      });
      const plan = plans.find((p) => p.id === selectedPlanId);
      setToast(`Saved features for "${plan?.name ?? 'plan'}" — synced to Public Plans & Admin!`);
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingFeatures(false);
    }
  };

  const addNewFeature = async () => {
    if (newFeatName.trim().length < 2) {
      setErr('Enter a feature name (min 2 characters).');
      return;
    }
    setAddingFeat(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/super/features', {
        method: 'POST',
        body: JSON.stringify({
          name: newFeatName.trim(),
          ...(newFeatKey.trim() ? { key: newFeatKey.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') } : {}),
          description: newFeatDesc.trim(),
          category: newFeatCat,
          plan_id: selectedPlanId ?? null,
          is_included: true
        })
      });
      setNewFeatName('');
      setNewFeatKey('');
      setNewFeatDesc('');
      setShowAddFeature(false);
      setToast('New feature added & attached to plans!');
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setAddingFeat(false);
    }
  };

  const validatePlanForm = () => {
    const fe: Record<string, string> = {};
    if (!form.code.trim()) fe.code = 'Required (*): Plan code is required (e.g. CAMPUS_PRO)';
    else if (!/^[A-Z0-9_]+$/i.test(form.code.trim())) fe.code = 'Use letters, numbers and underscores only';
    if (!form.name.trim()) fe.name = 'Required (*): Plan name is required';
    if (form.price_inr === null || form.price_inr < 0) fe.price_inr = 'Required (*): Enter a valid price';
    if (!form.validity_days || form.validity_days < 1) fe.validity_days = 'Required (*): Validity days must be ≥ 1';
    if (!form.max_students || form.max_students < 1) fe.max_students = 'Required (*): Max students must be ≥ 1';
    if (!form.max_staff || form.max_staff < 1) fe.max_staff = 'Required (*): Max staff must be ≥ 1';
    if (!form.max_devices || form.max_devices < 1) fe.max_devices = 'Required (*): Max devices must be ≥ 1';
    if (!form.max_institutions || form.max_institutions < 1) fe.max_institutions = 'Required (*): Max institutions must be ≥ 1';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr(`Please fill in all required (*) fields highlighted in red (${Object.keys(fe).length} missing).`);
      return false;
    }
    return true;
  };

  const savePlan = async () => {
    setErr(null);
    if (!validatePlanForm()) return;
    setSaving(true);
    const payload = {
      code: form.code.trim().toUpperCase(),
      name: form.name.trim(),
      price_paise: Math.round((form.price_inr ?? 0) * 100),
      validity_days: form.validity_days ?? 365,
      grace_period_days: form.grace_period_days ?? 7,
      max_students: form.max_students ?? 500,
      max_staff: form.max_staff ?? 50,
      max_devices: form.max_devices ?? 5,
      max_institutions: form.max_institutions ?? 1,
      is_active: form.is_active
    };
    try {
      if (editingId) {
        await apiRequest(`/api/v1/super/plans/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        });
        setToast(`Plan "${form.name}" saved & synced across platform!`);
      } else {
        await apiRequest('/api/v1/super/plans', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        setToast(`Plan "${form.name}" created & audit logged!`);
      }
      setEditingId(null);
      setFieldErrors({});
      setForm(emptyForm);
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) ?? null;

  return (
    <AppShell
      title="Plans & Packages"
      subtitle="Click any plan to inspect & edit its included features — synced automatically to Public Plans & Org Admins"
      headerRight={
        <Button
          label={editingId ? 'Save Plan Changes' : 'Save New Plan'}
          variant="accent"
          loading={saving}
          onPress={savePlan}
        />
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          {/* Clickable Plan Cards */}
          <View style={styles.grid}>
            {plans.map((p) => {
              const isSelected = p.id === selectedPlanId;
              const incCount = (p.features ?? []).filter((f: any) => f.is_included).length;
              const totalCount = (p.features ?? []).length;
              return (
                <Pressable
                  key={p.id}
                  onPress={() => selectPlan(p)}
                  style={[
                    styles.planCard,
                    {
                      borderColor: isSelected ? theme.accent : '#CBD5E1',
                      borderWidth: isSelected ? 2 : 1,
                      backgroundColor: isSelected ? `${theme.accent}08` : '#FFFFFF'
                    }
                  ]}
                >
                  <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Badge label={p.code} color={theme.accent} />
                    <Badge label={p.is_active ? 'ACTIVE' : 'HIDDEN'} color={p.is_active ? '#16A34A' : '#64748B'} />
                    {isSelected ? <Badge label="VIEWING DETAILS" color={theme.primary} /> : null}
                  </View>
                  <Text style={{ fontSize: 19, fontWeight: '900', color: theme.text, marginTop: 8 }}>{p.name}</Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: theme.primary, marginVertical: 4 }}>
                    ₹{formatNumber(Number(p.price_paise) / 100)} / {Number(p.validity_days) >= 360 ? 'year' : Number(p.validity_days) === 30 ? 'month' : plural(p.validity_days, 'day')}
                  </Text>
                  <Text style={{ color: theme.mutedText, fontSize: 12, marginBottom: 8, lineHeight: 18 }}>
                    Grace: {plural(p.grace_period_days, 'day')} · {plural(p.max_students, 'student')} · {formatNumber(p.max_staff)} staff ·{' '}
                    {plural(p.max_devices, 'device')} · {plural(p.max_institutions, 'unit')}
                  </Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#0D9488', marginBottom: 10 }}>
                    {incCount} of {totalCount} features included · Click card to view/edit features
                  </Text>
                  <Button label="Edit Plan Details" variant="outline" onPress={() => startEdit(p)} />
                </Pressable>
              );
            })}
          </View>

          {/* Selected Plan Details & Feature Toggle Panel */}
          {selectedPlan ? (
            <Card style={{ borderColor: theme.accent, borderWidth: 2 }}>
              <View style={styles.panelHead}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1 }}>
                    SELECTED PLAN FEATURES (SINGLE SOURCE OF TRUTH)
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2 }}>
                    <Text style={{ fontSize: 20, fontWeight: '900', color: theme.primary }}>
                      {selectedPlan.name}
                    </Text>
                    <Badge label={selectedPlan.code} color={theme.accent} />
                  </View>
                  <Text style={{ fontSize: 13, color: theme.mutedText, marginTop: 2 }}>
                    Changes here automatically reflect on the Public Plans page, Onboarding, and every Organization Admin&apos;s Dashboard & Plans screen.
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    label={showAddFeature ? 'Cancel' : '+ Add Feature'}
                    variant="outline"
                    onPress={() => setShowAddFeature((v) => !v)}
                  />
                  <Button label="Save Features" variant="accent" loading={savingFeatures} onPress={savePlanFeatures} />
                </View>
              </View>

              {showAddFeature ? (
                <View style={{ padding: 14, borderRadius: 10, borderWidth: 1.5, borderColor: '#0D9488', backgroundColor: '#F0FDFA', marginBottom: 14, gap: 8 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F766E' }}>+ Create New Plan Feature</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    <FormField label="Feature Name" required value={newFeatName} onChangeText={setNewFeatName} placeholder="e.g. Live Bus GPS Tracking" />
                    <FormField label="Feature Key (optional)" value={newFeatKey} onChangeText={setNewFeatKey} placeholder="auto-generated if blank" />
                  </View>
                  <FormField label="Description" value={newFeatDesc} onChangeText={setNewFeatDesc} placeholder="Short description visible on Plans page" />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(['core', 'module', 'dashboard', 'addon'] as const).map((cat) => (
                      <Button key={cat} label={cat.toUpperCase()} variant={newFeatCat === cat ? 'primary' : 'outline'} onPress={() => setNewFeatCat(cat)} />
                    ))}
                  </View>
                  <View style={{ alignItems: 'flex-start' }}>
                    <Button label="Add & Enable on Selected Plan" variant="accent" loading={addingFeat} onPress={addNewFeature} />
                  </View>
                </View>
              ) : null}

              <View style={styles.featGrid}>
                {(selectedPlan.features ?? []).map((f: any) => {
                  const checked = Boolean(featureDraft[f.key]);
                  return (
                    <Pressable
                      key={f.key}
                      onPress={() => setFeatureDraft((cur) => ({ ...cur, [f.key]: !checked }))}
                      style={[
                        styles.featBox,
                        checked && { borderColor: '#16A34A', backgroundColor: '#F0FDF4' }
                      ]}
                    >
                      <View style={[styles.chk, checked && { backgroundColor: '#16A34A', borderColor: '#16A34A' }]}>
                        {checked ? <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>✓</Text> : null}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: checked ? '#166534' : '#475569' }}>
                          {f.name}
                        </Text>
                        <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>{f.description}</Text>
                      </View>
                      <Badge label={checked ? 'ON' : 'OFF'} color={checked ? '#16A34A' : '#94A3B8'} />
                    </Pressable>
                  );
                })}
              </View>

              <View style={{ marginTop: 14, alignItems: 'flex-end' }}>
                <Button label="Save Features" variant="accent" size="lg" loading={savingFeatures} onPress={savePlanFeatures} />
              </View>
            </Card>
          ) : null}

          {/* Create / Edit Plan Form (2 Save Buttons: Top + Bottom) */}
          <Card>
            <View style={styles.panelHead}>
              <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>
                {editingId ? `Edit Plan (${form.code})` : 'Create New Plan'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {editingId ? (
                  <Button
                    label="Cancel Edit"
                    variant="outline"
                    onPress={() => {
                      setEditingId(null);
                      setFieldErrors({});
                      setForm(emptyForm);
                    }}
                  />
                ) : null}
                <Button label={editingId ? 'Save Plan Changes' : 'Create Plan'} variant="accent" loading={saving} onPress={savePlan} />
              </View>
            </View>
            <View style={styles.grid}>
              <FormField
                label="Code (UPPER_SNAKE)"
                required
                editable={!editingId}
                error={fieldErrors.code}
                value={form.code}
                onChangeText={(v) => {
                  setForm({ ...form, code: v.toUpperCase() });
                  if (fieldErrors.code) setFieldErrors((cur) => ({ ...cur, code: '' }));
                }}
                placeholder="HOSTEL_PLUS"
              />
              <FormField
                label="Plan Name"
                required
                error={fieldErrors.name}
                value={form.name}
                onChangeText={(v) => {
                  setForm({ ...form, name: v });
                  if (fieldErrors.name) setFieldErrors((cur) => ({ ...cur, name: '' }));
                }}
              />
              <NumberField label="Price (INR)" required value={form.price_inr} onChange={(v) => setForm({ ...form, price_inr: v })} />
              <NumberField label="Validity (Days)" required value={form.validity_days} onChange={(v) => setForm({ ...form, validity_days: v })} />
              <NumberField label="Grace Period (Days)" required value={form.grace_period_days} onChange={(v) => setForm({ ...form, grace_period_days: v })} />
              <NumberField label="Max Students" required value={form.max_students} onChange={(v) => setForm({ ...form, max_students: v })} />
              <NumberField label="Max Staff" required value={form.max_staff} onChange={(v) => setForm({ ...form, max_staff: v })} />
              <NumberField label="Max Devices" required value={form.max_devices} onChange={(v) => setForm({ ...form, max_devices: v })} />
              <NumberField label="Max Institutions" required value={form.max_institutions} onChange={(v) => setForm({ ...form, max_institutions: v })} />
            </View>
            <ToggleRow
              label="Active / Visible for Plans Page & Upgrades"
              value={form.is_active}
              onChange={(v) => setForm({ ...form, is_active: v })}
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 12 }}>
              <Button
                label="+ Add Custom Feature to Catalog"
                variant="outline"
                onPress={() => setShowAddFeature(true)}
              />
              <Button label={editingId ? 'Save Plan Changes' : 'Create Plan'} onPress={savePlan} size="lg" variant="accent" loading={saving} />
            </View>
          </Card>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 16 },
  planCard: { flex: 1, minWidth: 240, borderRadius: 12, padding: 16 },
  panelHead: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14 },
  featGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  featBox: {
    flex: 1,
    minWidth: 260,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  chk: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center' }
});
