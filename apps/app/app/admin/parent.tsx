import { useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { ClockTimePicker, getCurrentHHMM } from '@/components/ClockTimePicker';
import { LiveBusMap } from '@/components/LiveBusMap';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

const PARENT_EXIT_TIMINGS = [
  { key: 'EARLY_EXIT', label: 'Early Exit' },
  { key: 'HALF_DAY', label: 'Half Day' }
] as const;

const PARENT_PASS_REASONS = [
  { key: 'SICK', label: 'Not Well / Sick', apiType: 'MEDICAL' as const },
  { key: 'MEDICAL', label: 'Doctor / Clinic', apiType: 'MEDICAL' as const },
  { key: 'EMERGENCY', label: 'Emergency', apiType: 'EMERGENCY' as const },
  { key: 'OTHER', label: 'Others', apiType: 'OTHER' as const }
] as const;

export default function ParentStudentPortalScreen() {
  const { pinResetToken, via } = useLocalSearchParams<{ pinResetToken?: string; via?: string }>();
  const { user, hasPermission } = useAuth();
  const [data, setData] = useState<any>(null);
  const [pinResetStatus, setPinResetStatus] = useState<{ status: string; message?: string | null; completed_via?: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [exitTiming, setExitTiming] = useState<(typeof PARENT_EXIT_TIMINGS)[number]['key']>('EARLY_EXIT');
  const [passReasonCategory, setPassReasonCategory] = useState<(typeof PARENT_PASS_REASONS)[number]['key']>('SICK');
  const [otherPassType, setOtherPassType] = useState('');
  const [passReason, setPassReason] = useState('');
  const [passTime, setPassTime] = useState(getCurrentHHMM);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [topupAmount, setTopupAmount] = useState('500');
  const [topupBusy, setTopupBusy] = useState(false);
  const [topupStatus, setTopupStatus] = useState<{ onlineTopupEnabled: boolean; provider?: string | null; mode?: string | null; usedPlatformFallback?: boolean; message?: string } | null>(null);
  const [pendingOrder, setPendingOrder] = useState<any | null>(null);
  const [dailyLimitEdit, setDailyLimitEdit] = useState<number | null>(500);
  const [controlsBusy, setControlsBusy] = useState(false);
  const [linkSrn, setLinkSrn] = useState('');
  const [linkPhone, setLinkPhone] = useState('');
  const [linkingBusy, setLinkingBusy] = useState(false);

  const linkMyStudent = async () => {
    if (!linkSrn.trim() || linkPhone.replace(/\D/g, '').length < 10) {
      setErr('Enter your child’s SRN / Student ID and your 10-digit registered parent phone number.');
      return;
    }
    setLinkingBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/portal/link-student', {
        method: 'POST',
        body: JSON.stringify({ student_srn: linkSrn.trim(), guardian_phone: linkPhone.trim() })
      });
      setToast(`Connected to ${res.student.full_name} (${res.student.unique_id})!`);
      await load(false);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLinkingBusy(false);
    }
  };

  const openRazorpaySdkIfLive = (order: any): Promise<{ payment_id: string; signature: string } | null> => {
    return new Promise((resolve) => {
      if (Platform.OS !== 'web' || typeof window === 'undefined' || !order.isLiveApiOrder || order.provider !== 'RAZORPAY') {
        resolve(null);
        return;
      }
      const launch = () => {
        const Rzp = (window as any).Razorpay;
        if (!Rzp) {
          resolve(null);
          return;
        }
        const rzp = new Rzp({
          key: order.keyId,
          amount: order.amountPaise,
          currency: order.currency || 'INR',
          order_id: order.providerOrderId,
          name: 'One Smart ID QR · Student Wallet',
          description: 'Parent m-Wallet Recharge',
          handler: (resp: any) =>
            resolve({ payment_id: resp.razorpay_payment_id, signature: resp.razorpay_signature }),
          modal: { ondismiss: () => resolve(null) }
        });
        rzp.open();
      };
      if ((window as any).Razorpay) {
        launch();
      } else if (typeof document !== 'undefined') {
        const s = document.createElement('script');
        s.src = 'https://checkout.razorpay.com/v1/checkout.js';
        s.onload = launch;
        s.onerror = () => resolve(null);
        document.body.appendChild(s);
      } else {
        resolve(null);
      }
    });
  };

  const addMoneyToWallet = async () => {
    const amt = Number(topupAmount);
    if (!Number.isFinite(amt) || amt <= 0 || amt > 25000) {
      setErr('Enter a top-up amount between ₹1 and ₹25,000.');
      return;
    }
    setTopupBusy(true);
    setErr(null);
    try {
      const created = await apiRequest<any>('/api/v1/wallet/topup/create-order', {
        method: 'POST',
        body: JSON.stringify({ amount_inr: amt })
      });
      const order = created.order;
      if (order?.isLiveApiOrder && order?.provider === 'RAZORPAY' && Platform.OS === 'web') {
        const liveRes = await openRazorpaySdkIfLive(order);
        if (liveRes) {
          const verified = await apiRequest<any>('/api/v1/wallet/topup/verify', {
            method: 'POST',
            body: JSON.stringify({
              order_id: order.providerOrderId,
              payment_id: liveRes.payment_id,
              signature: liveRes.signature
            })
          });
          setToast(`Payment verified! New balance: ₹${(Number(verified.balance_paise) / 100).toFixed(2)}`);
          await load(true);
          return;
        }
      }
      setPendingOrder(order);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setTopupBusy(false);
    }
  };

  const completePendingTestCheckout = async () => {
    if (!pendingOrder) return;
    setTopupBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/wallet/topup/verify', {
        method: 'POST',
        body: JSON.stringify({
          order_id: pendingOrder.providerOrderId,
          payment_id: `pay_test_${Date.now()}`,
          simulate_sandbox_test: true
        })
      });
      setPendingOrder(null);
      setToast(`Wallet recharged cleanly! New balance: ₹${(Number(res.balance_paise) / 100).toFixed(2)}`);
      await load(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setTopupBusy(false);
    }
  };

  const updateWalletControls = async (patch: { frozen?: boolean; daily_limit_inr?: number }) => {
    setControlsBusy(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/portal/wallet/controls', {
        method: 'POST',
        body: JSON.stringify(patch)
      });
      setToast(
        patch.frozen !== undefined
          ? patch.frozen
            ? 'Student m-Wallet FROZEN safely.'
            : 'Student m-Wallet UNFROZEN & ready.'
          : `Daily spend limit updated to ₹${patch.daily_limit_inr}.`
      );
      await load(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setControlsBusy(false);
    }
  };

  const requestPinReset = async () => {
    setPinBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/portal/wallet/request-pin-reset', { method: 'POST', body: '{}' });
      setToast(res.message || 'PIN reset request sent to Admin/Principal.');
      await load(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setPinBusy(false);
    }
  };

  const saveWalletPin = async () => {
    setErr(null);
    if (!/^\d{4,6}$/.test(newPin.trim())) {
      setErr('PIN must be 4 to 6 digits.');
      return;
    }
    if (newPin.trim() !== confirmPin.trim()) {
      setErr('PIN and Confirm PIN do not match.');
      return;
    }
    setPinBusy(true);
    try {
      const viaCode =
        String(via || '').toUpperCase() === 'EMAIL'
          ? 'EMAIL_LINK'
          : String(via || '').toUpperCase() === 'PORTAL'
            ? 'PORTAL_NOTIFICATION'
            : 'PORTAL_DIRECT';
      const res = await apiRequest<any>('/api/v1/portal/wallet/pin', {
        method: 'POST',
        body: JSON.stringify({
          pin: newPin.trim(),
          ...(pinResetToken ? { reset_token: String(pinResetToken), via: viaCode } : { via: viaCode })
        })
      });
      setNewPin('');
      setConfirmPin('');
      setToast(res.message || 'Private m-Wallet PIN updated!');
      await load(true);
    } catch (e: any) {
      setErr(e.message);
      await load(true);
    } finally {
      setPinBusy(false);
    }
  };

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    if (!silent) setErr(null);
    try {
      const stQs = pinResetToken ? `?token=${encodeURIComponent(String(pinResetToken))}` : '';
      const [res, gwSt, resetSt] = await Promise.all([
        apiRequest<any>('/api/v1/portal/me'),
        apiRequest<any>('/api/v1/portal/wallet/topup-status').catch(() => null),
        apiRequest<any>(`/api/v1/portal/wallet/pin-reset-status${stQs}`).catch(() => null)
      ]);
      setData(res);
      if (gwSt) setTopupStatus(gwSt);
      if (resetSt) setPinResetStatus(resetSt);
      if (res?.wallet?.daily_limit_paise !== undefined && !silent) {
        setDailyLimitEdit(Math.round(Number(res.wallet.daily_limit_paise) / 100));
      }
    } catch (e: any) {
      if (!silent) setErr(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [pinResetToken]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load(true);
    }, 8000);
    return () => clearInterval(timer);
  }, [load]);

  const requestPass = async () => {
    if (!data?.person || passReason.trim().length < 3) {
      setErr('Enter a reason for the gate pass request.');
      return;
    }
    if (passReasonCategory === 'OTHER' && !otherPassType.trim()) {
      setErr('Please specify the custom reason category for "Others".');
      return;
    }
    try {
      const today = new Date().toISOString().slice(0, 10);
      const timingLabel = exitTiming === 'HALF_DAY' ? 'Half Day' : 'Early Exit';
      const reasonMeta = PARENT_PASS_REASONS.find((r) => r.key === passReasonCategory) ?? PARENT_PASS_REASONS[0];
      const categoryLabel = passReasonCategory === 'OTHER' ? otherPassType.trim() : reasonMeta.label;
      await apiRequest('/api/v1/gate-passes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: data.person.institution_id,
          person_id: data.person.id,
          pass_type: reasonMeta.apiType,
          other_reason: `${timingLabel} · ${categoryLabel}`,
          reason: `[${timingLabel} - ${categoryLabel}] ${passReason.trim()}`,
          requested_exit_at: new Date(`${today}T${passTime}:00`).toISOString()
        })
      });
      setPassReason('');
      setOtherPassType('');
      setToast('Gate pass request sent to Class Teacher & Principal');
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <AppShell
      title="Parent & Student Portal"
      subtitle={`Signed in as ${user?.fullName ?? ''} · Attendance, gate passes, wallet, bus logs & notices`}
      headerRight={<Button label="Refresh" variant="outline" onPress={() => load(false)} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {loading ? (
        <LoadingView label="Loading student portal..." />
      ) : !data?.linked ? (
        <Card style={{ gap: 12, borderColor: '#F59E0B', borderWidth: 1.5 }}>
          <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747' }}>
            Connect Your Child&apos;s Student Profile
          </Text>
          <Text style={{ fontSize: 13.5, color: '#334155', lineHeight: 20 }}>
            Your login isn&apos;t connected to a student yet. Connect in either of these 2 easy ways:
          </Text>
          <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', gap: 6 }}>
            <Text style={{ fontWeight: '800', color: '#0F766E', fontSize: 13 }}>
              Option 1 — Connect Instantly Right Here (Recommended)
            </Text>
            <Text style={{ fontSize: 12, color: '#334155' }}>
              Enter your child&apos;s Student SRN / ID and the exact mobile number registered during Student Admission.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
              <View style={{ flex: 1, minWidth: 160 }}>
                <FormField label="Student SRN / ID" required value={linkSrn} onChangeText={setLinkSrn} placeholder="e.g. SRN20260001" />
              </View>
              <View style={{ flex: 1, minWidth: 160 }}>
                <PhoneField label="Registered Parent Phone" required value={linkPhone} onChangeDigits={setLinkPhone} placeholder="9876543210" />
              </View>
            </View>
            <Button label="Connect My Student Profile" variant="accent" loading={linkingBusy} onPress={linkMyStudent} />
          </View>
          <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', gap: 3 }}>
            <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13 }}>
              Option 2 — Ask Your School / College Office
            </Text>
            <Text style={{ fontSize: 12, color: '#475569', lineHeight: 18 }}>
              1. Admin opens <Text style={{ fontWeight: '800' }}>Student Admissions</Text> and confirms your phone number matches the student record.{'\n'}
              2. Refresh this page after they save — your child&apos;s attendance, bus map &amp; wallet will appear automatically.
            </Text>
          </View>
        </Card>
      ) : (
        <View style={{ gap: 14 }}>
          <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
            <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', letterSpacing: 1 }}>LINKED STUDENT</Text>
            <Text style={{ fontSize: 22, fontWeight: '900', color: '#0F2747', marginTop: 2 }}>{data.person.full_name}</Text>
            <Text style={{ fontSize: 13, color: '#475569', marginTop: 2 }}>
              ID: {data.person.unique_id} · Class: {data.person.class_name || '—'}{data.person.section ? `-${data.person.section}` : ''} · Blood: {data.person.blood_group || '—'}
            </Text>
            {data.wallet ? (
              <View style={{ marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Badge
                  label={`m-Wallet Balance: ₹${(Number(data.wallet.balance_paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  color="#166534"
                />
                <Badge
                  label={data.wallet.has_pin ? '🔒 Private PIN Set' : 'No PIN Set'}
                  color={data.wallet.has_pin ? '#0F2747' : '#64748B'}
                />
                {data.wallet.is_locked ? (
                  <Badge label="WALLET LOCKED (3 WRONG PINs)" color="#DC2626" />
                ) : data.wallet.status === 'frozen' || data.wallet.is_active === false ? (
                  <Badge label="CARD FROZEN" color="#D97706" />
                ) : null}
                {data.wallet.pin_reset_required ? (
                  <Badge label="PIN RESET REQUIRED" color="#DC2626" />
                ) : null}
              </View>
            ) : null}
          </Card>

          {/* Private Parent/Student PIN Set / Reset Card */}
          {data.wallet ? (
            <Card style={data.wallet.pin_reset_required || data.wallet.is_locked ? { borderColor: '#DC2626', borderWidth: 2 } : undefined}>
              <Text style={styles.secTitle}>🔒 Private Student m-Wallet PIN</Text>
              {pinResetStatus?.status === 'ALREADY_RESET' && pinResetStatus?.message ? (
                <View style={{ marginBottom: 8 }}>
                  <Banner tone="success" message={pinResetStatus.message} />
                </View>
              ) : pinResetStatus?.status === 'EXPIRED' && pinResetStatus?.message ? (
                <View style={{ marginBottom: 8 }}>
                  <Banner tone="warning" message={pinResetStatus.message} />
                </View>
              ) : null}
              <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 8 }}>
                {data.wallet.is_locked
                  ? '🚨 Locked after 3 consecutive wrong PIN attempts. Set a fresh PIN below to unlock your child’s card safely.'
                  : data.wallet.pin_reset_required
                    ? '⚠️ An Admin/Principal sent a PIN Reset request to your Email & Portal Notification. Enter your new 4–6 digit PIN below to complete it.'
                    : 'Only you and your linked student can set or reset this PIN. Staff and Vendors can NEVER view your PIN.'}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 140 }}>
                  <FormField
                    label="New PIN (4–6 digits)"
                    autoComplete="new-password"
                    secureTextEntry
                    keyboardType="numeric"
                    value={newPin}
                    onChangeText={(v) => setNewPin(v.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••"
                  />
                </View>
                <View style={{ flex: 1, minWidth: 140 }}>
                  <FormField
                    label="Confirm PIN"
                    autoComplete="new-password"
                    secureTextEntry
                    keyboardType="numeric"
                    value={confirmPin}
                    onChangeText={(v) => setConfirmPin(v.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••"
                  />
                </View>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Button
                  label={data.wallet.has_pin ? 'Reset My Private PIN' : 'Set My Private PIN'}
                  variant="primary"
                  loading={pinBusy}
                  onPress={saveWalletPin}
                />
                <Button
                  label="Request PIN Reset Notice"
                  variant="outline"
                  loading={pinBusy}
                  onPress={requestPinReset}
                />
              </View>
            </Card>
          ) : null}

          {/* Parent Wallet Top-Up & Safety Controls Card */}
          {data.wallet ? (
            <Card>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <Text style={[styles.secTitle, { marginBottom: 0 }]}>💳 Add Money &amp; Card Controls</Text>
                <Button
                  label={data.wallet.status === 'frozen' || data.wallet.is_active === false ? 'Unfreeze Card ✓' : 'Freeze Card 🔒'}
                  variant={data.wallet.status === 'frozen' || data.wallet.is_active === false ? 'accent' : 'danger'}
                  loading={controlsBusy}
                  onPress={() => void updateWalletControls({ frozen: !(data.wallet.status === 'frozen' || data.wallet.is_active === false) })}
                />
              </View>

              {topupStatus && !topupStatus.onlineTopupEnabled ? (
                <Banner
                  tone="info"
                  message="Online top-ups are currently being configured by your institution. Ask your school office once Payment Gateway setup is completed."
                />
              ) : (
                <>
                  <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 8 }}>
                    Verified checkout via {topupStatus?.provider || 'Institution Gateway'} ({topupStatus?.usedPlatformFallback ? 'Platform Managed Test Mode' : topupStatus?.mode || 'Direct'}).
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {['100', '200', '500', '1000'].map((preset) => (
                      <Pressable
                        key={preset}
                        onPress={() => setTopupAmount(preset)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: topupAmount === preset ? '#0D9488' : '#CBD5E1',
                          backgroundColor: topupAmount === preset ? '#F0FDFA' : '#FFFFFF'
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: topupAmount === preset ? '#0F766E' : '#334155' }}>
                          + ₹{preset}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                    <View style={{ width: 200 }}>
                      <FormField
                        label="Top-Up Amount (₹)"
                        keyboardType="numeric"
                        value={topupAmount}
                        onChangeText={(v) => setTopupAmount(v.replace(/[^0-9.]/g, ''))}
                        placeholder="500"
                      />
                    </View>
                    <View style={{ marginBottom: 12 }}>
                      <Button label="Add Money Now →" variant="accent" loading={topupBusy} onPress={addMoneyToWallet} />
                    </View>
                  </View>
                </>
              )}

              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0', flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                <View style={{ width: 200 }}>
                  <NumberField label="Daily Canteen Limit (₹)" value={dailyLimitEdit} onChange={setDailyLimitEdit} />
                </View>
                <View style={{ marginBottom: 12 }}>
                  <Button
                    label="Update Daily Limit"
                    variant="outline"
                    loading={controlsBusy}
                    onPress={() => {
                      if (dailyLimitEdit !== null && dailyLimitEdit >= 0) {
                        void updateWalletControls({ daily_limit_inr: dailyLimitEdit });
                      }
                    }}
                  />
                </View>
              </View>
            </Card>
          ) : null}

          {/* Request Gate Pass */}
          {hasPermission('passes.request') ? (
            <Card>
              <Text style={styles.secTitle}>Request Early Exit / Half-Day Gate Pass</Text>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Exit Timing</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                {PARENT_EXIT_TIMINGS.map((t) => {
                  const active = exitTiming === t.key;
                  return (
                    <Pressable
                      key={t.key}
                      onPress={() => setExitTiming(t.key)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: active ? '#0F2747' : '#CBD5E1',
                        backgroundColor: active ? '#0F2747' : '#FFFFFF'
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {t.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>Reason Category</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {PARENT_PASS_REASONS.map((r) => {
                  const active = passReasonCategory === r.key;
                  return (
                    <Pressable
                      key={r.key}
                      onPress={() => setPassReasonCategory(r.key)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: active ? '#0F2747' : '#CBD5E1',
                        backgroundColor: active ? '#0F2747' : '#FFFFFF'
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {r.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {passReasonCategory === 'OTHER' ? (
                <FormField label="Specify Other Reason Category" required value={otherPassType} onChangeText={setOtherPassType} placeholder="e.g. Sports meet, family pickup" />
              ) : null}
              <FormField label="Reason" required value={passReason} onChangeText={setPassReason} placeholder="e.g. Family function / clinic visit" />
              <ClockTimePicker label="Requested Exit Time" value={passTime} onChange={setPassTime} />
              <Button label="Submit Gate Pass Request" variant="accent" onPress={requestPass} />
            </Card>
          ) : null}

          {/* Live School Bus GPS Tracker */}
          {(data.busRoutes ?? []).length > 0 ? (
            <Card>
              <Text style={styles.secTitle}>🚌 Live School Bus Tracking ({data.busRoutes.length})</Text>
              {data.busRoutes.map((rt: any) => (
                <View key={rt.id} style={styles.rowItem}>
                  <View style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <View style={{ flex: 1, minWidth: 180 }}>
                      <Text style={{ fontWeight: '800', color: '#0F172A' }}>{rt.route_code} — {rt.route_name}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                        Vehicle: {rt.vehicle_number || '—'} · Driver: {rt.driver_name || '—'} {rt.driver_phone ? `(${rt.driver_phone})` : ''}
                      </Text>
                    </View>
                    <Badge
                      label={rt.status === 'DELAYED' ? `Delayed ${rt.delay_minutes}m` : formatStatusLabel(rt.status)}
                      color={rt.status === 'DELAYED' ? '#DC2626' : '#166534'}
                    />
                  </View>
                  <LiveBusMap
                    routeCode={rt.route_code}
                    routeName={rt.route_name}
                    lat={rt.last_lat}
                    lng={rt.last_lng}
                    speedKmph={rt.last_speed_kmph}
                    updatedAt={rt.gps_updated_at}
                    isLive={Boolean(rt.gps_sharing_active)}
                    height={190}
                  />
                </View>
              ))}
            </Card>
          ) : null}

          {/* Recent Attendance */}
          <Card>
            <Text style={styles.secTitle}>Recent Attendance ({data.attendance.length})</Text>
            {data.attendance.length === 0 ? (
              <Text style={styles.empty}>No gate scans recorded yet.</Text>
            ) : (
              data.attendance.slice(0, 14).map((a: any) => (
                <View key={a.date} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>{formatDate(a.date)}</Text>
                    <Text style={{ fontSize: 12, color: '#64748B' }}>
                      In: {a.first_entry_at ? new Date(a.first_entry_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'} · Out:{' '}
                      {a.last_exit_at ? new Date(a.last_exit_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}
                    </Text>
                  </View>
                  <Badge
                    label={formatStatusLabel(a.status)}
                    color={a.status === 'LATE' ? '#C2410C' : a.status === 'ABSENT' ? '#B91C1C' : '#166534'}
                  />
                </View>
              ))
            )}
          </Card>

          {/* Gate Pass Status */}
          <Card>
            <Text style={styles.secTitle}>Gate Pass Requests ({data.passes.length})</Text>
            {data.passes.length === 0 ? (
              <Text style={styles.empty}>No gate passes requested yet.</Text>
            ) : (
              data.passes.map((p: any) => (
                <View key={p.id} style={styles.rowItem}>
                  <View style={{ flex: 1, minWidth: 170 }}>
                    <Text style={{ fontWeight: '700', color: '#0F172A' }}>
                      {p.pass_type === 'OTHER' && p.other_reason ? `Other (${p.other_reason})` : formatStatusLabel(p.pass_type)} — {p.reason}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      {formatDate(p.created_at)}
                      {p.scheduled_exit_at
                        ? ` · 🕒 Principal Scheduled Pickup: ${new Date(p.scheduled_exit_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}`
                        : ''}
                    </Text>
                  </View>
                  <Badge label={formatStatusLabel(p.status)} color={p.status === 'APPROVED' ? '#166534' : '#D97706'} />
                </View>
              ))
            )}
          </Card>

          {/* Recent m-Wallet Activity */}
          {(data.walletTxns ?? []).length > 0 ? (
            <Card>
              <Text style={styles.secTitle}>Recent m-Wallet Activity ({data.walletTxns.length})</Text>
              {data.walletTxns.slice(0, 20).map((t: any, idx: number) => {
                const isCredit = t.txn_type === 'TOP_UP' || t.txn_type === 'REFUND';
                const status = t.status || 'SUCCESS';
                const statusColor = status === 'FAILED' ? '#DC2626' : status === 'REFUNDED' ? '#2563EB' : '#16A34A';
                const timeLabel = t.created_at
                  ? new Date(t.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                  : '';
                return (
                  <View key={idx} style={styles.rowItem}>
                    <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                          {t.shop_label || formatStatusLabel(t.txn_type)}
                          {t.meal_slot ? ` (${formatStatusLabel(t.meal_slot)})` : ''}
                        </Text>
                        <Badge label={status} color={statusColor} />
                      </View>
                      <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                        {formatDate(t.txn_date || t.created_at)}{timeLabel ? ` · ${timeLabel}` : ''} · Bal: ₹{(Number(t.balance_after_paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        {t.reference_note ? ` · ${t.reference_note}` : ''}
                      </Text>
                    </View>
                    <Text style={{ fontWeight: '900', fontSize: 14.5, color: status === 'FAILED' ? '#94A3B8' : isCredit ? '#166534' : '#B91C1C' }}>
                      {status === 'FAILED' ? '' : isCredit ? '+' : '-'}₹{(Number(t.amount_paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </Text>
                  </View>
                );
              })}
            </Card>
          ) : null}

          {/* Bus Boardings */}
          {data.busLogs.length > 0 ? (
            <Card>
              <Text style={styles.secTitle}>Bus Boarding Logs ({data.busLogs.length})</Text>
              {data.busLogs.map((b: any, idx: number) => (
                <View key={idx} style={styles.rowItem}>
                  <Text style={{ fontWeight: '700', color: '#0F172A', flex: 1 }}>
                    {formatDate(b.log_date)} · {b.route_code} ({b.stop_name || 'Stop'})
                  </Text>
                  <Badge label={formatStatusLabel(b.direction)} color="#0D9488" />
                </View>
              ))}
            </Card>
          ) : null}

          {/* Notices */}
          <Card>
            <Text style={styles.secTitle}>School Notices ({data.notices.length})</Text>
            {data.notices.length === 0 ? (
              <Text style={styles.empty}>No notices published yet.</Text>
            ) : (
              data.notices.map((n: any) => (
                <View key={n.id} style={styles.rowItem}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '800', color: '#0F172A' }}>{n.title}</Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>{n.body}</Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>{formatDate(n.created_at)}</Text>
                  </View>
                </View>
              ))
            )}
          </Card>
        </View>
      )}
      <Modal visible={Boolean(pendingOrder)} transparent animationType="fade" onRequestClose={() => setPendingOrder(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 4 }}>
              Complete Gateway Top-Up ({pendingOrder?.provider})
            </Text>
            <Text style={{ fontSize: 13, color: '#475569', marginBottom: 10 }}>
              Order ID: {pendingOrder?.providerOrderId} · Amount: ₹{((Number(pendingOrder?.amountPaise ?? 0)) / 100).toFixed(2)}
            </Text>
            <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 12 }}>
              In Test / Fallback mode, confirm below to run cryptographic HMAC-SHA256 signature verification and credit your child&apos;s m-Wallet atomically.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button label="Verify Signature & Credit Wallet" variant="accent" loading={topupBusy} onPress={completePendingTestCheckout} />
              <Button label="Cancel" variant="outline" onPress={() => setPendingOrder(null)} />
            </View>
          </View>
        </View>
      </Modal>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  empty: { color: '#64748B', fontSize: 13 },
  rowItem: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderColor: '#E2E8F0'
  },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.65)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  modalCard: { width: '100%', maxWidth: 440, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 18 }
});
