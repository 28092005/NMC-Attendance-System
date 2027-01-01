import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { computeGatewayFeeBreakdown } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { SuperFlowGuide } from '@/components/SuperFlowGuide';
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
  const router = useRouter();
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
  const [showPlanEditor, setShowPlanEditor] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);

  // Paid Add-On Services state (DB-backed)
  const [addons, setAddons] = useState<any[]>([]);
  const [addonCode, setAddonCode] = useState('');
  const [addonName, setAddonName] = useState('');
  const [addonDesc, setAddonDesc] = useState('');
  const [addonPrice, setAddonPrice] = useState<number | null>(null);
  const [addonCycle, setAddonCycle] = useState<'MONTHLY' | 'YEARLY' | 'ONE_TIME'>('MONTHLY');
  const [addonUnit, setAddonUnit] = useState<'PER_ORG' | 'PER_STUDENT' | 'PER_UNIT' | 'PER_DEVICE'>('PER_ORG');
  const [addonHeavy, setAddonHeavy] = useState(false);
  const [addonAllowTrial, setAddonAllowTrial] = useState(false);
  const [addonMaxStudents, setAddonMaxStudents] = useState<number | null>(null);
  const [addonMaxDevices, setAddonMaxDevices] = useState<number | null>(null);
  const [addonMaxUnits, setAddonMaxUnits] = useState<number | null>(null);
  const [addonRecPlans, setAddonRecPlans] = useState<string[]>([]);
  const [addonDocUrl, setAddonDocUrl] = useState('');
  const [addonDocSummary, setAddonDocSummary] = useState('');
  const [analyzingDoc, setAnalyzingDoc] = useState(false);
  const [editingAddonId, setEditingAddonId] = useState<string | null>(null);
  const [showAddonForm, setShowAddonForm] = useState(false);
  const [savingAddon, setSavingAddon] = useState(false);

  // Payment Gateways Configuration state
  const [gateways, setGateways] = useState<any[]>([]);
  const [gwSecrets, setGwSecrets] = useState<Record<string, string>>({});
  const [editingGwProvider, setEditingGwProvider] = useState<string | null>(null);
  const [savingGw, setSavingGw] = useState<string | null>(null);

  // Dynamic Trial Settings & Promo Coupons state (DB-backed)
  const [trialDays, setTrialDays] = useState<number | null>(14);
  const [eligiblePlanIds, setEligiblePlanIds] = useState<string[]>([]);
  const [savingTrial, setSavingTrial] = useState(false);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [showCouponForm, setShowCouponForm] = useState(false);
  const [cpnCode, setCpnCode] = useState('');
  const [cpnDesc, setCpnDesc] = useState('');
  const [cpnKind, setCpnKind] = useState<'DISCOUNT' | 'TRIAL_EXTENSION'>('DISCOUNT');
  const [cpnDiscountPercent, setCpnDiscountPercent] = useState<number | null>(10);
  const [cpnDiscountInr, setCpnDiscountInr] = useState<number | null>(0);
  const [cpnDays, setCpnDays] = useState<number | null>(14);
  const [cpnMaxUses, setCpnMaxUses] = useState<number | null>(100);
  const [cpnPlanId, setCpnPlanId] = useState<string>('');
  const [savingCpn, setSavingCpn] = useState(false);

  const load = async (keepSelectedId?: string | null) => {
    setLoading(true);
    try {
      const [res, addonRes, trialRes, cpnRes, gwRes] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/v1/super/plans'),
        apiRequest<{ items: any[] }>('/api/v1/super/addons').catch(() => ({ items: [] })),
        apiRequest<{ settings: any }>('/api/v1/super/trial-settings').catch(() => ({ settings: { default_trial_days: 14, post_trial_eligible_plan_ids: [] } })),
        apiRequest<{ items: any[] }>('/api/v1/super/coupons').catch(() => ({ items: [] })),
        apiRequest<{ items: any[] }>('/api/v1/super/payment-gateways').catch(() => ({ items: [] }))
      ]);
      setPlans(res.items);
      setAddons(addonRes.items ?? []);
      setGateways(gwRes.items ?? []);
      setTrialDays(Number(trialRes.settings?.default_trial_days ?? 14));
      setEligiblePlanIds(Array.isArray(trialRes.settings?.post_trial_eligible_plan_ids) ? trialRes.settings.post_trial_eligible_plan_ids : []);
      setCoupons(cpnRes.items ?? []);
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

  const resetAddonForm = () => {
    setEditingAddonId(null);
    setShowAddonForm(false);
    setAddonCode('');
    setAddonName('');
    setAddonDesc('');
    setAddonPrice(null);
    setAddonCycle('MONTHLY');
    setAddonUnit('PER_ORG');
    setAddonHeavy(false);
    setAddonAllowTrial(false);
    setAddonMaxStudents(null);
    setAddonMaxDevices(null);
    setAddonMaxUnits(null);
    setAddonRecPlans([]);
    setAddonDocUrl('');
    setAddonDocSummary('');
  };

  const analyzeAddonDocUrl = async () => {
    if (!addonDocUrl.trim().startsWith('http')) {
      setErr('Enter a valid public https:// documentation URL.');
      return;
    }
    setAnalyzingDoc(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/super/addons/analyze-url', {
        method: 'POST',
        body: JSON.stringify({ url: addonDocUrl.trim() })
      });
      const h = res.extracted_hints ?? {};
      if (h.max_students_recommended) setAddonMaxStudents(h.max_students_recommended);
      if (h.max_devices_recommended) setAddonMaxDevices(h.max_devices_recommended);
      if (h.max_units_recommended) setAddonMaxUnits(h.max_units_recommended);
      if (h.suggested_summary) setAddonDocSummary(h.suggested_summary);
      setToast('Doc hints extracted — please review & confirm values before saving!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setAnalyzingDoc(false);
    }
  };

  const saveGateway = async (gw: any) => {
    setSavingGw(gw.provider);
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/payment-gateways/${gw.provider}`, {
        method: 'PUT',
        body: JSON.stringify({
          is_active: Boolean(gw.is_active),
          mode: gw.mode,
          public_key: gw.public_key ?? null,
          ...(gwSecrets[gw.provider]?.trim() ? { secret_key: gwSecrets[gw.provider].trim() } : {}),
          webhook_url: gw.webhook_url ?? null,
          webhook_status: gw.webhook_status,
          routing_note: gw.routing_note ?? '',
          platform_fee_percent: Number(gw.platform_fee_percent ?? 0),
          gateway_fee_percent: Number(gw.gateway_fee_percent ?? 0),
          gateway_fixed_paise: Math.round(Number(gw.gateway_fixed_paise ?? 0)),
          pass_fee_to_payer: gw.pass_fee_to_payer !== false
        })
      });
      setGwSecrets((cur) => ({ ...cur, [gw.provider]: '' }));
      setToast(`Saved ${gw.display_name} gateway settings (secrets encrypted/masked).`);
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingGw(null);
    }
  };

  const saveAddon = async () => {
    setErr(null);
    if (!addonName.trim() || addonPrice === null || addonPrice < 0 || (!editingAddonId && addonCode.trim().length < 2)) {
      setErr('Enter add-on code, name, and valid ₹ price.');
      return;
    }
    setSavingAddon(true);
    const extra = {
      billing_unit: addonUnit,
      allow_on_trial: addonAllowTrial,
      max_students_recommended: addonMaxStudents,
      max_devices_recommended: addonMaxDevices,
      max_units_recommended: addonMaxUnits,
      recommended_plan_codes: addonRecPlans,
      source_doc_url: addonDocUrl.trim() || null,
      source_doc_summary: addonDocSummary.trim() || null
    };
    try {
      if (editingAddonId) {
        await apiRequest(`/api/v1/super/addons/${editingAddonId}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: addonName.trim(),
            description: addonDesc.trim(),
            price_inr: addonPrice,
            billing_cycle: addonCycle,
            is_heavy: addonHeavy,
            ...extra
          })
        });
        setToast(`Updated add-on "${addonName.trim()}" — synced to Public Plans!`);
      } else {
        await apiRequest('/api/v1/super/addons', {
          method: 'POST',
          body: JSON.stringify({
            code: addonCode.trim(),
            name: addonName.trim(),
            description: addonDesc.trim(),
            price_inr: addonPrice,
            billing_cycle: addonCycle,
            is_heavy: addonHeavy,
            is_active: true,
            ...extra
          })
        });
        setToast(`Created add-on "${addonName.trim()}" — synced to Public Plans!`);
      }
      resetAddonForm();
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingAddon(false);
    }
  };

  const toggleAddonActive = async (a: any) => {
    try {
      await apiRequest(`/api/v1/super/addons/${a.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !a.is_active })
      });
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const deleteAddon = async (a: any) => {
    try {
      await apiRequest(`/api/v1/super/addons/${a.id}`, { method: 'DELETE' });
      setToast(`Deleted add-on "${a.name}"`);
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const saveTrialSettings = async () => {
    if (!trialDays || trialDays < 1) {
      setErr('Default trial days must be at least 1.');
      return;
    }
    setSavingTrial(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/super/trial-settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_trial_days: Math.round(trialDays),
          post_trial_eligible_plan_ids: eligiblePlanIds
        })
      });
      setToast('Saved dynamic free trial settings!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingTrial(false);
    }
  };

  const createCoupon = async () => {
    if (cpnCode.trim().length < 3 || (cpnKind === 'TRIAL_EXTENSION' && (!cpnDays || cpnDays < 1))) {
      setErr('Enter a promo code (min 3 chars) and valid discount or days.');
      return;
    }
    setSavingCpn(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/super/coupons', {
        method: 'POST',
        body: JSON.stringify({
          code: cpnCode.trim().toUpperCase(),
          description: cpnDesc.trim(),
          coupon_kind: cpnKind,
          discount_percent: cpnKind === 'DISCOUNT' ? Math.max(0, Math.min(100, Math.round(cpnDiscountPercent ?? 0))) : 0,
          discount_inr: cpnKind === 'DISCOUNT' ? Math.max(0, Number(cpnDiscountInr ?? 0)) : 0,
          validity_days: Math.max(1, Math.round(cpnDays ?? 14)),
          max_redemptions: Math.round(cpnMaxUses ?? 100),
          plan_id: cpnPlanId || null,
          is_active: true
        })
      });
      setCpnCode('');
      setCpnDesc('');
      setCpnDiscountPercent(10);
      setCpnDiscountInr(0);
      setCpnDays(14);
      setCpnMaxUses(100);
      setCpnPlanId('');
      setShowCouponForm(false);
      setToast('Promo coupon created!');
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingCpn(false);
    }
  };

  const toggleCoupon = async (c: any) => {
    try {
      await apiRequest(`/api/v1/super/coupons/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !c.is_active })
      });
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const deleteCoupon = async (c: any) => {
    try {
      await apiRequest(`/api/v1/super/coupons/${c.id}`, { method: 'DELETE' });
      setToast(`Deleted coupon "${c.code}"`);
      await load(selectedPlanId);
    } catch (e: any) {
      setErr(e.message);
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
    setShowPlanEditor(true);
  };

  const openCreateNewPlan = () => {
    setEditingId(null);
    setFieldErrors({});
    setForm(emptyForm);
    setShowPlanEditor(true);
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
      setShowPlanEditor(false);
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
      title="Plans, Add-Ons & Gateways"
      subtitle="Click any plan to edit ONLY its settings & features, or click + Create New Plan"
      headerRight={
        <Button
          label="+ Create New Plan"
          variant="accent"
          onPress={openCreateNewPlan}
        />
      }
    >
      <SuperFlowGuide current="plans" />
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
                  onPress={() => startEdit(p)}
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
                    {editingId === p.id && showPlanEditor ? <Badge label="EDITING" color={theme.primary} /> : null}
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
                    {incCount} of {totalCount} features included
                  </Text>
                  <Button label="Edit Plan & Features" variant={editingId === p.id && showPlanEditor ? 'primary' : 'outline'} onPress={() => startEdit(p)} />
                </Pressable>
              );
            })}
          </View>

          {/* Unified Plan Editor (Opens ONLY when clicking + Create New Plan OR Edit Plan & Features on a card) */}
          {showPlanEditor ? (
            <Card style={{ borderColor: theme.primary, borderWidth: 2, backgroundColor: '#FFFFFF' }}>
              <View style={styles.panelHead}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1 }}>
                    {editingId ? `EDITING PACKAGE — ${form.name} (${form.code})` : 'CREATE NEW PLAN PACKAGE'}
                  </Text>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text, marginTop: 2 }}>
                    {editingId ? `1. Pricing & Capacity for ${form.name}` : 'New Plan Details & Capacity'}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    label="Close Editor"
                    variant="outline"
                    onPress={() => {
                      setShowPlanEditor(false);
                      setEditingId(null);
                      setFieldErrors({});
                      setForm(emptyForm);
                    }}
                  />
                  <Button label={editingId ? 'Save Plan Details' : 'Create Plan'} variant="accent" loading={saving} onPress={savePlan} />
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

              {/* Feature Toggles SPECIFIC to the plan currently being edited! */}
              {editingId && selectedPlan && selectedPlan.id === editingId ? (
                <View style={{ marginTop: 18, paddingTop: 16, borderTopWidth: 1.5, borderColor: '#CBD5E1' }}>
                  <View style={styles.panelHead}>
                    <View style={{ flex: 1, minWidth: 220 }}>
                      <Text style={{ fontSize: 17, fontWeight: '900', color: theme.primary }}>
                        2. Included Features for {selectedPlan.name} ({selectedPlan.code})
                      </Text>
                      <Text style={{ fontSize: 12.5, color: theme.mutedText }}>
                        Only toggles features for this plan. Changes sync to Onboarding, Public Plans &amp; Org Dashboards.
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button
                        label={showAddFeature ? 'Cancel' : '+ Add New Feature'}
                        variant="outline"
                        onPress={() => setShowAddFeature((v) => !v)}
                      />
                      <Button label={`Save ${selectedPlan.name} Features`} variant="accent" loading={savingFeatures} onPress={savePlanFeatures} />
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
                        <Button label="Add & Enable on This Plan" variant="accent" loading={addingFeat} onPress={addNewFeature} />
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
                </View>
              ) : null}
            </Card>
          ) : null}

          {/* PAID ADD-ON SERVICES (WhatsApp, SMS, GPS, etc.) */}
          <Card style={{ borderColor: '#0D9488', borderWidth: 1.5 }}>
            <View style={styles.panelHead}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={{ fontSize: 18, fontWeight: '900', color: theme.primary, marginBottom: 2 }}>
                  Paid Add-On Services (DB-Synced)
                </Text>
                <Text style={{ fontSize: 12.5, color: theme.mutedText }}>
                  Configure separate pricing for WhatsApp, SMS, GPS Tracking &amp; future add-ons. Prices automatically sync to Public Plans &amp; itemized calculators.
                </Text>
              </View>
              <Button
                label={showAddonForm ? 'Close Add-On Form' : '+ Add Paid Add-On'}
                variant="accent"
                onPress={() => {
                  if (showAddonForm) {
                    resetAddonForm();
                  } else {
                    resetAddonForm();
                    setShowAddonForm(true);
                  }
                }}
              />
            </View>
            <View style={{ gap: 8, marginBottom: showAddonForm ? 14 : 0 }}>
              {addons.map((a) => (
                <View key={a.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: a.is_active ? '#FFFFFF' : '#F8FAFC' }}>
                  <View style={{ flex: 1, minWidth: 220 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontSize: 14, fontWeight: '800', color: theme.text }}>{a.name}</Text>
                      <Badge label={a.code} color="#0284C7" />
                      {a.is_heavy ? <Badge label="HEAVY · CONFIRM PROMPT" color="#D97706" /> : null}
                      <Badge label={a.is_active ? 'ACTIVE' : 'HIDDEN'} color={a.is_active ? '#16A34A' : '#64748B'} />
                    </View>
                    <Text style={{ fontSize: 12, color: theme.mutedText, marginTop: 2 }}>{a.description || '—'}</Text>
                  </View>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: theme.primary }}>
                    ₹{formatNumber(Number(a.price_paise) / 100)} / {String(a.billing_cycle).toLowerCase()}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    <Button label="Edit" variant="outline" onPress={() => {
                      setEditingAddonId(a.id);
                      setAddonCode(a.code);
                      setAddonName(a.name);
                      setAddonDesc(a.description ?? '');
                      setAddonPrice(Number(a.price_paise) / 100);
                      setAddonCycle(a.billing_cycle);
                      setAddonUnit(a.billing_unit ?? 'PER_ORG');
                      setAddonHeavy(Boolean(a.is_heavy));
                      setAddonAllowTrial(Boolean(a.allow_on_trial));
                      setAddonMaxStudents(a.max_students_recommended ?? null);
                      setAddonMaxDevices(a.max_devices_recommended ?? null);
                      setAddonMaxUnits(a.max_units_recommended ?? null);
                      setAddonRecPlans(Array.isArray(a.recommended_plan_codes) ? a.recommended_plan_codes : []);
                      setAddonDocUrl(a.source_doc_url ?? '');
                      setAddonDocSummary(a.source_doc_summary ?? '');
                      setShowAddonForm(true);
                    }} />
                    <Button label={a.is_active ? 'Hide' : 'Enable'} variant="outline" onPress={() => void toggleAddonActive(a)} />
                    <Button label="Delete" variant="danger" onPress={() => void deleteAddon(a)} />
                  </View>
                </View>
              ))}
            </View>
            {showAddonForm ? (
            <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', gap: 6 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F766E', marginBottom: 4 }}>
                {editingAddonId ? `Edit Add-On (${addonCode})` : '+ Add Paid Add-On Service'}
              </Text>
              <View style={styles.grid}>
                <FormField label="Code" required editable={!editingAddonId} value={addonCode} onChangeText={(v) => setAddonCode(v.toUpperCase())} placeholder="e.g. WHATSAPP" />
                <FormField label="Add-On Name" required value={addonName} onChangeText={setAddonName} placeholder="e.g. WhatsApp Integration" />
                <NumberField label="Price (INR)" required value={addonPrice} onChange={setAddonPrice} />
              </View>
              <FormField label="Description" value={addonDesc} onChangeText={setAddonDesc} placeholder="What this add-on provides" />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Billing Cycle &amp; Unit:</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(['MONTHLY', 'YEARLY', 'ONE_TIME'] as const).map((cyc) => (
                  <Button key={cyc} label={cyc.replace('_', ' ')} variant={addonCycle === cyc ? 'primary' : 'outline'} onPress={() => setAddonCycle(cyc)} />
                ))}
                {(['PER_ORG', 'PER_STUDENT', 'PER_UNIT', 'PER_DEVICE'] as const).map((u) => (
                  <Button key={u} label={u.replace('_', ' ')} variant={addonUnit === u ? 'accent' : 'outline'} onPress={() => setAddonUnit(u)} />
                ))}
              </View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginTop: 6 }}>Recommended Capacity Limits (triggers suitability warning if exceeded):</Text>
              <View style={styles.grid}>
                <NumberField label="Max Students" allowEmpty allowDecimal={false} value={addonMaxStudents} onChange={setAddonMaxStudents} placeholder="Unlimited" />
                <NumberField label="Max Devices" allowEmpty allowDecimal={false} value={addonMaxDevices} onChange={setAddonMaxDevices} placeholder="Unlimited" />
                <NumberField label="Max Units" allowEmpty allowDecimal={false} value={addonMaxUnits} onChange={setAddonMaxUnits} placeholder="Unlimited" />
              </View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>Recommended Plans:</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {plans.map((p) => {
                  const on = addonRecPlans.includes(p.code);
                  return (
                    <Pressable key={`rp-${p.code}`} onPress={() => setAddonRecPlans((cur) => on ? cur.filter((x) => x !== p.code) : [...cur, p.code])} style={{ paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: on ? '#0D9488' : '#CBD5E1', backgroundColor: on ? '#CCFBF1' : '#FFFFFF' }}>
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: on ? '#0F766E' : '#334155' }}>{on ? '✓ ' : ''}{p.code}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1', marginTop: 6, gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>
                  External Vendor Doc Knowledge Helper (Safe URL Reader · Human Review Required)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 1, minWidth: 220 }}>
                    <FormField label="Documentation / Pricing URL" value={addonDocUrl} onChangeText={setAddonDocUrl} placeholder="https://vendor.example.com/pricing" />
                  </View>
                  <View style={{ marginBottom: 12 }}>
                    <Button label={analyzingDoc ? 'Reading...' : 'Extract Capacity Hints'} variant="outline" loading={analyzingDoc} onPress={() => void analyzeAddonDocUrl()} />
                  </View>
                </View>
                <FormField label="Reviewed Summary / Compatibility Note" value={addonDocSummary} onChangeText={setAddonDocSummary} placeholder="Review extracted hints before publishing to plans" />
              </View>
              <ToggleRow label="Heavy / Separately Billed Add-On (shows warning on incompatible plans)" value={addonHeavy} onChange={setAddonHeavy} />
              <ToggleRow label="Allow on Free Trial without Override (OFF by default for zero-cost trials)" value={addonAllowTrial} onChange={setAddonAllowTrial} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                <Button label={editingAddonId ? 'Save Add-On' : 'Create Add-On'} variant="accent" loading={savingAddon} onPress={() => void saveAddon()} />
                <Button label="Cancel" variant="outline" onPress={resetAddonForm} />
              </View>
            </View>
            ) : null}
          </Card>

          {/* PAYMENT GATEWAY CONFIGURATION + FEE GROSS-UP RULES */}
          <Card style={{ borderColor: '#4F46E5', borderWidth: 1.5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={{ fontSize: 18, fontWeight: '900', color: theme.primary, marginBottom: 2 }}>
                  Payment Gateway &amp; Convenience Fee Configuration
                </Text>
                <Text style={{ fontSize: 12.5, color: theme.mutedText }}>
                  Configure Razorpay, Cashfree, Stripe, 0% UPI &amp; Bank Transfer. For Webhook secrets &amp; Tenant Fallback controls, open Dedicated Payment Settings.
                </Text>
              </View>
              <Button label="Open Payment Settings →" variant="primary" onPress={() => router.push('/super/payment-settings' as any)} />
            </View>
            <View style={{ gap: 10 }}>
              {gateways.map((gw) => {
                const sample = computeGatewayFeeBreakdown(1_000_000, {
                  platformFeePercent: Number(gw.platform_fee_percent ?? 0),
                  gatewayFeePercent: Number(gw.gateway_fee_percent ?? 0),
                  gatewayFixedPaise: Number(gw.gateway_fixed_paise ?? 0),
                  passFeeToPayer: gw.pass_fee_to_payer !== false
                });
                const isExpanded = editingGwProvider === gw.provider;
                return (
                  <View key={gw.provider} style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: sample.isZeroFee ? '#16A34A' : gw.is_active ? '#4F46E5' : '#CBD5E1', backgroundColor: sample.isZeroFee && gw.is_active ? '#F0FDF4' : gw.is_active ? '#EEF2FF' : '#F8FAFC', gap: 6 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Text style={{ fontSize: 14.5, fontWeight: '900', color: '#0F2747' }}>{gw.display_name}</Text>
                        {sample.isZeroFee ? <Badge label="₹0 PLATFORM & GATEWAY FEE" color="#16A34A" /> : <Badge label={`${sample.totalFeePercent}% Fee`} color="#D97706" />}
                        <Badge label={gw.mode} color={gw.mode === 'LIVE' ? '#16A34A' : '#D97706'} />
                        <Badge label={`Webhook: ${gw.webhook_status}`} color="#475569" />
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <Button label={isExpanded ? 'Hide Config' : 'Configure Keys & Fees'} variant="outline" onPress={() => setEditingGwProvider(isExpanded ? null : gw.provider)} />
                        <Button label={gw.is_active ? 'Enabled' : 'Disabled'} variant={gw.is_active ? 'accent' : 'outline'} onPress={() => {
                          const next = { ...gw, is_active: !gw.is_active };
                          setGateways((cur) => cur.map((x) => x.provider === gw.provider ? next : x));
                          void saveGateway(next);
                        }} />
                      </View>
                    </View>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: sample.isZeroFee ? '#166534' : '#334155' }}>
                      Example ₹10,000 bill: Client pays ₹{formatNumber(Math.round(sample.grossPaise / 100))} (incl. ₹{formatNumber(Math.round(sample.feePaise / 100))} fee) → Platform receives exact ₹10,000 net.
                    </Text>
                    {isExpanded ? (
                      <>
                        <View style={styles.grid}>
                          <FormField label="Public Key / Merchant ID" value={gw.public_key ?? ''} onChangeText={(v) => setGateways((cur) => cur.map((x) => x.provider === gw.provider ? { ...x, public_key: v } : x))} placeholder="rzp_test_..." />
                          <FormField label={`Secret Key ${gw.secret_hint ? `(Saved: ${gw.secret_hint})` : '(Write-only)'}`} secureTextEntry value={gwSecrets[gw.provider] ?? ''} onChangeText={(v) => setGwSecrets((cur) => ({ ...cur, [gw.provider]: v }))} placeholder="Enter new key to rotate" />
                          <NumberField label="Platform Fee (%)" value={Number(gw.platform_fee_percent ?? 0)} onChange={(v) => setGateways((cur) => cur.map((x) => x.provider === gw.provider ? { ...x, platform_fee_percent: v ?? 0 } : x))} />
                          <NumberField label="Gateway Fee (%)" value={Number(gw.gateway_fee_percent ?? 0)} onChange={(v) => setGateways((cur) => cur.map((x) => x.provider === gw.provider ? { ...x, gateway_fee_percent: v ?? 0 } : x))} />
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                          <Button label={`Mode: ${gw.mode} (Tap to Switch)`} variant="outline" onPress={() => setGateways((cur) => cur.map((x) => x.provider === gw.provider ? { ...x, mode: x.mode === 'LIVE' ? 'TEST' : 'LIVE' } : x))} />
                        </View>
                        <ToggleRow
                          label="Auto-add fee on Client Pay Link (Org pays grossed-up total; platform settles 100% net bill)"
                          value={gw.pass_fee_to_payer !== false}
                          onChange={(v) => setGateways((cur) => cur.map((x) => x.provider === gw.provider ? { ...x, pass_fee_to_payer: v } : x))}
                        />
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                          <Button label={`Save ${gw.provider}`} variant="primary" loading={savingGw === gw.provider} onPress={() => void saveGateway(gw)} />
                          <Button label="Close" variant="outline" onPress={() => setEditingGwProvider(null)} />
                        </View>
                      </>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </Card>

          {/* DYNAMIC FREE TRIAL & PROMO COUPON CODES */}
          <Card>
            <Text style={{ fontSize: 18, fontWeight: '900', color: theme.primary, marginBottom: 4 }}>
              Free Trial Duration &amp; Promo / Discount Coupon Codes
            </Text>
            <Text style={{ fontSize: 12.5, color: theme.mutedText, marginBottom: 12 }}>
              Control default trial days, eligible post-trial plans, and Promo Coupons (Discount % / ₹ off at checkout OR Trial Extension days). Note: One-time Free Trial First-Login Access Codes are issued per organization in Organizations → Configure.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12, marginBottom: 10 }}>
              <View style={{ width: 200 }}>
                <NumberField label="Default Free Trial (Days)" required allowDecimal={false} value={trialDays} onChange={setTrialDays} />
              </View>
              <Button label="Save Trial Settings" variant="primary" loading={savingTrial} onPress={() => void saveTrialSettings()} />
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }}>Eligible Post-Trial Plans:</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
              {plans.map((p) => {
                const on = eligiblePlanIds.includes(p.id);
                return (
                  <Pressable
                    key={`el-${p.id}`}
                    onPress={() => setEligiblePlanIds((cur) => (on ? cur.filter((x) => x !== p.id) : [...cur, p.id]))}
                    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: on ? '#0D9488' : '#CBD5E1', backgroundColor: on ? '#F0FDFA' : '#FFFFFF' }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: on ? '#0F766E' : '#334155' }}>
                      {on ? '✓ ' : ''}{p.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: theme.text }}>Promo Coupon Codes ({coupons.length})</Text>
                <Button label={showCouponForm ? 'Cancel' : '+ Create Promo Coupon'} variant="accent" onPress={() => setShowCouponForm((v) => !v)} />
              </View>
              {showCouponForm ? (
                <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', marginBottom: 10, gap: 8 }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {(['DISCOUNT', 'TRIAL_EXTENSION'] as const).map((k) => (
                      <Button
                        key={k}
                        label={k === 'DISCOUNT' ? 'Discount Coupon (% or ₹ Off Checkout)' : 'Trial Extension Coupon (Extra Days)'}
                        variant={cpnKind === k ? 'primary' : 'outline'}
                        onPress={() => setCpnKind(k)}
                      />
                    ))}
                  </View>
                  <View style={styles.grid}>
                    <FormField label="Coupon Code" required value={cpnCode} onChangeText={(v) => setCpnCode(v.toUpperCase())} placeholder="e.g. SAVE20 or LAUNCH30" />
                    <FormField label="Description" value={cpnDesc} onChangeText={setCpnDesc} placeholder="e.g. 20% off Annual upgrade" />
                    {cpnKind === 'DISCOUNT' ? (
                      <>
                        <NumberField label="Discount (%)" allowDecimal={false} value={cpnDiscountPercent} onChange={setCpnDiscountPercent} />
                        <NumberField label="OR Flat Discount (₹)" value={cpnDiscountInr} onChange={setCpnDiscountInr} />
                      </>
                    ) : (
                      <NumberField label="Trial Days Granted" required allowDecimal={false} value={cpnDays} onChange={setCpnDays} />
                    )}
                    <NumberField label="Max Uses" allowDecimal={false} value={cpnMaxUses} onChange={setCpnMaxUses} />
                  </View>
                  <Button label="Create Coupon" variant="accent" loading={savingCpn} onPress={() => void createCoupon()} />
                </View>
              ) : null}
              <View style={{ gap: 8, marginTop: 12 }}>
                {coupons.map((c) => {
                  const isDisc = c.coupon_kind === 'DISCOUNT' || Number(c.discount_percent) > 0 || Number(c.discount_paise) > 0;
                  const benefitTxt = isDisc
                    ? Number(c.discount_percent) > 0
                      ? `${c.discount_percent}% OFF`
                      : `₹${formatNumber(Math.round(Number(c.discount_paise || 0) / 100))} OFF`
                    : `+${plural(c.validity_days, 'day')} trial`;
                  return (
                  <View key={c.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
                    <View style={{ flex: 1, minWidth: 200 }}>
                      <Text style={{ fontWeight: '900', color: theme.primary }}>
                        {c.code} · {benefitTxt}
                      </Text>
                      <Text style={{ fontSize: 12, color: '#64748B' }}>
                        {c.description || (isDisc ? 'Checkout discount coupon' : 'Trial extension coupon')} · Used {c.redeemed_count}/{c.max_redemptions}
                      </Text>
                    </View>
                    <Badge label={c.is_active ? 'ACTIVE' : 'PAUSED'} color={c.is_active ? '#16A34A' : '#64748B'} />
                    <Button label={c.is_active ? 'Pause' : 'Resume'} variant="outline" onPress={() => void toggleCoupon(c)} />
                    <Button label="Delete" variant="danger" onPress={() => void deleteCoupon(c)} />
                  </View>
                  );
                })}
              </View>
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
