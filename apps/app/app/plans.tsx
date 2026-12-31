import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { PublicLayout } from '@/components/PublicLayout';
import { Badge, Banner, Button, Card, LoadingView } from '@/components/ui';
import { formatNumber, plural } from '@/utils/format';

const PLAN_ACCENTS = ['#0284C7', '#0D9488', '#4F46E5', '#D97706'];

export default function PublicPlansPage() {
  const router = useRouter();
  const [plans, setPlans] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ items: any[] }>('/api/v1/public/plans', { skipAuth: true })
      .then((res) => setPlans(res.items))
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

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
                        onPress={() => router.push(`/enquiry?plan=${encodeURIComponent(p.code)}` as any)}
                      />
                      <Button
                        label="Book Demo for This Plan"
                        variant="outline"
                        onPress={() => router.push(`/demo?plan=${encodeURIComponent(p.code)}` as any)}
                      />
                    </View>
                  </Card>
                );
              })}
            </View>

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
                <ScrollView horizontal showsHorizontalScrollIndicator>
                  <View style={{ minWidth: 680 }}>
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
