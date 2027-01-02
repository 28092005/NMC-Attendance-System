import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  DEFAULT_INSTITUTION_SETTINGS,
  type InstitutionSettingsPayload
} from '@campus/shared';
import { apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { UnifiedEventCalendarPanel } from '@/components/UnifiedEventCalendarPanel';
import {
  Badge,
  Banner,
  Button,
  Card,
  FormField,
  LoadingView,
  NumberField,
  TimePickerField,
  Toast,
  ToggleRow
} from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';

const TABS = [
  { key: 'timings', label: 'School Timings' },
  { key: 'calendar', label: 'Event Calendar' },
  { key: 'gate_pass', label: 'Gate Pass' },
  { key: 'faculty', label: 'Faculty Rules' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'mwallet', label: 'm-Wallet & Mess' },
  { key: 'transport', label: 'Transport' },
  { key: 'security', label: 'Security' }
] as const;

type TabKey = (typeof TABS)[number]['key'];
const DAYS: Array<'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN'> = [
  'MON',
  'TUE',
  'WED',
  'THU',
  'FRI',
  'SAT',
  'SUN'
];

function getUnitLabels(unitType?: string) {
  switch (unitType) {
    case 'PU_COLLEGE':
      return {
        entity: 'College',
        timingsTab: 'College Timings',
        staffTab: 'Lecturers & Staff',
        staffSingular: 'Lecturer / Faculty',
        staffPlural: 'Lecturers / Faculty',
        studentLabel: 'Students',
        rollTitle: 'Class / Lecture Roll Call Time (Students & Lecturers)',
        endLabel: 'College End / Dismissal Time (Students Leave)',
        passHours: 'College Hours'
      };
    case 'HOSTEL_DAY':
    case 'HOSTEL_RESIDENTIAL':
      return {
        entity: 'Hostel',
        timingsTab: 'Hostel Timings',
        staffTab: 'Wardens & Staff',
        staffSingular: 'Warden / Staff',
        staffPlural: 'Wardens & Staff',
        studentLabel: 'Hostel Students / Boarders',
        rollTitle: 'Hostel Roll Call / Headcount Time',
        endLabel: 'Hostel Outing / Morning Exit Time',
        passHours: 'Hostel Curfew Hours'
      };
    case 'MESS':
    case 'CANTEEN': {
      const entity = unitType === 'MESS' ? 'Mess' : 'Canteen';
      return {
        entity,
        timingsTab: `${entity} Timings`,
        staffTab: 'Staff Rules',
        staffSingular: 'Staff',
        staffPlural: 'Staff',
        studentLabel: 'Students & Staff',
        rollTitle: 'Shift / Service Start Time',
        endLabel: `${entity} Closing Time`,
        passHours: `${entity} Hours`
      };
    }
    case 'SCHOOL':
    default:
      return {
        entity: 'School',
        timingsTab: 'School Timings',
        staffTab: 'Teachers & Staff',
        staffSingular: 'Teacher',
        staffPlural: 'Teachers',
        studentLabel: 'Students',
        rollTitle: 'Class Attendance Roll Time (Students & Teachers)',
        endLabel: 'School End / Dismissal Time (Students Leave)',
        passHours: 'School Hours'
      };
  }
}

export default function TimingsRulesScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const { activeInstitution, markSettingsSynced, user, hasPermission } = useAuth();
  const { theme } = useTheme();
  const canEditSettings = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin || hasPermission('settings.update'));
  const canEditEvents = Boolean(
    user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin || hasPermission('events.manage') || hasPermission('settings.update')
  );
  const L = getUnitLabels(activeInstitution?.unit_type);

  const [tab, setTab] = useState<TabKey>(() => {
    const t = String(params.tab || '').toLowerCase();
    return TABS.some((x) => x.key === t) ? (t as TabKey) : 'timings';
  });
  const [form, setForm] = useState<InstitutionSettingsPayload>(structuredClone(DEFAULT_INSTITUTION_SETTINGS));
  const [version, setVersion] = useState<number>(1);
  const [updatedBy, setUpdatedBy] = useState<string>('');
  const [updatedAt, setUpdatedAt] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);
  const [halfDayCustomDays, setHalfDayCustomDays] = useState('');
  const [showHalfDayAdd, setShowHalfDayAdd] = useState(false);
  const [parentLeaveCustomDays, setParentLeaveCustomDays] = useState('');
  const [showParentLeaveAdd, setShowParentLeaveAdd] = useState(false);

  const load = async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setError(null);
    try {
      const sRes = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/settings`);
      if (sRes.settings) {
        const s = sRes.settings;
        setForm({
          school_timings: {
            ...s.school_timings,
            entry_end: s.school_timings.gate_close
          },
          gate_pass_rules: s.gate_pass_rules,
          faculty_rules: { ...DEFAULT_INSTITUTION_SETTINGS.faculty_rules, ...(s.faculty_rules ?? {}) },
          attendance_rules: s.attendance_rules,
          mwallet_mess_rules: s.mwallet_mess_rules,
          transport_rules: s.transport_rules,
          security_rules: s.security_rules,
          change_summary: ''
        });
        setVersion(s.version);
        setUpdatedBy(s.updated_by_name ?? 'System Seed');
        setUpdatedAt(s.created_at);
        markSettingsSynced();
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [activeInstitution?.id]);

  const handleSave = async () => {
    if (!activeInstitution) return;
    setError(null);
    setSaving(true);
    try {
      const payloadToSave: InstitutionSettingsPayload = {
        ...form,
        school_timings: {
          ...form.school_timings,
          entry_end: form.school_timings.gate_close
        }
      };
      const res = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/settings`, {
        method: 'PUT',
        body: JSON.stringify(payloadToSave)
      });
      setVersion(res.settings.version);
      setUpdatedBy(res.settings.updated_by_name);
      setUpdatedAt(res.settings.created_at);
      markSettingsSynced();
      setToast({
        msg: res.message ?? `Settings Applied Successfully for ${activeInstitution.name}`,
        tone: 'success'
      });
      setTimeout(() => setToast(null), 5000);
    } catch (e: any) {
      setError(e.message);
      setToast({ msg: e.message, tone: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const toggleDay = (d: (typeof DAYS)[number]) => {
    const cur = form.school_timings.working_days;
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
    if (next.length === 0) return;
    setForm({ ...form, school_timings: { ...form.school_timings, working_days: next } });
  };

  const toggleHalfDayWeekday = (d: (typeof DAYS)[number]) => {
    const cur = form.school_timings.half_day_weekdays ?? [];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
    setForm({ ...form, school_timings: { ...form.school_timings, half_day_weekdays: next } });
  };

  const OptionPills = ({
    label,
    options,
    value,
    onSelect
  }: {
    label: string;
    options: Array<{ value: any; text: string }>;
    value: any;
    onSelect: (v: any) => void;
  }) => (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <Pressable
              key={String(opt.value)}
              onPress={() => onSelect(opt.value)}
              style={[
                styles.pill,
                {
                  backgroundColor: active ? theme.primary : '#FFFFFF',
                  borderColor: active ? theme.primary : theme.border
                }
              ]}
            >
              <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '600', fontSize: 13 }}>
                {opt.text}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <AppShell
      title="Events & Timings"
      subtitle={
        activeInstitution
          ? `${activeInstitution.name} · Unified Schedule, Event Calendar & Rules v${version}`
          : 'Select an institution'
      }
      headerRight={
        canEditSettings ? (
          <Button
            label="Save Settings"
            variant="accent"
            loading={saving}
            onPress={handleSave}
            testID="save-settings-top-btn"
          />
        ) : undefined
      }
    >
      {error ? <Banner message={error} tone="error" /> : null}
      {loading ? (
        <LoadingView label="Loading institution rules..." />
      ) : (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, flexShrink: 0, marginBottom: 14 }}
            contentContainerStyle={{ alignItems: 'center', gap: 8 }}
          >
            {TABS.map((t) => {
              const active = t.key === tab;
              const dynamicLabel =
                t.key === 'timings' ? L.timingsTab : t.key === 'faculty' ? L.staffTab : t.label;
              return (
                <Pressable
                  key={t.key}
                  testID={`tab-${t.key}`}
                  onPress={() => setTab(t.key)}
                  style={[
                    styles.tabBtn,
                    {
                      backgroundColor: active ? theme.primary : '#FFFFFF',
                      borderColor: active ? theme.primary : theme.border
                    }
                  ]}
                >
                  <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '700', fontSize: 14 }}>
                    {dynamicLabel}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {tab === 'timings' ? (
            <>
              {/* Separate Box 1: Student Gate Timings */}
              <Card>
                <Text style={[styles.sectionTitle, { color: theme.primary, marginBottom: 4 }]}>
                  1. Gate Timings — For {L.studentLabel} (Main Gate Entry & Exit)
                </Text>
                <Text style={{ fontSize: 13, color: theme.mutedText, marginBottom: 14 }}>
                  Controls when {L.entity.toLowerCase()} gate scanners mark {L.studentLabel.toLowerCase()} as On-Time, Late, or Blocked.
                </Text>
                <View style={styles.grid}>
                  <TimePickerField
                    label={`Gate Opens for ${L.studentLabel} (Entry Start)`}
                    testID="entry-start"
                    value={form.school_timings.entry_start}
                    onChange={(v) => setForm({ ...form, school_timings: { ...form.school_timings, entry_start: v } })}
                  />
                  <TimePickerField
                    label={`Last On-Time Entry for ${L.studentLabel} (Cutoff)`}
                    testID="on-time-cutoff"
                    value={form.school_timings.on_time_cutoff}
                    onChange={(v) => setForm({ ...form, school_timings: { ...form.school_timings, on_time_cutoff: v } })}
                  />
                  <TimePickerField
                    label={`Gate Locks / Late Entry Closes (${L.studentLabel})`}
                    testID="gate-close"
                    value={form.school_timings.gate_close}
                    onChange={(v) =>
                      setForm({
                        ...form,
                        school_timings: {
                          ...form.school_timings,
                          gate_close: v,
                          entry_end: v
                        }
                      })
                    }
                  />
                  <TimePickerField
                    label={L.endLabel}
                    testID="school-end"
                    value={form.school_timings.school_end_exit_start}
                    onChange={(v) =>
                      setForm({ ...form, school_timings: { ...form.school_timings, school_end_exit_start: v } })
                    }
                  />
                </View>
              </Card>

              {/* Separate Box 2: Class & Teacher Attendance Timings */}
              <Card>
                <Text style={[styles.sectionTitle, { color: theme.primary, marginBottom: 4 }]}>
                  2. Class Timings — For {L.studentLabel} & {L.staffPlural}
                </Text>
                <Text style={{ fontSize: 13, color: theme.mutedText, marginBottom: 14 }}>
                  Separate from gate timings — controls classroom roll call and how long {L.staffPlural.toLowerCase()} can edit attendance.
                </Text>
                <View style={styles.grid}>
                  <TimePickerField
                    label={L.rollTitle}
                    testID="class-roll-time"
                    value={form.school_timings.class_roll_time}
                    onChange={(v) => setForm({ ...form, school_timings: { ...form.school_timings, class_roll_time: v } })}
                  />
                  <NumberField
                    label={`${L.staffSingular} Can Edit Class Roll For (Minutes)`}
                    value={form.school_timings.teacher_edit_window_minutes}
                    onChange={(v) =>
                      setForm({ ...form, school_timings: { ...form.school_timings, teacher_edit_window_minutes: v ?? 30 } })
                    }
                  />
                  <TimePickerField
                    label={`Half-Day End Time (${L.studentLabel} Leave Early)`}
                    value={form.school_timings.half_day_end_time}
                    onChange={(v) => setForm({ ...form, school_timings: { ...form.school_timings, half_day_end_time: v } })}
                  />
                </View>
                <ToggleRow
                  label={`Half-Day Rule Enabled (${L.entity})`}
                  value={form.school_timings.half_day_enabled}
                  onChange={(v) => setForm({ ...form, school_timings: { ...form.school_timings, half_day_enabled: v } })}
                />
                {form.school_timings.half_day_enabled ? (
                  <View style={{ marginTop: 10 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>
                      Recurring Half-Day Weekdays (e.g. SAT for Half-Day Saturday)
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {DAYS.map((d) => {
                        const active = (form.school_timings.half_day_weekdays ?? []).includes(d);
                        return (
                          <Pressable
                            key={`hdw-${d}`}
                            onPress={() => toggleHalfDayWeekday(d)}
                            style={[
                              styles.pill,
                              {
                                backgroundColor: active ? '#D97706' : '#FFFFFF',
                                borderColor: active ? '#D97706' : theme.border
                              }
                            ]}
                          >
                            <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '700' }}>{d}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}
              </Card>

              {/* Separate Box 3: School Timings & Working Days */}
              <Card>
                <Text style={[styles.sectionTitle, { color: theme.primary, marginBottom: 10 }]}>
                  3. {L.entity} Working Days &amp; Holidays (School Timings &amp; Working Days)
                </Text>
                <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>
                  Working Days ({L.entity} Open)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                  {DAYS.map((d) => {
                    const active = form.school_timings.working_days.includes(d);
                    return (
                      <Pressable
                        key={d}
                        onPress={() => toggleDay(d)}
                        style={[
                          styles.pill,
                          {
                            backgroundColor: active ? theme.accent : '#FFFFFF',
                            borderColor: active ? theme.accent : theme.border
                          }
                        ]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '700' }}>{d}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                <ToggleRow
                  label="Disable Gate Scanning on Holidays / No-Class Days"
                  value={form.school_timings.block_scans_on_holidays}
                  onChange={(v) =>
                    setForm({ ...form, school_timings: { ...form.school_timings, block_scans_on_holidays: v } })
                  }
                />
                <ToggleRow
                  label="Stop Parent Alerts on Holidays"
                  value={form.school_timings.suppress_parent_notifications_on_holidays}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      school_timings: { ...form.school_timings, suppress_parent_notifications_on_holidays: v }
                    })
                  }
                />

                <View style={{ marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontSize: 13, color: theme.mutedText }}>
                    Holidays, vacations, exams &amp; half-day event timings are integrated right below — click any date on the calendar to inspect or edit its schedule.
                  </Text>
                </View>
              </Card>

              <UnifiedEventCalendarPanel
                settingsForm={form}
                canEditEvents={canEditEvents}
                onToast={(msg) => setToast({ msg, tone: 'success' })}
                onError={(msg) => setError(msg)}
              />
            </>
          ) : null}

          {tab === 'calendar' ? (
            <UnifiedEventCalendarPanel
              settingsForm={form}
              canEditEvents={canEditEvents}
              onToast={(msg) => setToast({ msg, tone: 'success' })}
              onError={(msg) => setError(msg)}
            />
          ) : null}

          {tab === 'gate_pass' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Gate Pass & Temporary QR Rules</Text>
              <View style={{ marginBottom: 14 }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>
                  Planned Half-Day Advance Notice (Days)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  {Array.from(new Set([1, 2, 3, Number(form.gate_pass_rules.planned_half_day_advance_days || 2)])).sort((a, b) => a - b).map((d) => {
                    const active = form.gate_pass_rules.planned_half_day_advance_days === d;
                    return (
                      <Pressable
                        key={`hd-${d}`}
                        onPress={() => setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, planned_half_day_advance_days: d } })}
                        style={[styles.pill, { backgroundColor: active ? theme.primary : '#FFFFFF', borderColor: active ? theme.primary : theme.border }]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '600', fontSize: 13 }}>
                          {d} {d === 1 ? 'Day' : 'Days'}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Pressable onPress={() => setShowHalfDayAdd((v) => !v)} style={[styles.pill, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}>
                    <Text style={{ color: '#0F766E', fontWeight: '800', fontSize: 13 }}>+ Custom Days</Text>
                  </Pressable>
                </View>
                {showHalfDayAdd ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
                    <View style={{ width: 140 }}>
                      <FormField
                        label=""
                        keyboardType="number-pad"
                        value={halfDayCustomDays}
                        onChangeText={(v) => setHalfDayCustomDays(v.replace(/\D/g, '').slice(0, 3))}
                        placeholder="e.g. 5"
                        style={{ marginBottom: 0 }}
                      />
                    </View>
                    <Button
                      label="Set Days"
                      variant="accent"
                      onPress={() => {
                        const n = Number(halfDayCustomDays);
                        if (!Number.isFinite(n) || n < 0 || n > 365) return;
                        setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, planned_half_day_advance_days: n } });
                        setHalfDayCustomDays('');
                        setShowHalfDayAdd(false);
                      }}
                    />
                  </View>
                ) : null}
                <Text style={{ fontSize: 12, color: theme.mutedText, marginTop: 6 }}>
                  How many days in advance a student/parent must apply for a non-emergency early exit (e.g., family event or appointment).
                </Text>
              </View>

              <View style={{ marginBottom: 14 }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: theme.text, marginBottom: 6 }}>
                  Parent Leave / Gate Pass Request Advance Notice (Days)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  {Array.from(new Set([1, 2, 3, 7, Number(form.gate_pass_rules.parent_leave_advance_days ?? 2)])).sort((a, b) => a - b).map((d) => {
                    const active = (form.gate_pass_rules.parent_leave_advance_days ?? 2) === d;
                    return (
                      <Pressable
                        key={`pl-${d}`}
                        onPress={() => setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, parent_leave_advance_days: d } })}
                        style={[styles.pill, { backgroundColor: active ? theme.primary : '#FFFFFF', borderColor: active ? theme.primary : theme.border }]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : theme.text, fontWeight: '600', fontSize: 13 }}>
                          {d} {d === 1 ? 'Day' : 'Days'}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Pressable onPress={() => setShowParentLeaveAdd((v) => !v)} style={[styles.pill, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}>
                    <Text style={{ color: '#0F766E', fontWeight: '800', fontSize: 13 }}>+ Custom Days</Text>
                  </Pressable>
                </View>
                {showParentLeaveAdd ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
                    <View style={{ width: 140 }}>
                      <FormField
                        label=""
                        keyboardType="number-pad"
                        value={parentLeaveCustomDays}
                        onChangeText={(v) => setParentLeaveCustomDays(v.replace(/\D/g, '').slice(0, 3))}
                        placeholder="e.g. 5"
                        style={{ marginBottom: 0 }}
                      />
                    </View>
                    <Button
                      label="Set Days"
                      variant="accent"
                      onPress={() => {
                        const n = Number(parentLeaveCustomDays);
                        if (!Number.isFinite(n) || n < 0 || n > 365) return;
                        setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, parent_leave_advance_days: n } });
                        setParentLeaveCustomDays('');
                        setShowParentLeaveAdd(false);
                      }}
                    />
                  </View>
                ) : null}
                <Text style={{ fontSize: 12, color: theme.mutedText, marginTop: 6 }}>
                  Minimum days before a planned leave/exit that Parents must submit the request. When the Principal approves, they send the exact pickup Date &amp; Time — exit is blocked before that time.
                </Text>
              </View>
              <OptionPills
                label="Final Gate Pass Approver"
                value={form.gate_pass_rules.approver_scope_label}
                onSelect={(v) =>
                  setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, approver_scope_label: v } })
                }
                options={[
                  { value: 'PRINCIPAL_ONLY', text: 'Principal' },
                  { value: 'VICE_PRINCIPAL_ONLY', text: 'Vice Principal' },
                  { value: 'BOTH_OR_EITHER', text: 'Both / Either (per routing)' }
                ]}
              />
              <ToggleRow
                label="Sick / Emergency Pass (No Advance Notice)"
                description="Approval is still required before exit."
                value={form.gate_pass_rules.sick_emergency_no_advance_enabled}
                onChange={(v) =>
                  setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, sick_emergency_no_advance_enabled: v } })
                }
              />
              <ToggleRow
                label={`Exit During ${L.passHours} Requires Approved Student Pass`}
                value={form.gate_pass_rules.exit_during_school_hours_requires_pass}
                onChange={(v) =>
                  setForm({
                    ...form,
                    gate_pass_rules: { ...form.gate_pass_rules, exit_during_school_hours_requires_pass: v }
                  })
                }
              />
              <ToggleRow
                label="Single-Use Gate Pass"
                value={form.gate_pass_rules.single_use_pass}
                onChange={(v) =>
                  setForm({ ...form, gate_pass_rules: { ...form.gate_pass_rules, single_use_pass: v } })
                }
              />
              <View style={[styles.grid, { marginTop: 12 }]}>
                <NumberField
                  label="Temp QR Daily Rate Limit / Guard"
                  value={form.gate_pass_rules.temp_pass_daily_rate_limit_per_guard}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      gate_pass_rules: { ...form.gate_pass_rules, temp_pass_daily_rate_limit_per_guard: v ?? 20 }
                    })
                  }
                />
                <NumberField
                  label="Max Temp QR Batch Size"
                  value={form.gate_pass_rules.temp_pass_max_batch_size}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      gate_pass_rules: { ...form.gate_pass_rules, temp_pass_max_batch_size: v ?? 10 }
                    })
                  }
                />
              </View>
            </Card>
          ) : null}

          {tab === 'faculty' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text, marginBottom: 4 }]}>
                {L.staffTab} — Leave, Late & Substitution Rules
              </Text>
              <Text style={{ fontSize: 13, color: theme.mutedText, marginBottom: 14 }}>
                Applies only to {L.staffPlural.toLowerCase()} (not students). Student rules are under {L.timingsTab}, Gate Pass, and Attendance.
              </Text>
              <View style={styles.grid}>
                <NumberField
                  label="Leave Advance Notice (Days)"
                  value={form.faculty_rules.leave_advance_days}
                  onChange={(v) => setForm({ ...form, faculty_rules: { ...form.faculty_rules, leave_advance_days: v ?? 2 } })}
                />
                <NumberField
                  label="Half-Day Leave Advance (Days)"
                  value={form.faculty_rules.half_day_leave_advance_days}
                  onChange={(v) =>
                    setForm({ ...form, faculty_rules: { ...form.faculty_rules, half_day_leave_advance_days: v ?? 1 } })
                  }
                />
                <NumberField
                  label={`Notify Principal When a ${L.staffSingular} Is Absent > N Days/Week`}
                  value={form.faculty_rules.weekly_absence_alert_threshold_days}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      faculty_rules: { ...form.faculty_rules, weekly_absence_alert_threshold_days: v ?? 3 }
                    })
                  }
                />
                <NumberField
                  label={`Warn ${L.staffSingular} When Late > N Times/Week`}
                  value={form.faculty_rules.weekly_late_alert_threshold_count}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      faculty_rules: { ...form.faculty_rules, weekly_late_alert_threshold_count: v ?? 3 }
                    })
                  }
                />
                <NumberField
                  label="Optional Late Fine Amount (INR)"
                  helper="Leave empty for warning only."
                  allowEmpty
                  placeholder="Warning only"
                  value={form.faculty_rules.late_fine_amount_inr}
                  onChange={(v) => setForm({ ...form, faculty_rules: { ...form.faculty_rules, late_fine_amount_inr: v } })}
                />
                <TimePickerField
                  label="Substitute Access Expires At"
                  value={form.faculty_rules.substitute_access_expires_at}
                  onChange={(v) =>
                    setForm({ ...form, faculty_rules: { ...form.faculty_rules, substitute_access_expires_at: v } })
                  }
                />
              </View>
              <ToggleRow
                label="Substitution Details Mandatory"
                value={form.faculty_rules.substitution_details_mandatory}
                onChange={(v) =>
                  setForm({ ...form, faculty_rules: { ...form.faculty_rules, substitution_details_mandatory: v } })
                }
              />

              <View
                style={{
                  marginTop: 14,
                  paddingTop: 14,
                  borderTopWidth: 1,
                  borderColor: theme.border
                }}
              >
                <Text style={{ fontSize: 14, fontWeight: '700', color: theme.primary, marginBottom: 4 }}>
                  Same-Day Substitute Class Attendance Password
                </Text>
                <Text style={{ fontSize: 12, color: theme.mutedText, marginBottom: 10 }}>
                  When a {L.staffSingular.toLowerCase()} is absent and assigns a substitute, a one-day password lets the substitute log in and take attendance for that class only. It expires automatically at {form.faculty_rules.substitute_access_expires_at} on the same day.
                </Text>
                <ToggleRow
                  label="Issue Valid-For-That-Day Password to Substitute"
                  description={`Automatically invalid after ${form.faculty_rules.substitute_access_expires_at} on the assigned date.`}
                  value={form.faculty_rules.substitute_temp_password_enabled}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      faculty_rules: { ...form.faculty_rules, substitute_temp_password_enabled: v }
                    })
                  }
                />
                {form.faculty_rules.substitute_temp_password_enabled ? (
                  <View style={{ marginTop: 10 }}>
                    <OptionPills
                      label="Password Access Scope (Never Edit All Classes)"
                      value={form.faculty_rules.substitute_password_scope}
                      onSelect={(v) =>
                        setForm({
                          ...form,
                          faculty_rules: { ...form.faculty_rules, substitute_password_scope: v }
                        })
                      }
                      options={[
                        { value: 'ASSIGNED_CLASS_ONLY', text: 'Assigned Class Only (Take Attendance)' },
                        { value: 'ASSIGNED_CLASS_EDIT_VIEW_OTHERS', text: 'Assigned Class Edit + View Others (Read-Only)' }
                      ]}
                    />
                    <OptionPills
                      label="One-Day Password Length"
                      value={form.faculty_rules.substitute_password_length}
                      onSelect={(v) =>
                        setForm({
                          ...form,
                          faculty_rules: { ...form.faculty_rules, substitute_password_length: v }
                        })
                      }
                      options={[
                        { value: 6, text: '6 Characters' },
                        { value: 8, text: '8 Characters' }
                      ]}
                    />
                    <OptionPills
                      label="Password Validity Time (Set by Admin)"
                      value={form.faculty_rules.substitute_password_validity_mode}
                      onSelect={(v) =>
                        setForm({
                          ...form,
                          faculty_rules: { ...form.faculty_rules, substitute_password_validity_mode: v }
                        })
                      }
                      options={[
                        { value: 'END_OF_DAY', text: `Valid Until ${form.faculty_rules.substitute_access_expires_at} (Same Day)` },
                        { value: 'FIXED_DURATION', text: 'Custom Duration (Minutes)' }
                      ]}
                    />
                    {form.faculty_rules.substitute_password_validity_mode === 'FIXED_DURATION' ? (
                      <View style={styles.grid}>
                        <NumberField
                          label="Password Valid For (Minutes)"
                          helper={`Min 15 min, max 1440 min (24 hrs). Always expires by ${form.faculty_rules.substitute_access_expires_at} that same day.`}
                          value={form.faculty_rules.substitute_password_validity_minutes}
                          onChange={(v) =>
                            setForm({
                              ...form,
                              faculty_rules: {
                                ...form.faculty_rules,
                                substitute_password_validity_minutes: v ?? 120
                              }
                            })
                          }
                        />
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </Card>
          ) : null}

          {tab === 'attendance' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Attendance Policy</Text>
              <Banner tone="info" message={form.attendance_rules.info_banner_text} />
              <FormField
                label="Info Text Shown on Attendance Screens"
                value={form.attendance_rules.info_banner_text}
                onChangeText={(v) => setForm({ ...form, attendance_rules: { ...form.attendance_rules, info_banner_text: v } })}
              />
              <NumberField
                label="Grace Wait Before Auto-Absent (Minutes)"
                helper="Extra minutes after class roll call starts before unmarked students are automatically marked Absent (0 disables)."
                value={form.attendance_rules.class_roll_grace_wait_minutes}
                onChange={(v) =>
                  setForm({
                    ...form,
                    attendance_rules: { ...form.attendance_rules, class_roll_grace_wait_minutes: v ?? 10 }
                  })
                }
              />
              <ToggleRow
                label="Alert: Entered Gate but Missing in Class"
                value={form.attendance_rules.entered_missing_in_class_alert}
                onChange={(v) =>
                  setForm({
                    ...form,
                    attendance_rules: { ...form.attendance_rules, entered_missing_in_class_alert: v }
                  })
                }
              />
              <ToggleRow
                label="Auto-Submit Class Roll After Grace Wait"
                value={form.attendance_rules.auto_submit_after_grace}
                onChange={(v) =>
                  setForm({ ...form, attendance_rules: { ...form.attendance_rules, auto_submit_after_grace: v } })
                }
              />
              <ToggleRow
                label="One Entry Per Day (No Re-Entry Without Special Pass)"
                value={form.attendance_rules.one_entry_per_day}
                onChange={(v) => setForm({ ...form, attendance_rules: { ...form.attendance_rules, one_entry_per_day: v } })}
              />
              <ToggleRow
                label="Require Campus Geofence or Campus Network"
                value={form.attendance_rules.require_campus_geofence_or_network}
                onChange={(v) =>
                  setForm({
                    ...form,
                    attendance_rules: { ...form.attendance_rules, require_campus_geofence_or_network: v }
                  })
                }
              />
              <ToggleRow
                label="Block Teachers Marked On Leave from Taking Roll"
                value={form.attendance_rules.block_teachers_on_leave}
                onChange={(v) =>
                  setForm({ ...form, attendance_rules: { ...form.attendance_rules, block_teachers_on_leave: v } })
                }
              />
            </Card>
          ) : null}

          {tab === 'mwallet' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>m-Wallet, Mess Windows & Payment PIN</Text>
              <View style={styles.grid}>
                <TimePickerField
                  label="Breakfast Start"
                  value={form.mwallet_mess_rules.breakfast_window.start}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        breakfast_window: { ...form.mwallet_mess_rules.breakfast_window, start: v }
                      }
                    })
                  }
                />
                <TimePickerField
                  label="Breakfast End"
                  value={form.mwallet_mess_rules.breakfast_window.end}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        breakfast_window: { ...form.mwallet_mess_rules.breakfast_window, end: v }
                      }
                    })
                  }
                />
                <TimePickerField
                  label="Lunch Start"
                  value={form.mwallet_mess_rules.lunch_window.start}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        lunch_window: { ...form.mwallet_mess_rules.lunch_window, start: v }
                      }
                    })
                  }
                />
                <TimePickerField
                  label="Lunch End"
                  value={form.mwallet_mess_rules.lunch_window.end}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        lunch_window: { ...form.mwallet_mess_rules.lunch_window, end: v }
                      }
                    })
                  }
                />
                <TimePickerField
                  label="Dinner Start"
                  value={form.mwallet_mess_rules.dinner_window.start}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        dinner_window: { ...form.mwallet_mess_rules.dinner_window, start: v }
                      }
                    })
                  }
                />
                <TimePickerField
                  label="Dinner End"
                  value={form.mwallet_mess_rules.dinner_window.end}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        dinner_window: { ...form.mwallet_mess_rules.dinner_window, end: v }
                      }
                    })
                  }
                />
                <NumberField
                  label="Low Balance Alert Threshold (Rs.)"
                  value={form.mwallet_mess_rules.low_balance_alert_threshold_inr}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: { ...form.mwallet_mess_rules, low_balance_alert_threshold_inr: v ?? 100 }
                    })
                  }
                />
                <NumberField
                  label="Auto-Deduct Breakfast (Rs., V1 field only)"
                  allowEmpty
                  placeholder="Optional"
                  value={form.mwallet_mess_rules.auto_deduct_per_meal_inr.breakfast}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      mwallet_mess_rules: {
                        ...form.mwallet_mess_rules,
                        auto_deduct_per_meal_inr: { ...form.mwallet_mess_rules.auto_deduct_per_meal_inr, breakfast: v }
                      }
                    })
                  }
                />
              </View>
              <ToggleRow
                label="One Meal Per Slot"
                value={form.mwallet_mess_rules.one_meal_per_slot}
                onChange={(v) =>
                  setForm({ ...form, mwallet_mess_rules: { ...form.mwallet_mess_rules, one_meal_per_slot: v } })
                }
              />
              <ToggleRow
                label="Require Payment-Style PIN for m-Wallet Actions"
                value={form.mwallet_mess_rules.wallet_pin_enabled}
                onChange={(v) =>
                  setForm({ ...form, mwallet_mess_rules: { ...form.mwallet_mess_rules, wallet_pin_enabled: v } })
                }
              />
              <OptionPills
                label="Wallet PIN Length"
                value={form.mwallet_mess_rules.wallet_pin_length}
                onSelect={(v) =>
                  setForm({ ...form, mwallet_mess_rules: { ...form.mwallet_mess_rules, wallet_pin_length: v } })
                }
                options={[
                  { value: 4, text: '4 Digits' },
                  { value: 6, text: '6 Digits' }
                ]}
              />
            </Card>
          ) : null}

          {tab === 'transport' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Transport Rules (V1 Placeholder)</Text>
              <Banner
                tone="info"
                message="Transport GPS live tracking is stored as configurable policy in V1 and activates when bus hardware/GPS module is enabled."
              />
              <ToggleRow
                label="Enable Transport Module"
                value={form.transport_rules.enabled_in_v1}
                onChange={(v) => setForm({ ...form, transport_rules: { ...form.transport_rules, enabled_in_v1: v } })}
              />
              <ToggleRow
                label="Pickup Scan Mandatory"
                value={form.transport_rules.pickup_scan_mandatory}
                onChange={(v) =>
                  setForm({ ...form, transport_rules: { ...form.transport_rules, pickup_scan_mandatory: v } })
                }
              />
              <ToggleRow
                label="Drop Scan Mandatory"
                value={form.transport_rules.drop_scan_mandatory}
                onChange={(v) =>
                  setForm({ ...form, transport_rules: { ...form.transport_rules, drop_scan_mandatory: v } })
                }
              />
              <ToggleRow
                label="Notify Parents on Delay & GPS Tracking"
                value={form.transport_rules.notify_parents}
                onChange={(v) => setForm({ ...form, transport_rules: { ...form.transport_rules, notify_parents: v } })}
              />
              <NumberField
                label="Delay Alert After (Minutes)"
                value={form.transport_rules.delay_alert_after_minutes}
                onChange={(v) =>
                  setForm({ ...form, transport_rules: { ...form.transport_rules, delay_alert_after_minutes: v ?? 15 } })
                }
              />
            </Card>
          ) : null}

          {tab === 'security' ? (
            <Card>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>Safety &amp; Activity History</Text>
              <Text style={{ fontSize: 13, color: theme.mutedText, marginBottom: 12 }}>
                Simple settings that keep your school records safe, prevent accidental double-scans, and protect student privacy.
              </Text>
              <ToggleRow
                label="Save Permanent Change History (Recommended)"
                description="Automatically remembers who changed any rule, what changed, and when. Nobody can delete or fake past records."
                value={form.security_rules.audit_log_enabled}
                onChange={(v) => setForm({ ...form, security_rules: { ...form.security_rules, audit_log_enabled: v } })}
              />
              <ToggleRow
                label="Allow Admin to Unlock Gate Phones Remotely"
                description="If a gate guard gets locked out of the scanner phone, the Admin can unlock it from their computer."
                value={form.security_rules.allow_admin_remote_kiosk_unlock}
                onChange={(v) =>
                  setForm({
                    ...form,
                    security_rules: { ...form.security_rules, allow_admin_remote_kiosk_unlock: v }
                  })
                }
              />
              <View style={[styles.grid, { marginTop: 12 }]}>
                <NumberField
                  label="Wait Time for Repeat Scans (Seconds)"
                  helper="How long to watch for the same card being scanned again (e.g. 300 sec = 5 minutes)."
                  value={form.security_rules.repeat_scan_window_seconds}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      security_rules: { ...form.security_rules, repeat_scan_window_seconds: v ?? 300 }
                    })
                  }
                />
                <NumberField
                  label="Max Scans Allowed Before Alert / Block"
                  helper="After this many scans within the wait time above, the card pauses and alerts the Principal."
                  value={form.security_rules.repeat_scan_max_count}
                  onChange={(v) =>
                    setForm({ ...form, security_rules: { ...form.security_rules, repeat_scan_max_count: v ?? 3 } })
                  }
                />
                <NumberField
                  label="Phone Clock Difference Alert (Seconds)"
                  helper="Warn if a scanner phone's clock is off by more than this many seconds (default 120 sec = 2 min)."
                  value={form.security_rules.offline_clock_skew_warn_seconds}
                  onChange={(v) =>
                    setForm({
                      ...form,
                      security_rules: { ...form.security_rules, offline_clock_skew_warn_seconds: v ?? 120 }
                    })
                  }
                />
                <NumberField
                  label="Auto-Delete Old Records After (Days, Optional)"
                  helper="Leave empty to keep records safely, or set days (e.g. 365 = 1 year) per privacy rules."
                  allowEmpty
                  placeholder="Keep until removed"
                  value={form.security_rules.dpdp_retention_days}
                  onChange={(v) =>
                    setForm({ ...form, security_rules: { ...form.security_rules, dpdp_retention_days: v } })
                  }
                />
              </View>
            </Card>
          ) : null}

          <Card style={{ backgroundColor: '#FFFFFF', borderWidth: 2, borderColor: theme.primary }}>
            <FormField
              label="Change Summary (optional audit note)"
              value={form.change_summary ?? ''}
              onChangeText={(v) => setForm({ ...form, change_summary: v })}
              placeholder="e.g. Updated morning entry cutoff for winter schedule"
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <View>
                <Text style={{ fontSize: 13, fontWeight: '700', color: theme.text }}>
                  Last Updated By: {updatedBy || '—'}
                </Text>
                <Text style={{ fontSize: 12, color: theme.mutedText }}>
                  Last Updated At: {updatedAt ? new Date(updatedAt).toLocaleString() : '—'} · Version v{version}
                </Text>
              </View>
              {canEditSettings ? (
                <Button
                  label="Save Settings"
                  size="lg"
                  variant="accent"
                  loading={saving}
                  onPress={handleSave}
                  testID="save-settings-btn"
                />
              ) : (
                <Badge label="View-Only Mode" color="#64748B" />
              )}
            </View>
          </Card>
        </>
      )}

      <Toast message={toast?.msg ?? null} tone={toast?.tone ?? 'success'} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 17, fontWeight: '800', marginBottom: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tabBtn: { paddingHorizontal: 16, paddingVertical: 12, borderRadius: 8, borderWidth: 1, marginRight: 8, minHeight: 48, justifyContent: 'center' },
  pill: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8, borderWidth: 1, minHeight: 44, justifyContent: 'center' },
  holidayRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderColor: '#E2E8F0' }
});
