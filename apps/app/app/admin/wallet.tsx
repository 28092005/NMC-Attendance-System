import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import jsQR from 'jsqr';
import { API_BASE_URL, ApiError, apiRequest } from '@/api/client';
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

function playPosBeep(ok: boolean) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = ok ? 'sine' : 'sawtooth';
    osc.frequency.value = ok ? 920 : 210;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.14 : 0.28));
  } catch {
    // ignore audio block
  }
}

function TouchPinKeypad({
  value,
  onChange,
  maxLength = 6
}: {
  value: string;
  onChange: (next: string) => void;
  maxLength?: number;
}) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'];
  return (
    <View style={{ maxWidth: 260, gap: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 6 }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <View
            key={i}
            style={{
              width: 14,
              height: 14,
              borderRadius: 7,
              borderWidth: 1.5,
              borderColor: i < value.length ? '#0F2747' : '#CBD5E1',
              backgroundColor: i < value.length ? '#0F2747' : '#FFFFFF'
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {keys.map((k) => (
          <Pressable
            key={k}
            onPress={() => {
              if (k === 'C') onChange('');
              else if (k === '⌫') onChange(value.slice(0, -1));
              else if (value.length < maxLength) onChange(value + k);
            }}
            style={styles.keypadBtn}
          >
            <Text style={styles.keypadBtnTxt}>{k}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export default function WalletMessScreen() {
  const { user, activeInstitution, accessToken, hasPermission, lastWsEvent } = useAuth();
  const { theme } = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const transactYRef = useRef<number>(0);
  const walletQrCaptureRef = useRef<any>(null);

  const isAdminOversight = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin || hasPermission('wallet.oversight'));
  const isVendor = !isAdminOversight && (hasPermission('scanner.mess') || hasPermission('scanner.canteen'));
  const canSetLimit = isAdminOversight || hasPermission('users.manage') || hasPermission('wallet.oversight');
  const canConfigureMealPlan = isAdminOversight || hasPermission('mess.manage');

  const [wallets, setWallets] = useState<any[]>([]);
  const [txns, setTxns] = useState<any[]>([]);
  const [settlements, setSettlements] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ status: 'SUCCESS' | 'REFUNDED' | 'FAILED'; title: string; detail: string } | null>(null);

  // Camera QR Scanner state (mobile rear cam default + flip)
  const [camOpen, setCamOpen] = useState(false);
  const [camFacing, setCamFacing] = useState<'environment' | 'user'>('environment');
  const [camErr, setCamErr] = useState<string | null>(null);
  const videoRef = useRef<any>(null);
  const canvasRef = useRef<any>(null);

  // Vendor POS form (zero hardcoded prices!)
  const [shopKey, setShopKey] = useState<(typeof SHOPS)[number]['key']>('CANTEEN_CHARGE');
  const [customShopName, setCustomShopName] = useState('');
  const [mealSlot, setMealSlot] = useState<(typeof MEAL_SLOTS)[number]>('LUNCH');
  const [amount, setAmount] = useState<number | null>(null);
  const [studentPin, setStudentPin] = useState('');
  const [showPinPad, setShowPinPad] = useState(true);
  const [note, setNote] = useState('');
  const [newLimitInr, setNewLimitInr] = useState<number | null>(500);
  const [fundCheck, setFundCheck] = useState<{ sufficient: boolean; reason: string } | null>(null);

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
      const [wRes, tRes, mpRes, stRes] = await Promise.all([
        apiRequest<any>(`/api/v1/wallets?${qs.toString()}`),
        apiRequest<any>(`/api/v1/wallets/transactions?institutionId=${encodeURIComponent(activeInstitution.id)}&limit=50`),
        apiRequest<any>(`/api/v1/mess-meal-plans?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => null),
        apiRequest<any>(`/api/v1/wallets/settlements?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] }))
      ]);
      setWallets(wRes.items ?? []);
      setTxns(tRes.items ?? []);
      setSettlements(stRes?.items ?? []);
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
          badge: isVendor
            ? w.has_pin ? '🔒 PIN Ready' : 'No PIN'
            : w.has_pin ? `🔒 ₹${(Number(w.balance_paise) / 100).toFixed(0)}` : `No PIN · ₹${(Number(w.balance_paise) / 100).toFixed(0)}`,
          raw: w
        }));
    },
    [wallets, isVendor]
  );

  const selected = useMemo(
    () => wallets.find((w) => w.person_id === selectedId) ?? null,
    [wallets, selectedId]
  );

  // Live sufficiency check for Vendors (without exposing raw balance)
  useEffect(() => {
    if (!isVendor || !selected || !activeInstitution || !amount || amount <= 0) {
      setFundCheck(null);
      return;
    }
    const timer = setTimeout(() => {
      apiRequest<{ sufficient: boolean; reason: string }>('/api/v1/wallets/check-balance', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selected.person_id,
          amount_inr: amount
        })
      })
        .then(setFundCheck)
        .catch(() => setFundCheck(null));
    }, 220);
    return () => clearTimeout(timer);
  }, [isVendor, selected?.person_id, activeInstitution?.id, amount]);

  const scrollToTransact = () => {
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, transactYRef.current - 12), animated: true });
    }, 100);
  };

  const selectPerson = (w: any) => {
    if (selectedId === w.person_id) {
      setSelectedId(null);
      setReceipt(null);
      setStudentPin('');
      return;
    }
    setSelectedId(w.person_id);
    setNewLimitInr(Math.round(Number(w.daily_limit_paise ?? 50000) / 100));
    setStudentPin('');
    setErr(null);
    setReceipt(null);
    setFundCheck(null);
    scrollToTransact();
  };

  const closeSelected = () => {
    setSelectedId(null);
    setReceipt(null);
    setStudentPin('');
    setFundCheck(null);
    setErr(null);
  };

  const resolveQrText = useCallback(
    async (rawText: string) => {
      if (!activeInstitution || !rawText.trim()) return;
      setBusy(true);
      setErr(null);
      try {
        const found = await apiRequest<any>('/api/v1/wallets/resolve-qr', {
          method: 'POST',
          body: JSON.stringify({ institution_id: activeInstitution.id, qr_text: rawText.trim() })
        });
        setQrInput('');
        setWallets((cur) => {
          const idx = cur.findIndex((w) => w.person_id === found.person_id);
          if (idx >= 0) {
            const copy = [...cur];
            copy[idx] = { ...copy[idx], ...found };
            return copy;
          }
          return [found, ...cur];
        });
        setSelectedId(found.person_id);
        setStudentPin('');
        setReceipt(null);
        scrollToTransact();
        setToast(`Verified Student ID: ${found.full_name}`);
      } catch (e: any) {
        setErr(e.message);
      } finally {
        setBusy(false);
      }
    },
    [activeInstitution?.id]
  );

  // Camera stream lifecycle for mobile/desktop QR scanning
  const handleWalletQrImage = (e: any) => {
    const file = e?.target?.files?.[0];
    if (!file || Platform.OS !== 'web') return;
    setCamErr(null);
    const objUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      try {
        const w = Math.min(1200, img.naturalWidth || img.width || 800);
        const h = Math.min(1200, img.naturalHeight || img.height || 800);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const imgData = ctx.getImageData(0, 0, w, h);
          const code = jsQR(imgData.data, imgData.width, imgData.height);
          if (code?.data) {
            setCamOpen(false);
            void resolveQrText(code.data);
          } else {
            setCamErr('No QR code detected in that photo. Try again closer in good light, or enter SRN manually.');
          }
        }
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      setCamErr('Could not read the selected image.');
    };
    img.src = objUrl;
    e.target.value = '';
  };

  useEffect(() => {
    if (!camOpen || Platform.OS !== 'web') return;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let stopped = false;

    const start = async () => {
      setCamErr(null);
      const isInsecureHttp = typeof window !== 'undefined' && window.isSecureContext === false;
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || isInsecureHttp) {
        setCamErr(
          isInsecureHttp
            ? 'Live browser video requires HTTPS or localhost. Tap "Snap QR Photo" below to use your phone camera directly.'
            : 'Live camera API is unavailable here. Tap "Snap QR Photo" below or enter SRN manually.'
        );
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: camFacing } },
          audio: false
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          await videoEl.play().catch(() => {});
        }
        const tick = () => {
          if (stopped) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0) {
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const imgData = ctx.getImageData(0, 0, c.width, c.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height);
              if (code?.data) {
                setCamOpen(false);
                void resolveQrText(code.data);
                return;
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch (e: any) {
        setCamErr(
          e?.name === 'NotAllowedError'
            ? 'Camera permission blocked. Allow camera in browser bar OR tap "Snap QR Photo" below.'
            : e?.name === 'NotFoundError'
              ? 'No camera detected. Tap "Snap QR Photo" or enter SRN manually.'
              : e?.message || 'Camera permission denied or HTTPS required on mobile browsers.'
        );
      }
    };

    void start();
    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [camOpen, camFacing, resolveQrText]);

  const submitTxn = async (isRefund: boolean) => {
    if (!activeInstitution || !selected) return;
    if (!amount || amount <= 0) {
      setErr('Enter a valid amount greater than ₹0.');
      return;
    }
    if (!isRefund && (selected.is_locked || selected.wallet_status === 'frozen')) {
      setErr(selected.is_locked ? 'Wallet is locked after 3 wrong PIN attempts.' : 'Wallet is frozen.');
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
      const idemKey = `pos_${user?.id || 'u'}_${selected.person_id}_${Date.now()}`;
      const res = await apiRequest<any>('/api/v1/wallets/transact', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          person_id: selected.person_id,
          txn_type: txnType,
          amount_inr: amount,
          meal_slot: txnType === 'MESS_CHARGE' ? mealSlot : null,
          shop_label: shopLabel,
          idempotency_key: idemKey,
          pin: isRefund ? undefined : studentPin.trim(),
          reference_note: note.trim() || undefined
        })
      });
      playPosBeep(true);
      const balTxt = !isVendor ? ` · New Balance: ${formatInr(res.balance_paise)}` : '';
      setReceipt({
        status: isRefund ? 'REFUNDED' : 'SUCCESS',
        title: isRefund
          ? `REFUNDED ₹${amount.toFixed(2)} to ${selected.full_name}`
          : `PAYMENT SUCCESS — ₹${amount.toFixed(2)} deducted`,
        detail: `${shopLabel}${balTxt} · Parent notified automatically via 🔔 Bell & Email.`
      });
      setStudentPin('');
      setAmount(null);
      setNote('');
      await loadAll();
    } catch (e: any) {
      playPosBeep(false);
      const msg = e instanceof ApiError ? e.message : 'Transaction failed';
      setReceipt({
        status: 'FAILED',
        title: `PAYMENT FAILED — ${e?.code || 'ERROR'}`,
        detail: `${msg} · Status logged and Parent alerted.`
      });
      setStudentPin('');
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

  const downloadSettlementCsv = async () => {
    if (!activeInstitution) return;
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/v1/wallets/settlements?institutionId=${encodeURIComponent(activeInstitution.id)}&format=csv`,
        { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined }
      );
      if (!res.ok) throw new Error('Could not export settlement report.');
      const blob = await res.blob();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `wallet-settlements-${new Date().toISOString().slice(0, 7)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      setToast('Exported Vendor Settlement CSV report!');
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const resolvedPhotoUrl = (photo?: string | null) => {
    if (!photo) return null;
    if (photo.startsWith('http') || photo.startsWith('data:')) return photo;
    return `${API_BASE_URL}${photo.startsWith('/') ? '' : '/'}${photo}`;
  };

  return (
    <AppShell
      scrollRef={scrollRef}
      title="m-Wallet, Mess, Canteen & Shops"
      subtitle="Scan Student ID QR → Visual Photo Check → Student enters secret PIN → Atomic Deduction & Receipt"
      headerRight={
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {canConfigureMealPlan ? (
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
          message="Admin Oversight Mode: You can view wallet balances, vendor settlements, daily canteen limits, and trigger Parent PIN Resets. Admins cannot deduct, refund, or view/set secret PINs."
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
          <Text style={styles.secTitle}>1. Identify Student Wallet (Camera QR Scan or Search)</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', marginBottom: 12 }}>
            <View style={{ flex: 1, minWidth: 210 }}>
              <Text style={styles.inputLbl}>Scan Student ID QR / Enter SRN</Text>
              <TextInput
                value={qrInput}
                onChangeText={setQrInput}
                placeholder="Scan QR with camera/handheld or enter SRN..."
                placeholderTextColor="#94A3B8"
                onSubmitEditing={() => void resolveQrText(qrInput)}
                style={styles.qrInput}
              />
            </View>
            <Button label="📷 Scan QR Camera" variant="accent" onPress={() => setCamOpen(true)} />
            <Button label="Open Wallet" variant="primary" loading={busy} onPress={() => void resolveQrText(qrInput)} />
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
                      {w.is_locked ? <Badge label="🔒 LOCKED" color="#DC2626" /> : null}
                      <Badge label={w.has_pin ? '🔒 PIN Ready' : 'No PIN'} color={w.has_pin ? '#0F2747' : '#D97706'} />
                      {!isVendor ? (
                        <Badge label={`₹${formatNumber(bal.toFixed(2))}`} color={bal <= 0 ? '#DC2626' : '#166534'} />
                      ) : null}
                    </View>
                  </Pressable>
                );
              })
            )}
          </View>
        </Card>

        {/* Step 2: Live POS Payment / Refund / Admin Oversight (with ✕ Close button!) */}
        {selected ? (
          <View
            onLayout={(e) => {
              transactYRef.current = e.nativeEvent.layout.y;
            }}
          >
            <Card style={{ borderColor: '#0D9488', borderWidth: 2 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 220 }}>
                  {resolvedPhotoUrl(selected.photo_url) ? (
                    <Image
                      source={{ uri: resolvedPhotoUrl(selected.photo_url)! }}
                      style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 2, borderColor: '#0D9488', backgroundColor: '#F1F5F9' }}
                    />
                  ) : (
                    <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: '#0F2747', alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 18 }}>
                        {String(selected.full_name || 'S').slice(0, 2).toUpperCase()}
                      </Text>
                    </View>
                  )}
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={[styles.secTitle, { marginBottom: 2 }]}>
                      2. {selected.full_name} ({selected.unique_id})
                    </Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>
                      Class: {selected.class_name || '—'}{selected.section ? `-${selected.section}` : ''}{selected.roll_no ? ` · Roll: ${selected.roll_no}` : ''}
                    </Text>
                    {!isVendor ? (
                      <Text style={{ fontSize: 13, color: '#334155', marginTop: 2 }}>
                        Available Balance: <Text style={{ fontWeight: '900', color: '#166534' }}>{formatInr(selected.balance_paise)}</Text>
                        {' · '}Daily Canteen Cap: <Text style={{ fontWeight: '800' }}>{Number(selected.daily_limit_paise) > 0 ? formatInr(selected.daily_limit_paise, 0) : 'Unlimited'}</Text>
                      </Text>
                    ) : (
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: fundCheck ? (fundCheck.sufficient ? '#166534' : '#B91C1C') : '#0F766E', marginTop: 2 }}>
                        {fundCheck
                          ? fundCheck.sufficient ? '✓ Sufficient Balance Available for Bill' : `⚠ ${fundCheck.reason}`
                          : selected.has_funds === false
                            ? '⚠ Low Balance / Frozen'
                            : '✓ Wallet Active (Exact balance hidden for student privacy)'}
                      </Text>
                    )}
                  </View>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {selected.is_locked ? (
                    <Badge label="LOCKED (3 WRONG PINs)" color="#DC2626" />
                  ) : selected.wallet_status === 'frozen' || selected.is_active === false ? (
                    <Badge label="FROZEN" color="#D97706" />
                  ) : (
                    <Badge label="ACTIVE" color="#16A34A" />
                  )}
                  <Badge label={selected.has_pin ? '🔒 PIN Ready' : '⚠ PIN Not Set'} color={selected.has_pin ? '#0F2747' : '#DC2626'} />
                  <Button label="✕ Close" variant="outline" onPress={closeSelected} />
                </View>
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
                    Select Shop / Counter (Live Server Check Required — Offline Deductions Blocked)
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

                  {/* Quick amount pills for fast touch counter entry */}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>Quick Bill:</Text>
                    {[20, 30, 50, 100, 150, 200].map((val) => (
                      <Pressable
                        key={val}
                        onPress={() => setAmount(val)}
                        style={[styles.chip, amount === val && { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: amount === val ? '#0F766E' : '#334155' }}>₹{val}</Text>
                      </Pressable>
                    ))}
                  </View>

                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <NumberField label="Bill Amount (₹) *" value={amount} onChange={setAmount} />
                      <FormField label="Item / Bill Note (optional)" value={note} onChangeText={setNote} placeholder="e.g. Notebook, Veg Thali" />
                      <FormField
                        label="Student Secret PIN (4–6 digits) *"
                        autoComplete="new-password"
                        secureTextEntry
                        keyboardType="numeric"
                        value={studentPin}
                        onChangeText={(v) => setStudentPin(v.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Student enters PIN"
                      />
                      <Button
                        label={showPinPad ? 'Hide Touch PIN Keypad' : 'Show Touch PIN Keypad'}
                        variant="outline"
                        onPress={() => setShowPinPad((v) => !v)}
                      />
                    </View>
                    {showPinPad ? (
                      <View style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', alignItems: 'center' }}>
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747', marginBottom: 4 }}>
                          Hand Device to Student · Tap Secret PIN
                        </Text>
                        <TouchPinKeypad value={studentPin} onChange={setStudentPin} />
                      </View>
                    ) : null}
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
                  {canSetLimit ? (
                    <>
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
                    </>
                  ) : (
                    <Text style={{ fontSize: 12.5, color: '#64748B' }}>
                      View-only access: Student wallet balances and canteen limits can only be updated by an Admin.
                    </Text>
                  )}
                </View>
              )}
            </Card>
          </View>
        ) : null}

        {/* Month-End Vendor Settlements Card */}
        <Card>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <Text style={[styles.secTitle, { marginBottom: 0 }]}>Month-to-Date Vendor Settlements ({settlements.length})</Text>
            <Button label="Export Settlements CSV" variant="outline" onPress={downloadSettlementCsv} />
          </View>
          {settlements.length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No counter settlements recorded this month yet.</Text>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {settlements.map((s, idx) => (
                <View key={idx} style={{ minWidth: 180, flex: 1, padding: 10, borderRadius: 9, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
                  <Text style={{ fontWeight: '800', color: '#0F2747' }}>{s.vendor_shop}</Text>
                  <Text style={{ fontSize: 11.5, color: '#64748B' }}>{formatStatusLabel(s.txn_type)} · {s.tx_count} txn(s)</Text>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: s.txn_type === 'REFUND' ? '#2563EB' : '#166534', marginTop: 2 }}>
                    {formatInr(s.total_paise)}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </Card>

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
                      {formatDate(t.txn_date || t.created_at)}{!isVendor ? ` · Bal: ${formatInr(t.balance_after_paise)}` : ''}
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

      {/* Mobile-First Rear Camera QR Scanner Modal */}
      <Modal visible={camOpen} transparent animationType="slide" onRequestClose={() => setCamOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.camModalCard}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747' }}>📷 Scan Student ID QR</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Button label={camFacing === 'environment' ? 'Flip Front' : 'Flip Back'} variant="outline" onPress={() => setCamFacing((f) => (f === 'environment' ? 'user' : 'environment'))} />
                <Button label="✕ Close" variant="outline" onPress={() => setCamOpen(false)} />
              </View>
            </View>
            {camErr ? <Banner message={camErr} tone="error" /> : null}
            {Platform.OS === 'web' ? (
              <>
                <input ref={walletQrCaptureRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handleWalletQrImage} />
                <View style={{ width: '100%', aspectRatio: 4 / 3, backgroundColor: '#0F172A', borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
                  <video
                    ref={videoRef}
                    playsInline
                    autoPlay
                    muted
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      transform: camFacing === 'user' ? 'scaleX(-1)' : 'none'
                    }}
                  />
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                </View>
                <View style={{ marginTop: 8, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button label="📱 Snap QR Photo / Upload Image" variant="accent" onPress={() => walletQrCaptureRef.current?.click()} />
                </View>
              </>
            ) : (
              <Text style={{ padding: 16, color: '#475569' }}>Camera scanner runs on mobile/desktop webview; enter SRN manually if unavailable.</Text>
            )}
            <Text style={{ fontSize: 12, color: '#64748B', marginTop: 8 }}>
              Point rear camera at Student ID QR card. Wallet opens automatically on detection.
            </Text>
          </View>
        </View>
      </Modal>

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
  txnRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderTopWidth: 1, borderColor: '#E2E8F0' },
  keypadBtn: {
    width: 78,
    height: 46,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center'
  },
  keypadBtnTxt: { fontSize: 18, fontWeight: '800', color: '#0F2747' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.72)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  camModalCard: { width: '100%', maxWidth: 480, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16 }
});
