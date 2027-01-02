import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import jsQR from 'jsqr';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM } from '@/components/ClockTimePicker';
import { Badge, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { plural } from '@/utils/format';
import {
  generateUuidV4,
  loadOfflinePack,
  loadOfflineQueue,
  saveOfflinePack,
  saveOfflineQueue,
  verifyQrAgainstOfflinePack,
  type OfflinePack,
  type OfflineScanMode,
  type QueuedOfflineScan
} from '@/utils/offlineScanner';

type ScannerTab = 'scan' | 'feed' | 'exceptions' | 'devices';
type ActiveScanMode = OfflineScanMode | 'STATUS_CHECK';

const MODES: Array<{ key: ActiveScanMode; label: string; perm: string[] }> = [
  { key: 'GATE_ENTRY', label: 'Gate Entry', perm: ['scanner.gate_entry'] },
  { key: 'GATE_EXIT', label: 'Gate Exit', perm: ['scanner.gate_exit'] },
  { key: 'MESS', label: 'Mess', perm: ['scanner.mess'] },
  { key: 'CANTEEN', label: 'Canteen', perm: ['scanner.canteen'] },
  { key: 'BUS', label: 'Bus', perm: ['scanner.bus'] },
  { key: 'STATUS_CHECK', label: 'Campus Status Check', perm: ['cards.read', 'attendance.read', 'reports.read'] }
];

const formatTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
};

const playScanBeep = (ok: boolean) => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = ok ? 'sine' : 'sawtooth';
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.28));
  } catch {
    // ignore audio block
  }
};

export default function ScannerScreen({ kioskOnly = false }: { kioskOnly?: boolean } = {}) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isPhone = width < 720;
  const { activeInstitution, tenant, accessToken, wsConnected, lastWsEvent, user, hasPermission } = useAuth();
  const [tab, setTab] = useState<ScannerTab>('scan');
  const [kioskMode, setKioskMode] = useState(kioskOnly);
  const [showManualDrawer, setShowManualDrawer] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const permittedModes = useMemo(() => {
    const list = MODES.filter((m) => m.perm.some((p) => hasPermission(p)));
    return list.length > 0 ? list : [MODES[MODES.length - 1]];
  }, [user, hasPermission]);

  const canAllocateTempPass =
    hasPermission('cards.temp_issue') || hasPermission('passes.forgotten_issue');
  const canViewFeed =
    hasPermission('reports.read') || hasPermission('attendance.read') || hasPermission('scanner.gate_entry') || hasPermission('scanner.gate_exit');
  const canViewExceptions =
    hasPermission('scanner.exceptions_review') || hasPermission('reports.read');
  const canViewDevices =
    hasPermission('devices.manage') || hasPermission('devices.read') || hasPermission('scanner.exceptions_review');

  // Live Scanner State
  const [scanMode, setScanMode] = useState<ActiveScanMode>(permittedModes[0].key);
  useEffect(() => {
    if (!permittedModes.some((m) => m.key === scanMode)) {
      setScanMode(permittedModes[0].key);
    }
  }, [permittedModes, scanMode]);
  const [gateName, setGateName] = useState('Main Gate');
  const [qrInput, setQrInput] = useState('');
  const [scanning, setScanning] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [lastResult, setLastResult] = useState<{
    color: string;
    label: string;
    message: string;
    personName?: string | null;
    photoUrl?: string | null;
    classInfo?: string | null;
    uniqueId?: string | null;
    passMeta?: string | null;
    isOffline?: boolean;
    rawPayload?: string;
    allowed?: boolean;
  } | null>(null);

  // Camera Scanner (Universal jsQR) + Guard-Verified Pooled Temp ID Scan-to-Allocate Modal
  const [poolAllocOpen, setPoolAllocOpen] = useState(false);
  const [poolAllocCode, setPoolAllocCode] = useState('');
  const [poolAllocQrPayload, setPoolAllocQrPayload] = useState('');
  const [poolAllocSrn, setPoolAllocSrn] = useState('');
  const [poolAllocName, setPoolAllocName] = useState('');
  const [poolAllocReasonChoice, setPoolAllocReasonChoice] = useState('');
  const [poolAllocCustomReason, setPoolAllocCustomReason] = useState('');
  const [poolAllocExpiry, setPoolAllocExpiry] = useState('23:59');
  const [poolAllocBusy, setPoolAllocBusy] = useState(false);
  const [poolErr, setPoolErr] = useState<string | null>(null);
  const poolAllocOpenRef = useRef(false);
  useEffect(() => {
    poolAllocOpenRef.current = poolAllocOpen;
  }, [poolAllocOpen]);
  const [poolPeopleHint, setPoolPeopleHint] = useState<Array<{ id: string; unique_id: string; full_name: string; class_name?: string; section?: string }>>([]);

  useEffect(() => {
    const curInst = activeInstitution?.id;
    if (!poolAllocOpen || !curInst) return;
    const q = (poolAllocSrn || poolAllocName).trim();
    if (q.length < 1) {
      setPoolPeopleHint([]);
      return;
    }
    const timer = setTimeout(() => {
      apiRequest<{ items: any[] }>(
        `/api/v1/cards/people?institutionId=${encodeURIComponent(curInst)}&search=${encodeURIComponent(q)}&limit=6`
      )
        .then((r) => setPoolPeopleHint(r.items ?? []))
        .catch(() => setPoolPeopleHint([]));
    }, 150);
    return () => clearTimeout(timer);
  }, [poolAllocOpen, activeInstitution?.id, poolAllocSrn, poolAllocName]);

  const handleAllocatePoolCard = async () => {
    const effectiveReason =
      poolAllocReasonChoice === 'Other' ? poolAllocCustomReason.trim() : poolAllocReasonChoice.trim();
    if (!instId || poolAllocCode.trim().length < 2 || poolAllocSrn.trim().length < 2 || poolAllocName.trim().length < 2) {
      setPoolErr('Required (*): Enter Temp Card Code, Student/Visitor SRN or ID, and Full Name.');
      return;
    }
    if (effectiveReason.length < 2) {
      setPoolErr('Required (*): Select or enter a Reason for issuing this Temporary ID.');
      return;
    }
    setPoolAllocBusy(true);
    setPoolErr(null);
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/temp-pool/allocate', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: instId,
          pool_code: poolAllocCode.trim(),
          qr_payload: poolAllocQrPayload.trim() || undefined,
          scan_mode: scanMode === 'STATUS_CHECK' ? 'GATE_ENTRY' : scanMode,
          student_srn: poolAllocSrn.trim(),
          student_name: poolAllocName.trim(),
          reason: effectiveReason,
          gate_name: gateName.trim() || 'Main Gate',
          expires_time: poolAllocExpiry || '23:59'
        })
      });
      const allocatedToken = poolAllocQrPayload.trim() || poolAllocCode.trim();
      lastCamPayloadRef.current = { val: allocatedToken, ts: Date.now() };
      setLastResult({
        color: '#16A34A',
        label: res.marked_present ? 'TEMP ID ALLOCATED · MARKED PRESENT' : 'TEMP ID ALLOCATED · ENTRY RECORDED',
        message: `${res.card.pool_code} assigned to ${res.card.assigned_name} (${res.card.assigned_srn}) · Reason: ${effectiveReason} · Valid until ${poolAllocExpiry || '11:59 PM'}. Subsequent scans before expiry show Present / Duplicate / Exit.`,
        personName: res.card.assigned_name,
        uniqueId: res.card.assigned_srn,
        allowed: true
      });
      setToast({ msg: `${res.card.pool_code} allocated (${effectiveReason})${res.marked_present ? ' & marked Present!' : '!'}`, tone: 'success' });
      setPoolAllocOpen(false);
      setPoolAllocCode('');
      setPoolAllocQrPayload('');
      setPoolAllocSrn('');
      setPoolAllocName('');
      setPoolAllocReasonChoice('');
      setPoolAllocCustomReason('');
      setPoolErr(null);
      void loadSummaryAndFeed(true);
    } catch (e: any) {
      setPoolErr(e.message || 'Failed to allocate temp ID card');
    } finally {
      setPoolAllocBusy(false);
    }
  };
  const isMobileDevice =
    Platform.OS !== 'web' ||
    (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
  const defaultFacing: 'environment' | 'user' = isMobileDevice ? 'environment' : 'user';
  const [cameraActive, setCameraActive] = useState(false);
  const [streamVersion, setStreamVersion] = useState(0);
  const [cameraCount, setCameraCount] = useState(1);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>(defaultFacing);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const videoRef = useRef<any>(null);
  const canvasRef = useRef<any>(null);
  const qrFileInputRef = useRef<any>(null);
  const qrCaptureInputRef = useRef<any>(null);
  const streamRef = useRef<any>(null);
  const scanLoopRef = useRef<any>(null);
  const processQrSubmitRef = useRef<(raw: string) => Promise<void>>(async () => {});
  const lastCamPayloadRef = useRef<{ val: string; ts: number }>({ val: '', ts: 0 });
  const inputRef = useRef<any>(null);

  // Offline Pack & Queue
  const [offlinePack, setOfflinePack] = useState<OfflinePack | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<QueuedOfflineScan[]>([]);
  const [syncingBatch, setSyncingBatch] = useState(false);
  const [downloadingPack, setDownloadingPack] = useState(false);

  // Summary, Feed, Exceptions, Alerts, Devices
  const [feedDate, setFeedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [feedMode, setFeedMode] = useState('');
  const [feedOutcome, setFeedOutcome] = useState('');
  const [feedSearch, setFeedSearch] = useState('');
  const [summary, setSummary] = useState<any | null>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [exceptions, setExceptions] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // Resolve Exception Modal/Inline
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});

  // Register Device Form
  const [devCode, setDevCode] = useState('');
  const [devName, setDevName] = useState('');
  const [devMode, setDevMode] = useState<OfflineScanMode>('GATE_ENTRY');
  const [devGate, setDevGate] = useState('Main Gate');
  const [savingDev, setSavingDev] = useState(false);

  const instId = activeInstitution?.id ?? '';

  // Hydrate offline pack + queue when institution changes
  useEffect(() => {
    if (!instId) return;
    setOfflinePack(loadOfflinePack(instId));
    setOfflineQueue(loadOfflineQueue(instId));
  }, [instId]);

  const loadSummaryAndFeed = useCallback(async (silent = false) => {
    if (!instId) return;
    if (!silent) setLoading(true);
    try {
      const q = new URLSearchParams({ institutionId: instId, date: feedDate });
      if (feedMode) q.set('mode', feedMode);
      if (feedOutcome) q.set('outcome', feedOutcome);
      if (feedSearch.trim()) q.set('search', feedSearch.trim());
      const [sumRes, evRes] = await Promise.all([
        apiRequest(`/api/v1/scanner/summary?institutionId=${encodeURIComponent(instId)}&date=${encodeURIComponent(feedDate)}`),
        apiRequest<{ items: any[] }>(`/api/v1/scanner/events?${q.toString()}`)
      ]);
      setSummary(sumRes);
      setEvents(evRes.items ?? []);
    } catch (e: any) {
      if (!silent) setErr(e.message || 'Failed to load attendance feed');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [instId, feedDate, feedMode, feedOutcome, feedSearch]);

  const loadExceptionsAndAlerts = useCallback(async () => {
    if (!instId) return;
    try {
      const [excRes, altRes] = await Promise.all([
        apiRequest<{ items: any[] }>(`/api/v1/scanner/exceptions?institutionId=${encodeURIComponent(instId)}`).catch(() => ({ items: [] })),
        apiRequest<{ items: any[] }>(`/api/v1/scanner/alerts?institutionId=${encodeURIComponent(instId)}`).catch(() => ({ items: [] }))
      ]);
      setExceptions(excRes.items ?? []);
      setAlerts(altRes.items ?? []);
    } catch {
      // ignore if lacking exceptions_review perm
    }
  }, [instId]);

  const loadDevices = useCallback(async () => {
    if (!instId) return;
    try {
      const res = await apiRequest<{ items: any[] }>(`/api/v1/scanner/devices?institutionId=${encodeURIComponent(instId)}`);
      setDevices(res.items ?? []);
    } catch {
      // ignore
    }
  }, [instId]);

  useEffect(() => {
    if (!instId) return;
    void loadSummaryAndFeed(false);
    void loadExceptionsAndAlerts();
    void loadDevices();
  }, [instId, loadSummaryAndFeed, loadExceptionsAndAlerts, loadDevices]);

  // Real-time WebSocket live refresh
  useEffect(() => {
    if (!lastWsEvent || !instId) return;
    if (lastWsEvent.type === 'scan.recorded' || lastWsEvent.type === 'alert.created') {
      const pInst = lastWsEvent.payload?.institutionId;
      if (!pInst || pInst === instId) {
        void loadSummaryAndFeed(true);
        void loadExceptionsAndAlerts();
      }
    }
  }, [lastWsEvent, instId, loadSummaryAndFeed, loadExceptionsAndAlerts]);

  const stopCamera = useCallback(() => {
    if (scanLoopRef.current) {
      cancelAnimationFrame(scanLoopRef.current);
      scanLoopRef.current = null;
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks?.() ?? []) t.stop();
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const processQrSubmit = useCallback(async (rawPayload: string, customOverride?: string) => {
    const clean = rawPayload.trim();
    if (!clean || !instId) return;
    setErr(null);
    setScanning(true);
    try {
      if (scanMode === 'STATUS_CHECK') {
        const stRes = await apiRequest<any>('/api/v1/scanner/status-check', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: instId,
            qr_payload: clean
          })
        });
        const sp = stRes.person;
        const sc = stRes.card;
        const att = stRes.attendanceToday;
        const gp = stRes.activeGatePass;
        const statusSummary: string[] = [];
        statusSummary.push(
          att?.status
            ? `Attendance today: ${String(att.status).replace(/_/g, ' ')}`
            : 'Attendance today: Not scanned at gate'
        );
        if (gp?.status) {
          statusSummary.push(`Gate pass: ${String(gp.status).replace(/_/g, ' ')} (${gp.pass_type})`);
        }
        setLastResult({
          color: '#0D9488',
          label: 'CAMPUS STATUS VERIFIED (NO GATE LOG ADDED)',
          message: statusSummary.join(' · '),
          personName: sp?.full_name || sc?.visitor_name || null,
          photoUrl: sp?.photo_url || null,
          classInfo: sp ? `${sp.person_type} · ${sp.class_name || '—'} ${sp.section || ''}` : null,
          uniqueId: sc?.unique_id || sp?.unique_id || null,
          passMeta: sc?.card_kind ? `${String(sc.card_kind).replace(/_/g, ' ')} (${sc.status})` : null,
          allowed: true,
          rawPayload: clean
        });
        if (soundEnabled) playScanBeep(true);
        setQrInput('');
        setOverrideReason('');
        return;
      }

      const isOnlineNow = !simulateOffline && (Platform.OS !== 'web' || typeof navigator === 'undefined' || navigator.onLine !== false);
      if (!isOnlineNow) {
        // Offline duplicate guard: block >1 scan for same QR + same mode in local queue
        const alreadyQueued = offlineQueue.find(
          (q) => q.qr_payload === clean && q.scan_mode === scanMode && q.local_preview?.allowed === true
        );
        if (alreadyQueued && !customOverride) {
          setLastResult({
            color: '#EA580C',
            label: 'ALREADY SCANNED · DUPLICATE IGNORED',
            message: `This QR was already scanned offline for ${scanMode.replace('_', ' ')}. Duplicate NOT queued.`,
            uniqueId: alreadyQueued.qr_payload.split('|')[2] || null,
            isOffline: true,
            allowed: false,
            rawPayload: clean
          });
          if (soundEnabled) playScanBeep(false);
          setQrInput('');
          return;
        }
        const localCheck = await verifyQrAgainstOfflinePack(offlinePack, clean, scanMode);
        const queuedItem: QueuedOfflineScan = {
          client_event_id: generateUuidV4(),
          qr_payload: clean,
          scan_mode: scanMode,
          gate_name: gateName.trim() || 'Main Gate',
          device_scanned_at: new Date().toISOString(),
          override_reason: customOverride || null,
          local_preview: {
            allowed: localCheck.allowed,
            label: localCheck.label,
            color: localCheck.color,
            message: localCheck.message
          }
        };
        const nextQueue = [queuedItem, ...offlineQueue];
        setOfflineQueue(nextQueue);
        saveOfflineQueue(instId, nextQueue);
        setLastResult({
          color: localCheck.color,
          label: localCheck.label,
          message: `${localCheck.message} (Queue: ${nextQueue.length})`,
          personName: localCheck.personName,
          uniqueId: localCheck.uniqueId,
          isOffline: true,
          allowed: localCheck.allowed,
          rawPayload: clean
        });
        if (soundEnabled) playScanBeep(localCheck.allowed);
        setQrInput('');
        return;
      }

      const res = await apiRequest<any>('/api/v1/scanner/scan', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: instId,
          qr_payload: clean,
          scan_mode: scanMode,
          gate_name: gateName.trim() || 'Main Gate',
          client_event_id: generateUuidV4(),
          device_scanned_at: new Date().toISOString(),
          override_reason: customOverride || null,
          timezone_offset_minutes: new Date().getTimezoneOffset()
        })
      });

      const ev = res.event;
      const p = res.person;
      const c = res.card;

      // Backend determined this pooled Temp ID is unassigned & Guard is scanning at Entry Gate -> open Guard form!
      if (res.needsAllocation && res.poolCard) {
        setPoolErr(null);
        setPoolAllocCode(res.poolCard.pool_code);
        setPoolAllocQrPayload(clean);
        setPoolAllocSrn('');
        setPoolAllocName('');
        setPoolAllocExpiry('23:59');
        setPoolAllocOpen(true);
        setLastResult({
          color: '#0284C7',
          label: 'UNASSIGNED TEMP PASS · GUARD LINK REQUIRED',
          message: ev.reason_message,
          uniqueId: res.poolCard.pool_code,
          allowed: false,
          rawPayload: clean
        });
        setQrInput('');
        return;
      }
      const passMetaParts: string[] = [];
      if (c?.pass_category === 'VISITOR') passMetaParts.push(`Visitor${c.visitor_purpose ? `: ${c.visitor_purpose}` : ''}`);
      if (c?.pass_category === 'EVENT_FAMILY') passMetaParts.push(`${c.event_name || 'Event'} · Admits ${c.guests_allowed || 1}`);
      if (ev.meta?.gate_scans_max) passMetaParts.push(`Gate scans: ${ev.meta.gate_scans_used ?? 0}/${ev.meta.gate_scans_max}`);

      setLastResult({
        color: ev.display_color || (ev.is_allowed ? '#16A34A' : '#DC2626'),
        label: String(ev.outcome || '').replace(/_/g, ' '),
        message: ev.reason_message,
        personName: p?.full_name || c?.visitor_name || null,
        photoUrl: p?.photo_url || null,
        classInfo: p ? `${p.person_type} · ${p.class_name || '—'} ${p.section || ''}` : null,
        uniqueId: c?.unique_id || ev.unique_id || null,
        passMeta: passMetaParts.length ? passMetaParts.join(' · ') : null,
        allowed: Boolean(ev.is_allowed),
        rawPayload: clean
      });
      if (soundEnabled) playScanBeep(Boolean(ev.is_allowed));
      setQrInput('');
      setOverrideReason('');
      void loadSummaryAndFeed(true);
      void loadExceptionsAndAlerts();
    } catch (e: any) {
      setErr(e.message || 'Scan failed');
      if (soundEnabled) playScanBeep(false);
    } finally {
      setScanning(false);
      setTimeout(() => inputRef.current?.focus?.(), 60);
    }
  }, [instId, simulateOffline, offlinePack, scanMode, gateName, offlineQueue, soundEnabled, loadSummaryAndFeed, loadExceptionsAndAlerts]);

  useEffect(() => {
    processQrSubmitRef.current = (raw: string) => processQrSubmit(raw);
  }, [processQrSubmit]);

  // Bind webcam stream & run universal jsQR frame decoder once <video> mounts
  useEffect(() => {
    if (!cameraActive || Platform.OS !== 'web' || !streamRef.current) return;
    let cancelled = false;
    const videoEl = videoRef.current;
    if (!videoEl) return;
    videoEl.srcObject = streamRef.current;
    void videoEl.play?.().catch(() => {});

    const tick = () => {
      if (cancelled || !streamRef.current) return;
      const v = videoRef.current;
      const c = canvasRef.current;
      if (!poolAllocOpenRef.current && v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
        const w = Math.min(640, v.videoWidth);
        const h = Math.round((v.videoHeight / v.videoWidth) * w);
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        const ctx = c.getContext?.('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(v, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          const decoded = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
          if (decoded?.data) {
            const val = String(decoded.data).trim();
            const now = Date.now();
            // Do not spam-scan the exact same QR while it is still held steady in front of the lens
            if (val && (val !== lastCamPayloadRef.current.val || now - lastCamPayloadRef.current.ts > 2500)) {
              lastCamPayloadRef.current = { val, ts: now };
              void processQrSubmitRef.current(val);
            } else if (val === lastCamPayloadRef.current.val) {
              // Reset timer while QR stays continuously visible so pulling it away re-arms scanning
              lastCamPayloadRef.current.ts = now;
            }
          }
        }
      }
      scanLoopRef.current = requestAnimationFrame(tick);
    };
    scanLoopRef.current = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (scanLoopRef.current) {
        cancelAnimationFrame(scanLoopRef.current);
        scanLoopRef.current = null;
      }
    };
  }, [cameraActive, streamVersion]);

  const startCamera = useCallback(async (overrideFacing?: 'environment' | 'user') => {
    setCameraError(null);
    const desired = overrideFacing ?? facingMode;
    const hasGetUserMedia =
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia);

    if (!hasGetUserMedia) {
      const isInsecureHttp =
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        window.isSecureContext === false;
      setCameraError(
        isInsecureHttp
          ? 'Your browser blocks live camera access on plain HTTP LAN URLs. Click "Enable Live Camera (HTTPS :8443)" below, open localhost, or tap "Take Photo (Phone Cam)".'
          : 'Live camera API unavailable in this browser. Tap "Upload Saved Image" or connect a USB QR scanner.'
      );
      return;
    }
    try {
      // Acquire new stream FIRST before stopping old stream so Flip never flashes black!
      let newStream: MediaStream;
      try {
        newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: desired } }, audio: false });
      } catch {
        // Fallback for laptop webcams that reject facingMode constraints
        newStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks?.() ?? []) t.stop();
      }
      streamRef.current = newStream;
      if (videoRef.current) {
        videoRef.current.srcObject = newStream;
        void videoRef.current.play?.().catch(() => {});
      }
      const track = newStream.getVideoTracks?.()[0];
      const caps = track?.getCapabilities ? (track.getCapabilities() as any) : null;
      setTorchSupported(Boolean(caps && 'torch' in caps));
      setTorchOn(false);
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const vids = list.filter((d) => d.kind === 'videoinput');
        setCameraCount(Math.max(1, vids.length));
      } catch {
        // ignore enumerate error
      }
      setFacingMode(desired);
      setCameraActive(true);
      setStreamVersion((v) => v + 1);
    } catch (e: any) {
      setCameraError(
        e?.name === 'NotAllowedError'
          ? 'Camera permission blocked in browser. Tap the lock/camera icon in your address bar → Allow Camera.'
          : e?.name === 'NotFoundError'
          ? 'No camera detected. Tap "Snap QR Photo" or use a USB QR scanner.'
          : `Could not open camera: ${e?.message || 'Permission or device error'}.`
      );
    }
  }, [facingMode]);

  const flipCamera = async () => {
    if (cameraActive && cameraCount <= 1 && Platform.OS === 'web' && navigator.mediaDevices?.enumerateDevices) {
      const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      const vids = list.filter((d) => d.kind === 'videoinput');
      if (vids.length <= 1) {
        setToast({ msg: 'Only 1 camera detected on this device — keeping active webcam.', tone: 'success' });
        return;
      }
      setCameraCount(vids.length);
    }
    const next: 'environment' | 'user' = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (cameraActive) {
      void startCamera(next);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track?.applyConstraints) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      setToast({ msg: 'Flashlight not supported on this lens.', tone: 'error' });
    }
  };

  // Auto-open camera when entering dedicated /kiosk mode (back cam on phone, front cam on laptop/desktop)
  useEffect(() => {
    if (kioskOnly && activeInstitution && !cameraActive) {
      void startCamera(defaultFacing);
    }
  }, [kioskOnly, activeInstitution?.id]);

  // Auto-hide kiosk result overlay after 3 seconds so guards keep scanning hands-free
  useEffect(() => {
    if (!kioskMode || !lastResult || !lastResult.allowed) return;
    const timer = setTimeout(() => setLastResult(null), 2800);
    return () => clearTimeout(timer);
  }, [kioskMode, lastResult]);

  const copyKioskLink = () => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const slug = tenant?.slug;
    const url = slug ? `${window.location.origin}/${slug}/kiosk` : window.location.href;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(url);
    }
    setToast({ msg: `Copied phone scanner link: ${url}`, tone: 'success' });
  };

  const handleQrImageUpload = (e: any) => {
    const file = e?.target?.files?.[0];
    if (!file || Platform.OS !== 'web') return;
    setCameraError(null);
    const imgUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const decoded = jsQR(data.data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
        if (!decoded?.data) {
          setCameraError('No readable QR code found in that image. Try a clearer crop with a white border.');
          return;
        }
        void processQrSubmit(decoded.data);
      } catch (err: any) {
        setCameraError(err?.message || 'Failed to read QR image');
      } finally {
        URL.revokeObjectURL(imgUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(imgUrl);
      setCameraError('Could not load that image file.');
    };
    img.src = imgUrl;
    e.target.value = '';
  };

  const handleDownloadOfflinePack = async () => {
    if (!instId) return;
    setDownloadingPack(true);
    try {
      const pack = await apiRequest<OfflinePack>(`/api/v1/scanner/offline-pack?institutionId=${encodeURIComponent(instId)}`);
      saveOfflinePack(pack);
      setOfflinePack(pack);
      setToast({ msg: `Cached ${pack.cards.length} active card hashes for offline scanning!`, tone: 'success' });
    } catch (e: any) {
      setErr(e.message || 'Failed to download offline pack');
    } finally {
      setDownloadingPack(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (!instId || offlineQueue.length === 0) return;
    setSyncingBatch(true);
    try {
      const res = await apiRequest<any>('/api/v1/scanner/sync-batch', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: instId,
          timezone_offset_minutes: new Date().getTimezoneOffset(),
          events: offlineQueue.map(({ local_preview: _lp, ...ev }) => ev)
        })
      });
      setOfflineQueue([]);
      saveOfflineQueue(instId, []);
      setToast({
        msg: `Synced ${plural(res.acceptedCount, 'scan')} (${plural(res.duplicateCount, 'duplicate')} skipped, ${plural(res.exceptionCount, 'clock-skew flag')}).`,
        tone: 'success'
      });
      void loadSummaryAndFeed(true);
      void loadExceptionsAndAlerts();
    } catch (e: any) {
      setErr(e.message || 'Offline sync upload failed');
    } finally {
      setSyncingBatch(false);
    }
  };

  const handleResolveException = async (id: string) => {
    const note = (resolveNotes[id] || '').trim();
    if (note.length < 2) {
      setErr('Enter a short resolution note before resolving.');
      return;
    }
    try {
      await apiRequest(`/api/v1/scanner/exceptions/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ note })
      });
      setToast({ msg: 'Exception resolved & audit-logged!', tone: 'success' });
      void loadExceptionsAndAlerts();
      void loadSummaryAndFeed(true);
    } catch (e: any) {
      setErr(e.message || 'Failed to resolve exception');
    }
  };

  const handleMarkAlertRead = async (id: string) => {
    await apiRequest(`/api/v1/scanner/alerts/${id}/read`, { method: 'POST' });
    setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, is_read: true } : a)));
  };

  const handleRegisterDevice = async () => {
    if (!instId || devCode.trim().length < 2 || devName.trim().length < 2) {
      setErr('Enter both Device Code and Device Name.');
      return;
    }
    setSavingDev(true);
    try {
      await apiRequest('/api/v1/scanner/devices', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: instId,
          device_code: devCode.trim(),
          device_name: devName.trim(),
          default_mode: devMode,
          gate_name: devGate.trim() || 'Main Gate'
        })
      });
      setDevCode('');
      setDevName('');
      setToast({ msg: 'Scanner device registered!', tone: 'success' });
      void loadDevices();
    } catch (e: any) {
      setErr(e.message || 'Failed to register device');
    } finally {
      setSavingDev(false);
    }
  };

  const handleDeleteDevice = async (id: string) => {
    try {
      await apiRequest(`/api/v1/scanner/devices/${id}`, { method: 'DELETE' });
      setToast({ msg: 'Device removed.', tone: 'success' });
      void loadDevices();
    } catch (e: any) {
      setErr(e.message || 'Delete failed');
    }
  };

  const handleExportCsv = async () => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !instId) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/scanner/export?institutionId=${encodeURIComponent(instId)}&date=${encodeURIComponent(feedDate)}`, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
      });
      if (!res.ok) throw new Error('CSV export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `scan-log-${feedDate}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setToast({ msg: `Downloaded scan-log-${feedDate}.csv`, tone: 'success' });
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const unreadAlertsCount = useMemo(() => alerts.filter((a) => !a.is_read).length, [alerts]);

  const stickyTabs = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
      {[
        { key: 'scan' as const, label: scanMode === 'STATUS_CHECK' ? '1. Campus QR Status Check' : '1. Live QR Scanner', show: true },
        { key: 'feed' as const, label: `2. Attendance Feed (${summary?.total_scans ?? 0})`, show: canViewFeed },
        { key: 'exceptions' as const, label: `3. Exceptions & Alerts (${exceptions.length + unreadAlertsCount})`, show: canViewExceptions },
        { key: 'devices' as const, label: `4. Offline & Devices (${offlineQueue.length} queued)`, show: canViewDevices }
      ]
        .filter((t) => t.show)
        .map((t) => (
          <Pressable
            key={t.key}
            onPress={() => { setTab(t.key); setErr(null); }}
            style={[styles.tabBtn, tab === t.key && styles.tabBtnActive]}
          >
            <Text style={{ fontSize: 13, fontWeight: '800', color: tab === t.key ? '#FFFFFF' : '#0F2747' }}>{t.label}</Text>
          </Pressable>
        ))}
    </ScrollView>
  );

  if (!activeInstitution) {
    return (
      <AppShell title="QR Scanner & Offline Sync" subtitle="Select an institution unit">
        <LoadingView label="Loading institution..." />
      </AppShell>
    );
  }

  // FULL-SCREEN PHONE / GATE KIOSK MODE (Zero admin clutter — real guard scanner app feel)
  if (kioskMode) {
    return (
      <View style={styles.kioskRoot}>
        {/* Hidden native phone camera capture (works even over plain HTTP LAN!) */}
        {Platform.OS === 'web' ? (
          <input
            ref={qrCaptureInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={handleQrImageUpload}
          />
        ) : null}

        {/* Top Compact Guard Bar */}
        <View style={styles.kioskTopBar}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: '#5EEAD4', fontSize: 13, fontWeight: '900' }} numberOfLines={1}>
              {activeInstitution.name} · {gateName}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: simulateOffline ? '#EA580C' : wsConnected ? '#16A34A' : '#38BDF8' }} />
              <Text style={{ color: '#CBD5E1', fontSize: 11, fontWeight: '700' }}>
                {simulateOffline ? 'OFFLINE' : 'LIVE'}{offlineQueue.length > 0 ? ` · ${offlineQueue.length} queued` : ''}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <Pressable onPress={() => setSoundEnabled((v) => !v)} style={styles.kioskChipBtn}>
              <Text style={styles.kioskChipTxt}>{soundEnabled ? '🔊' : '🔇'}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (kioskOnly) {
                  stopCamera();
                  router.push((tenant?.slug ? `/${tenant.slug}/scanner` : '/admin/scanner') as any);
                } else {
                  setKioskMode(false);
                }
              }}
              style={[styles.kioskChipBtn, { backgroundColor: '#334155' }]}
            >
              <Text style={styles.kioskChipTxt}>Exit</Text>
            </Pressable>
          </View>
        </View>

        {/* Compact Mode Pills */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, maxHeight: 46 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingVertical: 6 }}>
          {permittedModes.map((m) => (
            <Pressable
              key={m.key}
              onPress={() => setScanMode(m.key)}
              style={[styles.kioskModePill, scanMode === m.key && { backgroundColor: '#0D9488', borderColor: '#2DD4BF' }]}
            >
              <Text style={{ fontSize: 12, fontWeight: '900', color: '#FFFFFF' }}>{m.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Full-Screen Live Viewfinder */}
        <View style={styles.kioskViewport}>
          {cameraActive && Platform.OS === 'web' ? (
            <>
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', backgroundColor: '#000' }}
              />
              <canvas ref={canvasRef} style={{ display: 'none' }} />
              <View style={styles.kioskReticle} />
            </>
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 }}>
              <Text style={{ color: '#F8FAFC', fontSize: 18, fontWeight: '900', textAlign: 'center' }}>
                Gate Camera Ready
              </Text>
              <Text style={{ color: '#94A3B8', fontSize: 13, textAlign: 'center', maxWidth: 320 }}>
                {cameraError || 'Tap Start Camera for live continuous scanning, or Snap QR Photo on any phone.'}
              </Text>
              <Button label="Start Live Camera" variant="accent" onPress={() => void startCamera()} />
              {Platform.OS === 'web' ? (
                <Pressable
                  onPress={() => qrCaptureInputRef.current?.click()}
                  style={styles.kioskOutlineLightBtn}
                >
                  <Text style={styles.kioskOutlineLightTxt}>📷 Snap QR Photo (Phone Camera)</Text>
                </Pressable>
              ) : null}
            </View>
          )}

          {/* Floating Camera Action Controls */}
          <View style={styles.kioskFabRow}>
            <Pressable onPress={flipCamera} style={styles.kioskFab}>
              <Text style={styles.kioskFabTxt}>↺ Flip ({facingMode === 'environment' ? 'Back' : 'Front'})</Text>
            </Pressable>
            {torchSupported ? (
              <Pressable onPress={() => void toggleTorch()} style={[styles.kioskFab, torchOn && { backgroundColor: '#F59E0B' }]}>
                <Text style={styles.kioskFabTxt}>{torchOn ? '⚡ Torch ON' : '⚡ Torch'}</Text>
              </Pressable>
            ) : null}
            {Platform.OS === 'web' ? (
              <Pressable onPress={() => qrCaptureInputRef.current?.click()} style={styles.kioskFab}>
                <Text style={styles.kioskFabTxt}>📷 Snap QR</Text>
              </Pressable>
            ) : null}
            {cameraActive ? (
              <Pressable onPress={stopCamera} style={[styles.kioskFab, { backgroundColor: 'rgba(220,38,38,0.88)' }]}>
                <Text style={styles.kioskFabTxt}>Stop</Text>
              </Pressable>
            ) : null}
          </View>

          {/* Floating Auto-Dismissing Result Card */}
          {lastResult ? (
            <Pressable onPress={() => setLastResult(null)} style={[styles.kioskResultCard, { backgroundColor: lastResult.color }]}>
              <Text style={{ fontSize: 12, fontWeight: '900', color: 'rgba(255,255,255,0.9)', letterSpacing: 0.6 }}>
                {lastResult.label}{lastResult.isOffline ? ' · QUEUED OFFLINE' : ''}
              </Text>
              {lastResult.personName ? (
                <Text style={{ fontSize: 24, fontWeight: '900', color: '#FFFFFF', marginTop: 2 }}>{lastResult.personName}</Text>
              ) : null}
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF', marginTop: 2 }}>
                {lastResult.message}
              </Text>
              <Text style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.8)', marginTop: 4 }}>Tap to dismiss</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Bottom Collapsible Manual / USB Gun Drawer */}
        <View style={styles.kioskBottomBar}>
          <Pressable onPress={() => setShowManualDrawer((v) => !v)} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ color: '#E2E8F0', fontSize: 12.5, fontWeight: '800' }}>
              {showManualDrawer ? 'Hide Manual / USB Scanner Input' : 'Manual / USB Scanner Input'}
            </Text>
            <Text style={{ color: '#5EEAD4', fontSize: 12, fontWeight: '900' }}>{showManualDrawer ? '▼' : '▲'}</Text>
          </Pressable>
          {showManualDrawer ? (
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <TextInput
                value={qrInput}
                onChangeText={setQrInput}
                onSubmitEditing={() => void processQrSubmit(qrInput)}
                placeholder="CS1|v1|ID|token..."
                placeholderTextColor="#94A3B8"
                autoCapitalize="none"
                style={[styles.inputBox, { flex: 1, backgroundColor: '#1E293B', color: '#FFFFFF', borderColor: '#475569' }]}
              />
              <Button label="Scan" variant="accent" loading={scanning} onPress={() => void processQrSubmit(qrInput)} />
            </View>
          ) : null}
        </View>

        <Toast message={toast?.msg ?? null} tone={toast?.tone ?? 'success'} durationMs={3000} onDismiss={() => setToast(null)} />
      </View>
    );
  }

  return (
    <AppShell
      title="QR Scanner & Offline Sync"
      subtitle={`${activeInstitution.name} · Live Gate Entry/Exit · Mess · Canteen · Bus · Offline Queue`}
      stickySubHeader={stickyTabs}
    >
      {err ? (
        <View style={styles.errBox}>
          <Text style={{ color: '#991B1B', fontWeight: '700', fontSize: 13 }}>{err}</Text>
        </View>
      ) : null}

      {/* Collapsed Advanced / Tech Details toggle so guards see a clean 2-step workflow */}
      <View style={{ marginBottom: 10 }}>
        <Pressable
          onPress={() => setShowAdvanced((v) => !v)}
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' }}
        >
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#475569' }}>
            {showAdvanced ? '▾ Hide Advanced / Tech Details' : '▸ Advanced / Tech Details (Offline Pack, Telemetry & Kiosk Link)'}
          </Text>
          <Badge
            label={simulateOffline ? 'Offline Test' : offlineQueue.length > 0 ? `${offlineQueue.length} queued` : 'Ready'}
            color={simulateOffline ? '#EA580C' : offlineQueue.length > 0 ? '#D97706' : '#166534'}
          />
        </Pressable>
        {showAdvanced ? (
          <View style={[styles.statusBar, { marginTop: 8 }]}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, width: '100%', flexShrink: 1, minWidth: 0 }}>
              <Badge label={simulateOffline ? 'SIMULATED OFFLINE' : wsConnected ? 'LIVE ONLINE SYNC' : 'HTTP ONLINE'} color={simulateOffline ? '#EA580C' : wsConnected ? '#16A34A' : '#0284C7'} />
              <Badge label={`Offline Pack: ${offlinePack ? `${offlinePack.cards.length} cards` : 'Not downloaded'}`} color="#0F2747" />
              <Badge label={`Queue: ${offlineQueue.length}`} color={offlineQueue.length > 0 ? '#D97706' : '#64748B'} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', width: '100%', flexShrink: 1, minWidth: 0 }}>
              <Pressable
                onPress={() => setSimulateOffline((v) => !v)}
                style={[
                  styles.pill,
                  { height: 42, justifyContent: 'center', alignItems: 'center' },
                  simulateOffline && { backgroundColor: '#EA580C', borderColor: '#EA580C' }
                ]}
              >
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: simulateOffline ? '#FFF' : '#334155' }}>
                  {simulateOffline ? 'Go Back Online' : 'Test Offline Mode'}
                </Text>
              </Pressable>
              <Button label={downloadingPack ? 'Caching...' : 'Download Offline Pack'} variant="outline" loading={downloadingPack} onPress={() => void handleDownloadOfflinePack()} />
              <Button label="Copy Kiosk Link" variant="outline" onPress={copyKioskLink} />
              {offlineQueue.length > 0 ? (
                <Button label={syncingBatch ? 'Syncing...' : `Sync Queue (${offlineQueue.length})`} variant="accent" loading={syncingBatch} onPress={() => void handleSyncOfflineQueue()} />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {/* TAB 1: LIVE SCANNER */}
      {tab === 'scan' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <Text style={styles.secTitle}>Step 1 — Pick Where You Are</Text>
              <Pressable onPress={() => setSoundEnabled((v) => !v)} style={styles.pill}>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F2747' }}>{soundEnabled ? 'Beep: ON' : 'Beep: OFF'}</Text>
              </Pressable>
            </View>
            <View style={styles.pillRow}>
              {permittedModes.map((m) => (
                <Pressable key={m.key} onPress={() => setScanMode(m.key)} style={[styles.pill, scanMode === m.key && styles.pillActive]}>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: scanMode === m.key ? '#FFF' : '#334155' }}>{m.label}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={[styles.secTitle, { marginTop: 12, marginBottom: 6 }]}>Step 2 — Scan Card</Text>
            <View style={styles.grid}>
              <View style={{ width: 210 }}>
                <FormField label="Counter / Gate Label" value={gateName} onChangeText={setGateName} placeholder="Main Gate" helper="Example: Main Gate, Bus #2, Mess Hall" />
              </View>
              <View style={{ flex: 1, minWidth: 260 }}>
                <Text style={styles.lbl}>Scan ID card or paste code</Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                  <TextInput
                    ref={inputRef}
                    value={qrInput}
                    onChangeText={setQrInput}
                    onSubmitEditing={() => void processQrSubmit(qrInput)}
                    placeholder="Scan card with gun or type code..."
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.inputBox, { flex: 1 }]}
                  />
                  <Button label={scanning ? 'Checking...' : 'Scan Now'} variant="primary" loading={scanning} onPress={() => void processQrSubmit(qrInput)} />
                </View>
              </View>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}>
              {!cameraActive ? (
                <Button label={isPhone ? 'Start Phone Camera' : 'Start Camera Scanner'} variant="accent" size="lg" onPress={() => void startCamera()} />
              ) : (
                <Button label="Stop Camera" variant="danger" size="lg" onPress={stopCamera} />
              )}
              <Button
                label="Full-Screen Phone / Gate Kiosk"
                variant="primary"
                onPress={() => {
                  setKioskMode(true);
                  if (!cameraActive) void startCamera(defaultFacing);
                }}
              />
              <Pressable onPress={flipCamera} style={[styles.pill, { height: 42, justifyContent: 'center' }]}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747' }}>
                  ↺ {facingMode === 'environment' ? 'Back Cam' : 'Front Cam'}
                </Text>
              </Pressable>
              {Platform.OS === 'web' ? (
                <>
                  <input
                    ref={qrFileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleQrImageUpload}
                  />
                  <input
                    ref={qrCaptureInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    style={{ display: 'none' }}
                    onChange={handleQrImageUpload}
                  />
                  <Button label="Take Photo (Phone Cam)" variant="outline" onPress={() => qrCaptureInputRef.current?.click()} />
                  <Button label="Upload Saved Image" variant="outline" onPress={() => qrFileInputRef.current?.click()} />
                </>
              ) : null}
              {canAllocateTempPass ? (
                <Button
                  label="Allocate Temp ID"
                  variant="outline"
                  onPress={() => {
                    setPoolErr(null);
                    setPoolAllocExpiry('23:59');
                    setPoolAllocOpen(true);
                  }}
                />
              ) : null}
            </View>
            <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 8, lineHeight: 17 }}>
              <Text style={{ fontWeight: '800', color: '#0F2747' }}>Which option should I pick?</Text>{'\n'}
              • <Text style={{ fontWeight: '800' }}>Start Camera Scanner</Text> — Live continuous scan (works on <Text style={{ fontWeight: '700' }}>https://</Text> links or <Text style={{ fontWeight: '700' }}>localhost</Text>).{'\n'}
              • <Text style={{ fontWeight: '800' }}>Take Photo</Text> — Opens your phone camera to snap one ID card photo (works even over plain Wi-Fi HTTP).{'\n'}
              • <Text style={{ fontWeight: '800' }}>Upload Saved Image</Text> — Pick a photo/screenshot of an ID card from your phone or computer.
            </Text>

            {cameraError ? (
              <View style={{ marginTop: 8, padding: 10, borderRadius: 8, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D', gap: 6 }}>
                <Text style={{ fontSize: 12, color: '#92400E', fontWeight: '700' }}>{cameraError}</Text>
                {Platform.OS === 'web' ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {typeof window !== 'undefined' && window.isSecureContext === false ? (
                      <Button
                        label="🔒 Enable Live Camera (HTTPS :8443)"
                        variant="primary"
                        onPress={() => {
                          window.location.href = `https://${window.location.hostname}:8443${window.location.pathname}${window.location.search}`;
                        }}
                      />
                    ) : null}
                    <Button label="📱 Snap QR Photo (Native Camera)" variant="accent" onPress={() => qrCaptureInputRef.current?.click()} />
                    <Button label="🖼️ Upload QR Image" variant="outline" onPress={() => qrFileInputRef.current?.click()} />
                  </View>
                ) : null}
              </View>
            ) : null}

            {cameraActive && Platform.OS === 'web' ? (
              <View style={{ marginTop: 12, alignItems: 'center', gap: 6 }}>
                <View style={{ position: 'relative', width: '100%', maxWidth: 440, borderRadius: 12, overflow: 'hidden', borderWidth: 3, borderColor: '#0D9488', backgroundColor: '#000' }}>
                  <video
                    ref={videoRef}
                    muted
                    playsInline
                    autoPlay
                    style={{ width: '100%', display: 'block', backgroundColor: '#000' }}
                  />
                  <canvas ref={canvasRef} style={{ display: 'none' }} />
                  <View style={{ position: 'absolute', top: '20%', left: '20%', right: '20%', bottom: '20%', borderWidth: 2, borderColor: '#2DD4BF', borderRadius: 10, pointerEvents: 'none' }} />
                </View>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }}>
                  ● Camera active — hold any Smart QR card steady inside the box.
                </Text>
              </View>
            ) : null}
          </Card>

          {/* GIANT COLOR-CODED INSTANT RESULT BANNER */}
          {lastResult ? (
            <View style={[styles.resultBanner, { backgroundColor: lastResult.color }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                {lastResult.photoUrl ? (
                  Platform.OS === 'web' ? (
                    React.createElement('img', {
                      src: lastResult.photoUrl,
                      alt: lastResult.personName || 'Photo',
                      style: {
                        width: 78,
                        height: 92,
                        borderRadius: 10,
                        objectFit: 'cover',
                        border: '2px solid rgba(255,255,255,0.85)',
                        backgroundColor: '#FFFFFF',
                        flexShrink: 0
                      }
                    })
                  ) : (
                    <Image
                      source={{ uri: lastResult.photoUrl }}
                      style={{ width: 78, height: 92, borderRadius: 10, borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: '#FFFFFF' }}
                      resizeMode="cover"
                    />
                  )
                ) : null}
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={styles.resultLabel}>{lastResult.label}{lastResult.isOffline ? ' · QUEUED' : ''}</Text>
                  {lastResult.personName ? (
                    <Text style={styles.resultPerson}>{lastResult.personName}</Text>
                  ) : null}
                  <Text style={styles.resultMeta}>
                    {[lastResult.uniqueId, lastResult.classInfo, lastResult.passMeta].filter(Boolean).join(' · ')}
                  </Text>
                  <Text style={styles.resultMsg}>{lastResult.message}</Text>
                </View>
              </View>

              {!lastResult.allowed && !lastResult.isOffline && lastResult.rawPayload ? (
                <View style={styles.overrideBox}>
                  <TextInput
                    value={overrideReason}
                    onChangeText={setOverrideReason}
                    placeholder="Guard override reason (e.g. Principal approved late entry)"
                    placeholderTextColor="#64748B"
                    style={[styles.inputBox, { flex: 1, minWidth: 220, backgroundColor: '#FFFFFF' }]}
                  />
                  <Button
                    label="Allow Override"
                    variant="outline"
                    onPress={() => {
                      if (overrideReason.trim().length < 3) {
                        setErr('Enter a short reason to apply a guard override.');
                        return;
                      }
                      void processQrSubmit(lastResult.rawPayload!, overrideReason.trim());
                    }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Recent Live Scans */}
          <Card>
            <Text style={styles.secTitle}>Recent Scans Today ({events.length})</Text>
            {events.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: '#64748B', paddingVertical: 8 }}>No scans recorded yet for {feedDate}.</Text>
            ) : (
              <View style={{ gap: 6, marginTop: 8 }}>
                {events.slice(0, 12).map((ev) => (
                  <View key={ev.id} style={styles.miniEventRow}>
                    <View style={[styles.colorBar, { backgroundColor: ev.display_color }]} />
                    <View style={{ flex: 1, minWidth: 180 }}>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F2747' }}>
                        {ev.person_name || ev.meta?.visitor_name || ev.unique_id || 'Unknown QR'}
                        {ev.unique_id ? <Text style={{ fontSize: 11.5, fontWeight: '600', color: '#64748B' }}> ({ev.unique_id})</Text> : null}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: '#475569' }}>
                        {ev.scan_mode} · {ev.gate_name} · {ev.reason_message}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Badge label={String(ev.outcome).replace(/_/g, ' ')} color={ev.display_color} />
                      <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                        {formatTime(ev.device_scanned_at)}{ev.is_offline_sync ? ' · OFFLINE' : ''}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </Card>
        </View>
      ) : null}

      {/* TAB 2: LIVE ATTENDANCE FEED */}
      {tab === 'feed' ? (
        <View style={{ gap: 14 }}>
          <View style={styles.kpiRow}>
            {[
              { label: 'Present Today', val: `${summary?.present_people ?? 0}/${summary?.total_students ?? 0}`, color: '#0F2747' },
              { label: 'On Time', val: summary?.on_time ?? 0, color: '#16A34A' },
              { label: 'Late', val: summary?.late ?? 0, color: '#EA580C' },
              { label: 'Exited', val: summary?.exited ?? 0, color: '#0284C7' },
              { label: 'Blocked', val: summary?.blocked ?? 0, color: '#DC2626' },
              { label: 'Offline Synced', val: summary?.offline_synced ?? 0, color: '#7C3AED' }
            ].map((k) => (
              <View key={k.label} style={[styles.kpiCard, { borderTopColor: k.color }]}>
                <Text style={[styles.kpiVal, { color: k.color }]}>{k.val}</Text>
                <Text style={styles.kpiLbl}>{k.label}</Text>
              </View>
            ))}
          </View>

          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 10, marginBottom: 12 }}>
              <View style={{ width: 195 }}>
                <CalendarDatePickerField label="Date" value={feedDate} onChange={setFeedDate} />
              </View>
              <TextInput
                value={feedSearch}
                onChangeText={setFeedSearch}
                placeholder="Search name, ID, visitor, gate..."
                style={[styles.inputBox, { flex: 1, minWidth: 200 }]}
              />
              <Button label={loading ? 'Loading...' : 'Apply'} variant="primary" loading={loading} onPress={() => void loadSummaryAndFeed(false)} />
              <Button label="Export CSV" variant="outline" onPress={() => void handleExportCsv()} />
            </View>

            <View style={styles.pillRow}>
              <Pressable onPress={() => setFeedMode('')} style={[styles.pill, !feedMode && styles.pillActive]}>
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: !feedMode ? '#FFF' : '#334155' }}>All Modes</Text>
              </Pressable>
              {MODES.filter((m) => m.key !== 'STATUS_CHECK').map((m) => (
                <Pressable key={m.key} onPress={() => setFeedMode(feedMode === m.key ? '' : m.key)} style={[styles.pill, feedMode === m.key && styles.pillActive]}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: feedMode === m.key ? '#FFF' : '#334155' }}>{m.label}</Text>
                </Pressable>
              ))}
              <Pressable onPress={() => setFeedOutcome(feedOutcome === 'BLOCKED' ? '' : 'BLOCKED')} style={[styles.pill, feedOutcome === 'BLOCKED' && { backgroundColor: '#DC2626', borderColor: '#DC2626' }]}>
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: feedOutcome === 'BLOCKED' ? '#FFF' : '#DC2626' }}>Blocked Only</Text>
              </Pressable>
            </View>

            <View style={styles.tableHeader}>
              <Text style={[styles.colHead, { width: 105 }]}>TIME</Text>
              <Text style={[styles.colHead, { flex: 1.8, minWidth: 170 }]}>PERSON / VISITOR</Text>
              <Text style={[styles.colHead, { width: 140 }]}>MODE &amp; GATE</Text>
              <Text style={[styles.colHead, { flex: 2, minWidth: 190 }]}>RESULT &amp; MESSAGE</Text>
            </View>
            {events.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: '#64748B', padding: 14 }}>No scan records match this filter.</Text>
            ) : (
              events.map((ev) => (
                <View key={ev.id} style={styles.feedRow}>
                  <Text style={{ width: 105, fontSize: 11.5, fontWeight: '700', color: '#334155' }}>
                    {formatTime(ev.device_scanned_at)}
                    {ev.is_offline_sync ? '\nOFFLINE' : ''}
                  </Text>
                  <View style={{ flex: 1.8, minWidth: 170 }}>
                    <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>
                      {ev.person_name || ev.meta?.visitor_name || ev.unique_id || 'Unknown'}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>
                      {[ev.unique_id, ev.class_name, ev.section].filter(Boolean).join(' · ') || ev.pass_category || '—'}
                    </Text>
                  </View>
                  <View style={{ width: 140 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>{ev.scan_mode}</Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>{ev.gate_name}</Text>
                  </View>
                  <View style={{ flex: 2, minWidth: 190, gap: 3, alignItems: 'flex-start' }}>
                    <Badge label={String(ev.outcome).replace(/_/g, ' ')} color={ev.display_color} />
                    <Text style={{ fontSize: 11.5, color: '#475569' }}>{ev.reason_message}</Text>
                  </View>
                </View>
              ))
            )}
          </Card>
        </View>
      ) : null}

      {/* TAB 3: SYNC EXCEPTIONS & ALERTS */}
      {tab === 'exceptions' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={styles.secTitle}>Open Sync Exceptions &amp; Repeat-Scan Abuse ({exceptions.length})</Text>
            {exceptions.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: '#16A34A', fontWeight: '700', paddingVertical: 8 }}>No open sync conflicts or abuse flags!</Text>
            ) : (
              exceptions.map((ex) => (
                <View key={ex.id} style={styles.exceptionCard}>
                  <View style={{ flex: 1, minWidth: 220 }}>
                    <Badge label={ex.sync_exception_flag ? `CLOCK SKEW (${ex.clock_skew_seconds}s)` : 'REPEAT ABUSE'} color={ex.display_color || '#DC2626'} />
                    <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
                      {ex.person_name || ex.meta?.visitor_name || ex.unique_id || 'Unknown'} · {ex.gate_name}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#475569' }}>{ex.sync_exception_reason || ex.reason_message}</Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>Scanned {formatTime(ex.device_scanned_at)} · Received {formatTime(ex.server_received_at)}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextInput
                      value={resolveNotes[ex.id] || ''}
                      onChangeText={(v) => setResolveNotes((prev) => ({ ...prev, [ex.id]: v }))}
                      placeholder="Resolution note..."
                      style={[styles.inputBox, { width: 200 }]}
                    />
                    <Button label="Resolve" variant="accent" onPress={() => void handleResolveException(ex.id)} />
                  </View>
                </View>
              ))
            )}
          </Card>

          <Card>
            <Text style={styles.secTitle}>Live Operational Alerts ({unreadAlertsCount} unread)</Text>
            {alerts.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: '#64748B', paddingVertical: 8 }}>No alerts yet.</Text>
            ) : (
              alerts.map((a) => (
                <View key={a.id} style={[styles.miniEventRow, !a.is_read && { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F2747' }}>{a.title}</Text>
                    <Text style={{ fontSize: 12, color: '#475569' }}>{a.message}</Text>
                    <Text style={{ fontSize: 10.5, color: '#64748B' }}>{new Date(a.created_at).toLocaleString()}</Text>
                  </View>
                  {!a.is_read ? (
                    <Button label="Mark Read" variant="outline" onPress={() => void handleMarkAlertRead(a.id)} />
                  ) : (
                    <Badge label="READ" color="#64748B" />
                  )}
                </View>
              ))
            )}
          </Card>
        </View>
      ) : null}

      {/* TAB 4: OFFLINE QUEUE & REGISTERED DEVICES */}
      {tab === 'devices' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={styles.secTitle}>Offline Pack &amp; Pending Queue</Text>
            <Text style={{ fontSize: 12.5, color: '#475569', marginVertical: 6 }}>
              {offlinePack
                ? `Cached ${offlinePack.cards.length} active card hashes · Settings v${offlinePack.settingsVersion} · Last cached ${new Date(offlinePack.syncedAt).toLocaleString()}`
                : 'No offline pack cached yet. Click "Download Offline Pack" above so scanning continues seamlessly during internet outages.'}
            </Text>
            {offlineQueue.length > 0 ? (
              <View style={{ gap: 6, marginTop: 8 }}>
                {offlineQueue.map((q) => (
                  <View key={q.client_event_id} style={styles.miniEventRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>
                        {q.local_preview?.label || q.scan_mode} · {q.gate_name}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>{formatTime(q.device_scanned_at)} · {q.local_preview?.message}</Text>
                    </View>
                    <Badge label="QUEUED" color="#D97706" />
                  </View>
                ))}
                <Button label={syncingBatch ? 'Syncing...' : `Upload & Sync ${plural(offlineQueue.length, 'Queued Scan')}`} variant="accent" loading={syncingBatch} onPress={() => void handleSyncOfflineQueue()} />
              </View>
            ) : (
              <Text style={{ fontSize: 12, color: '#16A34A', fontWeight: '700' }}>Queue is empty — all scans are synced with PostgreSQL.</Text>
            )}
          </Card>

          <Card>
            <Text style={styles.secTitle}>Register Scanner Device / Kiosk</Text>
            <View style={styles.grid}>
              <View style={{ width: 160 }}>
                <FormField label="Device Code *" placeholder="e.g. GATE-01" value={devCode} onChangeText={setDevCode} />
              </View>
              <View style={{ flex: 1, minWidth: 200 }}>
                <FormField label="Device Name *" placeholder="e.g. Main Gate Tablet" value={devName} onChangeText={setDevName} />
              </View>
              <View style={{ width: 180 }}>
                <FormField label="Gate / Location" placeholder="e.g. Main Gate" value={devGate} onChangeText={setDevGate} />
              </View>
            </View>
            <View style={[styles.pillRow, { marginTop: 8 }]}>
              {MODES.filter((m) => m.key !== 'STATUS_CHECK').map((m) => (
                <Pressable key={m.key} onPress={() => setDevMode(m.key as OfflineScanMode)} style={[styles.pill, devMode === m.key && styles.pillActive]}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: devMode === m.key ? '#FFF' : '#334155' }}>{m.label}</Text>
                </Pressable>
              ))}
            </View>
            <Button label={savingDev ? 'Registering...' : 'Register Device'} variant="primary" loading={savingDev} onPress={() => void handleRegisterDevice()} />

            <View style={{ gap: 8, marginTop: 14 }}>
              {devices.length === 0 ? (
                <Text style={{ fontSize: 12, color: '#64748B' }}>No scanner devices registered yet.</Text>
              ) : (
                devices.map((d) => (
                  <View key={d.id} style={styles.miniEventRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 13, fontWeight: '900', color: '#0F2747' }}>{d.device_name} ({d.device_code})</Text>
                      <Text style={{ fontSize: 11.5, color: '#475569' }}>
                        {d.default_mode} · {d.gate_name} · Last sync: {d.last_sync_at ? new Date(d.last_sync_at).toLocaleString() : 'Never'}
                      </Text>
                    </View>
                    <Badge label={d.status} color="#16A34A" />
                    <Button label="Remove" variant="danger" onPress={() => void handleDeleteDevice(d.id)} />
                  </View>
                ))
              )}
            </View>
          </Card>
        </View>
      ) : null}

      {/* Scan-to-Allocate Reusable Temporary ID Modal */}
      <Modal visible={poolAllocOpen} transparent animationType="fade" onRequestClose={() => setPoolAllocOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 16 }}>
          <View style={{ width: '100%', maxWidth: 440, backgroundColor: '#FFFFFF', borderRadius: 14, padding: 20, borderWidth: 1.5, borderColor: '#0284C7', gap: 10 }}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747' }}>
              Guard-Only Temp ID Link &amp; Mark Present
            </Text>
            <Text style={{ fontSize: 12.5, color: '#475569' }}>
              Verified Entry Gate session required. Link this Temp Pass to a student/visitor; later scans before expiry mark Present / Duplicate / Exit automatically.
            </Text>
            {poolErr ? (
              <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 8, padding: 10 }}>
                <Text style={{ color: '#991B1B', fontSize: 12, fontWeight: '700' }}>{poolErr}</Text>
              </View>
            ) : null}
            <FormField label="Temp Card Code *" value={poolAllocCode} onChangeText={(v) => setPoolAllocCode(v.toUpperCase())} placeholder="e.g. TMP-001" />
            <FormField label="Student / Visitor SRN or ID *" value={poolAllocSrn} onChangeText={setPoolAllocSrn} placeholder="Type SRN or search..." />
            <FormField label="Full Name *" value={poolAllocName} onChangeText={setPoolAllocName} placeholder="Type name to auto-suggest..." />
            {poolPeopleHint.length > 0 ? (
              <View style={{ maxHeight: 130, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#F8FAFC', padding: 4 }}>
                {poolPeopleHint.map((hp) => (
                  <Pressable
                    key={hp.id}
                    onPress={() => {
                      setPoolAllocSrn(hp.unique_id);
                      setPoolAllocName(hp.full_name);
                      setPoolPeopleHint([]);
                    }}
                    style={{ paddingVertical: 6, paddingHorizontal: 8, borderBottomWidth: 1, borderColor: '#E2E8F0' }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>{hp.full_name}</Text>
                    <Text style={{ fontSize: 11, color: '#475569' }}>
                      {hp.unique_id}{hp.class_name ? ` · ${hp.class_name}${hp.section ? `-${hp.section}` : ''}` : ''}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <ClockTimePicker label="Valid Until (Today)" value={poolAllocExpiry} onChange={setPoolAllocExpiry} />
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A' }}>
                Reason for Temp ID <Text style={{ color: '#DC2626' }}>*</Text>
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {['Forgot ID Card', 'Lost ID', 'New Admission / Pending ID', 'Damaged ID', 'Visitor / Guest', 'Other'].map((opt) => {
                  const active = poolAllocReasonChoice === opt;
                  return (
                    <Pressable
                      key={opt}
                      onPress={() => {
                        setPoolAllocReasonChoice(opt);
                        if (opt !== 'Other') setPoolAllocCustomReason('');
                        if (poolErr) setPoolErr(null);
                      }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: active ? '#0F2747' : '#CBD5E1',
                        backgroundColor: active ? '#0F2747' : '#FFFFFF'
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                        {opt}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {poolAllocReasonChoice === 'Other' ? (
                <FormField
                  label="Custom Reason *"
                  value={poolAllocCustomReason}
                  onChangeText={(v) => {
                    setPoolAllocCustomReason(v);
                    if (poolErr) setPoolErr(null);
                  }}
                  placeholder="Enter reason (e.g. Exam permission slip)"
                />
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <Button
                label="Cancel"
                variant="outline"
                onPress={() => {
                  setPoolAllocOpen(false);
                  setPoolAllocReasonChoice('');
                  setPoolAllocCustomReason('');
                  setPoolErr(null);
                }}
              />
              <Button label={poolAllocBusy ? 'Allocating...' : 'Allocate & Mark Present'} variant="accent" loading={poolAllocBusy} onPress={() => void handleAllocatePoolCard()} />
            </View>
          </View>
        </View>
      </Modal>

      <Toast message={toast?.msg ?? null} tone={toast?.tone ?? 'success'} durationMs={3000} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  tabBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  tabBtnActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  errBox: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2', marginBottom: 10 },
  statusBar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', marginBottom: 12 },
  secTitle: { fontSize: 16, fontWeight: '900', color: '#0F2747', marginBottom: 4 },
  lbl: { fontSize: 12, fontWeight: '700', color: '#0F172A' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  pillActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  inputBox: { height: 40, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, backgroundColor: '#FFFFFF', fontSize: 13 },
  resultBanner: { padding: 20, borderRadius: 14, gap: 4 },
  resultLabel: { fontSize: 13, fontWeight: '900', color: 'rgba(255,255,255,0.92)', letterSpacing: 0.8 },
  resultPerson: { fontSize: 28, fontWeight: '900', color: '#FFFFFF' },
  resultMeta: { fontSize: 13, fontWeight: '700', color: 'rgba(255,255,255,0.92)' },
  resultMsg: { fontSize: 15, fontWeight: '800', color: '#FFFFFF', marginTop: 4 },
  overrideBox: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: 'rgba(255,255,255,0.3)', alignItems: 'center' },
  miniEventRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  colorBar: { width: 6, height: 38, borderRadius: 3 },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: { flex: 1, minWidth: 135, backgroundColor: '#FFFFFF', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', borderTopWidth: 3, paddingHorizontal: 14, paddingVertical: 12 },
  kpiVal: { fontSize: 24, fontWeight: '900' },
  kpiLbl: { fontSize: 11, fontWeight: '700', color: '#64748B', marginTop: 2 },
  tableHeader: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  colHead: { fontSize: 10.5, fontWeight: '900', color: '#475569' },
  feedRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  exceptionCard: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2', marginTop: 8 },
  kioskRoot: { flex: 1, width: '100%', backgroundColor: '#020617', minHeight: Platform.OS === 'web' ? ('100vh' as any) : undefined },
  kioskTopBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 10, backgroundColor: '#0F172A', borderBottomWidth: 1, borderColor: '#1E293B', gap: 8 },
  kioskChipBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: '#1E293B' },
  kioskChipTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  kioskModePill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#334155', backgroundColor: '#1E293B' },
  kioskViewport: { flex: 1, position: 'relative', backgroundColor: '#000000', overflow: 'hidden', minHeight: 380 },
  kioskReticle: { position: 'absolute', top: '18%', left: '14%', right: '14%', bottom: '22%', borderWidth: 3, borderColor: '#2DD4BF', borderRadius: 18, pointerEvents: 'none' },
  kioskFabRow: { position: 'absolute', bottom: 16, left: 12, right: 12, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  kioskFab: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 999, backgroundColor: 'rgba(15,23,42,0.85)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  kioskFabTxt: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' },
  kioskResultCard: { position: 'absolute', left: 14, right: 14, bottom: 72, borderRadius: 16, padding: 18, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 12 },
  kioskBottomBar: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: '#0F172A', borderTopWidth: 1, borderColor: '#1E293B' },
  kioskOutlineLightBtn: { minHeight: 46, paddingHorizontal: 20, borderRadius: 10, borderWidth: 1.5, borderColor: 'rgba(248,250,252,0.45)', backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  kioskOutlineLightTxt: { color: '#F8FAFC', fontSize: 14, fontWeight: '800' }
});
