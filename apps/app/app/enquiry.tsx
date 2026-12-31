import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { isValidIndianPhone10 } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { PhoneField } from '@/components/PhoneField';
import { PublicLayout, useSiteInfo } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, FormField, LoadingView } from '@/components/ui';
import { formatNumber } from '@/utils/format';

const ONBOARD_STEPS = [
  { num: '1', color: '#0D9488', title: 'Review Your Campus Needs', desc: 'Schools, PU colleges, hostels, mess or canteen wings and approximate headcount.' },
  { num: '2', color: '#4F46E5', title: 'Configure Plan & Branding', desc: 'Platform team sets up your portal URL (/:slug/portal), logo, colours, Product SKU & modules.' },
  { num: '3', color: '#D97706', title: 'One-Time Admin Credentials', desc: 'Your Admin receives a 72-hour temporary password and sets their own private password on first login.' },
  { num: '4', color: '#16A34A', title: 'Create Roles & Go Live', desc: 'Add teachers, guards, wardens & mess staff with scoped permissions and start scanning.' }
];

interface DynamicEnquiryField {
  id: string;
  field_key: string;
  key?: string;
  label: string;
  field_type: 'TEXT' | 'EMAIL' | 'PHONE' | 'TEXTAREA' | 'SELECT' | 'NUMBER' | 'DATE';
  placeholder?: string;
  options?: string[];
  sort_order: number;
  is_required: boolean;
  is_active: boolean;
}

export default function EnquiryPage() {
  const { plan, addons: addonsParam, mode: modeParam } = useLocalSearchParams<{
    plan?: string;
    addons?: string;
    mode?: string;
  }>();
  const router = useRouter();
  const site = useSiteInfo();
  const contactCustomFields = (site.custom_fields ?? []).filter((f) => f.placement === 'CONTACT' && f.is_active !== false);

  const [fields, setFields] = useState<DynamicEnquiryField[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [addonsCatalog, setAddonsCatalog] = useState<any[]>([]);
  const [toggledAddons, setToggledAddons] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [loadingFields, setLoadingFields] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [website, setWebsite] = useState(''); // honeypot

  const planCode = plan ? String(plan).trim() : '';
  const onboardingMode = modeParam ? String(modeParam).toUpperCase() : planCode === 'FREE_TRIAL' ? 'TRIAL' : 'PAID';

  useEffect(() => {
    setLoadingFields(true);
    Promise.all([
      apiRequest<{ items: DynamicEnquiryField[] }>('/api/v1/public/enquiry-fields', { skipAuth: true }),
      apiRequest<{ items: any[] }>('/api/v1/public/plans', { skipAuth: true }).catch(() => ({ items: [] })),
      apiRequest<{ items: any[] }>('/api/v1/public/addons', { skipAuth: true }).catch(() => ({ items: [] }))
    ])
      .then(([res, pRes, aRes]) => {
        const sorted = (res.items ?? [])
          .filter((f) => f.is_active !== false)
          .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
        setFields(sorted);
        setPlans(pRes.items ?? []);
        setAddonsCatalog(aRes.items ?? []);
        if (addonsParam) {
          const initial: Record<string, boolean> = {};
          for (const c of String(addonsParam).split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) {
            initial[c] = true;
          }
          setToggledAddons(initial);
        }
      })
      .catch(() => setErr('Unable to load enquiry form fields right now. Please try again.'))
      .finally(() => setLoadingFields(false));
  }, [addonsParam]);

  const selectedPlanObj = plans.find((p) => p.code === planCode) ?? null;
  const enabledAddons = addonsCatalog.filter((a) => Boolean(toggledAddons[a.code]));
  const basePaise = selectedPlanObj ? Number(selectedPlanObj.price_paise) : 0;
  const addonsPaise = enabledAddons.reduce((sum, a) => sum + Number(a.price_paise), 0);
  const finalPaise = basePaise + addonsPaise;

  const setVal = (key: string, val: string) => {
    setValues((cur) => ({ ...cur, [key]: val }));
    if (fieldErrors[key]) setFieldErrors((cur) => ({ ...cur, [key]: '' }));
  };

  const submit = async () => {
    setErr(null);
    setSuccess(null);
    const fe: Record<string, string> = {};
    for (const f of fields) {
      const k = f.field_key || f.key || f.id;
      const v = (values[k] ?? '').trim();
      if (f.is_required && !v) {
        fe[k] = `Required (*): ${f.label} is missing.`;
      } else if (v && f.field_type === 'EMAIL' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
        fe[k] = `Enter a valid email address for ${f.label}.`;
      } else if (v && f.field_type === 'PHONE' && !isValidIndianPhone10(v)) {
        fe[k] = `${f.label} must be exactly 10 digits (excluding +91).`;
      }
    }
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/v1/public/enquiries', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          name: values.contact_name || values.name || '',
          contact_name: values.contact_name || values.name || '',
          organization_name: values.organization_name || '',
          role_title: values.role_title || '',
          email: values.email || '',
          phone: values.phone || '',
          message: values.message || '',
          plan_interest_code: planCode || values.plan_interest || null,
          selected_addons: enabledAddons.map((a) => ({ code: a.code, name: a.name, price_paise: Number(a.price_paise), billing_cycle: a.billing_cycle })),
          base_price_paise: basePaise,
          addons_total_paise: addonsPaise,
          final_total_paise: finalPaise,
          onboarding_mode: onboardingMode,
          values,
          extra_fields: values,
          website
        })
      });
      setSuccess(res.message);
      setValues({});
      setWebsite('');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <View style={styles.hero}>
        <Text style={styles.eyebrow}>SECURE ORGANIZATION ONBOARDING</Text>
        <Text style={styles.title}>Bring Smart QR Attendance to Your Campus</Text>
        <Text style={styles.sub}>
          There is no self-service public signup — every organization is verified and provisioned by our platform team.
        </Text>
      </View>

      <View style={styles.wrap}>
        <View style={styles.split}>
          {/* Left: Onboarding Roadmap & Contact Card */}
          <View style={styles.leftCol}>
            <Card style={{ backgroundColor: '#0F2747', borderColor: '#1E3A5F' }}>
              <Text style={{ color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.2, marginBottom: 4 }}>
                HOW ONBOARDING WORKS
              </Text>
              <Text style={{ color: '#FFFFFF', fontSize: 20, fontWeight: '900', marginBottom: 16 }}>
                From Enquiry to Live Portal
              </Text>
              <View style={{ gap: 14 }}>
                {ONBOARD_STEPS.map((st) => (
                  <View key={st.num} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                    <View style={[styles.stepDot, { backgroundColor: st.color }]}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 13 }}>{st.num}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 14 }}>{st.title}</Text>
                      <Text style={{ color: '#CBD5E1', fontSize: 13, lineHeight: 19, marginTop: 2 }}>{st.desc}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </Card>

            <Card>
              <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747', marginBottom: 8 }}>Direct Contact Details</Text>
              <Text style={styles.contactLine}>✉  {site.contact_email}</Text>
              <Text style={styles.contactLine}>☎  {site.contact_phone}</Text>
              <Text style={styles.contactLine}>📍  {site.contact_address}</Text>
              <Text style={styles.contactLine}>🕒  {site.support_hours}</Text>
              {contactCustomFields.map((cf) => (
                <Text key={cf.key} style={styles.contactLine}>
                  •  {cf.label}: {cf.value}
                </Text>
              ))}
              <View style={{ marginTop: 12 }}>
                <Button label="Prefer a Free Trial Request?" variant="outline" onPress={() => router.push('/demo' as any)} />
              </View>
            </Card>
          </View>

          {/* Right: 100% Dynamic Enquiry Form driven by /super/enquiry-fields */}
          <Card style={styles.rightCol}>
            <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
              Sales & Onboarding Enquiry
            </Text>
            <Text style={{ fontSize: 13, color: '#64748B', marginBottom: 14 }}>
              Share your institution details and required modules (School, PU College, Hostel, PG, Mess, Canteen).
            </Text>

            {planCode || selectedPlanObj ? (
              <View style={styles.planBanner}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F2747' }}>
                    🎯 Selected Plan: {selectedPlanObj?.name ?? planCode}
                  </Text>
                  <Badge label={onboardingMode === 'TRIAL' ? 'FREE TRIAL MODE' : 'PAID PLAN'} color="#0D9488" />
                </View>
                {addonsCatalog.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {addonsCatalog.map((a) => {
                      const on = Boolean(toggledAddons[a.code]);
                      return (
                        <Pressable
                          key={`enq-a-${a.code}`}
                          onPress={() => setToggledAddons((cur) => ({ ...cur, [a.code]: !on }))}
                          style={{ paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: on ? '#0D9488' : '#CBD5E1', backgroundColor: on ? '#CCFBF1' : '#FFFFFF' }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '800', color: on ? '#0F766E' : '#334155' }}>
                            {on ? '✓ ' : '+ '}{a.name} (₹{formatNumber(Number(a.price_paise) / 100)})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F766E' }}>
                  Base: ₹{formatNumber(basePaise / 100)} + Add-ons: ₹{formatNumber(addonsPaise / 100)} = Estimated Total: ₹{formatNumber(finalPaise / 100)}
                </Text>
              </View>
            ) : null}

            {err ? <Banner message={err} tone="error" /> : null}
            {success ? <Banner message={success} tone="success" /> : null}

            {loadingFields ? (
              <LoadingView label="Loading enquiry fields..." />
            ) : fields.length === 0 ? (
              <Banner tone="warning" message="No enquiry fields are currently active. Please contact us directly." />
            ) : (
              <View style={{ gap: 4 }}>
                {fields.map((f) => {
                  const k = f.field_key || f.key || f.id;
                  const val = values[k] ?? '';
                  const fErr = fieldErrors[k];

                  if (f.field_type === 'SELECT') {
                    const opts = Array.isArray(f.options) ? f.options : [];
                    return (
                      <View key={k} style={{ marginBottom: 12 }}>
                        <Text style={{ fontSize: 13, fontWeight: '600', color: '#0F172A', marginBottom: 6 }}>
                          {f.label}
                          {f.is_required ? <Text style={{ color: '#DC2626' }}> *</Text> : null}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {opts.map((opt) => {
                            const active = val === opt;
                            return (
                              <Pressable
                                key={opt}
                                onPress={() => setVal(k, opt)}
                                style={[
                                  styles.selectChip,
                                  active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }
                                ]}
                              >
                                <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                                  {opt}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                        {fErr ? <Text style={{ color: '#DC2626', fontSize: 12, marginTop: 4 }}>{fErr}</Text> : null}
                      </View>
                    );
                  }

                  if (f.field_type === 'PHONE') {
                    return (
                      <PhoneField
                        key={k}
                        label={f.label}
                        required={Boolean(f.is_required)}
                        error={fErr}
                        value={val}
                        onChangeDigits={(d) => setVal(k, d)}
                        placeholder={f.placeholder || '9876543210'}
                      />
                    );
                  }

                  return (
                    <FormField
                      key={k}
                      label={f.label}
                      required={Boolean(f.is_required)}
                      placeholder={f.placeholder || ''}
                      error={fErr}
                      autoComplete="off"
                      keyboardType={
                        f.field_type === 'EMAIL'
                          ? 'email-address'
                          : f.field_type === 'NUMBER'
                            ? 'numeric'
                            : 'default'
                      }
                      autoCapitalize={f.field_type === 'EMAIL' ? 'none' : 'sentences'}
                      multiline={f.field_type === 'TEXTAREA'}
                      numberOfLines={f.field_type === 'TEXTAREA' ? 4 : 1}
                      style={
                        f.field_type === 'TEXTAREA'
                          ? { minHeight: 110, textAlignVertical: 'top', paddingTop: 12 }
                          : undefined
                      }
                      value={val}
                      onChangeText={(v) => setVal(k, v)}
                    />
                  );
                })}
                <Button label="Submit Campus Enquiry →" variant="accent" size="lg" loading={submitting} onPress={submit} />
              </View>
            )}
          </Card>
        </View>
      </View>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  hero: { width: '100%', backgroundColor: '#0A192F', paddingHorizontal: 20, paddingVertical: 34, alignItems: 'center' },
  eyebrow: { color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.5, marginBottom: 6 },
  title: { fontSize: 26, fontWeight: '900', color: '#FFFFFF', textAlign: 'center' },
  sub: { fontSize: 14, color: '#CBD5E1', textAlign: 'center', marginTop: 8, maxWidth: 660 },
  wrap: { width: '100%', paddingHorizontal: 18, paddingVertical: 26 },
  split: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' },
  leftCol: { flex: 1, minWidth: 250, gap: 16 },
  rightCol: { flex: 1.4, minWidth: 260 },
  stepDot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  contactLine: { fontSize: 13, color: '#334155', marginBottom: 6, fontWeight: '600' },
  planBanner: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#0D9488',
    marginBottom: 12
  },
  selectChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  }
});
