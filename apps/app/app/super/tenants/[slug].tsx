import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { DEFAULT_ADDON_PACKS, DEFAULT_REMINDER_DAYS, resolveLockedModules, validateWorkspaceSlug, type ProductSku } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { BrandingPreviewEditor, type BrandingState } from '@/components/BrandingPreviewEditor';
import {
  addDaysToDate,
  makeDefaultSubscriptionSkuValue,
  SubscriptionSkuModulesSection,
  type BillingAddonItem,
  type SubscriptionSkuModulesValue
} from '@/components/SubscriptionSkuModulesSection';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast, ToggleRow } from '@/components/ui';
import { PhoneField } from '@/components/PhoneField';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

const STATUSES = ['ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED', 'SUSPENDED', 'HOLD', 'OVERDUE'] as const;

const INITIAL_BRANDING: BrandingState = {
  primary_color: '#0F2747',
  accent_color: '#0D9488',
  surface_color: '#F8FAFC',
  text_color: '#0F172A',
  layout_mode: 'CARD',
  show_logo_in_header: true,
  show_name_in_header: true,
  logo_object_key: null,
  favicon_object_key: null
};

export default function SuperTenantDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const { accessToken } = useAuth();
  const { theme } = useTheme();

  const [tenant, setTenant] = useState<any | null>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [billingAddons, setBillingAddons] = useState<BillingAddonItem[]>([]);
  const [selectedAddonCodes, setSelectedAddonCodes] = useState<string[]>([]);
  const [fieldRulesList, setFieldRulesList] = useState<{ field_key: string; label: string; is_required: boolean; is_visible: boolean }[]>([]);
  const [customFields, setCustomFields] = useState<Record<string, string>>({});
  const [subConfig, setSubConfig] = useState<SubscriptionSkuModulesValue>(makeDefaultSubscriptionSkuValue());
  const [unlockSlugEdit, setUnlockSlugEdit] = useState(false);
  const [draftSlug, setDraftSlug] = useState('');

  const [branding, setBranding] = useState<BrandingState>(INITIAL_BRANDING);
  const [docCount, setDocCount] = useState(0);
  const [uploading, setUploading] = useState<string | null>(null);
  const [savingBrand, setSavingBrand] = useState(false);
  const [savingSub, setSavingSub] = useState(false);

  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [deliveryInfo, setDeliveryInfo] = useState<{ resolved_default: string; trial_default: string } | null>(null);
  const [issuedCodeOnce, setIssuedCodeOnce] = useState<string | null>(null);
  const [issuingCode, setIssuingCode] = useState(false);
  const [resetAdminPass, setResetAdminPass] = useState<{ admin_email: string; temporary_password: string } | null>(null);
  const [resettingAdminPass, setResettingAdminPass] = useState(false);
  const [primaryAdmin, setPrimaryAdmin] = useState({ full_name: '', email: '', username: '' });

  const issueAccessCode = async (sendEmail = false) => {
    if (!tenant) return;
    setIssuingCode(true);
    setErr(null);
    try {
      const res = await apiRequest<{
        access_code: string;
        hint: string;
        emailed_to?: string | null;
        email_error?: string | null;
      }>(`/api/v1/super/organizations/${tenant.id}/issue-access-code`, {
        method: 'POST',
        body: JSON.stringify({ send_email: sendEmail })
      });
      setIssuedCodeOnce(res.access_code);
      setTenant({ ...tenant, require_access_code: true, access_code_hint: res.hint, access_code_unlocked_at: null });
      if (sendEmail && res.emailed_to) {
        setToast(`Access Code generated & emailed to ${res.emailed_to}!`);
      } else if (sendEmail && res.email_error) {
        setToast(`Code generated — copy below (${res.email_error})`);
      } else {
        setToast('New First-Login Access Code generated — copy or email it!');
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setIssuingCode(false);
    }
  };

  const resetOrgAdminPassword = async (sendEmail = false) => {
    if (!tenant) return;
    setResettingAdminPass(true);
    setErr(null);
    try {
      const res = await apiRequest<{
        admin_email: string;
        temporary_password: string;
        emailed_to?: string | null;
        email_error?: string | null;
      }>(`/api/v1/super/organizations/${tenant.id}/reset-admin-password`, {
        method: 'POST',
        body: JSON.stringify({ send_email: sendEmail })
      });
      setResetAdminPass({ admin_email: res.admin_email, temporary_password: res.temporary_password });
      setToast(
        sendEmail && res.emailed_to
          ? `Temporary password emailed to ${res.emailed_to}`
          : 'Temporary Admin Password generated — share once below!'
      );
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setResettingAdminPass(false);
    }
  };

  const toggleAccessCodeGate = async (nextVal: boolean) => {
    if (!tenant) return;
    try {
      await apiRequest(`/api/v1/super/organizations/${tenant.id}/toggle-access-code`, {
        method: 'POST',
        body: JSON.stringify({ require_access_code: nextVal })
      });
      setTenant({ ...tenant, require_access_code: nextVal });
      setToast(nextVal ? 'Access Code gate enabled' : 'Access Code gate disabled');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const load = async () => {
    if (!slug) return;
    setLoading(true);
    setNotFound(false);
    setErr(null);
    try {
      const [tRes, pRes, aRes, frRes, delRes] = await Promise.all([
        apiRequest<{ tenant: any; redirectToSlug: string | null }>(
          `/api/v1/super/tenants/${encodeURIComponent(String(slug))}`
        ),
        apiRequest<{ items: any[] }>('/api/v1/super/plans'),
        apiRequest<{ items: BillingAddonItem[] }>('/api/v1/super/addons').catch(() => ({ items: [] })),
        apiRequest<{ items: any[] }>('/api/v1/super/field-rules').catch(() => ({ items: [] })),
        apiRequest<{ resolved_default: string; trial_default: string }>('/api/v1/super/delivery-resolution').catch(() => null)
      ]);
      if (delRes) setDeliveryInfo(delRes);
      setBillingAddons((aRes.items ?? []).filter((a: any) => a.is_active !== false));
      if (tRes.redirectToSlug && tRes.redirectToSlug !== slug) {
        router.replace(`/super/tenants/${tRes.redirectToSlug}` as any);
        return;
      }
      const t = tRes.tenant;
      setTenant(t);
      setPrimaryAdmin({
        full_name: t.primary_admin?.full_name ?? '',
        email: t.primary_admin?.email ?? '',
        username: t.primary_admin?.username ?? ''
      });
      const savedAddons: any[] = Array.isArray(t.selected_addons) ? t.selected_addons : [];
      setSelectedAddonCodes(
        savedAddons.map((a) => String(typeof a === 'string' ? a : a?.code ?? '').trim().toUpperCase()).filter(Boolean)
      );
      setFieldRulesList(frRes.items ?? []);
      setCustomFields(
        t.custom_fields && typeof t.custom_fields === 'object' ? { ...t.custom_fields } : {}
      );
      setDraftSlug(t.slug);
      setPlans(pRes.items);

      const sub = t.active_subscription;
      const sku: ProductSku =
        t.product_sku === 'ATTENDANCE_ONLY' || t.product_sku === 'HOSTEL_MESS_ONLY' || t.product_sku === 'FULL_CAMPUS'
          ? t.product_sku
          : 'FULL_CAMPUS';
      const today = new Date().toISOString().slice(0, 10);
      const startStr = sub?.starts_at ? String(sub.starts_at).slice(0, 10) : today;
      const endStr = sub?.expires_at ? String(sub.expires_at).slice(0, 10) : addDaysToDate(startStr, 365);
      const locked = resolveLockedModules(sku);
      const existingPages: string[] = Array.isArray(t.enabled_modules?.pages)
        ? t.enabled_modules.pages
        : locked;

      setSubConfig({
        plan_id: sub?.plan_id ?? pRes.items[0]?.id ?? '',
        status: (['TRIAL', 'ACTIVE', 'GRACE', 'EXPIRED', 'CANCELLED'].includes(sub?.status)
          ? sub.status
          : t.status === 'TRIAL'
            ? 'TRIAL'
            : 'ACTIVE') as SubscriptionSkuModulesValue['status'],
        billing_cycle: (sub?.billing_cycle || 'MONTHLY') as SubscriptionSkuModulesValue['billing_cycle'],
        coupon_code: sub?.coupon_code ?? '',
        start_date: startStr,
        end_date: endStr,
        reminder_days: Array.isArray(sub?.reminder_days) ? sub.reminder_days : [...DEFAULT_REMINDER_DAYS],
        reminder_daily_from_13: sub?.reminder_daily_from_13 !== false,
        product_sku: sku,
        addon_packs: { ...DEFAULT_ADDON_PACKS, ...(t.addon_packs ?? {}) },
        web_app: t.enabled_modules?.web_app !== false,
        phone_app: t.enabled_modules?.phone_app !== false,
        pages: Array.from(new Set([...locked, ...existingPages]))
      });

      const bRes = await apiRequest<{ branding: any }>(
        `/api/v1/super/organizations/${t.id}/branding`
      ).catch(() => ({ branding: null }));
      if (bRes.branding) {
        setBranding({
          primary_color: bRes.branding.primary_color || '#0F2747',
          accent_color: bRes.branding.accent_color || '#0D9488',
          surface_color: bRes.branding.surface_color || '#F8FAFC',
          text_color: bRes.branding.text_color || '#0F172A',
          layout_mode: bRes.branding.layout_mode === 'COMPACT' ? 'COMPACT' : 'CARD',
          show_logo_in_header: bRes.branding.show_logo_in_header !== false,
          show_name_in_header: bRes.branding.show_name_in_header !== false,
          logo_object_key: bRes.branding.logo_object_key ?? null,
          favicon_object_key: bRes.branding.favicon_object_key ?? null,
          background_image_key: bRes.branding.background_image_key ?? null,
          background_opacity: bRes.branding.background_opacity !== undefined ? Number(bRes.branding.background_opacity) : 0.22
        });
      }
    } catch (e: any) {
      if (e.status === 404) setNotFound(true);
      else setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [slug]);

  const uploadBrandAsset = async (kind: 'logo' | 'favicon' | 'background' | 'document', file: any) => {
    if (!tenant || !file) return;
    setErr(null);
    setUploading(kind);
    try {
      const form = new FormData();
      form.append('file', file);
      const endpoint =
        kind === 'document'
          ? `/api/v1/super/organizations/${tenant.id}/documents`
          : `/api/v1/super/organizations/${tenant.id}/branding/${kind}`;
      const res = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        body: form
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message ?? 'Upload failed');
      if (kind === 'logo') {
        setBranding((cur) => ({ ...cur, logo_object_key: json.logo_object_key }));
        setToast(`Logo updated for ${tenant.display_name}!`);
      } else if (kind === 'favicon') {
        setBranding((cur) => ({ ...cur, favicon_object_key: json.favicon_object_key }));
        setToast(`Favicon updated for ${tenant.display_name}!`);
      } else if (kind === 'background') {
        setBranding((cur) => ({ ...cur, background_image_key: json.background_image_key }));
        setToast(`Background image updated for ${tenant.display_name}!`);
      } else {
        setDocCount((c) => c + 1);
        setToast(`PDF document "${json.title}" stored for ${tenant.display_name}!`);
      }
    } catch (e: any) {
      setErr(e.message ?? 'Upload failed');
    } finally {
      setUploading(null);
    }
  };

  const removeBrandAsset = async (kind: 'logo' | 'favicon' | 'background' | 'document') => {
    if (!tenant) return;
    if (kind !== 'background') return;
    setErr(null);
    try {
      await apiRequest(`/api/v1/super/organizations/${tenant.id}/branding/background`, { method: 'DELETE' });
      setBranding((cur) => ({ ...cur, background_image_key: null }));
      setToast(`Background image removed for ${tenant.display_name}.`);
    } catch (e: any) {
      setErr(e.message ?? 'Could not remove background image');
    }
  };

  const saveBranding = async () => {
    if (!tenant) return;
    setErr(null);
    setSavingBrand(true);
    try {
      await apiRequest(`/api/v1/super/organizations/${tenant.id}/branding`, {
        method: 'PUT',
        body: JSON.stringify({
          primary_color: branding.primary_color,
          accent_color: branding.accent_color,
          surface_color: branding.surface_color,
          text_color: branding.text_color,
          layout_mode: branding.layout_mode,
          show_logo_in_header: branding.show_logo_in_header,
          show_name_in_header: branding.show_name_in_header,
          background_opacity: branding.background_opacity
        })
      });
      setToast(`Branding saved & live for ${tenant.display_name}!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingBrand(false);
    }
  };

  const saveDetails = async () => {
    if (!tenant) return;
    setErr(null);
    const BUILTIN_KEYS = new Set([
      'slug', 'display_name', 'short_name', 'legal_name', 'tagline',
      'primary_contact_email', 'primary_contact_phone', 'institution_name',
      'institution_code', 'institution_unit_type', 'admin_full_name',
      'admin_email', 'admin_username', 'admin_password'
    ]);
    for (const r of fieldRulesList) {
      if (!r.is_visible || BUILTIN_KEYS.has(r.field_key)) continue;
      if (r.is_required && !(customFields[r.field_key] ?? '').trim()) {
        setErr(`Required (*): "${r.label}" cannot be left blank.`);
        return;
      }
    }

    const body: Record<string, unknown> = {
      display_name: tenant.display_name,
      legal_name: tenant.legal_name,
      short_name: tenant.short_name || null,
      tagline: tenant.tagline || null,
      primary_contact_email: tenant.primary_contact_email,
      primary_contact_phone: tenant.primary_contact_phone,
      status: tenant.status,
      auth_delivery_mode: tenant.auth_delivery_mode || 'INHERIT_PLATFORM',
      require_first_login_pw_change: tenant.require_first_login_pw_change !== false,
      custom_fields: customFields,
      primary_admin: primaryAdmin.full_name || primaryAdmin.email || primaryAdmin.username
        ? {
            full_name: primaryAdmin.full_name.trim() || undefined,
            email: primaryAdmin.email.trim() || undefined,
            username: primaryAdmin.username.trim().toLowerCase() || undefined
          }
        : undefined
    };

    if (unlockSlugEdit && draftSlug !== tenant.slug) {
      const check = validateWorkspaceSlug(draftSlug);
      if (!check.valid) {
        setErr(check.message ?? 'Invalid slug.');
        return;
      }
      body.slug = draftSlug;
      body.confirmSlugChange = true;
    }

    try {
      const updated = await apiRequest<any>(`/api/v1/super/tenants/${tenant.id}`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      setToast(`Updated organization "${updated.display_name}"`);
      setUnlockSlugEdit(false);
      if (updated.slug !== slug) {
        router.replace(`/super/tenants/${updated.slug}` as any);
      } else {
        await load();
      }
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const saveSubscriptionSkuModules = async () => {
    if (!tenant || !subConfig.plan_id) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(subConfig.end_date)) {
      setErr('Valid subscription End date is required (YYYY-MM-DD).');
      return;
    }
    setErr(null);
    setSavingSub(true);
    try {
      await apiRequest(`/api/v1/super/tenants/${tenant.id}/subscription`, {
        method: 'PATCH',
        body: JSON.stringify({
          plan_id: subConfig.plan_id,
          status: subConfig.status,
          billing_cycle: subConfig.billing_cycle,
          coupon_code: subConfig.coupon_code.trim() || null,
          start_date: subConfig.start_date,
          end_date: subConfig.end_date,
          reminder_days: subConfig.reminder_days,
          reminder_daily_from_13: subConfig.reminder_daily_from_13,
          product_sku: subConfig.product_sku,
          addon_packs: subConfig.addon_packs,
          selected_addon_codes: selectedAddonCodes,
          enabled_modules: {
            web_app: subConfig.web_app,
            phone_app: subConfig.phone_app,
            dashboards: ['dash_admin', 'dash_attendance', 'dash_reports'],
            pages: subConfig.pages
          }
        })
      });
      setToast(`Saved Subscription, Product SKU & Modules for "${tenant.display_name}"`);
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingSub(false);
    }
  };

  return (
    <AppShell
      title={tenant ? tenant.display_name : `Organization: ${slug}`}
      subtitle={tenant ? `Identity, Branding, Subscription, Product SKU & Modules · /${tenant.slug}/portal` : 'Organization details'}
      headerRight={
        tenant ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button label="← Back" variant="outline" onPress={() => router.push('/super/tenants' as any)} />
            <Button
              label="Open Live Portal ↗"
              variant="accent"
              onPress={() => {
                if (Platform.OS === 'web' && typeof window !== 'undefined') {
                  window.open(`/${tenant.slug}/portal`, '_blank');
                }
              }}
            />
          </View>
        ) : undefined
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : notFound ? (
        <Card>
          <Text style={{ fontSize: 24, fontWeight: '800', color: theme.primary }}>404 — Organization Not Found</Text>
          <Text style={{ color: theme.mutedText, marginTop: 6 }}>No organization exists with slug "{slug}".</Text>
        </Card>
      ) : tenant ? (
        <>
          {/* 1. Organization Identity & Portal URL */}
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
              <View>
                <Text style={styles.secHeading}>1. Organization Identity</Text>
                <Text style={{ color: theme.mutedText, fontSize: 13 }}>
                  Name, tagline, contact details, status and portal URL slug.
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Badge
                  label={tenant.status}
                  color={tenant.status === 'ACTIVE' ? '#16A34A' : tenant.status === 'SUSPENDED' || tenant.status === 'HOLD' ? '#DC2626' : '#EA580C'}
                />
                <Button label="Save Identity" variant="primary" onPress={saveDetails} />
              </View>
            </View>

            <View style={styles.grid}>
              <FormField label="Display Name" required value={tenant.display_name} onChangeText={(v) => setTenant({ ...tenant, display_name: v })} />
              <FormField label="Short Name" value={tenant.short_name ?? ''} onChangeText={(v) => setTenant({ ...tenant, short_name: v })} placeholder="e.g. NMC" />
              <FormField label="Legal Name" required value={tenant.legal_name} onChangeText={(v) => setTenant({ ...tenant, legal_name: v })} />
              <FormField label="Portal Tagline" value={tenant.tagline ?? ''} onChangeText={(v) => setTenant({ ...tenant, tagline: v })} placeholder="Excellence in Campus Safety" />
              <FormField label="Contact Email" required value={tenant.primary_contact_email} onChangeText={(v) => setTenant({ ...tenant, primary_contact_email: v })} />
              <View style={{ flex: 1, minWidth: 220 }}>
                <PhoneField
                  label="Contact Phone"
                  value={tenant.primary_contact_phone ?? ''}
                  onChangeDigits={(d) => setTenant({ ...tenant, primary_contact_phone: d })}
                />
              </View>
            </View>

            <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747', marginBottom: 8 }}>
                Primary Org Admin Account (Editable Here &amp; by Org Admin)
              </Text>
              <View style={styles.grid}>
                <FormField label="Admin Full Name" value={primaryAdmin.full_name} onChangeText={(v) => setPrimaryAdmin((c) => ({ ...c, full_name: v }))} />
                <FormField label="Admin Email" value={primaryAdmin.email} onChangeText={(v) => setPrimaryAdmin((c) => ({ ...c, email: v }))} />
                <FormField label="Admin Username" autoCapitalize="none" value={primaryAdmin.username} onChangeText={(v) => setPrimaryAdmin((c) => ({ ...c, username: v }))} />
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
                    Custom Fields (from Org Fields)
                  </Text>
                  <View style={styles.grid}>
                    {customRules.map((r) => (
                      <FormField
                        key={r.field_key}
                        label={r.label}
                        required={r.is_required}
                        autoComplete="off"
                        value={customFields[r.field_key] ?? ''}
                        onChangeText={(v) => setCustomFields((cur) => ({ ...cur, [r.field_key]: v }))}
                      />
                    ))}
                  </View>
                </View>
              );
            })()}

            <View style={{ borderTopWidth: 1, borderColor: '#E2E8F0', marginVertical: 12, paddingTop: 12 }}>
              <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>
                Verification / Password Reset Delivery Mode
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                {(['INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED'] as const).map((m) => {
                  const active = (tenant.auth_delivery_mode || 'INHERIT_PLATFORM') === m;
                  const label = m === 'INHERIT_PLATFORM' ? 'Use Platform Default' : m.replace(/_/g, ' ');
                  return (
                    <Pressable
                      key={m}
                      onPress={() => setTenant({ ...tenant, auth_delivery_mode: m })}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: active ? '#0F2747' : '#CBD5E1',
                        backgroundColor: active ? '#0F2747' : '#FFFFFF'
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', marginBottom: 10 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }}>
                  Resolved Active Channel:{' '}
                  {(tenant.auth_delivery_mode || 'INHERIT_PLATFORM') === 'INHERIT_PLATFORM'
                    ? (deliveryInfo?.resolved_default ?? 'Checking platform Notification Channels...')
                    : String(tenant.auth_delivery_mode).replace(/_/g, ' ')}
                </Text>
              </View>
              <ToggleRow
                label="Require First-Login Password Change"
                description="Forces newly created staff/admins to set a personal password on first login."
                value={tenant.require_first_login_pw_change !== false}
                onChange={(v) => setTenant({ ...tenant, require_first_login_pw_change: v })}
              />
              <View style={{ marginTop: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                      Free Trial First-Login Access Code (Asked ONCE on 1st login)
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      {tenant.require_access_code
                        ? tenant.access_code_unlocked_at
                          ? `Unlocked on ${new Date(tenant.access_code_unlocked_at).toLocaleDateString()} — subsequent logins only need password.`
                          : `LOCKED — awaiting 1st-login Access Code ${tenant.access_code_hint || '(not issued yet)'}`
                        : 'Gate disabled — credentials alone can sign in.'}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    <Button label={issuedCodeOnce ? 'Regenerate Code' : '+ Generate Code'} variant="accent" loading={issuingCode} onPress={() => void issueAccessCode(false)} />
                    <Button label="Generate & Email Code" variant="primary" loading={issuingCode} onPress={() => void issueAccessCode(true)} />
                  </View>
                </View>
                {issuedCodeOnce ? (
                  <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#DCFCE7', borderWidth: 1.5, borderColor: '#16A34A', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <View>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#166534' }}>
                        One-Time First-Login Access Code (copy or email now):
                      </Text>
                      <Text
                        style={{
                          fontSize: 20,
                          fontWeight: '900',
                          color: '#0F2747',
                          letterSpacing: 2,
                          marginTop: 2,
                          fontFamily: Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' : undefined
                        }}
                        selectable
                      >
                        {issuedCodeOnce}
                      </Text>
                    </View>
                    <Button
                      label="Copy Code"
                      variant="outline"
                      onPress={() => {
                        if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                          void navigator.clipboard.writeText(issuedCodeOnce);
                        }
                        setToast('Access Code copied!');
                      }}
                    />
                  </View>
                ) : null}
                <ToggleRow
                  label="Require First-Login Access Code (Free Trial Gate)"
                  value={Boolean(tenant.require_access_code)}
                  onChange={(v) => void toggleAccessCodeGate(v)}
                />
              </View>

              <View style={{ marginTop: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', gap: 8 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                      Org Admin Password Reset (Admin-Assisted Support)
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      When an Organization Admin uses Forgot Password with Admin-Assisted delivery, reset their temporary password here.
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    <Button label="Reset Admin Password" variant="outline" loading={resettingAdminPass} onPress={() => void resetOrgAdminPassword(false)} />
                    <Button label="Reset & Email Admin" variant="primary" loading={resettingAdminPass} onPress={() => void resetOrgAdminPassword(true)} />
                  </View>
                </View>
                {resetAdminPass ? (
                  <View style={{ padding: 10, borderRadius: 8, backgroundColor: '#FEF3C7', borderWidth: 1.5, borderColor: '#F59E0B', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <View>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#92400E' }}>
                        New Temp Password for {resetAdminPass.admin_email} (expires 72h):
                      </Text>
                      <Text
                        style={{
                          fontSize: 18,
                          fontWeight: '900',
                          color: '#0F2747',
                          marginTop: 2,
                          fontFamily: Platform.OS === 'web' ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' : undefined
                        }}
                        selectable
                      >
                        {resetAdminPass.temporary_password}
                      </Text>
                    </View>
                    <Button
                      label="Copy Password"
                      variant="outline"
                      onPress={() => {
                        if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
                          void navigator.clipboard.writeText(`Login: ${resetAdminPass.admin_email}\nTemp Password: ${resetAdminPass.temporary_password}`);
                        }
                        setToast('Temporary Admin Password copied!');
                      }}
                    />
                  </View>
                ) : null}
              </View>
            </View>

            <View style={{ borderTopWidth: 1, borderColor: '#E2E8F0', marginVertical: 12, paddingTop: 12 }}>
              <ToggleRow
                label="Unlock Workspace Slug Rename (Immutable by Default)"
                description="Old slug redirects automatically via alias table so bookmarks never 404."
                value={unlockSlugEdit}
                onChange={(v) => {
                  setUnlockSlugEdit(v);
                  if (!v) setDraftSlug(tenant.slug);
                }}
              />
              <FormField
                label="Portal URL Slug"
                editable={unlockSlugEdit}
                autoCapitalize="none"
                value={draftSlug}
                onChangeText={(v) => setDraftSlug(v.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
                helper={`Live portal: /${draftSlug || tenant.slug}/portal`}
              />
            </View>

            <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>Account Status</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              {STATUSES.map((st) => (
                <Pressable
                  key={st}
                  onPress={() => setTenant({ ...tenant, status: st })}
                  style={[styles.pill, tenant.status === st && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={{ color: tenant.status === st ? '#FFFFFF' : theme.text, fontWeight: '700', fontSize: 12 }}>{st}</Text>
                </Pressable>
              ))}
            </View>

            <Button label="Save Identity Details" variant="primary" size="lg" onPress={saveDetails} />
          </Card>

          {/* 2. Identical Branding & Live Preview (shared component with Admin!) */}
          <Card>
            <Text style={[styles.secHeading, { marginBottom: 2 }]}>2. Branding & Live Preview (Same as Org Admin View)</Text>
            <Text style={{ color: theme.mutedText, fontSize: 13, marginBottom: 14 }}>
              Identical controls & live preview as the Organization Admin sees — applies live to /{tenant.slug}/portal.
            </Text>
            <BrandingPreviewEditor
              orgName={tenant.display_name}
              orgShortName={tenant.short_name}
              orgTagline={tenant.tagline}
              portalSlug={tenant.slug}
              value={branding}
              onChange={setBranding}
              onUpload={uploadBrandAsset}
              onRemove={removeBrandAsset}
              uploading={uploading}
              docCount={docCount}
              onSave={saveBranding}
              saving={savingBrand}
              saveLabel="Save & Apply Branding"
            />
          </Card>

          {/* 3. Subscription + Package/Plan + 4. Product SKU + 5. Modules & Pages */}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 8 }}>
            <Button
              label="Save Subscription, Product SKU & Modules"
              variant="accent"
              loading={savingSub}
              onPress={saveSubscriptionSkuModules}
            />
          </View>
          <SubscriptionSkuModulesSection
            plans={plans}
            billingAddons={billingAddons}
            selectedAddonCodes={selectedAddonCodes}
            onToggleAddonCode={(code) =>
              setSelectedAddonCodes((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]))
            }
            value={subConfig}
            onChange={setSubConfig}
            footer={
              <Button
                label="Save Subscription, Product SKU & Modules"
                variant="accent"
                size="lg"
                loading={savingSub}
                onPress={saveSubscriptionSkuModules}
              />
            }
          />
        </>
      ) : null}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secHeading: { fontSize: 17, fontWeight: '900', color: '#0F2747' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  pill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' }
});
