import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { PublicLayout } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, LoadingView } from '@/components/ui';
import { formatNumber, plural } from '@/utils/format';

const PLAN_ACCENTS = ['#16A34A', '#0284C7', '#0D9488', '#4F46E5', '#D97706'];

function getAddonWarning(plan: any, addon: any): string | null {
  if (!addon) return null;
  const isTrial = plan.code === 'FREE_TRIAL' || Number(plan.price_paise) === 0;
  if (isTrial && !addon.allow_on_trial) {
    return `${addon.name} is disabled by default on Free Trial (₹0 zero-external-service policy). Requires Super Admin override or a paid plan.`;
  }
  const recPlans: string[] = Array.isArray(addon.recommended_plan_codes) ? addon.recommended_plan_codes : [];
  if (recPlans.length > 0 && !recPlans.includes(plan.code)) {
    return `${addon.name} is recommended for ${recPlans.join(' / ')} plans — consider upgrading for optimal capacity.`;
  }
  if (addon.max_students_recommended && Number(plan.max_students) > Number(addon.max_students_recommended)) {
    return `Plan allows up to ${formatNumber(plan.max_students)} students, exceeding this add-on's recommended cap (${formatNumber(addon.max_students_recommended)}).`;
  }
  if (addon.max_devices_recommended && Number(plan.max_devices) > Number(addon.max_devices_recommended)) {
    return `Plan allows up to ${formatNumber(plan.max_devices)} devices, exceeding this add-on's recommended cap (${formatNumber(addon.max_devices_recommended)}).`;
  }
  if (addon.max_units_recommended && Number(plan.max_institutions) > Number(addon.max_units_recommended)) {
    return `Plan allows up to ${formatNumber(plan.max_institutions)} units, exceeding this add-on's recommended cap (${formatNumber(addon.max_units_recommended)}).`;
  }
  return null;
}

export default function PublicPlansPage() {
  const router = useRouter();
  const [plans, setPlans] = useState<any[]>([]);
  const [addons, setAddons] = useState<any[]>([]);
  // Inline toggled add-ons tracked PER plan ID!
  const [planAddons, setPlanAddons] = useState<Record<string, Record<string, boolean>>>({});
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
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const toggleAddonForPlan = (planId: string, addonCode: string) => {
    setPlanAddons((cur) => ({
      ...cur,
      [planId]: {
        ...(cur[planId] ?? {}),
        [addonCode]: !(cur[planId]?.[addonCode])
      }
    }));
  };

  const buildCarryForwardUrl = (target: '/enquiry' | '/demo', plan: any, isTrial: boolean) => {
    const selectedMap = planAddons[plan.id] ?? {};
    const chosen = addons.filter((a) => Boolean(selectedMap[a.code]));
    const baseInr = Number(plan.price_paise) / 100;
    const addonsInr = chosen.reduce((sum, a) => sum + Number(a.price_paise) / 100, 0);
    const totalInr = baseInr + addonsInr;
    const qs = new URLSearchParams({
      plan: plan.code,
      mode: isTrial ? 'TRIAL' : 'PAID',
      base: String(baseInr),
      addonsTotal: String(addonsInr),
      total: String(totalInr)
    });
    if (chosen.length > 0) qs.set('addons', chosen.map((a) => a.code).join(','));
    return `${target}?${qs.toString()}`;
  };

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
        <Text style={styles.eyebrow}>ONE SMART ID QR · TRANSPARENT PACKAGING</Text>
        <Text style={styles.title}>Plans Built for Schools, Colleges, Hostels, PGs &amp; Messes</Text>
        <Text style={styles.sub}>
          Start with a ₹0 Free Trial (approved with an Access Code) or toggle optional add-ons directly inside any plan to see your live final total.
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
                const isTrial = p.code === 'FREE_TRIAL' || Number(p.price_paise) === 0;
                const accent = isTrial ? '#16A34A' : PLAN_ACCENTS[(idx + 1) % PLAN_ACCENTS.length];
                const isOpen = Boolean(expanded[p.id]);
                const includedCount = (p.features ?? []).filter((f: any) => f.is_included).length;
                const baseInr = Number(p.price_paise) / 100;
                const selectedMap = planAddons[p.id] ?? {};
                const enabledList = addons.filter((a) => Boolean(selectedMap[a.code]));
                const addonsInr = enabledList.reduce((acc, a) => acc + Number(a.price_paise) / 100, 0);
                const finalInr = baseInr + addonsInr;
                const warnings = enabledList
                  .map((a) => getAddonWarning(p, a))
                  .filter(Boolean) as string[];

                return (
                  <Card key={p.id} style={[styles.planCard, { borderTopColor: accent, borderTopWidth: 5 }]}>
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <Badge label={p.code} color={accent} />
                      {p.highlight_label ? <Badge label={p.highlight_label} color={isTrial ? '#0D9488' : '#D97706'} /> : null}
                    </View>
                    <Text style={styles.planName}>{p.name}</Text>
                    <Text style={[styles.price, isTrial && { color: '#16A34A' }]}>
                      {isTrial ? '₹0' : `₹${formatNumber(baseInr)}`}
                      <Text style={styles.cycle}>
                        {' '}/ {isTrial ? `${plural(p.validity_days, 'day')} trial` : Number(p.validity_days) >= 360 ? 'year' : Number(p.validity_days) === 30 ? 'month' : plural(p.validity_days, 'day')}
                      </Text>
                    </Text>

                    <View style={styles.limitGrid}>
                      <View style={styles.limitBox}><Text style={styles.limitNum}>{formatNumber(p.max_students)}</Text><Text style={styles.limitLbl}>Students</Text></View>
                      <View style={styles.limitBox}><Text style={styles.limitNum}>{formatNumber(p.max_staff)}</Text><Text style={styles.limitLbl}>Staff</Text></View>
                      <View style={styles.limitBox}><Text style={styles.limitNum}>{formatNumber(p.max_devices)}</Text><Text style={styles.limitLbl}>Scanners</Text></View>
                      <View style={styles.limitBox}><Text style={styles.limitNum}>{formatNumber(p.max_institutions)}</Text><Text style={styles.limitLbl}>Units</Text></View>
                    </View>

                    {/* INLINE OPTIONAL ADD-ONS (no separate calculator!) */}
                    {addons.length > 0 ? (
                      <View style={styles.inlineAddonsBox}>
                        <Text style={styles.addonsHeading}>Optional Add-Ons</Text>
                        {addons.map((a) => {
                          const checked = Boolean(selectedMap[a.code]);
                          const priceInr = Number(a.price_paise) / 100;
                          const trialLocked = isTrial && !a.allow_on_trial;
                          return (
                            <Pressable
                              key={`${p.id}-${a.code}`}
                              onPress={() => toggleAddonForPlan(p.id, a.code)}
                              style={[
                                styles.addonRow,
                                checked && { borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
                                trialLocked && !checked && { opacity: 0.72 }
                              ]}
                            >
                              <View style={[styles.chk, checked && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}>
                                {checked ? <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '900' }}>✓</Text> : null}
                              </View>
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>
                                  {a.name}
                                </Text>
                                <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                                  {String(a.billing_unit ?? 'PER_ORG').replace(/_/g, ' ').toLowerCase()}
                                  {trialLocked ? ' · Paid override' : ''}
                                </Text>
                              </View>
                              <Text style={{ fontSize: 12, fontWeight: '800', color: checked ? '#0D9488' : '#334155' }}>
                                +₹{formatNumber(priceInr)}
                              </Text>
                            </Pressable>
                          );
                        })}

                        {warnings.map((w, wi) => (
                          <View key={`w-${wi}`} style={styles.warnBox}>
                            <Text style={{ fontSize: 11, color: '#92400E', fontWeight: '700', lineHeight: 15 }}>⚠️ {w}</Text>
                          </View>
                        ))}

                        {/* Live Final Total Amount inside this Plan */}
                        <View style={styles.totalRow}>
                          <View>
                            <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#64748B' }}>FINAL TOTAL</Text>
                            {enabledList.length > 0 ? (
                              <Text style={{ fontSize: 10.5, color: '#475569' }}>
                                ₹{formatNumber(baseInr)} base + ₹{formatNumber(addonsInr)} add-ons
                              </Text>
                            ) : (
                              <Text style={{ fontSize: 10.5, color: '#475569' }}>
                                {isTrial ? 'Zero external service charges' : 'Base plan price'}
                              </Text>
                            )}
                          </View>
                          <Text style={{ fontSize: 20, fontWeight: '900', color: '#0F2747' }}>
                            ₹{formatNumber(finalInr)}
                          </Text>
                        </View>
                      </View>
                    ) : null}

                    <Pressable
                      onPress={() => setExpanded((cur) => ({ ...cur, [p.id]: !cur[p.id] }))}
                      style={styles.expandBtn}
                    >
                      <Text style={{ color: '#0F2747', fontWeight: '800', fontSize: 12.5 }}>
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
                            <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: f.is_included ? '#166534' : '#475569', fontWeight: f.is_included ? '700' : '500' }}>
                              {f.name}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}

                    <View style={{ marginTop: 12, gap: 8 }}>
                      <Button
                        label={isTrial ? 'Start Free Trial →' : `Select ${p.name} →`}
                        variant="accent"
                        size="lg"
                        onPress={() => router.push(buildCarryForwardUrl(isTrial ? '/demo' : '/enquiry', p, isTrial) as any)}
                      />
                      <Button
                        label={isTrial ? 'Request Sales Walkthrough' : 'Request Free Trial Instead'}
                        variant="outline"
                        onPress={() => router.push(buildCarryForwardUrl(isTrial ? '/enquiry' : '/demo', p, !isTrial) as any)}
                      />
                    </View>
                  </Card>
                );
              })}
            </View>

            {/* Full-Width Side-by-Side Feature Comparison Table */}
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
                <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ flexGrow: 1, minWidth: '100%' }}>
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
                      <View key={feat.key} style={[styles.cmpRow, idx % 2 === 1 && { backgroundColor: '#F8FAFC' }]}>
                        <Text style={[styles.cmpCell, { flex: 1.8, fontWeight: '600', color: '#1E293B' }]}>{feat.name}</Text>
                        {plans.map((p) => {
                          const found = (p.features ?? []).find((f: any) => f.key === feat.key);
                          const included = Boolean(found?.is_included);
                          return (
                            <Text key={p.id} style={[styles.cmpCell, styles.cmpCenter, { fontWeight: '900', color: included ? '#166534' : '#64748B', fontSize: 16 }]}>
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
  title: { fontSize: 27, fontWeight: '900', color: '#FFFFFF', textAlign: 'center' },
  sub: { fontSize: 14, color: '#CBD5E1', textAlign: 'center', marginTop: 8, maxWidth: 720, lineHeight: 21 },
  wrap: { width: '100%', paddingHorizontal: 18, paddingVertical: 28 },
  grid: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  planCard: { flex: 1, minWidth: 270 },
  planName: { fontSize: 21, fontWeight: '900', color: '#0F172A', marginTop: 10 },
  price: { fontSize: 28, fontWeight: '900', color: '#0F2747', marginVertical: 4 },
  cycle: { fontSize: 13.5, fontWeight: '600', color: '#475569' },
  limitGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 8 },
  limitBox: { flex: 1, minWidth: 58, backgroundColor: '#F1F5F9', borderRadius: 8, paddingVertical: 7, alignItems: 'center' },
  limitNum: { fontSize: 15, fontWeight: '900', color: '#0F2747' },
  limitLbl: { fontSize: 9.5, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  inlineAddonsBox: { borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10, marginTop: 6, gap: 6 },
  addonsHeading: { fontSize: 11.5, fontWeight: '900', color: '#0F2747', textTransform: 'uppercase', letterSpacing: 0.6 },
  addonRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  chk: { width: 17, height: 17, borderRadius: 4, borderWidth: 1.5, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center' },
  warnBox: { padding: 8, borderRadius: 7, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, padding: 10, borderRadius: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' },
  expandBtn: { paddingVertical: 9, marginTop: 6, borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' },
  featList: { paddingTop: 10 },
  cmpHeader: { flexDirection: 'row', backgroundColor: '#E2E8F0', borderBottomWidth: 1, borderColor: '#CBD5E1' },
  cmpRow: { flexDirection: 'row', borderBottomWidth: 1, borderColor: '#E2E8F0', alignItems: 'center' },
  cmpCell: { flex: 1, minWidth: 130, paddingHorizontal: 14, paddingVertical: 12, fontSize: 13 },
  cmpCenter: { textAlign: 'center' }
});
