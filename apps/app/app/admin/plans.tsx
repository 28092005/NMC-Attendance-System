import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ADDON_PACK_OPTIONS, PRODUCT_SKU_OPTIONS } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatBillingCycle, formatDate, formatNumber, formatStatusLabel, plural } from '@/utils/format';

export default function PlansScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const { accessToken, tenant } = useAuth();
  const { width } = useWindowDimensions();
  const isPhone = width < 640;
  const [current, setCurrent] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [addonCatalog, setAddonCatalog] = useState<any[]>([]);
  const [selectedAddonCodes, setSelectedAddonCodes] = useState<string[]>([]);
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'YEARLY'>('MONTHLY');
  const [checkoutCoupon, setCheckoutCoupon] = useState('');
  const [couponPreview, setCouponPreview] = useState<{ valid: boolean; label: string } | null>(null);
  const [checkingCoupon, setCheckingCoupon] = useState(false);
  const [checkingOut, setCheckingOut] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Promo Coupon Redemption & Trial Decline
  const [couponInput, setCouponInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [declining, setDeclining] = useState(false);

  // Org Admin 4-Month Workspace Takeout (server-enforced ~122 day cap)
  const minTakeoutDate = (() => {
    const d = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  })();
  const [takeoutFrom, setTakeoutFrom] = useState(minTakeoutDate);
  const [takeoutTo, setTakeoutTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [exportingTakeout, setExportingTakeout] = useState(false);

  const reloadBilling = () => {
    Promise.all([apiRequest<any>('/api/v1/billing/current'), apiRequest<any>('/api/v1/billing/plans')])
      .then(([c, p]) => {
        setCurrent(c);
        setPlans(p.items ?? []);
        setAddonCatalog(p.addons ?? []);
        setExpandedId(c?.subscription?.plan_id ?? p.items?.[0]?.id ?? null);
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    reloadBilling();
  }, []);

  const redeemCoupon = async () => {
    if (couponInput.trim().length < 3) {
      setErr('Enter a valid promo coupon code.');
      return;
    }
    setRedeeming(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/coupons/redeem', {
        method: 'POST',
        body: JSON.stringify({ code: couponInput.trim().toUpperCase() })
      });
      setCouponInput('');
      setToast(`Coupon ${res.coupon_code} applied! Trial extended by ${plural(res.validity_days, 'day')}.`);
      reloadBilling();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setRedeeming(false);
    }
  };

  const declineTrial = async () => {
    setDeclining(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/trial/decline', {
        method: 'POST',
        body: JSON.stringify({ feedback: 'Declined after trial review' })
      });
      setToast(res.message ?? 'Your data remains safely stored.');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setDeclining(false);
    }
  };

  const downloadOrgTakeout = async (format: 'json' | 'zip' | 'csv') => {
    setExportingTakeout(true);
    setErr(null);
    try {
      const url = `${API_BASE_URL}/api/v1/org/takeout?from=${takeoutFrom}&to=${takeoutTo}&format=${format}`;
      const res = await fetch(url, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? `Takeout export failed (${res.status})`);
      }
      const blob = await res.blob();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = `onesmartid-org-takeout-${takeoutFrom}-to-${takeoutTo}.${format}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
      }
      setToast(`Downloaded complete ${format.toUpperCase()} Workspace Takeout (onboarding, roster, attendance, roll calls, passes, leaves, temp IDs, billing & audit log)!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setExportingTakeout(false);
    }
  };

  const proceedCheckout = async (opts: { planId?: string; name: string; action: 'BUY' | 'UPGRADE' | 'RENEW' | 'ADDONS' }) => {
    setErr(null);
    setCheckingOut(opts.planId || opts.action);
    try {
      const res = await apiRequest<any>('/api/v1/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({
          planId: opts.planId,
          billingCycle,
          selectedAddonCodes,
          couponCode: checkoutCoupon.trim().toUpperCase() || null,
          action: opts.action
        })
      });
      if (res.activatedImmediately) {
        setToast(`${opts.name} activated immediately (₹0 due)!`);
        reloadBilling();
        return;
      }
      if (res.paymentUrl) {
        setToast(`Invoice ${res.invoice?.invoice_number} created — opening live payment modes...`);
        router.push(res.paymentUrl as any);
      } else {
        setErr('Checkout invoice created without a payment URL.');
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setCheckingOut(null);
    }
  };

  const checkDiscountCoupon = async () => {
    const code = checkoutCoupon.trim().toUpperCase();
    if (!code) {
      setCouponPreview(null);
      return;
    }
    setCheckingCoupon(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/coupons/validate', {
        method: 'POST',
        body: JSON.stringify({ code })
      });
      const pct = Number(res.discount_percent ?? 0);
      const flatInr = Math.round(Number(res.discount_paise ?? 0) / 100);
      const label =
        pct > 0
          ? `✓ ${code} valid: ${pct}% OFF checkout total`
          : flatInr > 0
            ? `✓ ${code} valid: ₹${formatNumber(flatInr)} OFF checkout total`
            : `✓ ${code} valid: +${res.validity_days} trial days`;
      setCouponPreview({ valid: true, label });
    } catch (e: any) {
      setCouponPreview({ valid: false, label: e.message || 'Invalid coupon for this organization' });
    } finally {
      setCheckingCoupon(false);
    }
  };

  const sub = current?.subscription;
  const limits = sub?.limits_snapshot ?? {};
  const usage = current?.usage ?? {};
  const skuInfo = PRODUCT_SKU_OPTIONS.find((s) => s.key === current?.tenant?.product_sku);
  const addons = current?.tenant?.addon_packs ?? {};
  const currentFeatures: any[] = sub?.features ?? [];
  const daysLeft = Number(current?.daysRemaining ?? 0);
  const cycleLabel = formatBillingCycle(sub?.billing_cycle, sub?.starts_at, sub?.expires_at, daysLeft);
  const statusColor =
    sub?.status === 'ACTIVE' ? '#16A34A' : sub?.status === 'PENDING' ? '#D97706' : sub?.status === 'OVERDUE' ? '#DC2626' : '#475569';

  const usageMetrics = [
    { label: 'Students', used: usage.students ?? 0, max: limits.max_students },
    { label: 'Staff', used: usage.staff ?? 0, max: limits.max_staff },
    { label: 'Devices', used: usage.devices ?? 0, max: limits.max_devices },
    { label: 'Units', used: usage.institutions ?? 0, max: limits.max_institutions }
  ];

  return (
    <AppShell
      title="Plans & Billing"
      subtitle="Synced directly from Super Admin — active package, SKU, add-ons & feature limits"
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView />
      ) : (
        <>
          <Banner tone="info" message={current?.dataRetentionNote ?? 'Your data is never lost on plan expiry.'} />

          {/* ACTIVE PACKAGE CARD — Zero overflow at 360px, 412px, 768px & 1280px */}
          <Card style={[styles.activeCard, { borderColor: theme.accent }]}>
            <View style={styles.activeHeader}>
              <View style={{ flex: 1, minWidth: 0, width: isPhone ? '100%' : undefined }}>
                <Text style={styles.eyebrow}>ACTIVE ORGANIZATION PACKAGE</Text>
                <Text style={[styles.activePlanTitle, { color: theme.primary }, isPhone && { fontSize: 19 }]}>
                  {sub?.plan_name ?? 'No Active Plan'}
                </Text>
              </View>
              <View style={[styles.headerBadges, isPhone && { width: '100%' }]}>
                {sub?.plan_code ? <Badge label={sub.plan_code} color={theme.accent} /> : null}
                {skuInfo ? <Badge label={skuInfo.label} color={theme.primary} /> : null}
              </View>
            </View>

            {/* Clean Wrapping Metadata Pills (never clips past border!) */}
            <View style={styles.metaPillRow}>
              <View style={[styles.metaPill, { backgroundColor: `${statusColor}14`, borderColor: `${statusColor}55` }]}>
                <Text style={[styles.metaPillLbl, { color: '#475569' }]}>Status:</Text>
                <Text style={[styles.metaPillVal, { color: statusColor }]}>{formatStatusLabel(sub?.status)}</Text>
              </View>
              <View style={styles.metaPill}>
                <Text style={styles.metaPillLbl}>Cycle:</Text>
                <Text style={styles.metaPillVal}>{cycleLabel}</Text>
              </View>
              <View style={styles.metaPill}>
                <Text style={styles.metaPillLbl}>Expires:</Text>
                <Text style={styles.metaPillVal}>{formatDate(sub?.expires_at)}</Text>
              </View>
              <View style={[styles.metaPill, { backgroundColor: daysLeft <= 14 ? '#FEF2F2' : '#F0FDF4', borderColor: daysLeft <= 14 ? '#FCA5A5' : '#86EFAC' }]}>
                <Text style={[styles.metaPillVal, { color: daysLeft <= 14 ? '#B91C1C' : '#166534' }]}>
                  {sub ? `${plural(daysLeft, 'day')} left` : '—'}
                </Text>
              </View>
            </View>

            {/* Usage vs Plan Limits Grid */}
            <Text style={styles.sectionLbl}>Usage vs Plan Limits</Text>
            <View style={styles.usageGrid}>
              {usageMetrics.map((m) => {
                const maxNum = Number(m.max ?? 0);
                const pct = maxNum > 0 ? Math.min(100, Math.round((Number(m.used) / maxNum) * 100)) : 0;
                return (
                  <View key={m.label} style={[styles.usageBox, isPhone && { flexBasis: '47%', minWidth: 130 }]}>
                    <Text style={styles.usageLabel}>{m.label}</Text>
                    <Text style={styles.usageValue}>
                      {formatNumber(m.used)}
                      <Text style={styles.usageMax}> / {m.max != null ? formatNumber(m.max) : '—'}</Text>
                    </Text>
                    <View style={styles.usageTrack}>
                      <View style={[styles.usageFill, { width: `${pct}%`, backgroundColor: pct >= 90 ? '#DC2626' : '#0D9488' }]} />
                    </View>
                  </View>
                );
              })}
            </View>

            {/* Enabled Add-on Packs — accessible WCAG AA contrast */}
            <Text style={styles.sectionLbl}>Add-on Packs</Text>
            <View style={styles.featGrid}>
              {ADDON_PACK_OPTIONS.map((a) => {
                const on = Boolean(addons[a.key]);
                return (
                  <View key={a.key} style={[styles.featPill, on ? styles.featPillOn : styles.featPillOff]}>
                    <Text style={[styles.featIcon, on ? styles.featTextOn : styles.featTextOff]}>{on ? '✓' : '✕'}</Text>
                    <Text style={[styles.featText, on ? styles.featTextOn : styles.featTextOff]}>{a.label}</Text>
                  </View>
                );
              })}
            </View>

            {/* Included & Excluded Features */}
            {currentFeatures.length > 0 ? (
              <>
                <Text style={styles.sectionLbl}>Included &amp; Excluded Features</Text>
                <View style={styles.featGrid}>
                  {currentFeatures.map((f: any) => {
                    const on = Boolean(f.is_included);
                    return (
                      <View key={f.key} style={[styles.featPill, on ? styles.featPillOn : styles.featPillOff]}>
                        <Text style={[styles.featIcon, on ? styles.featTextOn : styles.featTextOff]}>{on ? '✓' : '✕'}</Text>
                        <Text style={[styles.featText, on ? styles.featTextOn : styles.featTextOff]}>{f.name}</Text>
                      </View>
                    );
                  })}
                </View>
              </>
            ) : null}
          </Card>

          {/* AVAILABLE PLANS + INLINE ADD-ONS -> REAL PAYMENT CHECKOUT */}
          <Card style={{ marginTop: 14, borderColor: '#0D9488', borderWidth: 1.5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: theme.primary }}>
                  Paid Add-On Services &amp; Checkout Options
                </Text>
                <Text style={{ fontSize: 12.5, color: '#475569' }}>
                  Built-in Email / SMTP is always ₹0 Free Default across every plan. Toggle optional SMS, WhatsApp or GPS add-ons below — checkout opens the real-time payment page with all active payment modes.
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(['MONTHLY', 'YEARLY'] as const).map((cyc) => (
                  <Pressable
                    key={cyc}
                    onPress={() => setBillingCycle(cyc)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: billingCycle === cyc ? '#0F2747' : '#CBD5E1',
                      backgroundColor: billingCycle === cyc ? '#0F2747' : '#FFFFFF'
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '800', color: billingCycle === cyc ? '#FFFFFF' : '#334155' }}>
                      {cyc}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <View style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: '#F0FDF4', borderWidth: 1, borderColor: '#86EFAC' }}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#166534' }}>✓ Built-in Email / SMTP · ₹0 (Free Default)</Text>
              </View>
              {addonCatalog.map((a) => {
                const code = String(a.code).toUpperCase();
                const picked = selectedAddonCodes.includes(code);
                const rawPrice = Number(a.price_paise ?? 0);
                const effPaise = billingCycle === 'YEARLY' && a.billing_cycle === 'MONTHLY' ? rawPrice * 12 : rawPrice;
                const priceInr = formatNumber(Math.round(effPaise / 100));
                return (
                  <Pressable
                    key={code}
                    onPress={() =>
                      setSelectedAddonCodes((cur) => (picked ? cur.filter((x) => x !== code) : [...cur, code]))
                    }
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      borderWidth: 1.5,
                      borderColor: picked ? '#0D9488' : '#CBD5E1',
                      backgroundColor: picked ? '#F0FDFA' : '#FFFFFF'
                    }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: picked ? '#0F766E' : '#334155' }}>
                      {picked ? '☑' : '☐'} {a.name} (+₹{priceInr}/{billingCycle === 'YEARLY' ? 'yr' : 'mo'})
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <View style={{ width: 220 }}>
                <FormField
                  label="Discount Coupon (optional)"
                  value={checkoutCoupon}
                  onChangeText={(v) => {
                    setCheckoutCoupon(v.toUpperCase());
                    setCouponPreview(null);
                  }}
                  placeholder="e.g. DSC-482910"
                />
              </View>
              <View style={{ marginBottom: 14 }}>
                <Button label="Check Coupon" variant="outline" loading={checkingCoupon} onPress={() => void checkDiscountCoupon()} />
              </View>
              {selectedAddonCodes.length > 0 ? (
                <View style={{ marginBottom: 14 }}>
                  <Button
                    label={`Purchase Add-On Services (${selectedAddonCodes.join(', ')}) & Pay`}
                    variant="accent"
                    loading={checkingOut === 'ADDONS'}
                    onPress={() => void proceedCheckout({ name: 'Selected Add-On Services', action: 'ADDONS' })}
                  />
                </View>
              ) : null}
              <View style={{ marginBottom: 14 }}>
                <Button
                  label="Configure Institution Gateway / Free SMTP →"
                  variant="outline"
                  onPress={() => router.push(`/${tenant?.slug || 'admin'}/payment-settings` as any)}
                />
              </View>
            </View>
            {couponPreview ? (
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: couponPreview.valid ? '#15803D' : '#DC2626', marginTop: -4, marginBottom: 8 }}>
                {couponPreview.label}
              </Text>
            ) : null}
          </Card>

          <Text style={styles.plansHeading}>Available Plans (Tap to View Features · Real-Time Checkout)</Text>
          <View style={styles.plansGrid}>
            {plans.map((p) => {
              const isOpen = expandedId === p.id;
              const isCurrent = sub?.plan_id === p.id;
              const basePlanPaise = Number(p.price_paise ?? 0);
              const effPlanPaise =
                billingCycle === 'YEARLY' && p.billing_cycle !== 'YEARLY' && Number(p.validity_days) <= 31
                  ? basePlanPaise * 12
                  : basePlanPaise;
              const addonsExtraPaise = addonCatalog
                .filter((a) => selectedAddonCodes.includes(String(a.code).toUpperCase()))
                .reduce((acc, a) => {
                  const ap = Number(a.price_paise ?? 0);
                  return acc + (billingCycle === 'YEARLY' && a.billing_cycle === 'MONTHLY' ? ap * 12 : ap);
                }, 0);
              const totalWithAddons = effPlanPaise + addonsExtraPaise;
              const priceInr = formatNumber(Math.round(totalWithAddons / 100));
              const validityTxt = billingCycle === 'YEARLY' || Number(p.validity_days) >= 360 ? 'year' : Number(p.validity_days) <= 31 && basePlanPaise > 0 ? 'month' : plural(p.validity_days, 'day');

              return (
                <Card key={p.id} style={[styles.planCard, isCurrent && { borderColor: theme.accent, borderWidth: 1.5 }]}>
                  <Pressable onPress={() => setExpandedId(isOpen ? null : p.id)}>
                    <View style={styles.planCardTop}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', flex: 1, minWidth: 0 }}>
                        <Badge label={p.code} color={theme.accent} />
                        {isCurrent ? <Badge label="Current Plan" color="#16A34A" /> : null}
                      </View>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: theme.primary, flexShrink: 0 }}>
                        {isOpen ? 'Hide ▲' : 'Features ▼'}
                      </Text>
                    </View>

                    <Text style={[styles.planName, { color: theme.text }]}>{p.name}</Text>
                    <Text style={[styles.planPrice, { color: theme.primary }]}>
                      ₹{priceInr} <Text style={styles.planCycle}>/ {validityTxt}</Text>
                    </Text>
                    {addonsExtraPaise > 0 ? (
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#0F766E', marginTop: 2 }}>
                        Includes {selectedAddonCodes.join(' + ')} (+₹{formatNumber(Math.round(addonsExtraPaise / 100))})
                      </Text>
                    ) : null}

                    <View style={styles.limitSummaryRow}>
                      <Text style={styles.limitText}>Up to {plural(p.max_students, 'student')}</Text>
                      <Text style={styles.limitDot}>·</Text>
                      <Text style={styles.limitText}>{plural(p.max_staff, 'staff', 'staff')}</Text>
                      <Text style={styles.limitDot}>·</Text>
                      <Text style={styles.limitText}>{plural(p.max_devices, 'device')}</Text>
                      <Text style={styles.limitDot}>·</Text>
                      <Text style={styles.limitText}>{plural(p.max_institutions, 'unit')}</Text>
                    </View>
                  </Pressable>

                  {isOpen && (p.features ?? []).length > 0 ? (
                    <View style={styles.planFeatList}>
                      {(p.features ?? []).map((f: any) => {
                        const on = Boolean(f.is_included);
                        return (
                          <View key={f.key} style={styles.planFeatRow}>
                            <Text style={[styles.featIcon, on ? styles.featTextOn : styles.featTextOff]}>{on ? '✓' : '✕'}</Text>
                            <Text style={[styles.featText, on ? styles.featTextOn : styles.featTextOff, { flex: 1, minWidth: 0 }]}>
                              {f.name}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  <Button
                    label={
                      totalWithAddons === 0
                        ? 'Activate Free Plan'
                        : isCurrent
                          ? 'Renew & Proceed to Payment →'
                          : 'Proceed to Payment →'
                    }
                    variant={isCurrent ? 'primary' : 'accent'}
                    loading={checkingOut === p.id}
                    onPress={() => void proceedCheckout({ planId: p.id, name: p.name, action: isCurrent ? 'RENEW' : 'UPGRADE' })}
                  />
                </Card>
              );
            })}
          </View>

          {/* Promo Coupon Code & Trial Actions */}
          <Card style={{ marginTop: 14, borderColor: '#0D9488', borderWidth: 1.5 }}>
            <Text style={{ fontSize: 16, fontWeight: '900', color: theme.primary, marginBottom: 4 }}>
              Trial Extension Coupon &amp; Renewal Options
            </Text>
            <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10 }}>
              Note: Free Trial one-time portal unlock codes are entered at login. Enter a Promo / Trial Extension Coupon below to extend trial validity or enter a Discount Coupon above before proceeding to payment.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <View style={{ flex: 1, minWidth: 200 }}>
                <FormField label="Coupon Code" value={couponInput} onChangeText={(v) => setCouponInput(v.toUpperCase())} placeholder="e.g. LAUNCH30" />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                <Button label="Redeem Coupon" variant="accent" loading={redeeming} onPress={() => void redeemCoupon()} />
                <Button label="Decline Renewal (Keep Data Safe)" variant="outline" loading={declining} onPress={() => void declineTrial()} />
              </View>
            </View>
            {couponPreview ? (
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: couponPreview.valid ? '#15803D' : '#DC2626', marginTop: -4, marginBottom: 8 }}>
                {couponPreview.label}
              </Text>
            ) : null}
          </Card>

          {/* Org Admin Workspace Takeout (Strict 4-Month Server Cap, Complete Lifecycle) */}
          <Card style={{ marginTop: 14 }}>
            <Text style={{ fontSize: 16, fontWeight: '900', color: theme.primary, marginBottom: 4 }}>
              Workspace Data Takeout (Last 4 Months Max)
            </Text>
            <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10, lineHeight: 19 }}>
              Export your complete One Smart ID QR workspace history — including <Text style={{ fontWeight: '700', color: '#334155' }}>onboarding snapshot, configuration &amp; custom fields, roster &amp; ID cards, attendance &amp; scans, classroom roll calls, gate passes, leaves, temporary ID pool, add-ons &amp; billing, and chronological activity audit log</Text>. Sensitive secrets &amp; raw codes are always redacted. Dates older than ~4 months ({minTakeoutDate}) require Platform Super Admin.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <View style={{ flex: 1, minWidth: 160 }}>
                <CalendarDatePickerField label="From Date" value={takeoutFrom} onChange={setTakeoutFrom} />
              </View>
              <View style={{ flex: 1, minWidth: 160 }}>
                <CalendarDatePickerField label="To Date" value={takeoutTo} onChange={setTakeoutTo} />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                <Button label="Export ZIP Bundle" variant="accent" loading={exportingTakeout} onPress={() => void downloadOrgTakeout('zip')} />
                <Button label="Export JSON (v2.0)" variant="primary" loading={exportingTakeout} onPress={() => void downloadOrgTakeout('json')} />
                <Button label="Export Combined CSV" variant="outline" loading={exportingTakeout} onPress={() => void downloadOrgTakeout('csv')} />
              </View>
            </View>
            {couponPreview ? (
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: couponPreview.valid ? '#15803D' : '#DC2626', marginTop: -4, marginBottom: 8 }}>
                {couponPreview.label}
              </Text>
            ) : null}
          </Card>
        </>
      )}
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  activeCard: { borderWidth: 2, padding: 16 },
  activeHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  eyebrow: { fontSize: 10.5, fontWeight: '800', color: '#0D9488', letterSpacing: 0.9 },
  activePlanTitle: { fontSize: 22, fontWeight: '900', marginTop: 3, lineHeight: 28, flexShrink: 1 },
  headerBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', maxWidth: '100%', flexShrink: 1 },
  metaPillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  metaPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', maxWidth: '100%' },
  metaPillLbl: { fontSize: 11.5, fontWeight: '600', color: '#64748B' },
  metaPillVal: { fontSize: 12, fontWeight: '800', color: '#0F2747' },
  sectionLbl: { fontSize: 13, fontWeight: '800', color: '#0F2747', marginTop: 16, marginBottom: 8 },
  usageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  usageBox: { flex: 1, minWidth: 125, backgroundColor: '#F8FAFC', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', paddingHorizontal: 12, paddingVertical: 10 },
  usageLabel: { fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', letterSpacing: 0.4 },
  usageValue: { fontSize: 18, fontWeight: '900', color: '#0F2747', marginTop: 2 },
  usageMax: { fontSize: 12.5, fontWeight: '600', color: '#64748B' },
  usageTrack: { height: 5, borderRadius: 999, backgroundColor: '#E2E8F0', marginTop: 7, overflow: 'hidden' },
  usageFill: { height: '100%', borderRadius: 999 },
  featGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  featPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, maxWidth: '100%' },
  featPillOn: { borderColor: '#86EFAC', backgroundColor: '#F0FDF4' },
  featPillOff: { borderColor: '#CBD5E1', backgroundColor: '#F1F5F9' },
  featIcon: { fontSize: 12, fontWeight: '900', lineHeight: 16 },
  featText: { fontSize: 12, fontWeight: '700', lineHeight: 16, flexShrink: 1 },
  featTextOn: { color: '#166534' },
  featTextOff: { color: '#475569' },
  plansHeading: { fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 10 },
  plansGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  planCard: { flex: 1, minWidth: 240, maxWidth: '100%' },
  planCardTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  planName: { fontSize: 18, fontWeight: '800', marginTop: 10 },
  planPrice: { fontSize: 23, fontWeight: '900', marginVertical: 6 },
  planCycle: { fontSize: 13.5, fontWeight: '600', color: '#64748B' },
  limitSummaryRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: 12 },
  limitText: { fontSize: 12.5, color: '#475569', fontWeight: '600' },
  limitDot: { fontSize: 12.5, color: '#94A3B8', fontWeight: '900' },
  planFeatList: { borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10, marginBottom: 12, gap: 6 },
  planFeatRow: { flexDirection: 'row', alignItems: 'center', gap: 7 }
});
