import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { PublicLayout } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, FormField, TimePickerField } from '@/components/ui';
import { plural } from '@/utils/format';

const WALKTHROUGH_ITEMS = [
  { icon: '✅', color: '#0D9488', title: 'Gate Entry, Late & Blocked Flows', desc: 'Live scan colour states, photo checks, repeat-scan alerts & holiday suppression.' },
  { icon: '⚡', color: '#4F46E5', title: 'Offline-First Outbox Sync', desc: 'How morning scans continue safely even when Wi-Fi or power drops at the gate.' },
  { icon: '👩‍🏫', color: '#0284C7', title: 'Teacher Roll & Exit Pass Approvals', desc: 'Gate-prefilled attendance confirmation and multi-step half-day pass workflow.' },
  { icon: '🍽', color: '#D97706', title: 'Hostel, Mess & Canteen Controls', desc: 'Meal slot rules, one-meal-per-slot protection & residential curfew tracking.' },
  { icon: '🛡', color: '#16A34A', title: 'Roles, Branding & Super Admin', desc: 'Custom View/Edit/Delete role builder, white-label org portals & audit logs.' }
];

export default function DemoPage() {
  const { plan: planParam } = useLocalSearchParams<{ plan?: string }>();
  const { width } = useWindowDimensions();
  const isPhone = width < 680;
  const [plans, setPlans] = useState<any[]>([]);
  const [form, setForm] = useState({
    name: '',
    organization_name: '',
    email: '',
    phone: '',
    preferred_date: '',
    preferred_time: '11:00',
    plan_interest_code: planParam ? String(planParam).trim() : '',
    notes: '',
    website: ''
  });
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ items: any[] }>('/api/v1/public/plans', { skipAuth: true })
      .then((res) => setPlans(res.items ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (planParam) {
      setForm((cur) => ({ ...cur, plan_interest_code: String(planParam).trim() }));
    }
  }, [planParam]);

  const selectedPlanObj = plans.find((p) => p.code === form.plan_interest_code);

  const submit = async () => {
    setErr(null);
    setSuccess(null);
    const fe: Record<string, string> = {};
    if (!form.name.trim()) fe.name = 'Required (*): Please enter your name.';
    if (!form.organization_name.trim()) fe.organization_name = 'Required (*): Please enter your organization name.';
    if (!form.email.trim()) fe.email = 'Required (*): Please enter your email.';
    if (!form.phone.trim()) fe.phone = 'Required (*): Please enter your phone number.';
    if (!form.preferred_date.trim()) fe.preferred_date = 'Required (*): Please choose a preferred date.';
    if (!form.plan_interest_code.trim()) fe.plan_interest_code = 'Required (*): Please select which Plan Type you want a demo for.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/v1/public/demos', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify(form)
      });
      setSuccess(res.message);
      setForm({
        name: '',
        organization_name: '',
        email: '',
        phone: '',
        preferred_date: '',
        preferred_time: '11:00',
        plan_interest_code: '',
        notes: '',
        website: ''
      });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <View style={styles.hero}>
        <Text style={styles.eyebrow}>25-MINUTE GUIDED WALKTHROUGH</Text>
        <Text style={styles.title}>See Smart QR Attendance Live</Text>
        <Text style={styles.sub}>
          Pick a date & time that suits your leadership team. We walk through every campus role — Admin, Teachers, Guards, Wardens & Mess.
        </Text>
      </View>

      <View style={styles.wrap}>
        <View style={styles.split}>
          {/* Left: Walkthrough Agenda */}
          <Card style={styles.leftCol}>
            <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1.2, marginBottom: 4 }}>
              DEMO AGENDA
            </Text>
            <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F2747', marginBottom: 14 }}>
              What We&apos;ll Cover Together
            </Text>
            <View style={{ gap: 12 }}>
              {WALKTHROUGH_ITEMS.map((item) => (
                <View key={item.title} style={[styles.agendaItem, { borderLeftColor: item.color }]}>
                  <Text style={{ fontSize: 18 }}>{item.icon}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', fontSize: 14, color: '#0F172A' }}>{item.title}</Text>
                    <Text style={{ fontSize: 12, color: '#475569', marginTop: 2, lineHeight: 18 }}>{item.desc}</Text>
                  </View>
                </View>
              ))}
            </View>
          </Card>

          {/* Right: Booking Form */}
          <Card style={styles.rightCol}>
            <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
              Book Your Demo Slot
            </Text>
            <Text style={{ fontSize: 13, color: '#64748B', marginBottom: 14 }}>
              We will confirm the slot and share a meeting link with your team.
            </Text>
            {err ? <Banner message={err} tone="error" /> : null}
            {success ? <Banner message={success} tone="success" /> : null}

            {/* Auto-Filled Plan Type Selector (pre-selected when coming from /plans) */}
            <View style={styles.planSelectBox}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6 }}>
                <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                  🎯 Plan Type for Demo <Text style={{ color: '#DC2626' }}>*</Text>
                </Text>
                {selectedPlanObj ? (
                  <Badge label={`✓ Auto-selected: ${selectedPlanObj.name}`} color="#0D9488" />
                ) : form.plan_interest_code ? (
                  <Badge label={`✓ Selected: ${form.plan_interest_code}`} color="#0D9488" />
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {plans.length > 0 ? (
                  plans.map((p) => {
                    const active = form.plan_interest_code === p.code;
                    const cycle = Number(p.validity_days) >= 360 ? 'year' : Number(p.validity_days) === 30 ? 'month' : plural(p.validity_days, 'day');
                    return (
                      <Pressable
                        key={p.id}
                        onPress={() => {
                          setForm((cur) => ({ ...cur, plan_interest_code: p.code }));
                          if (fieldErrors.plan_interest_code) setFieldErrors((c) => ({ ...c, plan_interest_code: '' }));
                        }}
                        style={[styles.planChip, active && styles.planChipActive, isPhone && { width: '100%' }]}
                      >
                        <Text style={{ fontSize: 13, fontWeight: '800', color: active ? '#FFFFFF' : '#0F2747' }}>
                          {active ? '✅ ' : '📦 '}{p.name}
                        </Text>
                        <Text style={{ fontSize: 11.5, fontWeight: '600', color: active ? '#5EEAD4' : '#64748B', marginTop: 2 }}>
                          ₹{(Number(p.price_paise) / 100).toLocaleString('en-IN')} / {cycle} · {p.code}
                        </Text>
                      </Pressable>
                    );
                  })
                ) : (
                  <FormField
                    label="Plan Code"
                    value={form.plan_interest_code}
                    onChangeText={(v) => setForm({ ...form, plan_interest_code: v })}
                    placeholder="e.g. CAMPUS_PRO"
                  />
                )}
                <Pressable
                  onPress={() => {
                    setForm((cur) => ({ ...cur, plan_interest_code: 'CUSTOM_DEMO' }));
                    if (fieldErrors.plan_interest_code) setFieldErrors((c) => ({ ...c, plan_interest_code: '' }));
                  }}
                  style={[styles.planChip, form.plan_interest_code === 'CUSTOM_DEMO' && styles.planChipActive, isPhone && { width: '100%' }]}
                >
                  <Text style={{ fontSize: 13, fontWeight: '800', color: form.plan_interest_code === 'CUSTOM_DEMO' ? '#FFFFFF' : '#0F2747' }}>
                    {form.plan_interest_code === 'CUSTOM_DEMO' ? '✅ ' : '✨ '}Not Sure / General Demo
                  </Text>
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: form.plan_interest_code === 'CUSTOM_DEMO' ? '#5EEAD4' : '#64748B', marginTop: 2 }}>
                    Help me choose the right plan
                  </Text>
                </Pressable>
              </View>
              {fieldErrors.plan_interest_code ? (
                <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: '700', marginTop: 6 }}>
                  {fieldErrors.plan_interest_code}
                </Text>
              ) : null}
            </View>

            <View style={styles.grid}>
              <FormField label="Your Name" required error={fieldErrors.name} value={form.name} onChangeText={(v) => { setForm({ ...form, name: v }); if (fieldErrors.name) setFieldErrors((c) => ({ ...c, name: '' })); }} />
              <FormField label="Organization Name" required error={fieldErrors.organization_name} value={form.organization_name} onChangeText={(v) => { setForm({ ...form, organization_name: v }); if (fieldErrors.organization_name) setFieldErrors((c) => ({ ...c, organization_name: '' })); }} />
              <FormField label="Email" required error={fieldErrors.email} keyboardType="email-address" autoCapitalize="none" value={form.email} onChangeText={(v) => { setForm({ ...form, email: v }); if (fieldErrors.email) setFieldErrors((c) => ({ ...c, email: '' })); }} />
              <FormField label="Phone" required error={fieldErrors.phone} keyboardType="phone-pad" value={form.phone} onChangeText={(v) => { setForm({ ...form, phone: v }); if (fieldErrors.phone) setFieldErrors((c) => ({ ...c, phone: '' })); }} />
              <CalendarDatePickerField
                label="Preferred Date"
                required
                error={fieldErrors.preferred_date}
                value={form.preferred_date}
                onChange={(v) => {
                  setForm({ ...form, preferred_date: v });
                  if (fieldErrors.preferred_date) setFieldErrors((c) => ({ ...c, preferred_date: '' }));
                }}
              />
              <TimePickerField label="Preferred Time" required value={form.preferred_time} onChange={(v) => setForm({ ...form, preferred_time: v })} />
            </View>
            <FormField
              label="Notes / Campus Units"
              placeholder="School, PU College, Hostel, Mess..."
              value={form.notes}
              onChangeText={(v) => setForm({ ...form, notes: v })}
            />
            <Button label="Book Live Demo Slot →" variant="accent" size="lg" loading={submitting} onPress={submit} />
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
  leftCol: { flex: 1, minWidth: 250 },
  rightCol: { flex: 1.35, minWidth: 260 },
  agendaItem: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 8, borderLeftWidth: 4, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  planSelectBox: { marginBottom: 14, padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1.5, borderColor: '#99F6E4' },
  planChip: { flexGrow: 1, minWidth: 150, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 9, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  planChipActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }
});
