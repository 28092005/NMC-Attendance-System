import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { formatDate, formatNumber, formatStatusLabel } from '@/utils/format';

const SHOPS = [
  { key: 'MESS_CHARGE', label: '🍽 Mess', defaultShop: 'Campus Mess' },
  { key: 'CANTEEN_CHARGE', label: '☕ Canteen', defaultShop: 'Campus Canteen' },
  { key: 'SHOP_CHARGE', label: '📚 Book Stall', defaultShop: 'Book Stall' },
  { key: 'OTHER_SHOP', label: '🏪 Other Shop', defaultShop: 'Campus Store' }
] as const;

const MEAL_SLOTS = ['BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER'] as const;

function formatInr(paise: number | string | null | undefined, decimals = 2): string {
  const val = Number(paise ?? 0) / 100;
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

export default function WalletMessScreen() {
  const { user, activeInstitution, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const transactYRef = useRef<number>(0);

  const isAdminOversight = Boolean(user?.isTenantAdmin);
  const isVendor = !isAdminOversight && (hasPermission('scanner.mess') || hasPermission('scanner.canteen') || hasPermission('scanner.bus'));
  const canSetLimit = hasPermission('users.manage') || hasPermission('attendance.unlock') || isAdminOversight;

  const [wallets, setWallets] = useState<any[]>([]);
  const [txns, setTxns] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ status: 'SUCCESS' | 'REFUNDED' | 'FAILED'; title: string; detail: string } | null>(null);

  // Vendor POS form (zero hardcoded prices!)
  const [shopKey, setShopKey] = useState<(typeof SHOPS)[number]['key']>('CANTEEN_CHARGE');
  const [customShopName, setCustomShopName] = useState('');
  const [mealSlot, setMealSlot] = useState<(typeof MEAL_SLOTS)[number]>('LUNCH');
  const [amount, setAmount] = useState<number | null>(null);
  const [studentPin, setStudentPin] = useState('');
  const [note, setNote] = useState('');
  const [newLimitInr, setNewLimitInr] = useState<number | null>(500);

  // Flexible Mess Meal Plan configuration
  const [showMealPlanPanel, setShowMealPlanPanel] = useState(false);
  const [mealPlan, setMealPlan] = useState({
    name: 'Standard Meal Plan',
    meals_per_day: 3,
    breakfast_limit: 1,
    lunch_limit: 1,
    snacks_limit: 2,
    dinner_limit: 1,
    monthly_limit: 0,
    allow_overage_to_wallet: true
  });

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id });
      const [wRes, tRes, mpRes] = await Promise.all([
        apiRequest<any>(`/api/v1/wallets?${qs.toString()}`),
        apiRequest<any>(`/api/v1/wallets/transactions?institutionId=${encodeURIComponent(activeInstitution.id)}&limit=50`),
        apiRequest<any>(`/api/v1/mess-meal-plans?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => null)
      ]);
      setWallets(wRes.items ?? []);
      setTxns(tRes.items ?? []);
      if (mpRes?.plan) {
        setMealPlan({
          name: mpRes.plan.name || 'Standard Meal Plan',
          meals_per_day: Number(mpRes.plan.meals_per_day ?? 3),
          breakfast_limit: Number(mpRes.plan.breakfast_limit ?? 1),
          lunch_limit: Number(mpRes.plan.lunch_limit ?? 1),
          snacks_limit: Number(mpRes.plan.snacks_limit ?? 2),
          dinner_limit: Number(mpRes.plan.dinner_limit ?? 1),
          monthly_limit: Number(mpRes.plan.monthly_limit ?? 0),
          allow_overage_to_wallet: mpRes.plan.allow_overage_to_wallet !== false
        });
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Real-time WebSocket updates for wallet.tx.created / wallet.balance.updated / wallet.status.changed
  useEffect(() => {
    if (!lastWsEvent) return;
    if (
      lastWsEvent.type === 'wallet.tx.created' ||
      lastWsEvent.type === 'wallet.balance.updated' ||
      lastWsEvent.type === 'wallet.status.changed'
    ) {
      void loadAll();
    }
  }, [lastWsEvent?.timestamp]);

  // Properly filter wallet list live: match name prefix / word-start FIRST (never match single "s" inside "SRN...")
  const filteredWallets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return wallets;
    const hasDigit = /\d/.test(q);
    return wallets
      .filter((w) => {
        const name = String(w.full_name ?? '').toLowerCase();
        const uid = String(w.unique_id ?? '').toLowerCase();
        if (name.startsWith(q) || name.includes(` ${q}`)) return true;
        if (hasDigit || q.length >= 3) return uid.startsWith(q) || uid.includes(q);
        return false;
      })
      .sort((a, b) => {
        const aStarts = String(a.full_name ?? '').toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = String(b.full_name ?? '').toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return String(a.full_name ?? '').localeCompare(String(b.full_name ?? ''));
      });
  }, [wallets, search]);

  const fetchSuggestions = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      const q = query.trim().toLowerCase();
      const hasDigit = /\d/.test(q);
      return wallets
        .filter((w) => {
          const name = String(w.full_name ?? '').toLowerCase();
          const uid = String(w.unique_id ?? '').toLowerCase();
          if (name.startsWith(q) || name.includes(` ${q}`)) return true;
          if (hasDigit || q.length >= 3) return uid.startsWith(q) || uid.includes(q);
          return false;
        })
        .sort((a, b) => {
          const aS = String(a.full_name ?? '').toLowerCase().startsWith(q) ? 0 : 1;
          const bS = String(b.full_name ?? '').toLowerCase().startsWith(q) ? 0 : 1;
          return aS - bS || String(a.full_name ?? '').localeCompare(String(b.full_name ?? ''));
        })
        .slice(0, 10)
        .map((w) => ({
          id: w.person_id,
          title: w.full_name,
          subtitle: `${w.unique_id} · ${formatStatusLabel(w.person_type)}${w.class_name ? ` · ${w.class_name}` : ''}`,
          badge: w.has_pin ? `🔒 ₹${(Number(w.balance_paise) / 100).toFixed(0)}` : `No PIN · ₹${(Number(w.balance_paise) / 100).toFixed(0)}`,
          raw: w
        }));
    },
    [wallets]
  );

  const selected = useMemo(
    () => wallets.find((w) => w.person_id === selectedId) ?? null,
    [wallets, selectedId]
  );

  const scrollToTransact = () => {
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, transactYRef.current - 12), animated: true });
    }, 100);
  };

  const selectPerson = (w: any) => {
    setSelectedId(w.person_id);
    setNewLimitInr(Math.round(Number(w.daily_limit_paise ?? 50000) / 100));
    setStudentPin('');
    setErr(null);
    setReceipt(null);
    scrollToTransact();
  };

  const resolveQr = async () => {
    if (!activeInstitution || !qrInput.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const found = await apiRequest<any>('/api/v1/wallets/resolve-qr', {
        method: 'POST',
        body: JSON.stringify({ institution_id: activeInstitution.id, qr_text: qrInput.trim() })
      });
      setQrInput('');
      setWallets((cur) => (cur.some((w) => w.person_id === found.person_id) ? cur : [found, ...cur]));
      selectPerson(found);
      setToast(`Wallet opened: ${found.full_name}`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const submitTxn = async (isRefund: boolean) => {
    if (!activeInstitution || !selected) return;
    if (!amount || amount <= 0) {
      setErr('Enter a valid amount greater than ₹0.');
      return;
    }
    if (!isRefund && !selected.has_pin) {
      setErr('Parent must set a private secret PIN in the Parent Portal before student can pay.');
      return;
    }
    if (!isRefund && !/^\d{4,6}$/.test(studentPin.trim())) {
      setErr('Hand phone to student to enter their 4–6 digit secret PIN.');
      return;
    }

    const shopMeta = SHOPS.find((s) => s.key === shopKey)!;
    const txnType = isRefund
      ? 'REFUND'
      : shopKey === 'MESS_CHARGE'
        ? 'MESS_CHARGE'
        : shopKey === 'CANTEEN_CHARGE'
          ? 'CANTEEN_CHARGE'
          : 'SHOP_CHARGE';
    const shopLabel =
      shopKey === 'OTHER_SHOP' && customShopName.trim()
        ? customShopName.trim()
        : shopMeta.defaultShop;

    setBusy(true);
    setErr(null);
    setReceipt(null);
    try {
      const res = await apiRequest<any>('/api/v1/wallets/transact', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selected.person_id,
          txn_type: txnType,
          amount_inr: amount,
          meal_slot: txnType === 'MESS_CHARGE' ? mealSlot : null,
          shop_label: shopLabel,
          pin: isRefund ? undefined : studentPin.trim(),
          reference_note: note.trim() || undefined
        })
      });
      const bal = formatInr(res.balance_paise);
      setReceipt({
        status: isRefund ? 'REFUNDED' : 'SUCCESS',
        title: isRefund
          ? `REFUNDED ₹${amount.toFixed(2)} to ${selected.full_name}`
          : `PAYMENT SUCCESS — ₹${amount.toFixed(2)} deducted`,
        detail: `${shopLabel} · New Balance: ${bal} · Parent notified automatically via 🔔 Bell.`
      });
      setStudentPin('');
      setAmount(null);
      setNote('');
      await loadAll();
    } catch (e: any) {
      const msg = e instanceof ApiError ? e.message : 'Transaction failed';
      setReceipt({
        status: 'FAILED',
        title: `PAYMENT FAILED — ${e?.code || 'ERROR'}`,
        detail: `${msg} · Status logged and Parent notified.`
      });
      setErr(msg);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const saveDailyLimit = async () => {
    if (!activeInstitution || !selected || newLimitInr === null) return;
    setBusy(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/wallets/set-pin', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selected.person_id,
          daily_limit_inr: newLimitInr
        })
      });
      setToast(`Daily canteen limit updated to ₹${formatNumber(newLimitInr)}`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const forcePinReset = async () => {
    if (!activeInstitution || !selected) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/wallets/${selected.person_id}/force-pin-reset`, {
        method: 'POST',
        body: JSON.stringify({ institution_id: activeInstitution.id })
      });
      setToast(res.message || 'PIN reset flag sent to Parent Portal.');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveMealPlan = async () => {
    if (!activeInstitution) return;
    setBusy(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/mess-meal-plans', {
        method: 'PUT',
        body: JSON.stringify({ institution_id: activeInstitution.id, ...mealPlan })
      });
      setToast(`Meal plan saved (${mealPlan.meals_per_day} meals/day)`);
      setShowMealPlanPanel(false);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      scrollRef={scrollRef}
      title="m-Wallet, Mess, Canteen & Shops"
      subtitle="Scan Student ID QR → Student enters secret PIN → Enter amount → Instant receipt & Parent notification"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {hasPermission('scanner.mess') || canSetLimit ? (
            <Button
              label={showMealPlanPanel ? 'Close Meal Plan' : `🍽 Meal Plan (${mealPlan.meals_per_day}/day)`}
              variant="outline"
              onPress={() => setShowMealPlanPanel((v) => !v)}
            />
          ) : null}
          <Button label="Refresh" variant="outline" onPress={loadAll} />
        </View>
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}
      {isAdminOversight ? (
        <Banner
          tone="info"
          message="Admin Oversight Mode: You can view all wallet balances, transactions, daily canteen limits, and request Parent PIN Resets. To prevent misuse, Admins cannot deduct, refund, send money, or view/set student PINs."
        />
      ) : null}

      <View style={{ gap: 14 }}>
        {showMealPlanPanel ? (
          <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
            <Text style={styles.secTitle}>🍽 Flexible Mess Meal Plan</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 120 }}><NumberField label="Meals / Day" value={mealPlan.meals_per_day} onChange={(v) => setMealPlan((p) => ({ ...p, meals_per_day: Math.max(0, Math.round(v ?? 0)) }))} /></View>
              <View style={{ flex: 1, minWidth: 110 }}><NumberField label="Breakfast" value={mealPlan.breakfast_limit} onChange={(v) => setMealPlan((p) => ({ ...p, breakfast_limit: Math.max(0, Math.round(v ?? 0)) }))} /></View>
              <View style={{ flex: 1, minWidth: 110 }}><NumberField label="Lunch" value={mealPlan.lunch_limit} onChange={(v) => setMealPlan((p) => ({ ...p, lunch_limit: Math.max(0, Math.round(v ?? 0)) }))} /></View>
              <View style={{ flex: 1, minWidth: 110 }}><NumberField label="Snacks" value={mealPlan.snacks_limit} onChange={(v) => setMealPlan((p) => ({ ...p, snacks_limit: Math.max(0, Math.round(v ?? 0)) }))} /></View>
              <View style={{ flex: 1, minWidth: 110 }}><NumberField label="Dinner" value={mealPlan.dinner_limit} onChange={(v) => setMealPlan((p) => ({ ...p, dinner_limit: Math.max(0, Math.round(v ?? 0)) }))} /></View>
            </View>
            <Button label="Save Meal Plan" variant="primary" loading={busy} onPress={saveMealPlan} />
          </Card>
        ) : null}

        {/* Step 1: Scan Student QR or Instant Search */}
        <Card style={{ overflow: 'visible' as any, zIndex: 40 }}>
          <Text style={styles.secTitle}>1. Identify Student Wallet (Scan QR or Search)</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
            <View style={{ flex: 1, minWidth: 220 }}>
              <Text style={styles.inputLbl}>Scan Student ID QR / Enter SRN</Text>
              <TextInput
                value={qrInput}
                onChangeText={setQrInput}
                placeholder="Scan QR with handheld/phone scanner or enter SRN..."
                placeholderTextColor="#94A3B8"
                onSubmitEditing={resolveQr}
                style={styles.qrInput}
              />
            </View>
            <Button label="Open Wallet from QR" variant="primary" loading={busy} onPress={resolveQr} />
          </View>

          <TypeaheadSearch
            label="Instant Search by Name or SRN"
            value={search}
            onChangeText={setSearch}
            onFetch={fetchSuggestions}
            onSelect={(item) => {
              setSearch(item.title);
              if (item.raw) selectPerson(item.raw);
            }}
            placeholder="Type any letter (e.g. A, S) or SRN..."
          />

          <View style={{ gap: 6, marginTop: 12 }}>
            {loading ? (
              <LoadingView />
            ) : filteredWallets.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No matching wallets found for &quot;{search}&quot;.</Text>
            ) : (
              filteredWallets.slice(0, 12).map((w) => {
                const bal = Number(w.balance_paise) / 100;
                const active = selectedId === w.person_id;
                return (
                  <Pressable
                    key={w.person_id}
                    onPress={() => selectPerson(w)}
                    style={[styles.walletRow, active && { borderColor: theme.accent, backgroundColor: '#F0FDFA', borderWidth: 2 }]}
                  >
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={{ fontWeight: '800', color: '#0F172A' }}>{w.full_name}</Text>
                      <Text style={{ fontSize: 12, color: '#64748B' }}>
                        {w.unique_id} · {formatStatusLabel(w.person_type)} {w.class_name ? `· ${w.class_name}` : ''}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      <Badge label={w.has_pin ? '🔒 PIN Ready' : 'No PIN (Parent must set)'} color={w.has_pin ? '#0F2747' : '#D97706'} />
                      <Badge label={`₹${formatNumber(bal.toFixed(2))}`} color={bal <= 0 ? '#DC2626' : '#166534'} />
                    </View>
                  </Pressable>
                );
              })
            )}
          </View>
        </Card>

        {/* Step 2: Live POS Payment / Refund / Admin Oversight */}
        {selected ? (
          <View
            onLayout={(e) => {
              transactYRef.current = e.nativeEvent.layout.y;
            }}
          >
            <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={styles.secTitle}>2. {selected.full_name} ({selected.unique_id})</Text>
                  <Text style={{ fontSize: 13, color: '#334155' }}>
                    Available Balance: <Text style={{ fontWeight: '900', color: '#166534' }}>{formatInr(selected.balance_paise)}</Text>
                    {' · '}Daily Canteen Cap: <Text style={{ fontWeight: '800' }}>{Number(selected.daily_limit_paise) > 0 ? formatInr(selected.daily_limit_paise, 0) : 'Unlimited'}</Text>
                  </Text>
                </View>
                <Badge label={selected.has_pin ? '🔒 PIN Set by Parent' : '⚠ PIN Not Set'} color={selected.has_pin ? '#0F2747' : '#DC2626'} />
              </View>

              {receipt ? (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    marginBottom: 12,
                    borderWidth: 1.5,
                    borderColor: receipt.status === 'FAILED' ? '#DC2626' : receipt.status === 'REFUNDED' ? '#2563EB' : '#16A34A',
                    backgroundColor: receipt.status === 'FAILED' ? '#FEF2F2' : receipt.status === 'REFUNDED' ? '#EFF6FF' : '#F0FDF4'
                  }}
                >
                  <Text style={{ fontWeight: '900', color: receipt.status === 'FAILED' ? '#991B1B' : receipt.status === 'REFUNDED' ? '#1E40AF' : '#166534' }}>
                    {receipt.title}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: '#334155', marginTop: 2 }}>{receipt.detail}</Text>
                </View>
              ) : null}

              {isVendor ? (
                <View style={{ gap: 10 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A' }}>
                    Select Shop / Counter (No hardcoded item prices — enter bill amount below)
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {SHOPS.map((s) => (
                      <Pressable
                        key={s.key}
                        onPress={() => setShopKey(s.key)}
                        style={[styles.chip, shopKey === s.key && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                      >
                        <Text style={{ fontSize: 12.5, fontWeight: '700', color: shopKey === s.key ? '#FFFFFF' : '#0F172A' }}>{s.label}</Text>
                      </Pressable>
                    ))}
                  </View>

                  {shopKey === 'OTHER_SHOP' ? (
                    <FormField label="Shop Name" value={customShopName} onChangeText={setCustomShopName} placeholder="e.g. Uniform Store, Juice Corner" />
                  ) : null}

                  {shopKey === 'MESS_CHARGE' ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {MEAL_SLOTS.map((slot) => (
                        <Pressable
                          key={slot}
                          onPress={() => setMealSlot(slot)}
                          style={[styles.chip, mealSlot === slot && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '700', color: mealSlot === slot ? '#FFFFFF' : '#334155' }}>
                            {formatStatusLabel(slot)}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 140 }}>
                      <NumberField label="Bill Amount (₹) *" value={amount} onChange={setAmount} />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <FormField
                        label="Student Secret PIN (4–6 digits) *"
                        autoComplete="new-password"
                        secureTextEntry
                        keyboardType="numeric"
                        value={studentPin}
                        onChangeText={(v) => setStudentPin(v.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Student enters PIN"
                      />
                    </View>
                    <View style={{ flex: 1.5, minWidth: 170 }}>
                      <FormField label="Item / Bill Note (optional)" value={note} onChangeText={setNote} placeholder="e.g. Notebook, Veg Thali" />
                    </View>
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Button
                      label={amount ? `Verify PIN & Deduct ₹${amount}` : 'Verify PIN & Deduct'}
                      variant="primary"
                      loading={busy}
                      onPress={() => submitTxn(false)}
                    />
                    <Button
                      label={amount ? `Refund ₹${amount} to Wallet` : 'Refund to Wallet'}
                      variant="outline"
                      loading={busy}
                      onPress={() => submitTxn(true)}
                    />
                  </View>
                </View>
              ) : (
                <View style={{ gap: 10, padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontWeight: '800', color: '#0F2747' }}>Admin Oversight Controls (No Self-Transactions Allowed)</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                    <View style={{ width: 220 }}>
                      <NumberField label="Daily Canteen Limit (₹)" value={newLimitInr} onChange={setNewLimitInr} />
                    </View>
                    <View style={{ marginBottom: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button label="Save Daily Limit" variant="primary" loading={busy} onPress={saveDailyLimit} />
                      <Button label="Force Parent PIN Reset" variant="danger" loading={busy} onPress={forcePinReset} />
                    </View>
                  </View>
                </View>
              )}
            </Card>
          </View>
        ) : null}

        {/* Transaction Ledger */}
        <Card>
          <Text style={styles.secTitle}>Recent Wallet Ledger ({txns.length})</Text>
          {txns.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No wallet transactions yet.</Text>
          ) : (
            txns.map((t) => {
              const isCredit = t.txn_type === 'TOP_UP' || t.txn_type === 'REFUND';
              const status = t.status || 'SUCCESS';
              const badgeColor = status === 'FAILED' ? '#DC2626' : status === 'REFUNDED' ? '#2563EB' : '#16A34A';
              return (
                <View key={t.id} style={styles.txnRow}>
                  <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontWeight: '800', color: '#0F172A' }}>
                        {t.person_name} · {t.shop_label || formatStatusLabel(t.txn_type)}
                      </Text>
                      <Badge label={status} color={badgeColor} />
                    </View>
                    <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                      {formatDate(t.txn_date || t.created_at)} · Bal: {formatInr(t.balance_after_paise)}
                      {t.reference_note ? ` · ${t.reference_note}` : ''}
                    </Text>
                  </View>
                  <Text style={{ fontWeight: '900', fontSize: 15, color: status === 'FAILED' ? '#94A3B8' : isCredit ? '#166534' : '#B91C1C' }}>
                    {status === 'FAILED' ? '' : isCredit ? '+' : '-'}{formatInr(t.amount_paise)}
                  </Text>
                </View>
              );
            })
          )}
        </Card>
      </View>
      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 8 },
  inputLbl: { fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 5 },
  qrInput: { borderWidth: 1.5, borderColor: '#CBD5E1', borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, backgroundColor: '#FFFFFF', color: '#0F172A' },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  walletRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 11, borderRadius: 9, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  txnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }
});
