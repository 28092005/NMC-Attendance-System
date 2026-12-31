import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { PublicLayout } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, LoadingView } from '@/components/ui';
import { formatNumber, plural } from '@/utils/format';

const PLAN_ACCENTS = ['#0284C7', '#0D9488', '#4F46E5', '#D97706'];

export default function PublicPlansPage() {
  const router = useRouter();
  const [plans, setPlans] = useState<any[]>([]);
  const [addons, setAddons] = useState<any[]>([]);
  const [selectedAddons, setSelectedAddons] = useState<Record<string, boolean>>({});
  const [confirmHeavyAddon, setConfirmHeavyAddon] = useState<{ planName: string; addon: any } | null>(null);
  const [calcPlanId, setCalcPlanId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiRequest<{ items: any[] }>('/api/v1/public/plans', { skipAuth: true }),
      apiRequest<{ items: any[] }>('/api/v1/public/addons', { skipAuth: true }).catch(() => ({ items: [] }))
    ])
      .then(([pRes, aRes]) => {
        setPlans(pRes.items ?? []);
        setAddons(aRes.items ?? []);
        if (pRes.items?.[0]?.id) setCalcPlanId(pRes.items[0].id);
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const toggleAddon = (addon: any, planName: string) => {
    const isOn = Boolean(selectedAddons[addon.code]);
    if (!isOn && addon.is_heavy) {
      setConfirmHeavyAddon({ planName, addon });
      return;
    }
    setSelectedAddons((cur) => ({ ...cur, [addon.code]: !isOn }));
  };

  const selectedAddonList = addons.filter((a) => Boolean(selectedAddons[a.code]));
  const selectedAddonCodes = selectedAddonList.map((a) => a.code);
  const addonTotalInr = selectedAddonList.reduce((acc, a) => acc + Number(a.price_paise ?? 0) / 100, 0);
  const calcPlan = plans.find((p) => p.id === calcPlanId) ?? plans[0] ?? null;

  // Build unique feature list dynamically from API plans (zero invented features)
  const allFeatures: Array<{ key: string; name: string }> = [];
  const seen = new Set<string>();
  for (const p of plans) {
    for (const f of p.features ?? []) {
      if (!seen.has(f.key)) {
        seen.add(f.key);
        allFeatures.push({ key: f.key, name: f.name });
      }
    }
  }

  return (
    <PublicLayout>
      <View style={styles.hero}>
        <Text style={styles.eyebrow}>TRANSPARENT CAMPUS PACKAGING</Text>
        <Text style={styles.title}>Plans Built for Schools, Colleges & Hostels</Text>
        <Text style={styles.sub}>
          Expand any plan to inspect included and excluded modules. Select a plan to carry your choice straight into your onboarding enquiry.
        </Text>
      </View>

      <View style={styles.wrap}>
        {err ? <Banner message={err} tone="error" /> : null}
        {loading ? (
          <LoadingView label="Loading plans..." />
        ) : (
          <>
            <View style={styles.grid}>
              {plans.map((p, idx) => {
                const accent = PLAN_ACCENTS[idx % PLAN_ACCENTS.length];
                const isOpen = Boolean(expanded[p.id]);
                const includedCount = (p.features ?? []).filter((f: any) => f.is_included).length;
                return (
                  <Card key={p.id} style={[styles.planCard, { borderTopColor: accent, borderTopWidth: 5 }]}>
                    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <Badge label={p.code} color={accent} />
                      {p.highlight_label ? <Badge label={p.highlight_label} color="#D97706" /> : null}
                    </View>
                    <Text style={styles.planName}>{p.name}</Text>
                    <Text style={styles.price}>
                      ₹{(Number(p.price_paise) / 100).toLocaleString('en-IN')}
                      <Text style={styles.cycle}>
                        {' '}/ {Number(p.validity_days) >= 360 ? 'year' : Number(p.validity_days) === 30 ? 'month' : plural(p.validity_days, 'day')}
                      </Text>
                    </Text>

                    <View style={styles.limitGrid}>
                      <View style={styles.limitBox}>
                        <Text style={styles.limitNum}>{formatNumber(p.max_students)}</Text>
                        <Text style={styles.limitLbl}>Students</Text>
                      </View>
                      <View style={styles.limitBox}>
                        <Text style={styles.limitNum}>{formatNumber(p.max_staff)}</Text>
                        <Text style={styles.limitLbl}>Staff</Text>
                      </View>
                      <View style={styles.limitBox}>
                        <Text style={styles.limitNum}>{formatNumber(p.max_devices)}</Text>
                        <Text style={styles.limitLbl}>Scanners</Text>
                      </View>
                      <View style={styles.limitBox}>
                        <Text style={styles.limitNum}>{formatNumber(p.max_institutions)}</Text>
                        <Text style={styles.limitLbl}>Units</Text>
                      </View>
                    </View>

                    <Pressable
                      onPress={() => setExpanded((cur) => ({ ...cur, [p.id]: !cur[p.id] }))}
                      style={styles.expandBtn}
                    >
                      <Text style={{ color: '#0F2747', fontWeight: '800', fontSize: 13 }}>
                        {isOpen ? `Hide ${includedCount} Included Features ▲` : `Show All Features (${includedCount} included) ▼`}
                      </Text>
                    </Pressable>

                    {isOpen ? (
                      <View style={styles.featList}>
                        {(p.features ?? []).map((f: any) => (
                          <View key={f.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 6 }}>
                            <Text style={{ fontSize: 12.5, fontWeight: '900', color: f.is_included ? '#166534' : '#475569' }}>
                              {f.is_included ? '✓' : '✕'}
                            </Text>
                            <Text
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 13,
                                color: f.is_included ? '#166534' : '#475569',
                                fontWeight: f.is_included ? '700' : '500'
                              }}
                            >
                              {f.name}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}

                    <View style={{ marginTop: 14, gap: 8 }}>
                      <Button
                        label={`Select ${p.name} →`}
                        variant="accent"
                        size="lg"
                        onPress={() => {
                          const addParam = selectedAddonCodes.length ? `&addons=${encodeURIComponent(selectedAddonCodes.join(','))}` : '';
                          router.push(`/enquiry?plan=${encodeURIComponent(p.code)}${addParam}` as any);
                        }}
                      />
                      <Button
                        label="Book Demo for This Plan"
                        variant="outline"
                        onPress={() => {
                          const addParam = selectedAddonCodes.length ? `&addons=${encodeURIComponent(selectedAddonCodes.join(','))}` : '';
                          router.push(`/demo?plan=${encodeURIComponent(p.code)}${addParam}` as any);
                        }}
                      />
                    </View>
                  </Card>
                );
              })}
            </View>

            {/* Optional Paid Add-On Services + Dynamic Itemized Calculator */}
            {addons.length > 0 ? (
              <Card style={{ marginTop: 24, borderColor: '#0D9488', borderWidth: 2 }}>
                <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1 }}>
                  DYNAMIC ADD-ON CALCULATOR
                </Text>
                <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F2747', marginTop: 2, marginBottom: 6 }}>
                  Customize With Optional Add-On Services
                </Text>
                <Text style={{ fontSize: 13, color: '#475569', marginBottom: 12 }}>
                  All prices below load live from our platform database. Choose a base plan and toggle add-ons to see your exact itemized total.
                </Text>

                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155', marginBottom: 6 }}>Base Plan:</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                  {plans.map((p) => (
                    <Pressable
                      key={`cp-${p.id}`}
                      onPress={() => setCalcPlanId(p.id)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 8,
                        borderWidth: 1.5,
                        borderColor: calcPlan?.id === p.id ? '#0F2747' : '#CBD5E1',
                        backgroundColor: calcPlan?.id === p.id ? '#0F2747' : '#FFFFFF'
                      }}
                    >
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: calcPlan?.id === p.id ? '#FFFFFF' : '#0F2747' }}>
                        {p.name} (₹{formatNumber(Number(p.price_paise) / 100)})
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155', marginBottom: 6 }}>Optional Add-On Services:</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
                  {addons.map((a) => {
                    const checked = Boolean(selectedAddons[a.code]);
                    return (
                      <Pressable
                        key={a.id}
                        onPress={() => toggleAddon(a, calcPlan?.name ?? 'Selected Plan')}
                        style={{
                          flex: 1,
                          minWidth: 230,
                          padding: 12,
                          borderRadius: 10,
                          borderWidth: 1.5,
                          borderColor: checked ? '#0D9488' : '#CBD5E1',
                          backgroundColor: checked ? '#F0FDFA' : '#FFFFFF'
                        }}
                      >
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F2747' }}>
                            {checked ? '✓ ' : '+ '}{a.name}
                          </Text>
                          {a.is_heavy ? <Badge label="SEPARATELY BILLED" color="#D97706" /> : null}
                        </View>
                        <Text style={{ fontSize: 12, color: '#64748B', marginTop: 3 }}>{a.description}</Text>
                        <Text style={{ fontSize: 14, fontWeight: '900', color: '#0D9488', marginTop: 6 }}>
                          + ₹{formatNumber(Number(a.price_paise) / 100)} / {String(a.billing_cycle).toLowerCase()}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {calcPlan ? (
                  <View style={{ padding: 14, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>
                      Itemized Breakdown
                    </Text>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
                      <Text style={{ fontSize: 13, color: '#334155' }}>Base Plan: {calcPlan.name}</Text>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F2747' }}>₹{formatNumber(Number(calcPlan.price_paise) / 100)}</Text>
                    </View>
                    {selectedAddonList.map((a) => (
                      <View key={`bd-${a.code}`} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
                        <Text style={{ fontSize: 12.5, color: '#475569' }}>+ {a.name} ({String(a.billing_cycle).toLowerCase()})</Text>
                        <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0D9488' }}>₹{formatNumber(Number(a.price_paise) / 100)}</Text>
                      </View>
                    ))}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderColor: '#CBD5E1', marginTop: 6, paddingTop: 8 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>Estimated Total</Text>
                      <Text style={{ fontSize: 17, fontWeight: '900', color: '#0D9488' }}>
                        ₹{formatNumber(Number(calcPlan.price_paise) / 100 + addonTotalInr)}
                      </Text>
                    </View>
                    <View style={{ marginTop: 10 }}>
                      <Button
                        label="Proceed With This Configuration →"
                        variant="accent"
                        onPress={() => {
                          const addParam = selectedAddonCodes.length ? `&addons=${encodeURIComponent(selectedAddonCodes.join(','))}` : '';
                          router.push(`/enquiry?plan=${encodeURIComponent(calcPlan.code)}${addParam}` as any);
                        }}
                      />
                    </View>
                  </View>
                ) : null}
              </Card>
            ) : null}

            {/* Heavy Add-On Confirmation Prompt */}
            <Modal visible={Boolean(confirmHeavyAddon)} transparent animationType="fade" onRequestClose={() => setConfirmHeavyAddon(null)}>
              <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 18 }}>
                <View style={{ width: '100%', maxWidth: 440, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 20, borderWidth: 1.5, borderColor: '#F59E0B' }}>
                  <Text style={{ fontSize: 17, fontWeight: '900', color: '#92400E', marginBottom: 8 }}>
                    Confirm Separately Billed Add-On
                  </Text>
                  <Text style={{ fontSize: 13.5, color: '#334155', lineHeight: 20, marginBottom: 14 }}>
                    <Text style={{ fontWeight: '800' }}>{confirmHeavyAddon?.addon?.name}</Text> is a heavy add-on billed separately (+₹
                    {formatNumber(Number(confirmHeavyAddon?.addon?.price_paise ?? 0) / 100)} /{' '}
                    {String(confirmHeavyAddon?.addon?.billing_cycle ?? 'MONTHLY').toLowerCase()}) on top of{' '}
                    <Text style={{ fontWeight: '800' }}>{confirmHeavyAddon?.planName}</Text>. Do you want to enable it?
                  </Text>
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                    <Button label="Cancel" variant="outline" onPress={() => setConfirmHeavyAddon(null)} />
                    <Button
                      label="Yes, Add Service"
                      variant="accent"
                      onPress={() => {
                        if (confirmHeavyAddon) {
                          setSelectedAddons((cur) => ({ ...cur, [confirmHeavyAddon.addon.code]: true }));
                        }
                        setConfirmHeavyAddon(null);
                      }}
                    />
                  </View>
                </View>
              </View>
            </Modal>

            {/* Side-by-Side Feature Comparison Table */}
            {plans.length > 1 && allFeatures.length > 0 ? (
              <Card style={{ marginTop: 28, padding: 0, overflow: 'hidden' }}>
                <View style={{ backgroundColor: '#0F2747', padding: 18 }}>
                  <Text style={{ color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.2 }}>
                    SIDE-BY-SIDE COMPARISON
                  </Text>
                  <Text style={{ color: '#FFFFFF', fontSize: 20, fontWeight: '900', marginTop: 2 }}>
                    Compare Included Modules Across Plans
                  </Text>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator
                  contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}
                >
                  <View style={{ width: '100%', minWidth: 680 }}>
                    <View style={styles.cmpHeader}>
                      <Text style={[styles.cmpCell, { flex: 1.8, fontWeight: '900', color: '#0F2747' }]}>Feature / Module</Text>
                      {plans.map((p) => (
                        <Text key={p.id} style={[styles.cmpCell, styles.cmpCenter, { fontWeight: '900', color: '#0F2747' }]}>
                          {p.name}
                        </Text>
                      ))}
                    </View>
                    {allFeatures.map((feat, idx) => (
                      <View
                        key={feat.key}
                        style={[styles.cmpRow, idx % 2 === 1 && { backgroundColor: '#F8FAFC' }]}
                      >
                        <Text style={[styles.cmpCell, { flex: 1.8, fontWeight: '600', color: '#1E293B' }]}>{feat.name}</Text>
                        {plans.map((p) => {
                          const found = (p.features ?? []).find((f: any) => f.key === feat.key);
                          const included = Boolean(found?.is_included);
                          return (
                            <Text
                              key={p.id}
                              style={[
                                styles.cmpCell,
                                styles.cmpCenter,
                                { fontWeight: '900', color: included ? '#166534' : '#64748B', fontSize: 16 }
                              ]}
                            >
                              {included ? '✓' : '—'}
                            </Text>
                          );
                        })}
                      </View>
                    ))}
                  </View>
                </ScrollView>
              </Card>
            ) : null}
          </>
        )}
      </View>
    </PublicLayout>
  );
}

const styles = StyleSheet.create({
  hero: { width: '100%', backgroundColor: '#0A192F', paddingHorizontal: 20, paddingVertical: 36, alignItems: 'center' },
  eyebrow: { color: '#FCD34D', fontSize: 11, fontWeight: '800', letterSpacing: 1.5, marginBottom: 6 },
  title: { fontSize: 28, fontWeight: '900', color: '#FFFFFF', textAlign: 'center' },
  sub: { fontSize: 14, color: '#CBD5E1', textAlign: 'center', marginTop: 8, maxWidth: 680, lineHeight: 21 },
  wrap: { width: '100%', paddingHorizontal: 18, paddingVertical: 28 },
  grid: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  planCard: { flex: 1, minWidth: 260 },
  planName: { fontSize: 22, fontWeight: '900', color: '#0F172A', marginTop: 10 },
  price: { fontSize: 30, fontWeight: '900', color: '#0F2747', marginVertical: 6 },
  cycle: { fontSize: 14, fontWeight: '600', color: '#475569' },
  limitGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 10 },
  limitBox: { flex: 1, minWidth: 62, backgroundColor: '#F1F5F9', borderRadius: 8, paddingVertical: 8, alignItems: 'center' },
  limitNum: { fontSize: 16, fontWeight: '900', color: '#0F2747' },
  limitLbl: { fontSize: 10, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  expandBtn: { paddingVertical: 10, borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' },
  featList: { paddingTop: 12 },
  cmpHeader: { flexDirection: 'row', backgroundColor: '#E2E8F0', borderBottomWidth: 1, borderColor: '#CBD5E1' },
  cmpRow: { flexDirection: 'row', borderBottomWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' },
  cmpCell: { flex: 1, minWidth: 140, paddingHorizontal: 14, paddingVertical: 12, fontSize: 13 },
  cmpCenter: { textAlign: 'center' }
});
