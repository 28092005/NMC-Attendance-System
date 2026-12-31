import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { LiveBusMap } from '@/components/LiveBusMap';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { formatDate, formatStatusLabel } from '@/utils/format';

const PARENT_PASS_TYPES = ['EARLY_EXIT', 'HALF_DAY', 'MEDICAL', 'EMERGENCY', 'OTHER'] as const;

export default function ParentStudentPortalScreen() {
  const { user, hasPermission } = useAuth();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [passType, setPassType] = useState<(typeof PARENT_PASS_TYPES)[number]>('EARLY_EXIT');
  const [otherPassType, setOtherPassType] = useState('');
  const [passReason, setPassReason] = useState('');
  const [passTime, setPassTime] = useState('14:00');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [topupAmount, setTopupAmount] = useState('500');
  const [topupBusy, setTopupBusy] = useState(false);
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

  const addMoneyToWallet = async () => {
    const amt = Number(topupAmount);
    if (!Number.isFinite(amt) || amt <= 0 || amt > 25000) {
      setErr('Enter a top-up amount between ₹1 and ₹25,000.');
      return;
    }
    setTopupBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/portal/wallet/topup', {
        method: 'POST',
        body: JSON.stringify({ amount_inr: amt, reference_note: 'Parent Portal Top-Up' })
      });
      setToast(`Added ₹${amt.toFixed(2)}! New balance: ₹${(Number(res.balance_paise) / 100).toFixed(2)}`);
      await load(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setTopupBusy(false);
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
      const res = await apiRequest<any>('/api/v1/portal/wallet/pin', {
        method: 'POST',
        body: JSON.stringify({ pin: newPin.trim() })
      });
      setNewPin('');
      setConfirmPin('');
      setToast(res.message || 'Private m-Wallet PIN updated!');
      await load(true);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setPinBusy(false);
    }
  };

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    if (!silent) setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/portal/me');
      setData(res);
    } catch (e: any) {
      if (!silent) setErr(e.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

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
    if (passType === 'OTHER' && !otherPassType.trim()) {
      setErr('Please specify the custom reason type for "Others".');
      return;
    }
    try {
      const today = new Date().toISOString().slice(0, 10);
      await apiRequest('/api/v1/gate-passes', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: data.person.institution_id,
          person_id: data.person.id,
          pass_type: passType,
          other_reason: passType === 'OTHER' ? otherPassType.trim() : null,
          reason: passReason.trim(),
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
                {data.wallet.pin_reset_required ? (
                  <Badge label="PIN RESET REQUIRED" color="#DC2626" />
                ) : null}
              </View>
            ) : null}
          </Card>

          {/* Private Parent/Student PIN Set / Reset Card */}
          {data.wallet ? (
            <Card style={data.wallet.pin_reset_required ? { borderColor: '#DC2626', borderWidth: 2 } : undefined}>
              <Text style={styles.secTitle}>🔒 Private Student m-Wallet PIN</Text>
              <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 8 }}>
                {data.wallet.pin_reset_required
                  ? '⚠️ An Admin/Principal requested that you reset your student m-Wallet PIN below.'
                  : 'Only you and your linked student can set or reset this PIN. Admins, Principals, Teachers, and Mess Staff can NEVER view your PIN.'}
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

          {/* Parent Wallet Top-Up Card */}
          {data.wallet ? (
            <Card>
              <Text style={styles.secTitle}>💳 Add Money to Student Wallet</Text>
              <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 8 }}>
                Top up your child&apos;s balance for Mess, Canteen, Book Stall &amp; campus shops. You will receive instant status alerts for every payment or refund.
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
                    label="Amount (₹)"
                    keyboardType="numeric"
                    value={topupAmount}
                    onChangeText={(v) => setTopupAmount(v.replace(/[^0-9.]/g, ''))}
                    placeholder="500"
                  />
                </View>
                <View style={{ marginBottom: 12 }}>
                  <Button label="Add Money Now" variant="accent" loading={topupBusy} onPress={addMoneyToWallet} />
                </View>
              </View>
            </Card>
          ) : null}

          {/* Request Gate Pass */}
          {hasPermission('passes.request') ? (
            <Card>
              <Text style={styles.secTitle}>Request Early Exit / Half-Day Gate Pass</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {PARENT_PASS_TYPES.map((t) => {
                  const active = passType === t;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => setPassType(t)}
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
                        {t === 'OTHER' ? 'Others' : formatStatusLabel(t)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {passType === 'OTHER' ? (
                <FormField label="Specify Other Type" required value={otherPassType} onChangeText={setOtherPassType} placeholder="e.g. Sports meet, family pickup" />
              ) : null}
              <FormField label="Reason" required value={passReason} onChangeText={setPassReason} placeholder="e.g. Family function / clinic visit" />
              <FormField label="Requested Exit Time (HH:MM 24h)" value={passTime} onChangeText={setPassTime} />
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
  }
});
