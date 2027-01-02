import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { DEFAULT_TEMP_PASS_REASONS, formatIssueReasonLabel } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { getCurrentTime12hParts, getTodayISO } from '@/components/ClockTimePicker';
import { ReusableTempPoolCard } from '@/components/ReusableTempPoolCard';
import { Badge, Button, Card, FormField, NumberField } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { plural } from '@/utils/format';

export interface TempPassHubProps {
  institutionId: string;
  people: any[];
  customReasons: string[];
  onSaveReasons: (nextReasons: string[]) => Promise<void>;
  customClasses?: string[];
  onSaveClasses?: (nextClasses: string[]) => Promise<void>;
  onOpenPrintModal: (opts: {
    category: 'QR_ID';
    tempPassIds?: string[];
    eventBatchId?: string;
    label: string;
  }) => void;
  onCustomizeDesign: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  onError: (msg: string) => void;
  onGoToTab3: () => void;
  scrollToTop?: () => void;
}

type SubTabKey = 'person' | 'visitor' | 'event';
type FilterKey =
  | 'NONE'
  | 'NOT_RETURNED_EXIT'
  | 'TEMP_PERSON'
  | 'VISITOR'
  | 'AVAILABLE'
  | 'EVENT'
  | 'PENDING'
  | 'RETURNED';

const formatExpiryLocal = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
};

const to24HourHHMM = (hr12Str: string, minStr: string, period: 'AM' | 'PM'): string | undefined => {
  const hRaw = hr12Str.trim();
  if (!hRaw) return undefined;
  const h = Number(hRaw);
  const m = minStr.trim() === '' ? 0 : Number(minStr.trim());
  if (Number.isNaN(h) || h < 1 || h > 12 || Number.isNaN(m) || m < 0 || m > 59) return undefined;
  let h24 = h % 12;
  if (period === 'PM') h24 += 12;
  return `${String(h24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

const isExpiredPass = (tp: any): boolean => {
  if (tp.status === 'AVAILABLE') return false;
  if (tp.status === 'EXPIRED') return true;
  return tp.expires_at ? new Date(tp.expires_at).getTime() < Date.now() : false;
};

const isActivePass = (tp: any): boolean =>
  tp.status === 'ACTIVE' && !tp.is_returned && !isExpiredPass(tp);

const parseGuestLines = (raw: string): Array<{ name: string; phone?: string; guests_allowed?: number }> => {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: Array<{ name: string; phone?: string; guests_allowed?: number }> = [];
  for (const line of lines) {
    if (/^name\s*,/i.test(line)) continue; // skip header row
    const parts = line.split(',').map((p) => p.trim());
    const name = parts[0];
    if (!name) continue;
    const phone = parts[1] || undefined;
    const guestsNum = parts[2] ? Number(parts[2]) : undefined;
    out.push({
      name,
      phone,
      guests_allowed: guestsNum && Number.isFinite(guestsNum) && guestsNum >= 1 ? Math.min(50, Math.round(guestsNum)) : undefined
    });
  }
  return out;
};

export function TempPassHub({
  institutionId,
  people,
  customReasons,
  onSaveReasons,
  customClasses = [],
  onSaveClasses,
  onOpenPrintModal,
  onCustomizeDesign,
  onToast,
  onError,
  onGoToTab3,
  scrollToTop
}: TempPassHubProps) {
  const { accessToken, wsConnected, lastWsEvent } = useAuth();

  const [subTab, setSubTab] = useState<SubTabKey>('person');
  const [tempPasses, setTempPasses] = useState<any[]>([]);
  const [eventBatches, setEventBatches] = useState<any[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [livePulse, setLivePulse] = useState(false);

  // Student / Staff Temp Pass Form
  const [tempMode, setTempMode] = useState<'BULK_PEOPLE' | 'ANON'>('BULK_PEOPLE');
  const [tempBulkSearch, setTempBulkSearch] = useState('');
  const [tempBulkAppliedSearch, setTempBulkAppliedSearch] = useState('');
  const [tempBulkPersonIds, setTempBulkPersonIds] = useState<string[]>([]);
  const [tempCount, setTempCount] = useState<number | null>(null);
  const [tempValidDate, setTempValidDate] = useState(getTodayISO);
  const [tempHour12, setTempHour12] = useState(() => getCurrentTime12hParts().hour12);
  const [tempMin, setTempMin] = useState(() => getCurrentTime12hParts().min);
  const [tempPeriod, setTempPeriod] = useState<'AM' | 'PM'>(() => getCurrentTime12hParts().period);
  const [tempMaxScans, setTempMaxScans] = useState<number | null>(null);
  const [tempReturnReq, setTempReturnReq] = useState(true);
  const [tempReason, setTempReason] = useState('');
  const [showAddReason, setShowAddReason] = useState(false);
  const [newReasonText, setNewReasonText] = useState('');
  const [issuingTemp, setIssuingTemp] = useState(false);
  const [lastIssuedTempIds, setLastIssuedTempIds] = useState<string[]>([]);

  // Visitor / Outsider Desk Form
  const [visReusable, setVisReusable] = useState(true);
  const [visSelectedBadgeId, setVisSelectedBadgeId] = useState<string | null>(null);
  const [visBadgeCode, setVisBadgeCode] = useState('');
  const [visName, setVisName] = useState('');
  const [visPhone, setVisPhone] = useState('');
  const [visPurpose, setVisPurpose] = useState('');
  const [visWhomToMeet, setVisWhomToMeet] = useState('');
  const [visValidDate, setVisValidDate] = useState(getTodayISO);
  const [visHour12, setVisHour12] = useState(() => getCurrentTime12hParts().hour12);
  const [visMin, setVisMin] = useState(() => getCurrentTime12hParts().min);
  const [visPeriod, setVisPeriod] = useState<'AM' | 'PM'>(() => getCurrentTime12hParts().period);
  const [visMaxScans, setVisMaxScans] = useState<number | null>(null);
  const [visReturnReq, setVisReturnReq] = useState(false);
  const [checkingInVisitor, setCheckingInVisitor] = useState(false);
  const [latestIssuedPreview, setLatestIssuedPreview] = useState<{ card: any; qrDataUrl: string } | null>(null);

  // Event / Annual Day / Family Pass Form
  const [evtName, setEvtName] = useState('');
  const [evtDate, setEvtDate] = useState(getTodayISO);
  const [evtHour12, setEvtHour12] = useState(() => getCurrentTime12hParts().hour12);
  const [evtMin, setEvtMin] = useState(() => getCurrentTime12hParts().min);
  const [evtPeriod, setEvtPeriod] = useState<'AM' | 'PM'>(() => getCurrentTime12hParts().period);
  const [evtGuestsPerPass, setEvtGuestsPerPass] = useState<number | null>(null);
  const [evtMaxScans, setEvtMaxScans] = useState<number | null>(null);
  const [evtReturnReq, setEvtReturnReq] = useState(false);
  const [evtSource, setEvtSource] = useState<'ENROLLED_STUDENTS' | 'GUEST_LIST' | 'BLANK_BATCH'>('ENROLLED_STUDENTS');
  const [evtSelectedClasses, setEvtSelectedClasses] = useState<string[]>([]);
  const [showAddClass, setShowAddClass] = useState(false);
  const [newClassText, setNewClassText] = useState('');
  const [savingClass, setSavingClass] = useState(false);
  const [evtGuestText, setEvtGuestText] = useState('');
  const [evtBlankCount, setEvtBlankCount] = useState<number | null>(null);
  const [generatingEvent, setGeneratingEvent] = useState(false);
  const csvInputRef = useRef<any>(null);

  // Shared Search-First Pass Register
  const [filter, setFilter] = useState<FilterKey>('NONE');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [appliedEventBatchId, setAppliedEventBatchId] = useState<string | null>(null);
  const [appliedEventBatchName, setAppliedEventBatchName] = useState<string | null>(null);
  const [visiblePassIds, setVisiblePassIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals
  const [undoConfirmPass, setUndoConfirmPass] = useState<any | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [deleteBatchConfirm, setDeleteBatchConfirm] = useState<any | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);

  const reasonsList = customReasons.length ? customReasons : [...DEFAULT_TEMP_PASS_REASONS];

  const loadData = useCallback(async (silent = false) => {
    if (!institutionId) return;
    if (!silent) setLoadingList(true);
    try {
      const [tpRes, ebRes] = await Promise.all([
        apiRequest<{ items: any[] }>(`/api/v1/cards/temp-passes?institutionId=${encodeURIComponent(institutionId)}`),
        apiRequest<{ items: any[] }>(`/api/v1/cards/event-batches?institutionId=${encodeURIComponent(institutionId)}`)
      ]);
      setTempPasses(tpRes.items ?? []);
      setEventBatches(ebRes.items ?? []);
      setLastSyncedAt(new Date());
      if (silent) {
        setLivePulse(true);
        setTimeout(() => setLivePulse(false), 1200);
      }
    } catch (e: any) {
      if (!silent) onError(e.message || 'Failed to load temporary passes');
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [institutionId, onError]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  // Real-time WebSocket sync across all open Admin & Gate tabs
  useEffect(() => {
    if (!lastWsEvent) return;
    if (lastWsEvent.type === 'temp_pass.updated') {
      const pInst = lastWsEvent.payload?.institutionId;
      if (!pInst || pInst === institutionId) {
        void loadData(true);
      }
    }
  }, [lastWsEvent, institutionId, loadData]);

  // KPIs
  const kpiActive = useMemo(() => tempPasses.filter(isActivePass).length, [tempPasses]);
  const kpiExitUnreturned = useMemo(
    () => tempPasses.filter((tp) => !tp.is_returned && tp.return_required !== false && Boolean(tp.exit_scanned_at)).length,
    [tempPasses]
  );
  const kpiVisitorsInside = useMemo(
    () => tempPasses.filter((tp) => tp.pass_category === 'VISITOR' && isActivePass(tp)).length,
    [tempPasses]
  );
  const availableBadges = useMemo(
    () => tempPasses.filter((tp) => tp.reusable_badge && tp.status === 'AVAILABLE'),
    [tempPasses]
  );
  const kpiEventActive = useMemo(
    () => tempPasses.filter((tp) => tp.pass_category === 'EVENT_FAMILY' && isActivePass(tp)).length,
    [tempPasses]
  );
  const kpiTempPersonCount = useMemo(
    () => tempPasses.filter((tp) => (tp.pass_category || 'TEMP_PERSON') === 'TEMP_PERSON' && !tp.is_returned).length,
    [tempPasses]
  );
  const kpiPendingReturn = useMemo(
    () => tempPasses.filter((tp) => !tp.is_returned && tp.status !== 'AVAILABLE' && tp.return_required !== false).length,
    [tempPasses]
  );
  const kpiReturned = useMemo(
    () => tempPasses.filter((tp) => Boolean(tp.is_returned)).length,
    [tempPasses]
  );

  // Distinct classes merged from enrolled students + admin-configured custom classes (natural sort)
  const enrolledClassSet = useMemo(() => {
    const s = new Set<string>();
    for (const p of people) {
      if (p.person_type === 'STUDENT' && p.class_name) s.add(String(p.class_name).trim().toUpperCase());
    }
    return s;
  }, [people]);

  const classOptions = useMemo(() => {
    const map = new Map<string, { label: string; isCustom: boolean; studentCount: number }>();
    const countByUpper = new Map<string, number>();
    for (const p of people) {
      if (p.person_type === 'STUDENT' && p.is_active !== false && p.class_name) {
        const key = String(p.class_name).trim().toUpperCase();
        countByUpper.set(key, (countByUpper.get(key) ?? 0) + 1);
      }
    }
    for (const p of people) {
      if (p.person_type === 'STUDENT' && p.class_name) {
        const clean = String(p.class_name).trim();
        const key = clean.toUpperCase();
        if (!map.has(key)) {
          map.set(key, { label: clean, isCustom: false, studentCount: countByUpper.get(key) ?? 0 });
        }
      }
    }
    for (const c of customClasses) {
      const clean = c.trim();
      if (!clean) continue;
      const key = clean.toUpperCase();
      const existing = map.get(key);
      map.set(key, {
        label: existing?.label ?? clean,
        isCustom: true,
        studentCount: countByUpper.get(key) ?? 0
      });
    }
    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [people, customClasses]);

  const matchedEnrolledCount = useMemo(() => {
    const activeStudents = people.filter((p) => p.person_type === 'STUDENT' && p.is_active !== false);
    if (evtSelectedClasses.length === 0) return activeStudents.length;
    const selSet = new Set(evtSelectedClasses.map((c) => c.trim().toUpperCase()));
    return activeStudents.filter((p) => selSet.has(String(p.class_name ?? '').trim().toUpperCase())).length;
  }, [people, evtSelectedClasses]);

  // Live typeahead people picker (suggests immediately on 1st character, e.g. typing "A" shows all A-names!)
  const livePickerQuery = (tempBulkSearch || tempBulkAppliedSearch).trim().toLowerCase();
  const matchingPeople = useMemo(() => {
    if (!livePickerQuery) return [];
    const matched = people.filter((p) =>
      `${p.full_name} ${p.unique_id} ${p.class_name || ''} ${p.section || ''}`.toLowerCase().includes(livePickerQuery)
    );
    // Rank names starting with the typed query first (e.g. "A" -> Aarav, Advita, Ananya before Rahul)
    matched.sort((a, b) => {
      const aStarts = String(a.full_name || '').toLowerCase().startsWith(livePickerQuery) ? 0 : 1;
      const bStarts = String(b.full_name || '').toLowerCase().startsWith(livePickerQuery) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''));
    });
    return matched.slice(0, 40);
  }, [people, livePickerQuery]);

  const effectiveTableSearch = (searchInput || appliedSearch).trim().toLowerCase();
  const hasActiveTableQuery =
    filter !== 'NONE' ||
    effectiveTableSearch.length > 0 ||
    Boolean(appliedEventBatchId) ||
    visiblePassIds.length > 0;

  const filteredPasses = useMemo(() => {
    if (!hasActiveTableQuery) return [];
    const q = effectiveTableSearch;
    return tempPasses.filter((tp) => {
      if (appliedEventBatchId && tp.event_batch_id !== appliedEventBatchId) return false;
      if (visiblePassIds.length > 0 && !q && filter === 'NONE' && !appliedEventBatchId) {
        return visiblePassIds.includes(tp.id);
      }
      if (filter === 'NOT_RETURNED_EXIT' && (tp.is_returned || tp.return_required === false || !tp.exit_scanned_at)) return false;
      if (filter === 'TEMP_PERSON' && ((tp.pass_category || 'TEMP_PERSON') !== 'TEMP_PERSON' || tp.is_returned)) return false;
      if (filter === 'VISITOR' && (tp.pass_category !== 'VISITOR' || !isActivePass(tp))) return false;
      if (filter === 'AVAILABLE' && !(tp.reusable_badge && tp.status === 'AVAILABLE')) return false;
      if (filter === 'EVENT' && (tp.pass_category !== 'EVENT_FAMILY' || !isActivePass(tp))) return false;
      if (filter === 'PENDING' && (tp.is_returned || tp.status === 'AVAILABLE' || tp.return_required === false)) return false;
      if (filter === 'RETURNED' && !tp.is_returned) return false;
      if (!q) return true;
      const hay = `${tp.unique_id} ${tp.person_name || ''} ${tp.person_unique_id || ''} ${tp.visitor_name || ''} ${tp.visitor_phone || ''} ${tp.visitor_purpose || ''} ${tp.whom_to_meet || ''} ${tp.event_name || ''} ${tp.issue_reason || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [tempPasses, hasActiveTableQuery, filter, effectiveTableSearch, appliedEventBatchId, visiblePassIds]);

  const toggleFilter = (next: FilterKey) => {
    setAppliedEventBatchId(null);
    setAppliedEventBatchName(null);
    setVisiblePassIds([]);
    setFilter((cur) => (cur === next ? 'NONE' : next));
  };

  const downloadAuthenticatedFile = async (url: string, filename: string) => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      onError('File download is supported on the web dashboard.');
      return;
    }
    try {
      const res = await fetch(url, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.message || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      onToast(`Downloaded ${filename}`);
    } catch (e: any) {
      onError(e.message || 'Download failed');
    }
  };

  const handleDownloadCsv = (batchId?: string) => {
    const params = new URLSearchParams({ institutionId });
    if (batchId) params.set('eventBatchId', batchId);
    else if (filter === 'VISITOR') params.set('category', 'VISITOR');
    else if (filter === 'EVENT') params.set('category', 'EVENT_FAMILY');
    else if (filter === 'TEMP_PERSON') params.set('category', 'TEMP_PERSON');
    const fname = batchId ? `event-passes-${new Date().toISOString().slice(0, 10)}.csv` : `temp-passes-${new Date().toISOString().slice(0, 10)}.csv`;
    void downloadAuthenticatedFile(`${API_BASE_URL}/api/v1/cards/temp-passes/export?${params.toString()}`, fname);
  };

  const handleDownloadSinglePng = (tp: any) => {
    void downloadAuthenticatedFile(
      `${API_BASE_URL}/api/v1/cards/temp-passes/${tp.id}/qr.png`,
      `${String(tp.unique_id).replace(/[^A-Za-z0-9_-]/g, '_')}-qr.png`
    );
  };

  // Actions: Student / Staff Temp Pass
  const handleAddReason = async () => {
    const clean = newReasonText.trim();
    if (clean.length < 2) {
      onError('Reason must be at least 2 characters.');
      return;
    }
    if (reasonsList.some((r) => r.toLowerCase() === clean.toLowerCase())) {
      onError(`"${clean}" already exists.`);
      return;
    }
    const next = [...reasonsList, clean];
    await onSaveReasons(next);
    setTempReason(clean);
    setNewReasonText('');
    setShowAddReason(false);
  };

  const handleDeleteReason = async (target: string) => {
    if (reasonsList.length <= 1) {
      onError('Keep at least one reason.');
      return;
    }
    const next = reasonsList.filter((r) => r !== target);
    await onSaveReasons(next);
    if (tempReason === target) setTempReason('');
  };

  const issueTempPasses = async () => {
    if (!tempValidDate) return onError('Please choose a Valid Date using the calendar icon.');
    if (!tempMaxScans || tempMaxScans < 1) return onError('Enter Max Gate Entry / Exit Scans (1–20).');
    if (!tempReason) return onError('Select or add a Reason for this temporary pass.');
    const hhmm = to24HourHHMM(tempHour12, tempMin, tempPeriod);
    if (tempHour12.trim() && !hhmm) return onError('Enter a valid 12-hour time (Hour 1–12, Min 0–59).');
    const tzOffset = new Date().getTimezoneOffset();

    setIssuingTemp(true);
    try {
      let issuedIds: string[] = [];
      if (tempMode === 'BULK_PEOPLE') {
        if (tempBulkPersonIds.length === 0) return onError('Search and select at least one student or staff member.');
        const res = await apiRequest<{ items: Array<{ card: any }> }>('/api/v1/cards/temp-passes/bulk-for-people', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: institutionId,
            person_ids: tempBulkPersonIds,
            reason: tempReason,
            valid_date: tempValidDate,
            valid_time: hhmm,
            timezone_offset_minutes: tzOffset,
            max_scans: tempMaxScans
          })
        });
        issuedIds = (res.items ?? []).map((x) => x.card.id);
        setTempBulkPersonIds([]);
      } else {
        if (!tempCount || tempCount < 1) return onError('Enter how many blank spare passes you need.');
        const res = await apiRequest<{ items: Array<{ card: any }> }>('/api/v1/cards/temp-passes', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: institutionId,
            count: tempCount,
            reason: tempReason,
            valid_date: tempValidDate,
            valid_time: hhmm,
            timezone_offset_minutes: tzOffset,
            max_scans: tempMaxScans,
            return_required: tempReturnReq
          })
        });
        issuedIds = (res.items ?? []).map((x) => x.card.id);
        setTempCount(null);
      }
      setLastIssuedTempIds(issuedIds);
      setVisiblePassIds(issuedIds);
      setFilter('NONE');
      setAppliedSearch('');
      setAppliedEventBatchId(null);
      onToast(`Issued ${plural(issuedIds.length, 'temporary pass', 'temporary passes')}!`);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Failed to issue temporary passes');
    } finally {
      setIssuingTemp(false);
    }
  };

  const undoLastBatch = async () => {
    if (lastIssuedTempIds.length === 0) return;
    setUndoing(true);
    try {
      for (const id of lastIssuedTempIds) {
        await apiRequest(`/api/v1/cards/temp-passes/${id}`, { method: 'DELETE' });
      }
      const n = lastIssuedTempIds.length;
      setLastIssuedTempIds([]);
      setVisiblePassIds([]);
      onToast(`Undid & removed ${plural(n, 'pass', 'passes')}.`);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Undo failed');
    } finally {
      setUndoing(false);
    }
  };

  // Actions: Visitor Desk Check-in
  const handleVisitorCheckIn = async () => {
    if (visName.trim().length < 2) return onError('Enter the Visitor Name (min 2 characters).');
    if (!visValidDate) return onError('Pick a Valid Date using the calendar icon.');
    if (!visMaxScans || visMaxScans < 1) return onError('Enter Max Gate Scans (1–20).');
    const hhmm = to24HourHHMM(visHour12, visMin, visPeriod);
    if (visHour12.trim() && !hhmm) return onError('Enter a valid 12-hour time (Hour 1–12, Min 0–59).');

    setCheckingInVisitor(true);
    try {
      const res = await apiRequest<{ card: any; qrDataUrl: string }>('/api/v1/cards/visitors', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: institutionId,
          visitor_name: visName.trim(),
          visitor_phone: visPhone.trim() || null,
          visitor_purpose: visPurpose.trim() || 'Visitor',
          whom_to_meet: visWhomToMeet.trim() || null,
          valid_date: visValidDate,
          valid_time: hhmm,
          timezone_offset_minutes: new Date().getTimezoneOffset(),
          max_scans: visMaxScans,
          reusable_badge: visReusable,
          return_required: visReusable ? true : visReturnReq,
          badge_code: visReusable && !visSelectedBadgeId && visBadgeCode.trim() ? visBadgeCode.trim() : null,
          existing_badge_id: visReusable ? visSelectedBadgeId : null
        })
      });
      setLatestIssuedPreview({ card: res.card, qrDataUrl: res.qrDataUrl });
      setVisiblePassIds([res.card.id]);
      setFilter('NONE');
      setAppliedSearch('');
      setAppliedEventBatchId(null);
      setVisName('');
      setVisPhone('');
      setVisPurpose('');
      setVisWhomToMeet('');
      setVisBadgeCode('');
      setVisSelectedBadgeId(null);
      onToast(visReusable ? `Checked out reusable badge ${res.card.unique_id} with a fresh QR!` : `Visitor pass ${res.card.unique_id} issued!`);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Visitor check-in failed');
    } finally {
      setCheckingInVisitor(false);
    }
  };

  // Actions: Event / Annual Day Bulk Pass Batch
  const handleCsvFilePicked = (e: any) => {
    const file = e?.target?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setEvtGuestText(text);
      const count = parseGuestLines(text).length;
      onToast(`Loaded ${plural(count, 'guest row')} from ${file.name}`);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleGenerateEventBatch = async () => {
    if (evtName.trim().length < 2) return onError('Enter an Event Name (e.g. Annual Day 2026).');
    if (!evtDate) return onError('Select the Event Date using the calendar icon.');
    if (!evtGuestsPerPass || evtGuestsPerPass < 1) return onError('Enter Guests per Pass (1–50).');
    if (!evtMaxScans || evtMaxScans < 1) return onError('Enter Max Gate Scans (1–20).');
    const hhmm = to24HourHHMM(evtHour12, evtMin, evtPeriod);
    if (evtHour12.trim() && !hhmm) return onError('Enter a valid 12-hour time (Hour 1–12, Min 0–59).');

    const payload: Record<string, any> = {
      institution_id: institutionId,
      event_name: evtName.trim(),
      valid_date: evtDate,
      valid_time: hhmm,
      timezone_offset_minutes: new Date().getTimezoneOffset(),
      guests_per_pass: evtGuestsPerPass,
      max_gate_scans: evtMaxScans,
      return_required: evtReturnReq,
      source: evtSource
    };

    if (evtSource === 'ENROLLED_STUDENTS') {
      if (evtSelectedClasses.length > 0) payload.class_names = evtSelectedClasses;
    } else if (evtSource === 'GUEST_LIST') {
      const parsed = parseGuestLines(evtGuestText);
      if (parsed.length === 0) return onError('Paste at least one guest line (Name, Phone, Guests) or import a CSV.');
      payload.guests = parsed;
    } else {
      if (!evtBlankCount || evtBlankCount < 1) return onError('Enter how many blank walk-in passes to generate.');
      payload.count = evtBlankCount;
    }

    setGeneratingEvent(true);
    try {
      const res = await apiRequest<{ batch: any; generatedCount: number }>('/api/v1/cards/event-batches', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setEvtName('');
      setEvtGuestText('');
      setEvtBlankCount(null);
      setAppliedEventBatchId(res.batch.id);
      setAppliedEventBatchName(res.batch.event_name);
      setFilter('NONE');
      setAppliedSearch('');
      onToast(`Generated ${plural(res.generatedCount, 'pass', 'passes')} for "${res.batch.event_name}"!`);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Failed to generate event passes');
    } finally {
      setGeneratingEvent(false);
    }
  };

  // Actions: Row controls
  const markReturned = async (tp: any) => {
    try {
      await apiRequest(`/api/v1/cards/temp-passes/${tp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_returned: true })
      });
      if (tp.reusable_badge) {
        onToast(`Badge ${tp.unique_id} returned — cleared & ready for next visitor!`);
      } else {
        onToast(`Pass ${tp.unique_id} marked returned & deactivated.`);
      }
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Failed to update return status');
    }
  };

  const confirmDeletePass = async () => {
    if (!undoConfirmPass) return;
    setUndoing(true);
    try {
      await apiRequest(`/api/v1/cards/temp-passes/${undoConfirmPass.id}`, { method: 'DELETE' });
      setSelectedIds((prev) => prev.filter((x) => x !== undoConfirmPass.id));
      setLastIssuedTempIds((prev) => prev.filter((x) => x !== undoConfirmPass.id));
      setVisiblePassIds((prev) => prev.filter((x) => x !== undoConfirmPass.id));
      onToast(`Deleted pass ${undoConfirmPass.unique_id}.`);
      setUndoConfirmPass(null);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Delete failed');
    } finally {
      setUndoing(false);
    }
  };

  const confirmDeleteBatch = async () => {
    if (!deleteBatchConfirm) return;
    setDeletingBatch(true);
    try {
      await apiRequest(`/api/v1/cards/event-batches/${deleteBatchConfirm.id}`, { method: 'DELETE' });
      if (appliedEventBatchId === deleteBatchConfirm.id) {
        setAppliedEventBatchId(null);
        setAppliedEventBatchName(null);
      }
      onToast(`Deleted event batch "${deleteBatchConfirm.event_name}".`);
      setDeleteBatchConfirm(null);
      await loadData(true);
    } catch (e: any) {
      onError(e.message || 'Failed to delete batch');
    } finally {
      setDeletingBatch(false);
    }
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const startCheckoutForBadge = (badge: any) => {
    setSubTab('visitor');
    setVisReusable(true);
    setVisSelectedBadgeId(badge.id);
    setVisBadgeCode(badge.unique_id);
    scrollToTop?.();
    onToast(`Selected reusable badge ${badge.unique_id} — fill visitor details to check out.`);
  };

  const renderTimePicker = (
    hr: string,
    setHr: (v: string) => void,
    mn: string,
    setMn: (v: string) => void,
    period: 'AM' | 'PM',
    setPeriod: (v: 'AM' | 'PM') => void
  ) => (
    <View style={{ minWidth: 230 }}>
      <Text style={styles.lbl}>Valid Until Time (12-Hr AM/PM)</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
        <TextInput
          value={hr}
          onChangeText={(v) => setHr(v.replace(/[^0-9]/g, '').slice(0, 2))}
          placeholder="HH"
          keyboardType="number-pad"
          style={styles.timeInput}
        />
        <Text style={{ fontWeight: '900', color: '#475569' }}>:</Text>
        <TextInput
          value={mn}
          onChangeText={(v) => setMn(v.replace(/[^0-9]/g, '').slice(0, 2))}
          placeholder="MM"
          keyboardType="number-pad"
          style={styles.timeInput}
        />
        <Pressable onPress={() => setPeriod('AM')} style={[styles.amPmBtn, period === 'AM' && styles.amPmBtnActive]}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: period === 'AM' ? '#FFFFFF' : '#334155' }}>AM</Text>
        </Pressable>
        <Pressable onPress={() => setPeriod('PM')} style={[styles.amPmBtn, period === 'PM' && styles.amPmBtnActive]}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: period === 'PM' ? '#FFFFFF' : '#334155' }}>PM</Text>
        </Pressable>
      </View>
      <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 3 }}>Leave blank for 11:59 PM end of day.</Text>
    </View>
  );

  return (
    <View style={{ gap: 14 }}>
      {/* Live Real-Time Sync Status Bar */}
      <View style={[styles.liveBar, livePulse && { borderColor: '#16A34A', backgroundColor: '#F0FDF4' }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={[styles.liveDot, { backgroundColor: wsConnected ? '#16A34A' : '#D97706' }]} />
          <Text style={{ fontSize: 12, fontWeight: '800', color: wsConnected ? '#15803D' : '#92400E' }}>
            {wsConnected ? 'Live Sync Active' : 'Offline Mode — Manual Refresh'}
          </Text>
          {lastSyncedAt ? (
            <Text style={{ fontSize: 11, color: '#64748B' }}>
              · Synced {lastSyncedAt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button label={loadingList ? 'Refreshing...' : 'Refresh'} variant="outline" loading={loadingList} onPress={() => void loadData(false)} />
          <Button label="Customize Pass Design" variant="outline" onPress={onCustomizeDesign} />
        </View>
      </View>

      {/* Real-Time KPI Summary Strip */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderTopColor: '#0F2747' }]}>
          <Text style={styles.kpiVal}>{kpiActive}</Text>
          <Text style={styles.kpiLbl}>Active Now</Text>
        </View>
        <Pressable
          onPress={() => toggleFilter('NOT_RETURNED_EXIT')}
          style={[
            styles.kpiCard,
            { borderTopColor: kpiExitUnreturned > 0 ? '#DC2626' : '#94A3B8' },
            kpiExitUnreturned > 0 && { backgroundColor: '#FEF2F2' },
            filter === 'NOT_RETURNED_EXIT' && styles.kpiCardSelected
          ]}
        >
          <Text style={[styles.kpiVal, { color: kpiExitUnreturned > 0 ? '#DC2626' : '#475569' }]}>{kpiExitUnreturned}</Text>
          <Text style={[styles.kpiLbl, kpiExitUnreturned > 0 && { color: '#991B1B' }]}>Exited — NOT Returned</Text>
        </Pressable>
        <Pressable
          onPress={() => toggleFilter('VISITOR')}
          style={[styles.kpiCard, { borderTopColor: '#0D9488' }, filter === 'VISITOR' && styles.kpiCardSelected]}
        >
          <Text style={[styles.kpiVal, { color: '#0F766E' }]}>{kpiVisitorsInside}</Text>
          <Text style={styles.kpiLbl}>Visitors Inside</Text>
        </Pressable>
        <Pressable
          onPress={() => toggleFilter('AVAILABLE')}
          style={[styles.kpiCard, { borderTopColor: '#0284C7' }, filter === 'AVAILABLE' && styles.kpiCardSelected]}
        >
          <Text style={[styles.kpiVal, { color: '#0369A1' }]}>{availableBadges.length}</Text>
          <Text style={styles.kpiLbl}>Reusable Badges Ready</Text>
        </Pressable>
        <Pressable
          onPress={() => toggleFilter('EVENT')}
          style={[styles.kpiCard, { borderTopColor: '#7C3AED' }, filter === 'EVENT' && styles.kpiCardSelected]}
        >
          <Text style={[styles.kpiVal, { color: '#6D28D9' }]}>{kpiEventActive}</Text>
          <Text style={styles.kpiLbl}>Event Passes Active</Text>
        </Pressable>
        <Pressable
          onPress={() => toggleFilter('RETURNED')}
          style={[styles.kpiCard, { borderTopColor: '#16A34A' }, filter === 'RETURNED' && styles.kpiCardSelected]}
        >
          <Text style={[styles.kpiVal, { color: '#15803D' }]}>{kpiReturned}</Text>
          <Text style={styles.kpiLbl}>Returned / Inactive</Text>
        </Pressable>
      </View>

      {/* 3 Sub-Tabs */}
      <View style={styles.subTabRow}>
        {[
          { key: 'person' as const, label: 'Student / Staff Temp Pass', hint: 'Forgotten / lost ID' },
          { key: 'visitor' as const, label: 'Outsider / Visitor Desk', hint: `${plural(availableBadges.length, 'badge')} ready` },
          { key: 'event' as const, label: 'Event / Annual Day Passes', hint: plural(eventBatches.length, 'batch', 'batches') }
        ].map((st) => {
          const active = subTab === st.key;
          return (
            <Pressable
              key={st.key}
              onPress={() => setSubTab(st.key)}
              style={[styles.subTabBtn, active && styles.subTabBtnActive]}
            >
              <Text style={{ fontSize: 13, fontWeight: '900', color: active ? '#FFFFFF' : '#0F2747' }}>{st.label}</Text>
              <Text style={{ fontSize: 10.5, fontWeight: '700', color: active ? '#99F6E4' : '#64748B', marginTop: 1 }}>{st.hint}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* SUB-TAB 1: STUDENT / STAFF TEMP PASS */}
      {subTab === 'person' ? (
        <Card>
          <View style={styles.cardTop}>
            <View style={{ flex: 1, minWidth: 250 }}>
              <Text style={styles.secTitle}>Issue Student / Staff Temp Pass (EC-Q)</Text>
              <Text style={{ fontSize: 12, color: '#64748B' }}>
                Short-term passes for forgotten/lost cards. For permanent IDs (EC-H), use{' '}
                <Text onPress={onGoToTab3} style={{ color: '#0D9488', fontWeight: '800', textDecorationLine: 'underline' }}>Tab 3 →</Text>
              </Text>
            </View>
            {lastIssuedTempIds.length > 0 ? (
              <Button label={`Undo Last Issue (${lastIssuedTempIds.length})`} variant="danger" loading={undoing} onPress={() => void undoLastBatch()} />
            ) : null}
          </View>

          <View style={styles.pillRow}>
            <Pressable onPress={() => setTempMode('BULK_PEOPLE')} style={[styles.pill, tempMode === 'BULK_PEOPLE' && styles.pillActive]}>
              <Text style={{ fontWeight: '700', fontSize: 12, color: tempMode === 'BULK_PEOPLE' ? '#FFF' : '#334155' }}>Issue for Selected Students / Staff</Text>
            </Pressable>
            <Pressable onPress={() => setTempMode('ANON')} style={[styles.pill, tempMode === 'ANON' && styles.pillActive]}>
              <Text style={{ fontWeight: '700', fontSize: 12, color: tempMode === 'ANON' ? '#FFF' : '#334155' }}>Generate Blank Spare Passes</Text>
            </Pressable>
          </View>

          <View style={styles.grid}>
            {tempMode === 'ANON' ? (
              <View style={{ width: 200 }}>
                <NumberField label="How Many Passes?" required allowEmpty allowDecimal={false} placeholder="e.g. 5" value={tempCount} onChange={setTempCount} />
              </View>
            ) : null}
            <View style={{ width: 210 }}>
              <NumberField label="Max Gate Entry / Exit Scans" required allowEmpty allowDecimal={false} placeholder="e.g. 2" value={tempMaxScans} onChange={setTempMaxScans} />
            </View>
            <View style={{ minWidth: 200 }}>
              <CalendarDatePickerField label="Valid Date" required value={tempValidDate} onChange={setTempValidDate} />
            </View>
            {renderTimePicker(tempHour12, setTempHour12, tempMin, setTempMin, tempPeriod, setTempPeriod)}
          </View>

          <View style={styles.scopeNotice}>
            <Text style={{ fontSize: 11.5, color: '#0F766E', fontWeight: '700' }}>
              Gate Scan Limit Scope: restricts Gate Entrance &amp; Exit ONLY. Mess, Canteen &amp; m-Wallet are never blocked by this counter.
            </Text>
          </View>

          {/* Return Required Toggle */}
          <Pressable onPress={() => setTempReturnReq((v) => !v)} style={styles.toggleRow}>
            <View style={[styles.checkBox, tempReturnReq && styles.checkBoxOn]}>
              {tempReturnReq ? <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '900' }}>✓</Text> : null}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>Require physical return at exit gate</Text>
              <Text style={{ fontSize: 11, color: '#64748B' }}>
                {tempReturnReq ? 'Flags red "Exited — NOT Returned" alert if holder exits without returning the pass.' : 'No physical collection required — pass simply expires automatically.'}
              </Text>
            </View>
          </Pressable>

          {/* Search-First Student/Staff Picker */}
          {tempMode === 'BULK_PEOPLE' ? (
            <View style={{ marginTop: 10 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <TextInput
                  value={tempBulkSearch}
                  onChangeText={(v) => {
                    setTempBulkSearch(v);
                    setTempBulkAppliedSearch(v);
                  }}
                  onSubmitEditing={() => setTempBulkAppliedSearch(tempBulkSearch)}
                  placeholder="Type a letter or name (e.g. A) for instant suggestions..."
                  style={[styles.searchBox, { flex: 1, minWidth: 220 }]}
                />
                <Button label="Search" variant="primary" onPress={() => setTempBulkAppliedSearch(tempBulkSearch)} />
                {(tempBulkSearch || tempBulkAppliedSearch) ? (
                  <Button label="Clear" variant="outline" onPress={() => { setTempBulkSearch(''); setTempBulkAppliedSearch(''); }} />
                ) : null}
              </View>

              {tempBulkPersonIds.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  {tempBulkPersonIds.map((pid) => {
                    const p = people.find((x) => x.id === pid);
                    if (!p) return null;
                    return (
                      <Pressable
                        key={pid}
                        onPress={() => setTempBulkPersonIds((prev) => prev.filter((x) => x !== pid))}
                        style={styles.selectedChip}
                      >
                        <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#FFFFFF' }}>{p.full_name} ({p.unique_id}) ✕</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {livePickerQuery ? (
                <View style={styles.pickerResults}>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: '#0D9488', paddingHorizontal: 10, paddingTop: 6 }}>
                    {matchingPeople.length} suggestion{matchingPeople.length === 1 ? '' : 's'} matching &quot;{tempBulkSearch.trim()}&quot;
                  </Text>
                  {matchingPeople.length === 0 ? (
                    <Text style={{ fontSize: 12, color: '#64748B', padding: 10 }}>No matching student or staff found.</Text>
                  ) : (
                    matchingPeople.map((p) => {
                      const picked = tempBulkPersonIds.includes(p.id);
                      return (
                        <Pressable
                          key={p.id}
                          onPress={() => setTempBulkPersonIds((prev) => (picked ? prev.filter((x) => x !== p.id) : [...prev, p.id]))}
                          style={styles.pickerRow}
                        >
                          <View style={[styles.checkBox, picked && styles.checkBoxOn]}>
                            {picked ? <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '900' }}>✓</Text> : null}
                          </View>
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>{p.full_name}</Text>
                          <Text style={{ fontSize: 11.5, color: '#64748B' }}>({p.unique_id} · {p.person_type} · {p.class_name || '—'})</Text>
                        </Pressable>
                      );
                    })
                  )}
                </View>
              ) : (
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 6 }}>
                  Start typing any letter (like &quot;A&quot;) or SRN to see instant matching student &amp; staff suggestions.
                </Text>
              )}
            </View>
          ) : null}

          {/* Configurable Reasons */}
          <View style={{ marginTop: 12 }}>
            <Text style={styles.lbl}>Reason for Temporary Pass *</Text>
            <View style={[styles.pillRow, { marginTop: 6 }]}>
              {reasonsList.map((r) => {
                const active = tempReason === r;
                return (
                  <View key={r} style={[styles.reasonChipWrap, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                    <Pressable onPress={() => setTempReason(r)} style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>{formatIssueReasonLabel(r)}</Text>
                    </Pressable>
                    {reasonsList.length > 1 ? (
                      <Pressable onPress={() => void handleDeleteReason(r)} style={{ paddingRight: 8, paddingVertical: 6 }}>
                        <Text style={{ fontSize: 11, fontWeight: '900', color: active ? '#FCA5A5' : '#94A3B8' }}>✕</Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
              <Pressable onPress={() => setShowAddReason((v) => !v)} style={[styles.pill, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}>
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F766E' }}>+ Add Reason</Text>
              </Pressable>
            </View>
            {showAddReason ? (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                <TextInput
                  value={newReasonText}
                  onChangeText={setNewReasonText}
                  placeholder="e.g. New Admission Pending ID"
                  style={[styles.searchBox, { flex: 1, maxWidth: 320 }]}
                />
                <Button label="Save Reason" variant="accent" onPress={() => void handleAddReason()} />
              </View>
            ) : null}
          </View>

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <Button
              label={issuingTemp ? 'Issuing...' : tempMode === 'BULK_PEOPLE' ? `Issue Temp Passes (${tempBulkPersonIds.length} Selected)` : 'Generate Blank Spare Passes'}
              variant="primary"
              loading={issuingTemp}
              onPress={() => void issueTempPasses()}
            />
          </View>
        </Card>
      ) : null}

      {/* SUB-TAB 2: OUTSIDER / VISITOR DESK */}
      {subTab === 'visitor' ? (
        <Card>
          <View style={styles.cardTop}>
            <View style={{ flex: 1, minWidth: 250 }}>
              <Text style={styles.secTitle}>Outsider / Visitor Desk</Text>
              <Text style={{ fontSize: 12, color: '#64748B' }}>
                For daily visitors, parents, vendors, or delivery personnel. Reusable plastic badges automatically reset to AVAILABLE with a fresh QR token on return — yesterday&apos;s QR photo always fails!
              </Text>
            </View>
          </View>

          <View style={styles.pillRow}>
            <Pressable
              onPress={() => { setVisReusable(true); setVisReturnReq(true); }}
              style={[styles.pill, visReusable && styles.pillActive]}
            >
              <Text style={{ fontWeight: '800', fontSize: 12, color: visReusable ? '#FFF' : '#334155' }}>Reusable Plastic Badge (Session QR)</Text>
            </Pressable>
            <Pressable
              onPress={() => { setVisReusable(false); setVisSelectedBadgeId(null); }}
              style={[styles.pill, !visReusable && styles.pillActive]}
            >
              <Text style={{ fontWeight: '800', fontSize: 12, color: !visReusable ? '#FFF' : '#334155' }}>Disposable Paper Pass</Text>
            </Pressable>
          </View>

          {visReusable && availableBadges.length > 0 ? (
            <View style={styles.badgeTray}>
              <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#0369A1', marginBottom: 6 }}>
                Reusable Badges Ready to Hand Out ({availableBadges.length}) — click to pick:
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {availableBadges.map((b) => {
                  const sel = visSelectedBadgeId === b.id;
                  return (
                    <Pressable
                      key={b.id}
                      onPress={() => {
                        setVisSelectedBadgeId(sel ? null : b.id);
                        setVisBadgeCode(sel ? '' : b.unique_id);
                      }}
                      style={[styles.readyBadgeChip, sel && { backgroundColor: '#0284C7', borderColor: '#0284C7' }]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '900', color: sel ? '#FFFFFF' : '#0369A1' }}>
                        {b.unique_id} (v{b.card_version || 1}→v{(b.card_version || 1) + 1})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <View style={styles.grid}>
            <View style={{ flex: 1, minWidth: 200 }}>
              <FormField label="Visitor Full Name *" placeholder="e.g. Rajesh Kumar" value={visName} onChangeText={setVisName} />
            </View>
            <View style={{ flex: 1, minWidth: 165 }}>
              <FormField label="Phone Number" placeholder="e.g. 9845012345" value={visPhone} onChangeText={setVisPhone} />
            </View>
            <View style={{ flex: 1, minWidth: 180 }}>
              <FormField label="Purpose of Visit" placeholder="e.g. Parent Meeting / Vendor" value={visPurpose} onChangeText={setVisPurpose} />
            </View>
            <View style={{ flex: 1, minWidth: 180 }}>
              <FormField label="Whom to Meet" placeholder="e.g. Principal / Accounts" value={visWhomToMeet} onChangeText={setVisWhomToMeet} />
            </View>
          </View>

          <View style={[styles.grid, { marginTop: 6 }]}>
            {visReusable && !visSelectedBadgeId ? (
              <View style={{ width: 190 }}>
                <FormField label="New Badge Code (opt.)" placeholder="e.g. V-01" value={visBadgeCode} onChangeText={setVisBadgeCode} />
              </View>
            ) : null}
            <View style={{ width: 180 }}>
              <NumberField label="Max Gate Scans" required allowEmpty allowDecimal={false} placeholder="e.g. 2" value={visMaxScans} onChange={setVisMaxScans} />
            </View>
            <View style={{ minWidth: 190 }}>
              <CalendarDatePickerField label="Valid Date" required value={visValidDate} onChange={setVisValidDate} />
            </View>
            {renderTimePicker(visHour12, setVisHour12, visMin, setVisMin, visPeriod, setVisPeriod)}
          </View>

          {!visReusable ? (
            <Pressable onPress={() => setVisReturnReq((v) => !v)} style={[styles.toggleRow, { marginTop: 8 }]}>
              <View style={[styles.checkBox, visReturnReq && styles.checkBoxOn]}>
                {visReturnReq ? <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '900' }}>✓</Text> : null}
              </View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>Require physical return of paper slip at exit gate</Text>
            </Pressable>
          ) : (
            <View style={[styles.scopeNotice, { marginTop: 8 }]}>
              <Text style={{ fontSize: 11.5, color: '#0F766E', fontWeight: '700' }}>
                Reusable plastic badges always require physical return. On return, holder PII &amp; old QR are cleared immediately and the badge becomes AVAILABLE for the next visitor.
              </Text>
            </View>
          )}

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <Button
              label={checkingInVisitor ? 'Checking In...' : visSelectedBadgeId ? `Check Out Badge ${visBadgeCode} (Fresh QR)` : 'Check-In & Issue Visitor Pass'}
              variant="accent"
              loading={checkingInVisitor}
              onPress={() => void handleVisitorCheckIn()}
            />
          </View>

          {latestIssuedPreview ? (
            <View style={styles.issuedPreviewCard}>
              <Image source={{ uri: latestIssuedPreview.qrDataUrl }} style={styles.qrPreviewBig} />
              <View style={{ flex: 1, minWidth: 200 }}>
                <Badge label={latestIssuedPreview.card.reusable_badge ? 'REUSABLE BADGE ACTIVE' : 'VISITOR PASS ACTIVE'} color="#16A34A" />
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>
                  {latestIssuedPreview.card.visitor_name} · {latestIssuedPreview.card.unique_id}
                </Text>
                <Text style={{ fontSize: 12, color: '#475569' }}>
                  {latestIssuedPreview.card.visitor_purpose || 'Visitor'}
                  {latestIssuedPreview.card.whom_to_meet ? ` · Meet: ${latestIssuedPreview.card.whom_to_meet}` : ''}
                </Text>
                <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 2 }}>
                  Expires {formatExpiryLocal(latestIssuedPreview.card.expires_at)} · Version v{latestIssuedPreview.card.card_version}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <Button
                    label="Print Pass"
                    variant="primary"
                    onPress={() => onOpenPrintModal({ category: 'QR_ID', tempPassIds: [latestIssuedPreview.card.id], label: latestIssuedPreview.card.unique_id })}
                  />
                  <Button label="Download PNG" variant="outline" onPress={() => handleDownloadSinglePng(latestIssuedPreview.card)} />
                  <Button label="Hide" variant="outline" onPress={() => setLatestIssuedPreview(null)} />
                </View>
              </View>
            </View>
          ) : null}
        </Card>
      ) : null}

      {/* SUB-TAB 3: EVENT / ANNUAL DAY / BULK FAMILY PASSES */}
      {subTab === 'event' ? (
        <View style={{ gap: 12 }}>
          <Card>
            <Text style={styles.secTitle}>Event / Annual Day / Bulk Family Passes</Text>
            <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 10 }}>
              Generate hundreds of family or guest QR passes at once. Return Required defaults to OFF so parents can keep or discard printed slips and gates never pile up!
            </Text>

            <View style={styles.grid}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <FormField label="Event Name *" placeholder="e.g. Annual Day 2026" value={evtName} onChangeText={setEvtName} />
              </View>
              <View style={{ minWidth: 190 }}>
                <CalendarDatePickerField label="Event Date" required value={evtDate} onChange={setEvtDate} />
              </View>
              {renderTimePicker(evtHour12, setEvtHour12, evtMin, setEvtMin, evtPeriod, setEvtPeriod)}
            </View>

            <View style={[styles.grid, { marginTop: 6 }]}>
              <View style={{ width: 170 }}>
                <NumberField label="Guests per Pass" required allowEmpty allowDecimal={false} placeholder="e.g. 2" value={evtGuestsPerPass} onChange={setEvtGuestsPerPass} />
              </View>
              <View style={{ width: 170 }}>
                <NumberField label="Max Gate Scans" required allowEmpty allowDecimal={false} placeholder="e.g. 2" value={evtMaxScans} onChange={setEvtMaxScans} />
              </View>
            </View>

            <Pressable onPress={() => setEvtReturnReq((v) => !v)} style={[styles.toggleRow, { marginTop: 8 }]}>
              <View style={[styles.checkBox, evtReturnReq && styles.checkBoxOn]}>
                {evtReturnReq ? <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '900' }}>✓</Text> : null}
              </View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>
                Require physical return at exit (recommended OFF for Annual Day / printed family passes)
              </Text>
            </Pressable>

            <Text style={[styles.lbl, { marginTop: 12, marginBottom: 6 }]}>Bulk Guest Source *</Text>
            <View style={styles.pillRow}>
              {[
                { key: 'ENROLLED_STUDENTS' as const, label: 'From Enrolled Students' },
                { key: 'GUEST_LIST' as const, label: 'Guest List (Paste / CSV)' },
                { key: 'BLANK_BATCH' as const, label: 'Blank Walk-In Count' }
              ].map((src) => (
                <Pressable key={src.key} onPress={() => setEvtSource(src.key)} style={[styles.pill, evtSource === src.key && styles.pillActive]}>
                  <Text style={{ fontSize: 12, fontWeight: '800', color: evtSource === src.key ? '#FFF' : '#334155' }}>{src.label}</Text>
                </Pressable>
              ))}
            </View>

            {evtSource === 'ENROLLED_STUDENTS' ? (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 11.5, color: '#475569' }}>
                  Creates 1 family pass per active student (linked to guardian phone). Select one or more classes, or leave on All Classes.
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <Pressable onPress={() => setEvtSelectedClasses([])} style={[styles.pill, evtSelectedClasses.length === 0 && styles.pillActive]}>
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: evtSelectedClasses.length === 0 ? '#FFF' : '#334155' }}>All Classes</Text>
                  </Pressable>
                  {classOptions.map((cls) => {
                    const active = evtSelectedClasses.some((x) => x.toUpperCase() === cls.label.toUpperCase());
                    return (
                      <View key={cls.label} style={[styles.reasonChipWrap, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                        <Pressable
                          onPress={() =>
                            setEvtSelectedClasses((prev) =>
                              active
                                ? prev.filter((x) => x.toUpperCase() !== cls.label.toUpperCase())
                                : [...prev, cls.label]
                            )
                          }
                          style={{ paddingHorizontal: 10, paddingVertical: 6 }}
                        >
                          <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#FFF' : '#334155' }}>
                            {cls.label}
                            <Text style={{ fontSize: 10, color: active ? '#99F6E4' : '#64748B' }}> ({cls.studentCount})</Text>
                          </Text>
                        </Pressable>
                        {cls.isCustom && onSaveClasses && !enrolledClassSet.has(cls.label.toUpperCase()) ? (
                          <Pressable
                            onPress={() => {
                              const next = customClasses.filter((c) => c.trim().toUpperCase() !== cls.label.toUpperCase());
                              setEvtSelectedClasses((prev) => prev.filter((x) => x.toUpperCase() !== cls.label.toUpperCase()));
                              void onSaveClasses(next);
                            }}
                            style={{ paddingRight: 8, paddingVertical: 6 }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '900', color: active ? '#FCA5A5' : '#94A3B8' }}>✕</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                  {onSaveClasses ? (
                    <Pressable
                      onPress={() => setShowAddClass((v) => !v)}
                      style={[styles.pill, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#0F766E' }}>+ Add Class</Text>
                    </Pressable>
                  ) : null}
                </View>

                {showAddClass && onSaveClasses ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <TextInput
                      value={newClassText}
                      onChangeText={setNewClassText}
                      placeholder="e.g. I PUC, II PUC  or  1, 2, 3, 4, 5"
                      style={[styles.searchBox, { flex: 1, minWidth: 230, maxWidth: 380 }]}
                    />
                    <Button
                      label={savingClass ? 'Saving...' : 'Save Class'}
                      variant="accent"
                      loading={savingClass}
                      onPress={async () => {
                        const incoming = newClassText
                          .split(',')
                          .map((s) => s.trim())
                          .filter((s) => s.length >= 1 && s.length <= 40);
                        if (incoming.length === 0) {
                          onError('Enter at least one class name (e.g. 11, I PUC, or 1, 2, 3).');
                          return;
                        }
                        const existingKeys = new Set(customClasses.map((c) => c.trim().toUpperCase()));
                        const added = incoming.filter((c) => !existingKeys.has(c.toUpperCase()));
                        const merged = [...customClasses, ...added];
                        setSavingClass(true);
                        try {
                          await onSaveClasses(merged);
                          setNewClassText('');
                          setShowAddClass(false);
                          onToast(`Saved ${plural(added.length || incoming.length, 'class', 'classes')} to this campus!`);
                        } catch (e: any) {
                          onError(e.message || 'Failed to save class');
                        } finally {
                          setSavingClass(false);
                        }
                      }}
                    />
                    <Button label="Cancel" variant="outline" onPress={() => { setShowAddClass(false); setNewClassText(''); }} />
                  </View>
                ) : null}

                <Text style={{ fontSize: 11.5, fontWeight: '700', color: matchedEnrolledCount > 0 ? '#0F766E' : '#B45309' }}>
                  {matchedEnrolledCount > 0
                    ? `${plural(matchedEnrolledCount, 'active student')} match${matchedEnrolledCount === 1 ? 'es' : ''} ${evtSelectedClasses.length === 0 ? 'All Classes' : evtSelectedClasses.join(', ')}.`
                    : `0 active students enrolled in ${evtSelectedClasses.join(', ') || 'this campus'} yet — add students in Tab 3 or pick another class.`}
                </Text>
              </View>
            ) : null}

            {evtSource === 'GUEST_LIST' ? (
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <Text style={{ fontSize: 11.5, color: '#475569' }}>One guest per line: Name, Phone (opt.), Guests Allowed (opt.)</Text>
                  {Platform.OS === 'web' ? (
                    <>
                      <input
                        ref={csvInputRef}
                        type="file"
                        accept=".csv,text/csv,.txt"
                        style={{ display: 'none' }}
                        onChange={handleCsvFilePicked}
                      />
                      <Button label="Load CSV File" variant="outline" onPress={() => csvInputRef.current?.click()} />
                    </>
                  ) : null}
                </View>
                <TextInput
                  multiline
                  numberOfLines={4}
                  value={evtGuestText}
                  onChangeText={setEvtGuestText}
                  placeholder={'Ravi Sharma, 9845011122, 3\nAnitha Rao, 9900123456, 2'}
                  style={styles.textArea}
                />
                <Text style={{ fontSize: 11, color: '#0F766E', fontWeight: '700' }}>
                  Detected {plural(parseGuestLines(evtGuestText).length, 'guest row')}.
                </Text>
              </View>
            ) : null}

            {evtSource === 'BLANK_BATCH' ? (
              <View style={{ width: 220 }}>
                <NumberField label="Number of Walk-in Passes" required allowEmpty allowDecimal={false} placeholder="e.g. 50" value={evtBlankCount} onChange={setEvtBlankCount} />
              </View>
            ) : null}

            <View style={{ marginTop: 12 }}>
              <Button
                label={generatingEvent ? 'Generating Batch...' : 'Generate Event Passes'}
                variant="primary"
                loading={generatingEvent}
                onPress={() => void handleGenerateEventBatch()}
              />
            </View>
          </Card>

          {/* Existing Event Batches */}
          <Card>
            <Text style={styles.secTitle}>Event Batches ({eventBatches.length})</Text>
            {eventBatches.length === 0 ? (
              <Text style={{ fontSize: 12.5, color: '#64748B', paddingVertical: 8 }}>No event batches generated yet.</Text>
            ) : (
              <View style={{ gap: 8, marginTop: 6 }}>
                {eventBatches.map((b) => (
                  <View key={b.id} style={styles.batchCard}>
                    <View style={{ flex: 1, minWidth: 200 }}>
                      <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F2747' }}>{b.event_name}</Text>
                      <Text style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>
                        {b.active_count}/{b.pass_count} active · {plural(b.guests_per_pass, 'guest')}/pass · Max {b.max_gate_scans} scans · {b.return_required ? 'Return Required' : 'No Return'}
                      </Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>
                        Valid until {formatExpiryLocal(b.valid_until)} · Created by {b.created_by_name || 'Admin'}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <Pressable
                        onPress={() => {
                          setAppliedEventBatchId(b.id);
                          setAppliedEventBatchName(b.event_name);
                          setFilter('NONE');
                          setAppliedSearch('');
                        }}
                        style={styles.rowActionOutline}
                      >
                        <Text style={styles.rowActionOutlineTxt}>View Passes</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => onOpenPrintModal({ category: 'QR_ID', eventBatchId: b.id, label: `Event: ${b.event_name} (${b.active_count} active)` })}
                        style={[styles.rowActionBtn, { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                      >
                        <Text style={[styles.rowActionBtnTxt, { color: '#FFFFFF' }]}>Print A4 PDF</Text>
                      </Pressable>
                      <Pressable onPress={() => handleDownloadCsv(b.id)} style={styles.rowActionOutline}>
                        <Text style={styles.rowActionOutlineTxt}>CSV</Text>
                      </Pressable>
                      <Pressable onPress={() => setDeleteBatchConfirm(b)} style={[styles.rowActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}>
                        <Text style={[styles.rowActionBtnTxt, { color: '#DC2626' }]}>Delete</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </Card>
        </View>
      ) : null}

      {/* SHARED SEARCH-FIRST PASS REGISTER */}
      <Card>
        <View style={styles.cardTop}>
          <View style={{ flex: 1, minWidth: 240 }}>
            <Text style={styles.secTitle}>
              Pass Register ({hasActiveTableQuery ? `${filteredPasses.length} shown` : 'Search to view'})
            </Text>
            <Text style={{ fontSize: 11.5, color: '#64748B' }}>
              {appliedEventBatchName
                ? `Filtered to Event Batch: ${appliedEventBatchName}`
                : 'No names shown before searching or choosing a filter pill. Live updates sync automatically.'}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button label="Download CSV Log" variant="outline" onPress={() => handleDownloadCsv(appliedEventBatchId ?? undefined)} />
            {selectedIds.length > 0 ? (
              <Button
                label={`Print Selected (${selectedIds.length})`}
                variant="accent"
                onPress={() => onOpenPrintModal({ category: 'QR_ID', tempPassIds: selectedIds, label: plural(selectedIds.length, 'selected pass', 'selected passes') })}
              />
            ) : null}
            <Button label="Print Active Passes" variant="primary" onPress={() => onOpenPrintModal({ category: 'QR_ID', label: 'All active temporary passes' })} />
          </View>
        </View>

        {/* Filter Pills (NO "All" pill per user requirement) */}
        <View style={styles.pillRow}>
          {[
            { key: 'NOT_RETURNED_EXIT' as const, label: `Exited — NOT Returned (${kpiExitUnreturned})`, danger: kpiExitUnreturned > 0 },
            { key: 'TEMP_PERSON' as const, label: `Student / Staff (${kpiTempPersonCount})` },
            { key: 'VISITOR' as const, label: `Visitors Inside (${kpiVisitorsInside})` },
            { key: 'AVAILABLE' as const, label: `Reusable Ready (${availableBadges.length})` },
            { key: 'EVENT' as const, label: `Event Passes (${kpiEventActive})` },
            { key: 'PENDING' as const, label: `Pending Return (${kpiPendingReturn})` },
            { key: 'RETURNED' as const, label: `Returned (${kpiReturned})` }
          ].map((fp) => {
            const active = filter === fp.key;
            return (
              <Pressable
                key={fp.key}
                onPress={() => toggleFilter(fp.key)}
                style={[
                  styles.pill,
                  active && styles.pillActive,
                  !active && fp.danger && { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }
                ]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: active ? '#FFF' : fp.danger ? '#DC2626' : '#334155' }}>
                  {fp.label}
                </Text>
              </Pressable>
            );
          })}
          {appliedEventBatchId ? (
            <Pressable
              onPress={() => { setAppliedEventBatchId(null); setAppliedEventBatchName(null); }}
              style={[styles.pill, { backgroundColor: '#EDE9FE', borderColor: '#7C3AED' }]}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#5B21B6' }}>Event: {appliedEventBatchName} ✕</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Search Bar */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <TextInput
            value={searchInput}
            onChangeText={setSearchInput}
            onSubmitEditing={() => setAppliedSearch(searchInput)}
            placeholder="Search name, visitor, SRN, pass code, or event..."
            style={[styles.searchBox, { flex: 1, minWidth: 240 }]}
          />
          <Button label="Search" variant="primary" onPress={() => setAppliedSearch(searchInput)} />
          {hasActiveTableQuery ? (
            <Button
              label="Clear"
              variant="outline"
              onPress={() => {
                setSearchInput('');
                setAppliedSearch('');
                setFilter('NONE');
                setAppliedEventBatchId(null);
                setAppliedEventBatchName(null);
                setVisiblePassIds([]);
              }}
            />
          ) : null}
        </View>

        {/* Aligned Table Header */}
        <View style={styles.tableHeader}>
          <Text style={[styles.colHead, { width: 104 }]}>QR</Text>
          <Text style={[styles.colHead, { flex: 2.2, minWidth: 200 }]}>ISSUED TO</Text>
          <Text style={[styles.colHead, { flex: 1.3, minWidth: 160 }]}>PASS DETAILS</Text>
          <Text style={[styles.colHead, { width: 150 }]}>STATUS</Text>
          <Text style={[styles.colHead, { width: 220, textAlign: 'right' }]}>ACTIONS</Text>
        </View>

        {!hasActiveTableQuery ? (
          <View style={styles.emptyBox}>
            <Text style={{ fontSize: 13, fontWeight: '800', color: '#334155' }}>No names shown until you search.</Text>
            <Text style={{ fontSize: 11.5, color: '#64748B', marginTop: 3 }}>
              Type a name, SRN, or pass code above and click Search — or pick a status pill to view matching passes.
            </Text>
          </View>
        ) : filteredPasses.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#64748B' }}>No matching passes found.</Text>
          </View>
        ) : (
          <View style={{ gap: 8, marginTop: 6 }}>
            {filteredPasses.map((tp) => {
              const expired = isExpiredPass(tp);
              const returned = Boolean(tp.is_returned);
              const isAvailable = tp.reusable_badge && tp.status === 'AVAILABLE';
              const active = isActivePass(tp);
              const exitNotReturned = !returned && tp.return_required !== false && Boolean(tp.exit_scanned_at);
              const checked = selectedIds.includes(tp.id);
              const cat = tp.pass_category || 'TEMP_PERSON';

              return (
                <View
                  key={tp.id}
                  style={[
                    styles.passRow,
                    exitNotReturned && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' },
                    isAvailable && { borderColor: '#0284C7', backgroundColor: '#F0F9FF' }
                  ]}
                >
                  {/* QR Column */}
                  <View style={{ width: 104, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {active ? (
                      <Pressable onPress={() => toggleSelectId(tp.id)} style={[styles.checkBox, checked && styles.checkBoxOn]}>
                        {checked ? <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '900' }}>✓</Text> : null}
                      </Pressable>
                    ) : <View style={{ width: 20 }} />}
                    {active && tp.qrDataUrl ? (
                      <Image source={{ uri: tp.qrDataUrl }} style={styles.qrThumb} />
                    ) : (
                      <View style={[styles.qrInactiveBox, isAvailable && { borderColor: '#0284C7', backgroundColor: '#E0F2FE' }]}>
                        <Text style={{ fontSize: 8.5, fontWeight: '900', textAlign: 'center', color: isAvailable ? '#0369A1' : '#64748B' }}>
                          {isAvailable ? 'READY\nTO RE-USE' : returned ? 'RETURNED\nINACTIVE' : 'EXPIRED\nINACTIVE'}
                        </Text>
                      </View>
                    )}
                  </View>

                  {/* ISSUED TO Column */}
                  <View style={{ flex: 2.2, minWidth: 200 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Badge
                        label={
                          isAvailable ? 'REUSABLE READY' :
                          cat === 'VISITOR' ? (tp.reusable_badge ? 'REUSABLE BADGE' : 'VISITOR') :
                          cat === 'EVENT_FAMILY' ? 'EVENT PASS' :
                          returned ? 'RETURNED' :
                          tp.person_id ? 'ASSIGNED' : 'BLANK SPARE'
                        }
                        color={isAvailable ? '#0284C7' : cat === 'EVENT_FAMILY' ? '#0F2747' : returned ? '#64748B' : active ? '#16A34A' : '#D97706'}
                      />
                      <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#0F2747' }}>{tp.unique_id}</Text>
                      <Text style={{ fontSize: 10.5, color: '#64748B' }}>v{tp.card_version || 1}</Text>
                    </View>

                    {isAvailable ? (
                      <Text style={{ fontSize: 12, color: '#0369A1', fontWeight: '700', marginTop: 4 }}>
                        Physical badge cleared &amp; ready — click Check Out to issue fresh QR.
                      </Text>
                    ) : returned ? (
                      <Text style={{ fontSize: 12, color: '#64748B', fontStyle: 'italic', marginTop: 4 }}>
                        Pass returned — holder details cleared &amp; QR deactivated.
                      </Text>
                    ) : tp.person_name || tp.visitor_name ? (
                      <View style={{ marginTop: 3 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '900', color: '#0F2747' }}>
                          {cat === 'EVENT_FAMILY' ? (tp.visitor_name || tp.person_name) : (tp.person_name || tp.visitor_name)}
                          {tp.person_unique_id && cat !== 'EVENT_FAMILY' ? (
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B' }}> ({tp.person_unique_id})</Text>
                          ) : null}
                        </Text>
                        <Text style={{ fontSize: 11.5, color: '#475569' }}>
                          {cat === 'VISITOR'
                            ? `${tp.visitor_purpose || 'Visitor'}${tp.whom_to_meet ? ` · Meet: ${tp.whom_to_meet}` : ''}${tp.visitor_phone ? ` · ${tp.visitor_phone}` : ''}`
                            : cat === 'EVENT_FAMILY'
                            ? `${tp.event_name || 'Event'} · Admits ${plural(tp.guests_allowed || 1, 'guest')}${tp.visitor_phone ? ` · ${tp.visitor_phone}` : ''}`
                            : `${tp.person_type || 'STUDENT'} · ${tp.class_name || '—'} ${tp.section || ''}${tp.person_phone || tp.person_guardian_phone ? ` · ${tp.person_phone || tp.person_guardian_phone}` : ''}`}
                        </Text>
                      </View>
                    ) : (
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#B45309', marginTop: 3 }}>Not assigned yet</Text>
                    )}

                    {exitNotReturned ? (
                      <Text style={{ fontSize: 11.5, fontWeight: '900', color: '#DC2626', marginTop: 3 }}>
                        ⚠ Exited at {tp.exit_scan_gate || 'Gate'} ({formatExpiryLocal(tp.exit_scanned_at)}) — pass NOT returned!
                      </Text>
                    ) : null}

                    <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                      Issued by {tp.issued_by_name || 'Admin'} · {formatExpiryLocal(tp.created_at)}
                    </Text>
                  </View>

                  {/* PASS DETAILS Column */}
                  <View style={{ flex: 1.3, minWidth: 160 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>
                      {cat === 'EVENT_FAMILY' ? (tp.event_name || 'Event Pass') : formatIssueReasonLabel(tp.issue_reason)} · EC-Q
                    </Text>
                    <Text style={{ fontSize: 11, color: '#475569' }}>
                      Max {tp.max_scans || 2} gate scans{cat === 'EVENT_FAMILY' ? ` · ${plural(tp.guests_allowed || 1, 'guest')}` : ''}
                    </Text>
                    <Text style={{ fontSize: 11, color: tp.return_required === false ? '#0D9488' : '#64748B', fontWeight: '700' }}>
                      {tp.return_required === false ? 'No physical return needed' : 'Return required at exit'}
                    </Text>
                    <Text style={{ fontSize: 11, color: expired ? '#DC2626' : '#0F2747', fontWeight: '700' }}>
                      {isAvailable ? 'Unassigned stock' : `Expires ${formatExpiryLocal(tp.expires_at)}`}
                    </Text>
                  </View>

                  {/* STATUS Column */}
                  <View style={{ width: 150, alignItems: 'flex-start' }}>
                    {isAvailable ? (
                      <Badge label="AVAILABLE" color="#0284C7" />
                    ) : exitNotReturned ? (
                      <Badge label="EXITED · UNRETURNED" color="#DC2626" />
                    ) : returned ? (
                      <Badge label="INACTIVE · RETURNED" color="#16A34A" />
                    ) : expired ? (
                      <Badge label="EXPIRED" color="#64748B" />
                    ) : tp.return_required === false ? (
                      <Badge label="ACTIVE · NO RETURN" color="#0D9488" />
                    ) : (
                      <Badge label="PENDING RETURN" color="#D97706" />
                    )}
                  </View>

                  {/* ACTIONS Column (NO Reassign button) */}
                  <View style={{ width: 220, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
                    {isAvailable ? (
                      <Pressable
                        onPress={() => startCheckoutForBadge(tp)}
                        style={[styles.rowActionBtn, { backgroundColor: '#0284C7', borderColor: '#0284C7' }]}
                      >
                        <Text style={[styles.rowActionBtnTxt, { color: '#FFFFFF' }]}>Check Out →</Text>
                      </Pressable>
                    ) : null}
                    {active ? (
                      <>
                        <Pressable onPress={() => handleDownloadSinglePng(tp)} style={styles.rowActionOutline}>
                          <Text style={styles.rowActionOutlineTxt}>PNG</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => onOpenPrintModal({ category: 'QR_ID', tempPassIds: [tp.id], label: tp.unique_id })}
                          style={styles.rowActionOutline}
                        >
                          <Text style={styles.rowActionOutlineTxt}>Print</Text>
                        </Pressable>
                      </>
                    ) : null}
                    {!returned && !isAvailable ? (
                      <Pressable
                        onPress={() => void markReturned(tp)}
                        style={[styles.rowActionBtn, { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                      >
                        <Text style={[styles.rowActionBtnTxt, { color: '#FFFFFF' }]}>
                          {tp.reusable_badge ? 'Return Badge' : 'Mark Returned'}
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => setUndoConfirmPass(tp)}
                      style={[styles.rowActionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FCA5A5' }]}
                    >
                      <Text style={[styles.rowActionBtnTxt, { color: '#DC2626' }]}>Delete</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </Card>

      {/* Delete Pass Modal */}
      <Modal visible={Boolean(undoConfirmPass)} transparent animationType="fade" onRequestClose={() => setUndoConfirmPass(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.secTitle}>Delete Temporary Pass?</Text>
            <Text style={{ fontSize: 13, color: '#475569', marginBottom: 14 }}>
              This will deactivate and permanently remove <Text style={{ fontWeight: '900', color: '#0F2747' }}>{undoConfirmPass?.unique_id}</Text>. This action is audit-logged.
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <Button label="Cancel" variant="outline" onPress={() => setUndoConfirmPass(null)} />
              <Button label={undoing ? 'Deleting...' : 'Yes, Delete'} variant="danger" loading={undoing} onPress={() => void confirmDeletePass()} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Delete Event Batch Modal */}
      <Modal visible={Boolean(deleteBatchConfirm)} transparent animationType="fade" onRequestClose={() => setDeleteBatchConfirm(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.secTitle}>Delete Event Batch?</Text>
            <Text style={{ fontSize: 13, color: '#475569', marginBottom: 14 }}>
              This will delete <Text style={{ fontWeight: '900', color: '#0F2747' }}>{deleteBatchConfirm?.event_name}</Text> and all {plural(deleteBatchConfirm?.pass_count ?? 0, 'pass', 'passes')} inside it.
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <Button label="Cancel" variant="outline" onPress={() => setDeleteBatchConfirm(null)} />
              <Button label={deletingBatch ? 'Deleting...' : 'Yes, Delete Batch'} variant="danger" loading={deletingBatch} onPress={() => void confirmDeleteBatch()} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Reusable Temporary ID Card Pool (Pre-Generated Durable Cards) */}
      <View style={{ marginTop: 14 }}>
        <ReusableTempPoolCard institutionId={institutionId} onToast={onToast} onError={onError} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  liveBar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  liveDot: { width: 9, height: 9, borderRadius: 5 },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: { flex: 1, minWidth: 140, backgroundColor: '#FFFFFF', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', borderTopWidth: 3, paddingHorizontal: 14, paddingVertical: 12 },
  kpiCardSelected: { borderColor: '#0F2747', borderWidth: 1.5, backgroundColor: '#F8FAFC' },
  kpiVal: { fontSize: 24, fontWeight: '900', color: '#0F2747' },
  kpiLbl: { fontSize: 11, fontWeight: '700', color: '#64748B', marginTop: 2 },
  subTabRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  subTabBtn: { flex: 1, minWidth: 200, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 10, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  subTabBtnActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  cardTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 },
  secTitle: { fontSize: 16, fontWeight: '900', color: '#0F2747', marginBottom: 2 },
  lbl: { fontSize: 12, fontWeight: '700', color: '#0F172A' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  pill: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  pillActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  timeInput: { width: 52, height: 42, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, textAlign: 'center', fontWeight: '800', fontSize: 14, backgroundColor: '#FFFFFF' },
  amPmBtn: { height: 42, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  amPmBtnActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  scopeNotice: { marginTop: 6, marginBottom: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#99F6E4', backgroundColor: '#F0FDFA' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' },
  checkBox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  checkBoxOn: { backgroundColor: '#0D9488', borderColor: '#0D9488' },
  searchBox: { height: 38, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, backgroundColor: '#FFFFFF', fontSize: 13 },
  selectedChip: { backgroundColor: '#0D9488', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  pickerResults: { marginTop: 8, maxHeight: 200, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, backgroundColor: '#F8FAFC', paddingHorizontal: 10 },
  pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  reasonChipWrap: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  badgeTray: { padding: 10, borderRadius: 10, borderWidth: 1.5, borderColor: '#7DD3FC', backgroundColor: '#F0F9FF', marginBottom: 10 },
  readyBadgeChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#0284C7', backgroundColor: '#FFFFFF' },
  issuedPreviewCard: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14, marginTop: 14, padding: 14, borderRadius: 10, borderWidth: 1.5, borderColor: '#16A34A', backgroundColor: '#F0FDF4' },
  qrPreviewBig: { width: 112, height: 112, backgroundColor: '#FFFFFF', borderRadius: 8, borderWidth: 1.5, borderColor: '#0F2747' },
  textArea: { minHeight: 96, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, padding: 10, backgroundColor: '#FFFFFF', fontSize: 12.5, textAlignVertical: 'top' },
  batchCard: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  tableHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  colHead: { fontSize: 10.5, fontWeight: '900', color: '#475569', letterSpacing: 0.4 },
  emptyBox: { padding: 22, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', marginTop: 8 },
  passRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  qrThumb: { width: 64, height: 64, backgroundColor: '#FFFFFF', borderWidth: 1.5, borderColor: '#0F2747', borderRadius: 6 },
  qrInactiveBox: { width: 64, height: 64, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F1F5F9', padding: 3 },
  rowActionOutline: { height: 30, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: '#0F2747', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  rowActionOutlineTxt: { fontSize: 11.5, fontWeight: '800', color: '#0F2747' },
  rowActionBtn: { height: 30, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  rowActionBtnTxt: { fontSize: 11.5, fontWeight: '800' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  modalCard: { width: '100%', maxWidth: 430, maxHeight: '85%', backgroundColor: '#FFFFFF', borderRadius: 14, padding: 20, borderWidth: 1, borderColor: '#CBD5E1' }
});
