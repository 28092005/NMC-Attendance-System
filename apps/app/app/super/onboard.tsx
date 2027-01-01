import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { generateSlug, evaluatePasswordStrength, UNIT_TYPES, validateWorkspaceSlug } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import { PhoneField } from '@/components/PhoneField';
import { SuperFlowGuide } from '@/components/SuperFlowGuide';
import {
  addDaysToDate,
  makeDefaultSubscriptionSkuValue,
  SubscriptionSkuModulesSection,
  type BillingAddonItem,
  type SubscriptionSkuModulesValue
} from '@/components/SubscriptionSkuModulesSection';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast, ToggleRow } from '@/components/ui';
import { useTheme } from '@/theme/ThemeContext';

type OnboardUnitDraft = {
  id: string;
  name: string;
  code: string;
  unit_type: (typeof UNIT_TYPES)[number];
  custom_label?: string;
};

let nextUnitSeq = 1;
const makeUnitDraft = (
  name = '',
  code = '',
  unit_type: (typeof UNIT_TYPES)[number] = 'SCHOOL',
  custom_label?: string
): OnboardUnitDraft => ({
  id: `unit-${nextUnitSeq++}`,
  name,
  code,
  unit_type,
  custom_label
});

export default function SuperOnboardOrganizationPage() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    org?: string;
    name?: string;
    email?: string;
    phone?: string;
    plan?: string;
    mode?: string;
    addons?: string;
  }>();
  const { theme } = useTheme();
  const prefilledRef = useRef(false);

  const [plans, setPlans] = useState<any[]>([]);
  const [billingAddons, setBillingAddons] = useState<BillingAddonItem[]>([]);
  const [selectedAddonCodes, setSelectedAddonCodes] = useState<string[]>([]);
  const [fieldRulesList, setFieldRulesList] = useState<{ field_key: string; is_required: boolean; is_visible: boolean; label: string }[]>([]);
  const [fieldRules, setFieldRules] = useState<Record<string, { is_required: boolean; is_visible: boolean; label: string }>>({});
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>({});
  const [authDeliveryMode, setAuthDeliveryMode] = useState<'INHERIT_PLATFORM' | 'SMTP' | 'WHATSAPP' | 'SMS' | 'ADMIN_ASSISTED'>('INHERIT_PLATFORM');
  const [requireFirstLoginPw, setRequireFirstLoginPw] = useState(true);
  const [subConfig, setSubConfig] = useState<SubscriptionSkuModulesValue>(makeDefaultSubscriptionSkuValue());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<{
    displayName: string;
    slug: string;
    adminEmail: string;
    tempPassword: string;
    expiresAt: string;
    unitCount: number;
    invoiceNumber?: string | null;
    paymentUrl?: string | null;
    firstTimeAccessCode?: string | null;
    requiresPaymentBeforeLogin?: boolean;
    totalAmountInr?: number;
    addonsCount?: number;
  } | null>(null);

  const [units, setUnits] = useState<OnboardUnitDraft[]>([makeUnitDraft('', '', 'SCHOOL')]);
  const [customUnitTypes, setCustomUnitTypes] = useState<string[]>([]);
  const [showAddCustomUnit, setShowAddCustomUnit] = useState(false);
  const [customUnitInput, setCustomUnitInput] = useState('');

  const [form, setForm] = useState({
    display_name: '',
    slug: '',
    short_name: '',
    legal_name: '',
    tagline: '',
    primary_contact_email: '',
    primary_contact_phone: '',
    admin_full_name: '',
    admin_email: '',
    admin_username: 'admin',
    admin_password: ''
  });

  const selectedPlan = plans.find((p) => p.id === (subConfig.plan_id || plans[0]?.id)) ?? plans[0] ?? null;
  const maxUnits = Math.max(1, Number(selectedPlan?.max_institutions ?? 1));
  const exceedsPlanLimit = units.length > maxUnits;

  useEffect(() => {
    Promise.all([
      apiRequest<{ items: any[] }>('/api/v1/super/plans'),
      apiRequest<{ items: BillingAddonItem[] }>('/api/v1/super/addons').catch(() => ({ items: [] })),
      apiRequest<{ items: any[] }>('/api/v1/super/field-rules').catch(() => ({ items: [] }))
    ])
      .then(([res, aRes, frRes]) => {
        const ruleMap: Record<string, { is_required: boolean; is_visible: boolean; label: string }> = {};
        const rawRules = frRes.items ?? [];
        for (const r of rawRules) {
          ruleMap[r.field_key] = { is_required: Boolean(r.is_required), is_visible: r.is_visible !== false, label: r.label };
        }
        setFieldRulesList(rawRules);
        setFieldRules(ruleMap);
        setPlans(res.items);
        setBillingAddons((aRes.items ?? []).filter((a: any) => a.is_active !== false));
        if (!prefilledRef.current) {
          prefilledRef.current = true;
          const orgName = params.org ? String(params.org) : '';
          const slugVal = orgName ? generateSlug(orgName) : '';
          const matchedPlan = params.plan
            ? res.items.find((p) => p.code === String(params.plan))
            : res.items[0];
          const chosenPlan = matchedPlan ?? res.items[0] ?? null;
          const chosenPlanId = chosenPlan?.id ?? '';
          const rawCycle = String(chosenPlan?.billing_cycle ?? 'MONTHLY').toUpperCase();
          const syncedCycle: SubscriptionSkuModulesValue['billing_cycle'] =
            rawCycle === 'YEARLY' || rawCycle === 'QUARTERLY' || rawCycle === 'CUSTOM' ? rawCycle : 'MONTHLY';
          const syncedDays = Number(chosenPlan?.validity_days ?? 30) > 0 ? Number(chosenPlan?.validity_days ?? 30) : 30;
          const today = new Date().toISOString().slice(0, 10);
          const preMode = String(params.mode ?? '').toUpperCase();
          const preStatus: SubscriptionSkuModulesValue['status'] =
            preMode === 'PAID'
              ? 'ACTIVE'
              : chosenPlan?.code === 'FREE_TRIAL' || Number(chosenPlan?.price_paise ?? 0) === 0
                ? 'TRIAL'
                : 'ACTIVE';
          if (params.addons) {
            const parsedAddons = String(params.addons)
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter(Boolean);
            setSelectedAddonCodes(parsedAddons);
          }
          setSubConfig((cur) => ({
            ...cur,
            plan_id: chosenPlanId,
            status: preStatus,
            billing_cycle: syncedCycle,
            start_date: today,
            end_date: addDaysToDate(today, syncedDays)
          }));
          setUnits([
            makeUnitDraft(
              orgName,
              slugVal ? `${slugVal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)}-MAIN` : '',
              'SCHOOL'
            )
          ]);
          setForm((cur) => ({
            ...cur,
            display_name: orgName || cur.display_name,
            slug: slugVal || cur.slug,
            legal_name: orgName || cur.legal_name,
            primary_contact_email: params.email ? String(params.email) : cur.primary_contact_email,
            primary_contact_phone: params.phone ? String(params.phone) : cur.primary_contact_phone,
            admin_full_name: params.name ? String(params.name) : cur.admin_full_name,
            admin_email: params.email ? String(params.email) : cur.admin_email
          }));
        }
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const slugVal = form.slug || generateSlug(form.display_name);
  const slugCheck = slugVal ? validateWorkspaceSlug(slugVal) : { valid: true };

  const isReq = (key: string, fallback = false) =>
    fieldRules[key] ? fieldRules[key].is_required : fallback;

  const updateUnit = (id: string, patch: Partial<OnboardUnitDraft>) => {
    setUnits((cur) => cur.map((u) => (u.id === id ? { ...u, ...patch } : u)));
    setFieldErrors((cur) => {
      const next = { ...cur };
      delete next[`unit_${id}_name`];
      delete next[`unit_${id}_code`];
      return next;
    });
  };

  const makeCodePrefix = () =>
    (slugVal ? slugVal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : 'UNIT') || 'UNIT';

  const makeUnitCode = (unitType: string, idx: number, customLabel?: string) => {
    const prefix = makeCodePrefix();
    const rawTag = (customLabel || unitType).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || `U${idx}`;
    const candidate = `${prefix}-${rawTag}`;
    const used = new Set(units.map((u) => u.code.trim().toUpperCase()));
    return used.has(candidate) ? `${candidate}${idx}` : candidate;
  };

  const toggleUnitTypeChip = (ut: (typeof UNIT_TYPES)[number], customLabel?: string) => {
    setErr(null);
    const matchingIdx = units.findIndex((u) =>
      customLabel ? u.unit_type === 'OTHER' && u.custom_label === customLabel : u.unit_type === ut && !u.custom_label
    );

    // On single-unit plans (maxUnits === 1), clicking a different chip switches that single unit's type
    if (maxUnits === 1) {
      const current = units[0];
      if (!current) return;
      updateUnit(current.id, {
        unit_type: ut,
        custom_label: customLabel,
        code: current.code || makeUnitCode(ut, 1, customLabel),
        name: customLabel && !current.name.trim() ? `${form.display_name.trim() ? `${form.display_name.trim()} ` : ''}${customLabel}` : current.name
      });
      return;
    }

    // Already selected -> remove (keep at least 1 unit)
    if (matchingIdx >= 0) {
      if (units.length <= 1) {
        setToast('At least 1 campus unit must remain selected.');
        return;
      }
      setUnits((cur) => cur.filter((_, i) => i !== matchingIdx));
      return;
    }

    // Not selected -> add new unit if under plan max
    if (units.length >= maxUnits) {
      setErr(
        `Maximum ${maxUnits} ${maxUnits === 1 ? 'unit' : 'units'} allowed on "${selectedPlan?.name ?? 'Plan'}". Remove one or choose a higher plan.`
      );
      return;
    }

    const nextIdx = units.length + 1;
    const baseName = form.display_name.trim();
    const labelText = customLabel || ut.replace('_', ' ');
    const suggestedName = baseName ? `${baseName} ${labelText.replace(/\b\w/g, (c) => c.toUpperCase())}` : '';
    setUnits((cur) => [
      ...cur,
      makeUnitDraft(suggestedName, makeUnitCode(ut, nextIdx, customLabel), ut, customLabel)
    ]);
  };

  const addCustomUnitType = () => {
    const label = customUnitInput.trim();
    if (label.length < 2) {
      setErr('Enter a custom unit name (min 2 characters), e.g. Degree College or Library.');
      return;
    }
    const existsPreset = UNIT_TYPES.some((ut) => ut.replace('_', ' ').toLowerCase() === label.toLowerCase());
    if (existsPreset) {
      setErr(`"${label}" is already in the standard list — tap it above.`);
      return;
    }
    const alreadyCustom = customUnitTypes.some((c) => c.toLowerCase() === label.toLowerCase());
    if (!alreadyCustom) {
      setCustomUnitTypes((cur) => [...cur, label]);
    }
    setCustomUnitInput('');
    setShowAddCustomUnit(false);
    // Automatically select it if within limit
    if (maxUnits === 1) {
      const current = units[0];
      if (current) {
        updateUnit(current.id, {
          unit_type: 'OTHER',
          custom_label: label,
          name: current.name.trim() ? current.name : label,
          code: current.code.trim() ? current.code : makeUnitCode('OTHER', 1, label)
        });
      }
    } else if (units.length < maxUnits) {
      const nextIdx = units.length + 1;
      const baseName = form.display_name.trim();
      setUnits((cur) => [
        ...cur,
        makeUnitDraft(baseName ? `${baseName} ${label}` : label, makeUnitCode('OTHER', nextIdx, label), 'OTHER', label)
      ]);
      setErr(null);
      setToast(`Added custom unit "${label}" (${units.length + 1}/${maxUnits})`);
    } else {
      setErr(`Custom type "${label}" saved, but plan limit (${maxUnits}/${maxUnits}) is reached. Remove one unit to select it.`);
    }
  };

  const addUnit = () => {
    if (units.length >= maxUnits) {
      setErr(`Selected plan "${selectedPlan?.name ?? 'Plan'}" allows up to ${maxUnits} unit(s). Choose a higher plan to add more.`);
      return;
    }
    const nextIdx = units.length + 1;
    const unusedType = UNIT_TYPES.find((ut) => !units.some((u) => u.unit_type === ut && !u.custom_label)) ?? 'SCHOOL';
    setUnits((cur) => [...cur, makeUnitDraft('', makeUnitCode(unusedType, nextIdx), unusedType)]);
    setErr(null);
  };

  const removeUnit = (id: string) => {
    if (units.length <= 1) return;
    setUnits((cur) => cur.filter((u) => u.id !== id));
    setErr(null);
  };

  const handleSave = async () => {
    setErr(null);
    const fe: Record<string, string> = {};
    if (!form.display_name.trim()) fe.display_name = 'Required (*): Organization Display Name is missing.';
    const check = validateWorkspaceSlug(slugVal);
    if (!slugVal) fe.slug = 'Required (*): Portal URL Slug is missing.';
    else if (!check.valid) fe.slug = check.message ?? 'Invalid portal URL slug.';
    if (isReq('primary_contact_email', true) && !form.primary_contact_email.trim()) fe.primary_contact_email = 'Required (*): Contact Email is missing.';
    if (isReq('primary_contact_phone', false) && !form.primary_contact_phone.trim()) fe.primary_contact_phone = 'Required (*): Contact Phone is missing.';
    if (isReq('legal_name', false) && !form.legal_name.trim()) fe.legal_name = 'Required (*): Legal Name is missing.';

    if (units.length > maxUnits) {
      setErr(
        `Selected plan "${selectedPlan?.name ?? 'Plan'}" allows maximum ${maxUnits} unit(s), but ${units.length} are added. Remove ${units.length - maxUnits} unit(s) or switch to a larger plan.`
      );
      return;
    }

    const seenCodes = new Set<string>();
    units.forEach((u, idx) => {
      if (!u.name.trim()) fe[`unit_${u.id}_name`] = `Required (*): Unit ${idx + 1} Name is missing.`;
      const code = u.code.trim().toUpperCase();
      if (!code) {
        fe[`unit_${u.id}_code`] = `Required (*): Unit ${idx + 1} Code is missing.`;
      } else if (seenCodes.has(code)) {
        fe[`unit_${u.id}_code`] = `Duplicate code "${code}" — each unit must have a unique code.`;
      } else {
        seenCodes.add(code);
      }
    });

    if (!form.admin_full_name.trim()) fe.admin_full_name = 'Required (*): Admin Full Name is missing.';
    if (isReq('admin_email', true) && !form.admin_email.trim()) fe.admin_email = 'Required (*): Admin Email is missing.';
    if (!form.admin_username.trim()) fe.admin_username = 'Required (*): Admin Username is missing.';
    if (form.admin_password.trim()) {
      const pwCheck = evaluatePasswordStrength(form.admin_password.trim());
      if (!pwCheck.ok) fe.admin_password = pwCheck.message || 'Choose a stronger password.';
    }

    const BUILTIN_RULE_KEYS = new Set([
      'slug', 'display_name', 'short_name', 'legal_name', 'tagline',
      'primary_contact_email', 'primary_contact_phone', 'institution_name',
      'institution_code', 'institution_unit_type', 'admin_full_name',
      'admin_email', 'admin_username', 'admin_password'
    ]);
    for (const r of fieldRulesList) {
      if (!r.is_visible || BUILTIN_RULE_KEYS.has(r.field_key)) continue;
      if (r.is_required && !(customFieldValues[r.field_key] ?? '').trim()) {
        fe[`cf_${r.field_key}`] = `Required (*): ${r.label} is missing.`;
      }
    }

    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr(`Please fill in all required (*) fields highlighted in red (${Object.keys(fe).length} missing).`);
      return;
    }
    if (!subConfig.plan_id && !plans[0]?.id) {
      setErr('Please select a plan (*).');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(subConfig.end_date)) {
      setErr('Subscription End date is required (YYYY-MM-DD).');
      return;
    }

    const firstUnit = units[0];
    setSaving(true);
    try {
      const res = await apiRequest<any>('/api/v1/super/tenants/onboard', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          slug: slugVal,
          plan_id: subConfig.plan_id || plans[0]?.id,
          institution_name: firstUnit.name.trim(),
          institution_code: firstUnit.code.trim().toUpperCase(),
          institution_unit_type: firstUnit.unit_type,
          units: units.map((u) => ({
            name: u.name.trim(),
            code: u.code.trim().toUpperCase(),
            unit_type: u.unit_type
          })),
          admin_password: form.admin_password.trim() || undefined,
          auth_delivery_mode: authDeliveryMode,
          require_first_login_pw_change: requireFirstLoginPw,
          custom_fields: customFieldValues,
          subscription: {
            status: subConfig.status,
            billing_cycle: subConfig.billing_cycle,
            coupon_code: subConfig.coupon_code.trim() || null,
            start_date: subConfig.start_date,
            end_date: subConfig.end_date,
            reminder_days: subConfig.reminder_days,
            reminder_daily_from_13: subConfig.reminder_daily_from_13
          },
          product_sku: subConfig.product_sku,
          addon_packs: {
            ...subConfig.addon_packs,
            sms: selectedAddonCodes.includes('SMS'),
            whatsapp: selectedAddonCodes.includes('WHATSAPP'),
            gps_bus: selectedAddonCodes.includes('GPS_BUS') || selectedAddonCodes.includes('GPS'),
            email_smtp: true,
            parent_push: true,
            offline_kiosk: true
          },
          selected_addon_codes: selectedAddonCodes,
          enabled_modules: {
            web_app: subConfig.web_app,
            phone_app: subConfig.phone_app,
            dashboards: ['dash_admin', 'dash_attendance', 'dash_reports'],
            pages: subConfig.pages
          }
        })
      });
      setCreatedResult({
        displayName: res.tenant.display_name,
        slug: res.tenant.slug,
        adminEmail: res.adminUser.email || res.adminUser.username,
        tempPassword: res.temporaryPassword,
        expiresAt: res.tempPasswordExpiresAt,
        unitCount: res.institutions?.length ?? units.length,
        invoiceNumber: res.pricing?.invoice?.invoice_number ?? null,
        paymentUrl: res.pricing?.invoice?.payment_url ?? null,
        firstTimeAccessCode: res.firstTimeAccessCode ?? null,
        requiresPaymentBeforeLogin: Boolean(res.requiresPaymentBeforeLogin),
        totalAmountInr: Math.round(Number(res.pricing?.total_amount_paise ?? 0) / 100),
        addonsCount: res.pricing?.selected_addons?.length ?? 0
      });
      setToast(`Created organization "${res.tenant.display_name}" with ${res.institutions?.length ?? units.length} unit(s)!`);
    } catch (e: any) {
      setErr(e.message ?? 'Failed to onboard organization');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell
      title="Onboard New Organization"
      subtitle="Identity, campus unit, admin credentials, subscription window, Product SKU & enabled modules"
      headerRight={
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label="← Close / Back to Organizations" variant="outline" onPress={() => router.push('/super/tenants' as any)} />
          {!createdResult ? (
            <Button label="Save Organization" variant="primary" loading={saving} onPress={handleSave} />
          ) : null}
        </View>
      }
    >
      <SuperFlowGuide current="onboard" />
      {err ? <Banner message={err} tone="error" /> : null}

      {loading ? (
        <LoadingView label="Loading plans & defaults..." />
      ) : createdResult ? (
        <Card style={{ borderColor: '#16A34A', borderWidth: 2 }}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#16A34A', letterSpacing: 1 }}>
            ORGANIZATION CREATED SUCCESSFULLY
          </Text>
          <Text style={{ fontSize: 22, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
            {createdResult.displayName} (/{createdResult.slug})
          </Text>
          <View style={{ marginVertical: 14 }}>
            <Banner
              tone="warning"
              message="One-Time Temporary Credentials (shown ONCE — copy before closing!). Admin must replace this password on first login."
            />
            <View style={styles.credBox}>
              <Text style={styles.credLine}>Portal URL: /{createdResult.slug}/portal</Text>
              <Text style={styles.credLine}>Units Created: {createdResult.unitCount}</Text>
              {createdResult.requiresPaymentBeforeLogin ? (
                <Banner
                  tone="warning"
                  message="Portal login is currently LOCKED until the organization pays this invoice via the Payment Link below (or you mark it Paid in Organizations)."
                />
              ) : null}
              {createdResult.firstTimeAccessCode ? (
                <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#EEF2FF', borderWidth: 1, borderColor: '#6366F1', marginVertical: 6 }}>
                  <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#3730A3' }}>
                    FREE TRIAL · ONE-TIME FIRST-LOGIN ACCESS CODE (Asked ONLY once on first sign-in):
                  </Text>
                  <Text
                    style={{
                      fontSize: 18,
                      fontWeight: '900',
                      color: '#0F2747',
                      letterSpacing: 1.5,
                      marginTop: 2,
                      fontFamily: Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' : undefined
                    }}
                    selectable
                  >
                    {createdResult.firstTimeAccessCode}
                  </Text>
                </View>
              ) : null}
              {createdResult.invoiceNumber ? (
                <Text style={[styles.credLine, { color: '#0F2747' }]}>
                  Invoice: {createdResult.invoiceNumber} · Total to Collect: ₹{Number(createdResult.totalAmountInr ?? 0).toLocaleString('en-IN')}
                  {createdResult.addonsCount ? ` (incl. ${createdResult.addonsCount} add-on${createdResult.addonsCount === 1 ? '' : 's'})` : ''}
                </Text>
              ) : null}
              <Text style={styles.credLine}>Admin Login: {String(createdResult.adminEmail || '').toLowerCase()}</Text>
              <Text
                style={[
                  styles.credLine,
                  {
                    fontSize: 17,
                    fontWeight: '900',
                    color: '#0D9488',
                    fontFamily: Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' : undefined
                  }
                ]}
                selectable
              >
                Temp Password: {createdResult.tempPassword}
              </Text>
              <Text style={{ fontSize: 12, color: '#64748B', marginTop: 4 }}>
                Expires: {new Date(createdResult.expiresAt).toLocaleString()} (72 hours)
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {createdResult.paymentUrl ? (
              <>
                <Button
                  label="Copy Client Payment Link"
                  variant="accent"
                  onPress={() => {
                    const full =
                      Platform.OS === 'web' && typeof window !== 'undefined'
                        ? `${window.location.origin}${createdResult.paymentUrl}`
                        : createdResult.paymentUrl!;
                    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                      void navigator.clipboard.writeText(full);
                    }
                    setToast('Shareable Payment Link copied!');
                  }}
                />
                <Button
                  label="Open Checkout Link"
                  variant="primary"
                  onPress={() => {
                    if (Platform.OS === 'web' && typeof window !== 'undefined') {
                      window.open(createdResult.paymentUrl!, '_blank');
                    } else {
                      router.push(createdResult.paymentUrl as any);
                    }
                  }}
                />
              </>
            ) : null}
            {createdResult.firstTimeAccessCode ? (
              <Button
                label="Copy First-Login Access Code"
                variant="outline"
                onPress={() => {
                  const txt = `Portal: /${createdResult.slug}/portal\nFirst-Login Trial Code (one-time): ${createdResult.firstTimeAccessCode}`;
                  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(txt);
                  }
                  setToast('First-Login Access Code copied!');
                }}
              />
            ) : null}
            <Button
              label="Copy Credentials"
              variant="outline"
              onPress={() => {
                const txt = `Portal: /${createdResult.slug}/portal\nAdmin Login: ${createdResult.adminEmail}\nTemporary Password: ${createdResult.tempPassword}`;
                if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                  void navigator.clipboard.writeText(txt);
                }
                setToast('Temporary credentials copied!');
              }}
            />
            <Button
              label="Configure Branding & Details"
              variant="accent"
              onPress={() => router.replace(`/super/tenants/${createdResult.slug}` as any)}
            />
            <Button
              label="Close & Return to Organizations"
              variant="primary"
              onPress={() => router.replace('/super/tenants' as any)}
            />
          </View>
        </Card>
      ) : (
        <>
          <Card>
            <Text style={styles.secTitle}>Step 1 — Organization Details &amp; Contact</Text>
            <View style={styles.grid}>
              <FormField
                label="Organization Display Name"
                required
                autoComplete="off"
                placeholder="e.g. Vidya Mandir Campus"
                error={fieldErrors.display_name}
                value={form.display_name}
                onChangeText={(v) => {
                  setForm((c) => ({ ...c, display_name: v, slug: slugTouched ? c.slug : generateSlug(v) }));
                  if (fieldErrors.display_name) setFieldErrors((cur) => ({ ...cur, display_name: '' }));
                }}
              />
              <FormField
                label="Portal URL Slug"
                required
                autoComplete="off"
                autoCapitalize="none"
                helper={`Live Portal: /${slugVal || 'your-org'}/portal`}
                error={fieldErrors.slug || (!slugCheck.valid ? slugCheck.message : undefined)}
                value={form.slug}
                onChangeText={(v) => {
                  setSlugTouched(true);
                  setForm({ ...form, slug: v.toLowerCase().replace(/[^a-z0-9-]/g, '-') });
                  if (fieldErrors.slug) setFieldErrors((cur) => ({ ...cur, slug: '' }));
                }}
              />
              <FormField label="Short Name" autoComplete="off" placeholder="e.g. VMC" value={form.short_name} onChangeText={(v) => setForm({ ...form, short_name: v })} />
              <FormField label="Legal Name" required={isReq('legal_name', false)} error={fieldErrors.legal_name} autoComplete="off" placeholder="e.g. Vidya Mandir Trust" value={form.legal_name} onChangeText={(v) => { setForm({ ...form, legal_name: v }); if (fieldErrors.legal_name) setFieldErrors((cur) => ({ ...cur, legal_name: '' })); }} />
              <FormField label="Tagline" autoComplete="off" placeholder="Excellence in Campus Safety" value={form.tagline} onChangeText={(v) => setForm({ ...form, tagline: v })} />
              <FormField
                label="Organization Contact Email"
                required={isReq('primary_contact_email', true)}
                autoComplete="off"
                autoCapitalize="none"
                error={fieldErrors.primary_contact_email}
                value={form.primary_contact_email}
                onChangeText={(v) => {
                  setForm({ ...form, primary_contact_email: v });
                  if (fieldErrors.primary_contact_email) setFieldErrors((cur) => ({ ...cur, primary_contact_email: '' }));
                }}
              />
              <View style={{ flex: 1, minWidth: 220 }}>
                <PhoneField
                  label="Organization Contact Phone"
                  required={isReq('primary_contact_phone', false)}
                  error={fieldErrors.primary_contact_phone}
                  value={form.primary_contact_phone}
                  onChangeDigits={(d) => {
                    setForm({ ...form, primary_contact_phone: d });
                    if (fieldErrors.primary_contact_phone) setFieldErrors((cur) => ({ ...cur, primary_contact_phone: '' }));
                  }}
                />
              </View>
            </View>
            {(() => {
              const BUILTIN_KEYS = new Set([
                'slug', 'display_name', 'short_name', 'legal_name', 'tagline',
                'primary_contact_email', 'primary_contact_phone', 'institution_name',
                'institution_code', 'institution_unit_type', 'admin_full_name',
                'admin_email', 'admin_username', 'admin_password'
              ]);
              const customRules = fieldRulesList.filter((r) => r.is_visible && !BUILTIN_KEYS.has(r.field_key));
              if (customRules.length === 0) return null;
              return (
                <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747', marginBottom: 8 }}>
                    Custom Fields (from Required Fields *)
                  </Text>
                  <View style={styles.grid}>
                    {customRules.map((r) => (
                      <FormField
                        key={r.field_key}
                        label={r.label}
                        required={r.is_required}
                        autoComplete="off"
                        error={fieldErrors[`cf_${r.field_key}`]}
                        value={customFieldValues[r.field_key] ?? ''}
                        onChangeText={(v) => {
                          setCustomFieldValues((cur) => ({ ...cur, [r.field_key]: v }));
                          if (fieldErrors[`cf_${r.field_key}`]) {
                            setFieldErrors((cur) => ({ ...cur, [`cf_${r.field_key}`]: '' }));
                          }
                        }}
                      />
                    ))}
                  </View>
                </View>
              );
            })()}
          </Card>

          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>
                2. Campus Units & Admin Credentials
              </Text>
              <Badge
                label={`${units.length} / ${maxUnits} ${maxUnits === 1 ? 'Unit' : 'Units'} Selected`}
                color={exceedsPlanLimit ? '#DC2626' : '#0D9488'}
              />
            </View>

            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 10 }}>
              Plan: <Text style={{ fontWeight: '800', color: '#0F2747' }}>{selectedPlan?.name ?? 'Default Plan'}</Text>
              {' '}allows up to <Text style={{ fontWeight: '800', color: '#0F2747' }}>{maxUnits} {maxUnits === 1 ? 'unit' : 'units'}</Text>.
              {maxUnits === 1
                ? ' Switch to a multi-unit plan in Section 3 below to add multiple units.'
                : ` You can add ${Math.max(0, maxUnits - units.length)} more ${maxUnits - units.length === 1 ? 'unit' : 'units'}.`}
            </Text>

            {exceedsPlanLimit ? (
              <View style={styles.limitWarnBox}>
                <Text style={{ fontSize: 12.5, color: '#991B1B', fontWeight: '700', flex: 1, minWidth: 180 }}>
                  You selected {units.length} units, which exceeds "{selectedPlan?.name}" (max {maxUnits}).
                </Text>
                <Button
                  label={`Keep First ${maxUnits} ${maxUnits === 1 ? 'Unit' : 'Units'}`}
                  variant="danger"
                  onPress={() => setUnits((cur) => cur.slice(0, maxUnits))}
                />
              </View>
            ) : null}

            {/* Multi-select Unit Type Picker (bounded by plan max_institutions) + Custom Unit creator */}
            <View style={styles.pickerBox}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                  {maxUnits === 1
                    ? 'Select 1 Unit Type (plan limit: 1)'
                    : `Select up to ${maxUnits} Units (${units.length}/${maxUnits} selected — tap to add or remove)`}
                </Text>
                <Pressable
                  onPress={() => {
                    setShowAddCustomUnit((v) => !v);
                    setErr(null);
                  }}
                  style={styles.addCustomChip}
                >
                  <Text style={{ fontSize: 12, fontWeight: '800', color: '#0D9488' }}>
                    {showAddCustomUnit ? '✕ Close' : '+ Add New Unit Type'}
                  </Text>
                </Pressable>
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {UNIT_TYPES.map((ut) => {
                  const isSelected = units.some((u) => u.unit_type === ut && !u.custom_label);
                  const countOfType = units.filter((u) => u.unit_type === ut && !u.custom_label).length;
                  const disabledAdd = !isSelected && maxUnits > 1 && units.length >= maxUnits;
                  return (
                    <Pressable
                      key={ut}
                      accessibilityRole="checkbox"
                      accessibilityLabel={`Unit type ${ut.replace('_', ' ')}`}
                      accessibilityState={{ checked: isSelected }}
                      onPress={() => toggleUnitTypeChip(ut)}
                      style={[
                        styles.pill,
                        isSelected && { backgroundColor: theme.primary, borderColor: theme.primary },
                        disabledAdd && { opacity: 0.45 }
                      ]}
                    >
                      <Text style={{ color: isSelected ? '#FFFFFF' : theme.text, fontWeight: '700', fontSize: 12 }}>
                        {isSelected ? '✓ ' : ''}{ut.replace('_', ' ')}{countOfType > 1 ? ` (${countOfType})` : ''}
                      </Text>
                    </Pressable>
                  );
                })}
                {customUnitTypes.map((label) => {
                  const isSelected = units.some((u) => u.unit_type === 'OTHER' && u.custom_label === label);
                  const disabledAdd = !isSelected && maxUnits > 1 && units.length >= maxUnits;
                  return (
                    <Pressable
                      key={`custom-${label}`}
                      accessibilityRole="checkbox"
                      accessibilityLabel={`Custom unit ${label}`}
                      accessibilityState={{ checked: isSelected }}
                      onPress={() => toggleUnitTypeChip('OTHER', label)}
                      style={[
                        styles.pill,
                        isSelected
                          ? { backgroundColor: '#0D9488', borderColor: '#0D9488' }
                          : { borderColor: '#0D9488', borderStyle: 'dashed' },
                        disabledAdd && { opacity: 0.45 }
                      ]}
                    >
                      <Text style={{ color: isSelected ? '#FFFFFF' : '#0F2747', fontWeight: '700', fontSize: 12 }}>
                        {isSelected ? '✓ ' : ''}{label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {showAddCustomUnit ? (
                <View style={styles.customAddRow}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <FormField
                      label="New Custom Unit Name / Type"
                      autoComplete="off"
                      placeholder="e.g. Degree College, Library, Sports Complex"
                      value={customUnitInput}
                      onChangeText={setCustomUnitInput}
                    />
                  </View>
                  <Button label="+ Add Unit Type" variant="accent" onPress={addCustomUnitType} />
                </View>
              ) : null}
            </View>

            <View style={{ gap: 12, marginBottom: 12 }}>
              {units.map((unit, idx) => (
                <View key={unit.id} style={styles.unitBox}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747' }}>
                        Unit #{idx + 1}{idx === 0 ? ' (Primary)' : ''}
                      </Text>
                      <Badge
                        label={unit.custom_label ? `${unit.custom_label} (OTHER)` : unit.unit_type.replace('_', ' ')}
                        color={unit.custom_label ? '#0D9488' : '#0F2747'}
                      />
                    </View>
                    {units.length > 1 ? (
                      <Pressable onPress={() => removeUnit(unit.id)} style={styles.removeUnitBtn}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#B91C1C' }}>Remove Unit</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  <View style={styles.grid}>
                    <FormField
                      label="Unit Name"
                      required
                      autoComplete="off"
                      placeholder={idx === 0 ? 'e.g. Vidya Mandir High School' : `e.g. ${unit.custom_label || unit.unit_type.replace('_', ' ')}`}
                      error={fieldErrors[`unit_${unit.id}_name`]}
                      value={unit.name}
                      onChangeText={(v) => updateUnit(unit.id, { name: v })}
                    />
                    <FormField
                      label="Unit Code"
                      required
                      autoComplete="off"
                      placeholder={idx === 0 ? 'e.g. VM-SCH' : `e.g. VM-U${idx + 1}`}
                      error={fieldErrors[`unit_${unit.id}_code`]}
                      value={unit.code}
                      onChangeText={(v) => updateUnit(unit.id, { code: v.toUpperCase() })}
                    />
                  </View>
                </View>
              ))}
            </View>

            {maxUnits > 1 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                <Button
                  label={units.length >= maxUnits ? `Plan Limit Reached (${units.length}/${maxUnits})` : `+ Add Another Branch / Duplicate Unit (${units.length}/${maxUnits})`}
                  variant="outline"
                  disabled={units.length >= maxUnits}
                  onPress={addUnit}
                />
              </View>
            ) : null}

            <View style={[styles.grid, { borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 14 }]}>
              <FormField
                label="Admin Full Name"
                required
                autoComplete="off"
                error={fieldErrors.admin_full_name}
                value={form.admin_full_name}
                onChangeText={(v) => {
                  setForm({ ...form, admin_full_name: v });
                  if (fieldErrors.admin_full_name) setFieldErrors((cur) => ({ ...cur, admin_full_name: '' }));
                }}
              />
              <FormField
                label="Admin Email"
                required
                autoComplete="off"
                autoCapitalize="none"
                error={fieldErrors.admin_email}
                value={form.admin_email}
                onChangeText={(v) => {
                  setForm({ ...form, admin_email: v });
                  if (fieldErrors.admin_email) setFieldErrors((cur) => ({ ...cur, admin_email: '' }));
                }}
              />
              <FormField
                label="Admin Username"
                required
                autoComplete="off"
                autoCapitalize="none"
                error={fieldErrors.admin_username}
                value={form.admin_username}
                onChangeText={(v) => {
                  setForm({ ...form, admin_username: v });
                  if (fieldErrors.admin_username) setFieldErrors((cur) => ({ ...cur, admin_username: '' }));
                }}
              />
              <FormField
                label="Temporary Password (auto-generated if blank)"
                autoComplete="new-password"
                error={fieldErrors.admin_password}
                secureTextEntry
                value={form.admin_password}
                onChangeText={(v) => {
                  setForm({ ...form, admin_password: v });
                  if (fieldErrors.admin_password) setFieldErrors((c) => ({ ...c, admin_password: '' }));
                }}
              />
            </View>
            <PasswordStrengthMeter password={form.admin_password} />

            <View style={{ marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>
                Verification / Password Reset Delivery Mode
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {(['INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED'] as const).map((m) => {
                  const active = authDeliveryMode === m;
                  const label = m === 'INHERIT_PLATFORM' ? 'Use Platform Default' : m.replace(/_/g, ' ');
                  return (
                    <Pressable
                      key={m}
                      onPress={() => setAuthDeliveryMode(m)}
                      style={[styles.pill, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={{ fontSize: 11.5, color: '#0F766E', fontWeight: '600', marginBottom: 8 }}>
                {subConfig.status === 'TRIAL' && authDeliveryMode === 'INHERIT_PLATFORM'
                  ? 'Free Trial default: Resolves to Admin Assisted (No external service charges).'
                  : 'Default follows your active Notification Channels settings.'}
              </Text>
              <ToggleRow
                label="Require First-Login Password Change"
                description="Forces the Admin (and newly created staff) to replace their initial password before entering the dashboard."
                value={requireFirstLoginPw}
                onChange={setRequireFirstLoginPw}
              />
            </View>
          </Card>

          {/* 3. Subscription + Package/Plan + 4. Product SKU + 5. Modules & Pages */}
          <SubscriptionSkuModulesSection
            plans={plans}
            billingAddons={billingAddons}
            selectedAddonCodes={selectedAddonCodes}
            onToggleAddonCode={(code) =>
              setSelectedAddonCodes((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]))
            }
            value={subConfig}
            onChange={setSubConfig}
          />

          <View style={styles.footerBar}>
            <Button label="Close / Cancel" variant="outline" size="lg" onPress={() => router.push('/super/tenants' as any)} />
            <Button label="Save & Create Organization" variant="accent" size="lg" loading={saving} onPress={handleSave} />
          </View>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  pill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  pickerBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#0D9488',
    backgroundColor: '#F0FDFA',
    marginBottom: 12
  },
  addCustomChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#0D9488',
    backgroundColor: '#FFFFFF'
  },
  customAddRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 8,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: '#99F6E4'
  },
  unitBox: { padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  removeUnitBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' },
  limitWarnBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FCA5A5',
    backgroundColor: '#FEF2F2',
    marginBottom: 10
  },
  credBox: { padding: 16, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', marginTop: 6 },
  credLine: { fontSize: 14, fontWeight: '700', color: '#0F172A', marginBottom: 4 },
  footerBar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12, marginTop: 6, marginBottom: 24 }
});
