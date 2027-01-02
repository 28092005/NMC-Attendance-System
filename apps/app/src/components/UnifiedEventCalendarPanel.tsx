import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import type { InstitutionSettingsPayload } from '@campus/shared';
import { apiRequest } from '@/api/client';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { getTodayISO } from '@/components/ClockTimePicker';
import { Badge, Banner, Button, Card, FormField, LoadingView, TimePickerField, ToggleRow } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

interface EventTypeOption {
  value: string;
  label: string;
  color: string;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;
const ISO_WEEKDAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

const DEFAULT_TYPE_OPTIONS: EventTypeOption[] = [
  { value: 'PUBLIC', label: 'Public Holiday', color: '#DC2626' },
  { value: 'INSTITUTION', label: 'Campus Event', color: '#0284C7' },
  { value: 'VACATION', label: 'Vacation / Break', color: '#EA580C' },
  { value: 'EXAM_NO_CLASS', label: 'Exam (No Class)', color: '#7C3AED' },
  { value: 'HALF_DAY', label: 'Half Day', color: '#D97706' }
];

const CUSTOM_COLOR_PALETTE = ['#0D9488', '#2563EB', '#DB2777', '#16A34A', '#4F46E5', '#B45309'];

const normalizeTypeCode = (raw: string) =>
  raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const toIsoDate = (raw: unknown): string => {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s.includes('T')) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }
  return s.slice(0, 10);
};

const prettyTypeLabel = (code: string) =>
  code
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

function formatTime12h(hhmm?: string | null): string {
  if (!hhmm) return '—';
  const [hStr, mStr] = hhmm.slice(0, 5).split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function UnifiedEventCalendarPanel({
  settingsForm,
  canEditEvents,
  onToast,
  onError
}: {
  settingsForm: InstitutionSettingsPayload;
  canEditEvents: boolean;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const { width } = useWindowDimensions();
  const { activeInstitution } = useAuth();
  const { theme } = useTheme();

  const monthWidth: any =
    width >= 1320 ? '24%' : width >= 980 ? '32%' : width >= 620 ? '48.5%' : '100%';

  const [calYear, setCalYear] = useState<number>(new Date().getFullYear());
  const [events, setEvents] = useState<any[]>([]);
  const [customTypes, setCustomTypes] = useState<EventTypeOption[]>([]);
  const [showAddType, setShowAddType] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeColor, setNewTypeColor] = useState(CUSTOM_COLOR_PALETTE[0]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  const [inspectedDate, setInspectedDate] = useState<string>(getTodayISO);
  const [eventDate, setEventDate] = useState('');
  const [eventName, setEventName] = useState('');
  const [eventType, setEventType] = useState<string>('PUBLIC');
  const [halfDayEndTime, setHalfDayEndTime] = useState<string>('12:30');
  const [disableScan, setDisableScan] = useState(true);
  const [disableAlerts, setDisableAlerts] = useState(true);
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [eventFilterType, setEventFilterType] = useState<string>('ALL');
  const [eventFilterMonth, setEventFilterMonth] = useState<string>('ALL');
  const [eventSearchQ, setEventSearchQ] = useState('');

  const typeOptions = useMemo(() => {
    const map = new Map<string, EventTypeOption>();
    for (const t of DEFAULT_TYPE_OPTIONS) map.set(t.value, t);
    for (const t of customTypes) map.set(t.value, t);
    let colorIdx = 0;
    for (const ev of events) {
      const code = String(ev.holiday_type || '').toUpperCase();
      if (code && !map.has(code)) {
        map.set(code, {
          value: code,
          label: prettyTypeLabel(code),
          color: CUSTOM_COLOR_PALETTE[colorIdx % CUSTOM_COLOR_PALETTE.length]
        });
        colorIdx++;
      }
    }
    return Array.from(map.values());
  }, [customTypes, events]);

  const typeColorMap = useMemo(
    () => Object.fromEntries(typeOptions.map((t) => [t.value, t.color])),
    [typeOptions]
  );

  const typeLabelMap = useMemo(
    () => Object.fromEntries(typeOptions.map((t) => [t.value, t.label])),
    [typeOptions]
  );

  const loadEvents = async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setLocalErr(null);
    try {
      const res = await apiRequest<{ items: any[] }>(`/api/v1/institutions/${activeInstitution.id}/holidays`);
      setEvents((res.items ?? []).map((item) => ({ ...item, holiday_date: toIsoDate(item.holiday_date) })));
    } catch (e: any) {
      setLocalErr(e.message);
      onError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEvents();
  }, [activeInstitution?.id]);

  const clearForm = () => {
    setEventDate('');
    setEventName('');
    setEventType('PUBLIC');
    setHalfDayEndTime(settingsForm.school_timings.half_day_end_time || '12:30');
    setDisableScan(true);
    setDisableAlerts(true);
    setIsEditingExisting(false);
    setFieldErrors({});
  };

  const selectType = (t: string) => {
    setEventType(t);
    const blocks = t === 'PUBLIC' || t === 'VACATION';
    setDisableScan(blocks);
    setDisableAlerts(blocks);
  };

  const handleAddCustomType = () => {
    const code = normalizeTypeCode(newTypeName);
    const label = newTypeName.trim();
    if (label.length < 2 || code.length < 2) {
      setLocalErr('Enter a custom event type name (min 2 characters).');
      return;
    }
    setLocalErr(null);
    setCustomTypes((cur) => {
      if (cur.some((x) => x.value === code) || DEFAULT_TYPE_OPTIONS.some((x) => x.value === code)) {
        return cur;
      }
      return [...cur, { value: code, label, color: newTypeColor }];
    });
    setEventType(code);
    setNewTypeName('');
    setShowAddType(false);
    onToast(`Added Event Type "${label}" — save an event to persist it!`);
  };

  const openEditFormFor = (ev: any) => {
    const iso = toIsoDate(ev.holiday_date);
    setInspectedDate(iso);
    setEventDate(iso);
    setEventName(ev.name || '');
    setEventType(String(ev.holiday_type || 'INSTITUTION').toUpperCase());
    setHalfDayEndTime(ev.half_day_end_time ? String(ev.half_day_end_time).slice(0, 5) : (settingsForm.school_timings.half_day_end_time || '12:30'));
    setDisableScan(Boolean(ev.disable_scanning));
    setDisableAlerts(Boolean(ev.disable_parent_notifications));
    setIsEditingExisting(true);
    setFieldErrors({});
    setLocalErr(null);
  };

  const autoFillYear = async (year = calYear) => {
    if (!activeInstitution) return;
    setLocalErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/holidays/auto-fill`, {
        method: 'POST',
        body: JSON.stringify({ year })
      });
      onToast(`Loaded ${res.added} event(s) for ${year}!`);
      await loadEvents();
    } catch (e: any) {
      setLocalErr(e.message);
      onError(e.message);
    }
  };

  const saveEvent = async () => {
    if (!activeInstitution) return;
    setLocalErr(null);
    const fe: Record<string, string> = {};
    if (!eventDate) fe.date = 'Required (*): Tap the calendar icon to pick a date.';
    if (!eventName.trim()) fe.name = 'Required (*): Please enter the event or holiday name.';
    setFieldErrors(fe);
    if (Object.keys(fe).length > 0) {
      setLocalErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }

    const savedDate = eventDate;
    const savedYear = Number(savedDate.slice(0, 4));
    setSaving(true);
    try {
      const savedRow = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/holidays`, {
        method: 'POST',
        body: JSON.stringify({
          holiday_date: savedDate,
          name: eventName.trim(),
          holiday_type: eventType,
          half_day_end_time: eventType === 'HALF_DAY' ? halfDayEndTime : null,
          disable_scanning: disableScan,
          disable_parent_notifications: disableAlerts
        })
      });

      const savedIso = toIsoDate(savedRow.holiday_date);
      const normalizedRow = { ...savedRow, holiday_date: savedIso };
      setEvents((cur) => {
        const filtered = cur.filter((x) => toIsoDate(x.holiday_date) !== savedIso);
        return [...filtered, normalizedRow].sort((a, b) => toIsoDate(a.holiday_date).localeCompare(toIsoDate(b.holiday_date)));
      });
      if (savedYear >= 2020 && savedYear <= 2050 && savedYear !== calYear) {
        setCalYear(savedYear);
      }
      setInspectedDate(savedIso);
      clearForm();
      onToast(`Saved "${savedRow.name}" on ${savedIso}!`);
    } catch (e: any) {
      setLocalErr(e.message);
      onError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteEvent = async (id: string) => {
    if (!activeInstitution) return;
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/holidays/${id}`, { method: 'DELETE' });
      setEvents((cur) => cur.filter((x) => x.id !== id));
      onToast('Event removed from calendar.');
    } catch (e: any) {
      setLocalErr(e.message);
      onError(e.message);
    }
  };

  const yearEvents = events.filter((h) => toIsoDate(h.holiday_date).slice(0, 4) === String(calYear));
  const filteredYearEvents = yearEvents.filter((h) => {
    const code = String(h.holiday_type).toUpperCase();
    const month = toIsoDate(h.holiday_date).slice(5, 7);
    if (eventFilterType !== 'ALL' && code !== eventFilterType) return false;
    if (eventFilterMonth !== 'ALL' && month !== eventFilterMonth) return false;
    if (eventSearchQ.trim()) {
      const q = eventSearchQ.trim().toLowerCase();
      return String(h.name ?? '').toLowerCase().includes(q) || toIsoDate(h.holiday_date).includes(q);
    }
    return true;
  });
  const byDate = new Map<string, any>();
  for (const h of yearEvents) byDate.set(toIsoDate(h.holiday_date), h);
  const allByDate = useMemo(() => {
    const m = new Map<string, any>();
    for (const h of events) m.set(toIsoDate(h.holiday_date), h);
    return m;
  }, [events]);

  // Compute live schedule breakdown for whichever calendar date is clicked
  const schedulePreview = useMemo(() => {
    const iso = inspectedDate || getTodayISO();
    const parsed = new Date(`${iso}T12:00:00`);
    const weekdayCode = Number.isNaN(parsed.getTime()) ? 'MON' : ISO_WEEKDAY_CODES[parsed.getDay()];
    const weekdayLong = Number.isNaN(parsed.getTime())
      ? ''
      : parsed.toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' });
    const ev = allByDate.get(iso) ?? null;
    const isWorkingDay = settingsForm.school_timings.working_days.includes(weekdayCode as any);
    const isRecurringHalfDay =
      settingsForm.school_timings.half_day_enabled &&
      (settingsForm.school_timings.half_day_weekdays ?? []).includes(weekdayCode as any);
    const isEventHalfDay = ev && String(ev.holiday_type).toUpperCase() === 'HALF_DAY';
    const isHolidayBlocked = Boolean(ev && ev.disable_scanning && settingsForm.school_timings.block_scans_on_holidays);

    let dayBadge = 'Regular Working Day';
    let dayColor = '#16A34A';
    if (ev) {
      dayBadge = `${ev.name} (${typeLabelMap[String(ev.holiday_type).toUpperCase()] ?? prettyTypeLabel(String(ev.holiday_type))})`;
      dayColor = typeColorMap[String(ev.holiday_type).toUpperCase()] ?? '#0284C7';
    } else if (!isWorkingDay) {
      dayBadge = `Non-Working Day (${weekdayCode})`;
      dayColor = '#64748B';
    } else if (isRecurringHalfDay) {
      dayBadge = `Recurring Half-Day (${weekdayCode})`;
      dayColor = '#D97706';
    }

    const effectiveExit = isEventHalfDay
      ? (ev.half_day_end_time || settingsForm.school_timings.half_day_end_time)
      : isRecurringHalfDay
        ? settingsForm.school_timings.half_day_end_time
        : settingsForm.school_timings.school_end_exit_start;

    return {
      iso,
      weekdayLong,
      ev,
      isWorkingDay,
      isHolidayBlocked,
      dayBadge,
      dayColor,
      effectiveExit
    };
  }, [inspectedDate, allByDate, settingsForm, typeColorMap, typeLabelMap]);

  if (loading) return <LoadingView label="Loading full-year calendar & schedule..." />;

  return (
    <View style={{ gap: 14 }}>
      {localErr ? <Banner message={localErr} tone="error" /> : null}

      {/* Interactive Selected-Date Schedule & Timings Summary (immediately reflects clicked calendar dates!) */}
      <Card style={{ borderColor: schedulePreview.dayColor, borderWidth: 1.5, backgroundColor: '#F8FAFC' }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={{ fontSize: 15.5, fontWeight: '900', color: '#0F2747' }}>
              Selected Date Schedule — {schedulePreview.weekdayLong || schedulePreview.iso}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4, alignItems: 'center' }}>
              <Badge label={schedulePreview.dayBadge} color={schedulePreview.dayColor} />
              <Badge
                label={schedulePreview.isHolidayBlocked || !schedulePreview.isWorkingDay ? 'Gate Scanning: Paused / Off' : 'Gate Scanning: Active'}
                color={schedulePreview.isHolidayBlocked || !schedulePreview.isWorkingDay ? '#DC2626' : '#0D9488'}
              />
            </View>
          </View>
          {canEditEvents ? (
            <Button
              label={schedulePreview.ev ? 'Edit This Date Event' : '+ Add Event on This Date'}
              variant="outline"
              onPress={() => {
                if (schedulePreview.ev) openEditFormFor(schedulePreview.ev);
                else {
                  setEventDate(schedulePreview.iso);
                  setEventName('');
                  setIsEditingExisting(false);
                }
              }}
            />
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <View style={styles.schedTile}>
            <Text style={styles.schedK}>Gate Entry Window</Text>
            <Text style={styles.schedV}>
              {formatTime12h(settingsForm.school_timings.entry_start)} – {formatTime12h(settingsForm.school_timings.gate_close)}
            </Text>
            <Text style={styles.schedSub}>On-time cutoff: {formatTime12h(settingsForm.school_timings.on_time_cutoff)}</Text>
          </View>
          <View style={styles.schedTile}>
            <Text style={styles.schedK}>Class Roll &amp; Dismissal</Text>
            <Text style={styles.schedV}>
              Roll {formatTime12h(settingsForm.school_timings.class_roll_time)} · End {formatTime12h(schedulePreview.effectiveExit)}
            </Text>
            <Text style={styles.schedSub}>Teacher edit window: {settingsForm.school_timings.teacher_edit_window_minutes} min</Text>
          </View>
          <View style={styles.schedTile}>
            <Text style={styles.schedK}>Dining &amp; Mess Sessions</Text>
            <Text style={styles.schedV}>
              B: {formatTime12h(settingsForm.mwallet_mess_rules.breakfast_window.start)} · L: {formatTime12h(settingsForm.mwallet_mess_rules.lunch_window.start)} · D: {formatTime12h(settingsForm.mwallet_mess_rules.dinner_window.start)}
            </Text>
            <Text style={styles.schedSub}>
              {schedulePreview.ev?.disable_parent_notifications ? 'Parent alerts muted for this event' : 'Parent scan notifications enabled'}
            </Text>
          </View>
        </View>
      </Card>

      {/* Clean Year Stepper + Admin-only Auto-Fill Toolbar */}
      <Card style={styles.toolbarCard}>
        <View style={styles.toolbarLeft}>
          <Pressable onPress={() => setCalYear((y) => y - 1)} style={styles.yearBtn}>
            <Text style={styles.yearBtnTxt}>‹ {calYear - 1}</Text>
          </Pressable>
          <View style={styles.activeYearPill}>
            <Text style={styles.activeYearTxt}>{calYear}</Text>
          </View>
          <Pressable onPress={() => setCalYear((y) => y + 1)} style={styles.yearBtn}>
            <Text style={styles.yearBtnTxt}>{calYear + 1} ›</Text>
          </Pressable>
          <Badge label={`${yearEvents.length} event(s)`} color={theme.accent} />
        </View>
        {canEditEvents ? (
          <Button label={`Auto-Fill ${calYear} Year Events`} variant="outline" onPress={() => autoFillYear(calYear)} />
        ) : null}
      </Card>

      {/* Add / Edit Event Form Card */}
      {canEditEvents ? (
        <Card style={isEditingExisting ? { borderColor: '#0D9488', borderWidth: 2 } : undefined}>
          <View style={styles.cardHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <Text style={styles.secTitle}>
                {isEditingExisting ? `Edit Event (${eventDate})` : 'Add or Edit Event'}
              </Text>
              {isEditingExisting ? <Badge label="EDITING" color="#0D9488" /> : null}
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {eventDate || eventName || isEditingExisting ? (
                <Button label="Clear" variant="outline" onPress={clearForm} />
              ) : null}
              <Button
                label={isEditingExisting ? 'Update Event' : 'Save Event'}
                variant="accent"
                loading={saving}
                onPress={saveEvent}
              />
            </View>
          </View>

          <View style={styles.formRow}>
            <CalendarDatePickerField
              label="Event / Holiday Date"
              required
              error={fieldErrors.date}
              value={eventDate}
              onChange={(v) => {
                setEventDate(v);
                setInspectedDate(v);
                const existing = events.find((e) => toIsoDate(e.holiday_date) === v);
                if (existing) {
                  setEventName(existing.name || '');
                  setEventType(String(existing.holiday_type || 'PUBLIC').toUpperCase());
                  setDisableScan(Boolean(existing.disable_scanning));
                  setDisableAlerts(Boolean(existing.disable_parent_notifications));
                  setIsEditingExisting(true);
                } else {
                  setIsEditingExisting(false);
                }
                if (fieldErrors.date) setFieldErrors((c) => ({ ...c, date: '' }));
              }}
            />
            <FormField
              label="Event / Holiday Name"
              required
              error={fieldErrors.name}
              value={eventName}
              onChangeText={(v) => {
                setEventName(v);
                if (fieldErrors.name) setFieldErrors((c) => ({ ...c, name: '' }));
              }}
              placeholder="e.g. Christmas, Annual Day, Ugadi, Mid-Term Exam"
            />
          </View>

          <Text style={styles.fieldLbl}>Event Type</Text>
          <View style={styles.typeRow}>
            {typeOptions.map((t) => {
              const active = eventType === t.value;
              return (
                <Pressable
                  key={t.value}
                  onPress={() => selectType(t.value)}
                  style={[styles.typePill, active && { backgroundColor: t.color, borderColor: t.color }]}
                >
                  <View style={[styles.typeDot, { backgroundColor: active ? '#FFFFFF' : t.color }]} />
                  <Text style={{ fontWeight: '700', fontSize: 13, color: active ? '#FFFFFF' : '#334155' }}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}

            <Pressable
              onPress={() => setShowAddType((v) => !v)}
              accessibilityLabel="Add new event type"
              style={[styles.addTypeBtn, showAddType && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
            >
              <Text style={{ fontWeight: '900', fontSize: 18, color: showAddType ? '#FFFFFF' : '#0F2747', lineHeight: 20 }}>
                {showAddType ? '×' : '+'}
              </Text>
            </Pressable>
          </View>

          {showAddType ? (
            <View style={styles.addTypeBox}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747', marginBottom: 8 }}>
                Add New Event Type
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <TextInput
                  value={newTypeName}
                  onChangeText={setNewTypeName}
                  placeholder="e.g. Sports Day, PTM Meeting, Workshop"
                  style={styles.newTypeInput}
                />
                <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                  {CUSTOM_COLOR_PALETTE.map((c) => (
                    <Pressable
                      key={c}
                      onPress={() => setNewTypeColor(c)}
                      style={[
                        styles.colorDotPick,
                        { backgroundColor: c },
                        newTypeColor === c && { borderWidth: 2.5, borderColor: '#0F172A' }
                      ]}
                    />
                  ))}
                </View>
                <Button label="Add Type" variant="accent" onPress={handleAddCustomType} />
              </View>
            </View>
          ) : null}

          {eventType === 'HALF_DAY' ? (
            <View style={{ marginBottom: 12, maxWidth: 260 }}>
              <TimePickerField
                label="Half-Day Dismissal / Exit Time"
                value={halfDayEndTime}
                onChange={setHalfDayEndTime}
              />
            </View>
          ) : null}

          <View style={styles.toggleGrid}>
            <View style={styles.toggleCell}>
              <ToggleRow label="Disable Gate Scanning" value={disableScan} onChange={setDisableScan} />
            </View>
            <View style={styles.toggleCell}>
              <ToggleRow label="Stop Parent Alerts" value={disableAlerts} onChange={setDisableAlerts} />
            </View>
          </View>
        </Card>
      ) : null}

      {/* Full-Year 12-Month Calendar Grid */}
      <Card>
        <View style={styles.cardHeader}>
          <View>
            <Text style={styles.secTitle}>Full-Year Calendar — {calYear}</Text>
            <Text style={{ fontSize: 12, color: theme.mutedText, marginTop: 2 }}>
              Tap any day cell to inspect its active timings &amp; schedule above{canEditEvents ? ' or edit the event.' : '.'}
            </Text>
          </View>
          <View style={styles.legendRow}>
            {typeOptions.map((t) => (
              <View key={t.value} style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: t.color }]} />
                <Text style={styles.legendTxt}>{t.label}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.monthsGrid}>
          {MONTH_NAMES.map((mName, mIdx) => {
            const firstDay = new Date(calYear, mIdx, 1).getDay();
            const totalDays = new Date(calYear, mIdx + 1, 0).getDate();
            const cells: Array<number | null> = [
              ...Array(firstDay).fill(null),
              ...Array.from({ length: totalDays }, (_, i) => i + 1)
            ];
            while (cells.length % 7 !== 0) cells.push(null);
            const monthPrefix = `${calYear}-${String(mIdx + 1).padStart(2, '0')}`;
            const mCount = yearEvents.filter((h) => toIsoDate(h.holiday_date).startsWith(monthPrefix)).length;

            return (
              <View key={mName} style={[styles.monthCard, { width: monthWidth }]}>
                <View style={styles.monthHeader}>
                  <Text style={styles.monthTitle}>{mName}</Text>
                  <Text style={styles.monthCount}>
                    {mCount > 0 ? `${mCount} event${mCount > 1 ? 's' : ''}` : '—'}
                  </Text>
                </View>

                <View style={styles.weekRow}>
                  {WEEKDAYS.map((wd, i) => (
                    <Text key={`${mName}-w-${i}`} style={styles.weekCell}>
                      {wd}
                    </Text>
                  ))}
                </View>

                <View style={styles.dayGrid}>
                  {cells.map((day, idx) => {
                    if (!day) return <View key={`e-${idx}`} style={styles.dayCell} />;
                    const iso = `${monthPrefix}-${String(day).padStart(2, '0')}`;
                    const ev = byDate.get(iso);
                    const col = ev ? typeColorMap[String(ev.holiday_type).toUpperCase()] ?? theme.primary : null;
                    const isSelected = iso === inspectedDate || iso === eventDate;
                    return (
                      <Pressable
                        key={iso}
                        onPress={() => {
                          setInspectedDate(iso);
                          if (!canEditEvents) {
                            if (ev) {
                              onToast(`${toIsoDate(ev.holiday_date)}: ${ev.name} (${ev.disable_scanning ? 'Scan Blocked' : 'Scan Allowed'})`);
                            }
                            return;
                          }
                          if (ev) {
                            openEditFormFor(ev);
                          } else {
                            setEventDate(iso);
                            setEventName('');
                            setIsEditingExisting(false);
                          }
                        }}
                        style={[
                          styles.dayCell,
                          col ? { backgroundColor: col } : undefined,
                          isSelected && styles.daySelected
                        ]}
                      >
                        <Text style={{ fontSize: 11, fontWeight: ev || isSelected ? '800' : '500', color: ev ? '#FFFFFF' : '#334155' }}>
                          {day}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </View>
      </Card>

      {/* Filtered Configured Events List */}
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        <View style={{ paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC', gap: 10 }}>
          <Text style={styles.secTitle}>All Configured Events — {calYear} ({filteredYearEvents.length} / {yearEvents.length})</Text>
          <TextInput
            value={eventSearchQ}
            onChangeText={setEventSearchQ}
            placeholder="Search event name or date (YYYY-MM-DD)..."
            placeholderTextColor="#94A3B8"
            style={{ borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#FFFFFF', color: '#0F172A' }}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B' }}>Type:</Text>
            <Pressable
              onPress={() => setEventFilterType('ALL')}
              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: eventFilterType === 'ALL' ? '#0F2747' : '#CBD5E1', backgroundColor: eventFilterType === 'ALL' ? '#0F2747' : '#FFFFFF' }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: eventFilterType === 'ALL' ? '#FFFFFF' : '#334155' }}>All Types</Text>
            </Pressable>
            {typeOptions.map((opt) => (
              <Pressable
                key={`ft-${opt.value}`}
                onPress={() => setEventFilterType(opt.value)}
                style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: eventFilterType === opt.value ? opt.color : '#CBD5E1', backgroundColor: eventFilterType === opt.value ? opt.color : '#FFFFFF' }}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: eventFilterType === opt.value ? '#FFFFFF' : '#334155' }}>{opt.label}</Text>
              </Pressable>
            ))}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 5, alignItems: 'center' }}>
            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#64748B', marginRight: 2 }}>Month:</Text>
            <Pressable
              onPress={() => setEventFilterMonth('ALL')}
              style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: eventFilterMonth === 'ALL' ? '#0D9488' : '#CBD5E1', backgroundColor: eventFilterMonth === 'ALL' ? '#0D9488' : '#FFFFFF' }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: '700', color: eventFilterMonth === 'ALL' ? '#FFFFFF' : '#334155' }}>All</Text>
            </Pressable>
            {MONTH_NAMES.map((mn, i) => {
              const mm = String(i + 1).padStart(2, '0');
              const active = eventFilterMonth === mm;
              return (
                <Pressable
                  key={`fm-${mm}`}
                  onPress={() => setEventFilterMonth(mm)}
                  style={{ paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: active ? '#0D9488' : '#CBD5E1', backgroundColor: active ? '#0D9488' : '#FFFFFF' }}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>{mn.slice(0, 3)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
        {filteredYearEvents.length === 0 ? (
          <View style={{ padding: 24 }}>
            <Text style={{ color: theme.mutedText, fontSize: 14 }}>
              No events match your current filters for {calYear}.
            </Text>
          </View>
        ) : (
          filteredYearEvents.map((h, idx) => {
            const code = String(h.holiday_type).toUpperCase();
            return (
              <Pressable key={h.id} onPress={() => setInspectedDate(toIsoDate(h.holiday_date))} style={[styles.eventRow, idx % 2 === 1 && { backgroundColor: '#F8FAFC' }]}>
                <Text style={styles.colDate}>{toIsoDate(h.holiday_date)}</Text>
                <Text style={styles.colName}>{h.name}</Text>
                <View style={styles.colBadge}>
                  <Badge label={typeLabelMap[code] ?? prettyTypeLabel(code)} color={typeColorMap[code] ?? theme.primary} />
                </View>
                <View style={styles.colPolicy}>
                  <Badge
                    label={h.disable_scanning ? 'Scan Blocked' : 'Scan Allowed'}
                    color={h.disable_scanning ? '#DC2626' : '#16A34A'}
                  />
                </View>
                {canEditEvents ? (
                  <View style={styles.colActions}>
                    <Pressable onPress={() => openEditFormFor(h)} style={styles.rowBtn}>
                      <Text style={{ color: '#0F2747', fontWeight: '700', fontSize: 12 }}>Edit</Text>
                    </Pressable>
                    <Pressable onPress={() => deleteEvent(h.id)} style={[styles.rowBtn, { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }]}>
                      <Text style={{ color: '#DC2626', fontWeight: '700', fontSize: 12 }}>Delete</Text>
                    </Pressable>
                  </View>
                ) : null}
              </Pressable>
            );
          })
        )}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  schedTile: { flex: 1, minWidth: 200, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  schedK: { fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase' },
  schedV: { fontSize: 13.5, fontWeight: '800', color: '#0F2747', marginTop: 2 },
  schedSub: { fontSize: 11.5, color: '#475569', marginTop: 2 },
  toolbarCard: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  toolbarLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  yearBtn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  yearBtnTxt: { fontSize: 13, fontWeight: '800', color: '#0F2747' },
  activeYearPill: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 8, backgroundColor: '#0F2747' },
  activeYearTxt: { fontSize: 15, fontWeight: '900', color: '#FFFFFF' },
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 },
  secTitle: { fontSize: 17, fontWeight: '900', color: '#0F2747' },
  formRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  fieldLbl: { fontSize: 13, fontWeight: '600', color: '#0F172A', marginBottom: 8 },
  typeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' },
  typePill: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  typeDot: { width: 8, height: 8, borderRadius: 4 },
  addTypeBtn: { width: 38, height: 38, borderRadius: 8, borderWidth: 1.5, borderColor: '#0F2747', backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' },
  addTypeBox: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: '#0D9488', backgroundColor: '#F0FDFA', marginBottom: 14 },
  newTypeInput: { flex: 1, minWidth: 200, height: 38, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, paddingHorizontal: 10, backgroundColor: '#FFFFFF', fontSize: 13 },
  colorDotPick: { width: 22, height: 22, borderRadius: 11 },
  toggleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 4 },
  toggleCell: { flex: 1, minWidth: 240 },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 10, height: 10, borderRadius: 3 },
  legendTxt: { fontSize: 12, fontWeight: '600', color: '#475569' },
  monthsGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12 },
  monthCard: { minHeight: 248, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, padding: 12, backgroundColor: '#F8FAFC' },
  monthHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 8, marginBottom: 6, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  monthTitle: { fontWeight: '900', fontSize: 14, color: '#0F2747' },
  monthCount: { fontSize: 11, fontWeight: '700', color: '#0D9488' },
  weekRow: { flexDirection: 'row', marginBottom: 4 },
  weekCell: { width: '14.2857%' as any, textAlign: 'center', fontSize: 10, fontWeight: '800', color: '#64748B' },
  dayGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 },
  dayCell: { width: '14.2857%' as any, height: 29, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  daySelected: { borderWidth: 2, borderColor: '#0F2747' },
  eventRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 12, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  colDate: { fontWeight: '800', color: '#0F2747', width: 106, fontSize: 13 },
  colName: { flex: 1, minWidth: 180, color: '#0F172A', fontWeight: '600', fontSize: 14 },
  colBadge: { minWidth: 130 },
  colPolicy: { minWidth: 110 },
  colActions: { flexDirection: 'row', gap: 6 },
  rowBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' }
});
