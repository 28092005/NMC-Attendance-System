import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { formatDate, formatNumber, formatStatusLabel } from '@/utils/format';

export default function ReportsNoticesScreen() {
  const { activeInstitution, accessToken, user, hasPermission } = useAuth();
  const params = useLocalSearchParams<{ tab?: string; studentId?: string }>();
  const canConfigureGovtPortal = Boolean(
    user?.isSuperAdmin ||
    user?.isTenantAdmin ||
    user?.isUnitAdmin ||
    hasPermission('govt_portal.manage') ||
    hasPermission('settings.update')
  );

  const [reportsTab, setReportsTab] = useState<'overview' | 'student-logs'>(() =>
    params.tab === 'student-logs' || params.studentId ? 'student-logs' : 'overview'
  );
  const [from, setFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [summary, setSummary] = useState<any>(null);
  const [notices, setNotices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Per-Student Logs State
  const [studentQuery, setStudentQuery] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>(() => (typeof params.studentId === 'string' ? params.studentId : ''));
  const [studentLogsData, setStudentLogsData] = useState<{ student: any; items: any[] } | null>(null);
  const [loadingStudentLogs, setLoadingStudentLogs] = useState(false);
  const [logCategoryFilter, setLogCategoryFilter] = useState<'ALL' | 'SCAN' | 'ROLL_CALL' | 'PROFILE_AUDIT' | 'GATE_PASS' | 'TEMP_ID'>('ALL');

  // KSEAB / SATS Government Portal Setup (compulsory * vs optional clearly marked)
  const [govtCfg, setGovtCfg] = useState({
    udise_code: '',
    sats_institute_id: '',
    kseab_center_code: '',
    academic_year: '2026-27',
    district_code: '',
    block_code: '',
    export_format: 'SATS_V1' as 'CSV' | 'SATS_V1' | 'KSEAB_V1',
    portal_api_url: ''
  });
  const [persistedFormat, setPersistedFormat] = useState<'CSV' | 'SATS_V1' | 'KSEAB_V1'>('SATS_V1');
  const [savingGovt, setSavingGovt] = useState(false);
  const [syncLogs, setSyncLogs] = useState<any[]>([]);
  const [testingGovt, setTestingGovt] = useState(false);
  const [syncingGovt, setSyncingGovt] = useState(false);

  const [nTitle, setNTitle] = useState('');
  const [nBody, setNBody] = useState('');
  const [nAud, setNAud] = useState<'ALL' | 'PARENTS' | 'STAFF' | 'STUDENTS'>('ALL');
  const [noticeFilterAud, setNoticeFilterAud] = useState<'ALL' | 'PARENTS' | 'STAFF' | 'STUDENTS'>('ALL');

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setErr(null);
    try {
      const qs = `institutionId=${encodeURIComponent(activeInstitution.id)}&from=${from}&to=${to}${selectedClass !== 'ALL' ? `&classSection=${encodeURIComponent(selectedClass)}` : ''}`;
      const [sRes, nRes, gRes, lRes] = await Promise.all([
        apiRequest<any>(`/api/v1/reports/summary?${qs}`).catch(() => null),
        apiRequest<any>(`/api/v1/notices?institutionId=${encodeURIComponent(activeInstitution.id)}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/govt-portal`).catch(() => null),
        apiRequest<{ items: any[] }>(`/api/v1/institutions/${activeInstitution.id}/govt-portal/logs`).catch(() => ({ items: [] }))
      ]);
      setSummary(sRes);
      setNotices(nRes.items ?? []);
      setSyncLogs(lRes.items ?? []);
      if (gRes?.config) {
        const fmt: 'CSV' | 'SATS_V1' | 'KSEAB_V1' =
          gRes.config.export_format === 'KSEAB_V1' || gRes.config.export_format === 'CSV'
            ? gRes.config.export_format
            : 'SATS_V1';
        setGovtCfg({
          udise_code: gRes.config.udise_code ?? '',
          sats_institute_id: gRes.config.sats_institute_id ?? '',
          kseab_center_code: gRes.config.kseab_center_code ?? '',
          academic_year: gRes.config.academic_year ?? '2026-27',
          district_code: gRes.config.district_code ?? '',
          block_code: gRes.config.block_code ?? '',
          export_format: fmt,
          portal_api_url: gRes.config.portal_api_url ?? ''
        });
        setPersistedFormat(fmt);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, from, to, selectedClass]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveGovtPortal = async () => {
    if (!activeInstitution) return;
    setErr(null);
    if (!govtCfg.udise_code.trim()) {
      setErr('Required (*): Enter UDISE / School Code before saving.');
      return;
    }
    if (!govtCfg.sats_institute_id.trim()) {
      setErr('Required (*): Enter SATS Institute ID before saving.');
      return;
    }
    if (!govtCfg.academic_year.trim()) {
      setErr('Required (*): Enter Academic Year (e.g. 2026-27).');
      return;
    }
    if (govtCfg.export_format === 'KSEAB_V1' && !govtCfg.kseab_center_code.trim()) {
      setErr('Required (*) for KSEAB_V1 format: Enter KSEAB Center Code.');
      return;
    }
    setSavingGovt(true);
    try {
      const res = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/govt-portal`, {
        method: 'PUT',
        body: JSON.stringify(govtCfg)
      });
      const savedFmt = res?.config?.export_format ?? govtCfg.export_format;
      setPersistedFormat(savedFmt);
      setToast(`Saved KSEAB / SATS settings (Active Format: ${savedFmt})!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingGovt(false);
    }
  };

  const testGovtConnection = async () => {
    if (!activeInstitution) return;
    setTestingGovt(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/govt-portal/test`, {
        method: 'POST',
        body: '{}'
      });
      if (res.ok) setToast(res.message ?? 'Connection verified!');
      else setErr(res.message ?? 'Connection test failed.');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setTestingGovt(false);
    }
  };

  const runGovtSync = async () => {
    if (!activeInstitution) return;
    setSyncingGovt(true);
    setErr(null);
    try {
      const res = await apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/govt-portal/sync`, {
        method: 'POST',
        body: '{}'
      });
      setToast(`Synced ${formatNumber(res.records_synced ?? 0)} active student records to SATS / KSEAB log!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSyncingGovt(false);
    }
  };

  const downloadCsv = async (type: 'attendance' | 'sats_kseab' | 'leaves' | 'temp_ids') => {
    if (!activeInstitution) return;
    setErr(null);
    try {
      const clsParam = selectedClass !== 'ALL' ? `&classSection=${encodeURIComponent(selectedClass)}` : '';
      const url = `${API_BASE_URL}/api/v1/reports/export?institutionId=${encodeURIComponent(activeInstitution.id)}&type=${type}&from=${from}&to=${to}${clsParam}`;
      const res = await fetch(url, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? `Export failed (${res.status})`);
      }
      const csv = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download =
          type === 'sats_kseab'
            ? `${persistedFormat.toLowerCase()}-${selectedClass !== 'ALL' ? `${selectedClass}-` : ''}${from}-to-${to}.csv`
            : `${type}-${selectedClass !== 'ALL' ? `${selectedClass}-` : ''}${from}-to-${to}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
      }
      setToast(`Downloaded ${type}${selectedClass !== 'ALL' ? ` (${selectedClass})` : ''} CSV`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const publishNotice = async () => {
    if (!activeInstitution || !nTitle.trim() || !nBody.trim()) {
      setErr('Enter notice title and message.');
      return;
    }
    try {
      await apiRequest('/api/v1/notices', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          title: nTitle.trim(),
          body: nBody.trim(),
          audience: nAud,
          priority: 'NORMAL'
        })
      });
      setNTitle('');
      setNBody('');
      setToast('Notice published');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  useEffect(() => {
    if (params.tab === 'student-logs' || params.studentId) {
      setReportsTab('student-logs');
    }
    if (typeof params.studentId === 'string' && params.studentId) {
      setSelectedStudentId(params.studentId);
    }
  }, [params.tab, params.studentId]);

  const loadStudentLogs = useCallback(async (studentIdToLoad: string) => {
    if (!activeInstitution || !studentIdToLoad) return;
    setLoadingStudentLogs(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        studentId: studentIdToLoad,
        from,
        to
      });
      const res = await apiRequest<{ student: any; items: any[] }>(`/api/v1/reports/student-logs?${qs.toString()}`);
      setStudentLogsData({ student: res.student, items: res.items ?? [] });
      if (res.student?.full_name) setStudentQuery(`${res.student.full_name} (${res.student.unique_id})`);
    } catch (e: any) {
      setErr(e?.message || 'Could not load student timeline logs.');
    } finally {
      setLoadingStudentLogs(false);
    }
  }, [activeInstitution?.id, from, to]);

  useEffect(() => {
    if (reportsTab === 'student-logs' && selectedStudentId) {
      void loadStudentLogs(selectedStudentId);
    }
  }, [reportsTab, selectedStudentId, loadStudentLogs]);

  const searchStudentsForLogs = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      if (!activeInstitution) return [];
      const res = await apiRequest<{ items: any[] }>(
        `/api/v1/admissions/students?institutionId=${encodeURIComponent(activeInstitution.id)}&personType=STUDENT&status=ALL&search=${encodeURIComponent(query)}`
      );
      return (res.items ?? []).map((st) => ({
        id: st.id,
        title: st.full_name,
        subtitle: `${st.unique_id}${st.class_name ? ` · ${st.class_name}${st.section ? `-${st.section}` : ''}` : ''}`,
        badge: st.is_active === false ? 'Deactivated' : 'Student',
        raw: st
      }));
    },
    [activeInstitution?.id]
  );

  const exportStudentLogsCsv = async () => {
    if (!activeInstitution || !selectedStudentId) return;
    setErr(null);
    try {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        studentId: selectedStudentId,
        from,
        to,
        format: 'csv'
      });
      const url = `${API_BASE_URL}/api/v1/reports/student-logs?${qs.toString()}`;
      const res = await fetch(url, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const csv = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = `student-logs-${studentLogsData?.student?.unique_id || selectedStudentId}-${from}-to-${to}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
      }
      setToast('Downloaded per-student timeline CSV');
    } catch (e: any) {
      setErr(e?.message || 'Could not export student logs CSV.');
    }
  };

  const filteredStudentLogs = useMemo(() => {
    const items = studentLogsData?.items ?? [];
    if (logCategoryFilter === 'ALL') return items;
    return items.filter((it) => it.category === logCategoryFilter);
  }, [studentLogsData, logCategoryFilter]);

  const allClasses: string[] = summary?.allClasses ?? [];

  return (
    <AppShell
      title="Reports, Student Logs & Notices"
      subtitle="All classes visible · Per-student chronological logs · KSEAB / SATS export setup"
      headerRight={<Button label="Refresh" variant="outline" onPress={() => { void loadAll(); if (selectedStudentId) void loadStudentLogs(selectedStudentId); }} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        <Pressable
          onPress={() => setReportsTab('overview')}
          style={[styles.chip, reportsTab === 'overview' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
        >
          <Text style={{ fontSize: 13, fontWeight: '800', color: reportsTab === 'overview' ? '#FFFFFF' : '#334155' }}>
            Class Reports &amp; Notices
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setReportsTab('student-logs')}
          style={[styles.chip, reportsTab === 'student-logs' && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
        >
          <Text style={{ fontSize: 13, fontWeight: '800', color: reportsTab === 'student-logs' ? '#FFFFFF' : '#334155' }}>
            Per-Student Logs
          </Text>
        </Pressable>
      </View>

      {reportsTab === 'student-logs' ? (
        <View style={{ gap: 14 }}>
          <Card style={{ overflow: 'visible' as any }}>
            <Text style={styles.secTitle}>Per-Student Activity &amp; Attendance Logs</Text>
            <View style={{ position: 'relative', zIndex: 100, overflow: 'visible' as any, marginBottom: 12 }}>
              <TypeaheadSearch
                label="Search & Select Student (Autocomplete)"
                value={studentQuery}
                onChangeText={setStudentQuery}
                onFetch={searchStudentsForLogs}
                onSelect={(item) => {
                  setSelectedStudentId(item.id);
                  setStudentQuery(`${item.title} (${item.raw?.unique_id || ''})`);
                }}
                placeholder="Type student name, SRN, or roll number..."
              />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 10 }}>
              <View style={{ flex: 1, minWidth: 170 }}><CalendarDatePickerField label="From Date" value={from} onChange={setFrom} /></View>
              <View style={{ flex: 1, minWidth: 170 }}><CalendarDatePickerField label="To Date" value={to} onChange={setTo} /></View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {[
                  { key: 'ALL' as const, label: 'All Events' },
                  { key: 'SCAN' as const, label: 'QR Scans' },
                  { key: 'ROLL_CALL' as const, label: 'Class Roll' },
                  { key: 'PROFILE_AUDIT' as const, label: 'Edits & Status' },
                  { key: 'GATE_PASS' as const, label: 'Gate Passes' },
                  { key: 'TEMP_ID' as const, label: 'Temp IDs' }
                ].map((c) => (
                  <Pressable
                    key={c.key}
                    onPress={() => setLogCategoryFilter(c.key)}
                    style={[styles.chip, logCategoryFilter === c.key && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: logCategoryFilter === c.key ? '#FFFFFF' : '#334155' }}>
                      {c.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {selectedStudentId ? (
                <Button label="Export Student Logs CSV" variant="accent" onPress={() => void exportStudentLogsCsv()} />
              ) : null}
            </View>
          </Card>

          {studentLogsData?.student ? (
            <Card>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <View>
                  <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747' }}>
                    {studentLogsData.student.full_name} ({studentLogsData.student.unique_id})
                  </Text>
                  <Text style={{ fontSize: 12.5, color: '#64748B' }}>
                    {studentLogsData.student.class_name || '—'}{studentLogsData.student.section ? `-${studentLogsData.student.section}` : ''}
                    {studentLogsData.student.roll_no ? ` · Roll #${studentLogsData.student.roll_no}` : ''}
                  </Text>
                </View>
                <Badge
                  label={studentLogsData.student.is_active === false ? `Deactivated${studentLogsData.student.deactivation_reason ? ` · ${studentLogsData.student.deactivation_reason}` : ''}` : 'Active'}
                  color={studentLogsData.student.is_active === false ? '#DC2626' : '#16A34A'}
                />
              </View>

              {loadingStudentLogs ? (
                <LoadingView label="Loading timeline..." />
              ) : filteredStudentLogs.length === 0 ? (
                <Text style={{ color: '#64748B', fontSize: 13 }}>No activity logs recorded for this student in the selected date range.</Text>
              ) : (
                filteredStudentLogs.map((log) => (
                  <View key={log.id} style={styles.rowItem}>
                    <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Badge
                          label={log.category.replace(/_/g, ' ')}
                          color={log.status === 'WARN' ? '#D97706' : log.status === 'OK' ? '#0D9488' : '#0F2747'}
                        />
                        <Text style={{ fontWeight: '800', color: '#0F172A', fontSize: 13 }}>{log.title}</Text>
                      </View>
                      <Text style={{ fontSize: 12.5, color: '#475569' }}>{log.detail}</Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>
                        Actor: {log.actor} · {new Date(log.timestamp).toLocaleString()}
                      </Text>
                    </View>
                  </View>
                ))
              )}
            </Card>
          ) : (
            <Card>
              <Text style={{ color: '#64748B', fontSize: 13 }}>
                Search and select a student above (or tap "Logs" on any student in Student Admissions) to inspect their full chronological history.
              </Text>
            </Card>
          )}
        </View>
      ) : (
      <View style={{ gap: 14 }}>
        <Card>
          <Text style={styles.secTitle}>Date Range, Class Filter &amp; CSV Exports</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 170 }}><CalendarDatePickerField label="From Date" value={from} onChange={setFrom} /></View>
            <View style={{ flex: 1, minWidth: 170 }}><CalendarDatePickerField label="To Date" value={to} onChange={setTo} /></View>
          </View>

          <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginTop: 10, marginBottom: 6 }}>
            Filter by Class (includes all Admin-created classes)
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            <Pressable
              onPress={() => setSelectedClass('ALL')}
              style={[styles.chip, selectedClass === 'ALL' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: selectedClass === 'ALL' ? '#FFFFFF' : '#334155' }}>All Classes</Text>
            </Pressable>
            {allClasses.map((cls) => (
              <Pressable
                key={cls}
                onPress={() => setSelectedClass(cls)}
                style={[styles.chip, selectedClass === cls && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: selectedClass === cls ? '#FFFFFF' : '#334155' }}>{cls}</Text>
              </Pressable>
            ))}
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {(hasPermission('reports.export') || hasPermission('exports.sats_kseab')) ? (
              <>
                <Button label="Export Attendance CSV" variant="primary" onPress={() => downloadCsv('attendance')} />
                <Button label="Export SATS / KSEAB CSV" variant="accent" onPress={() => downloadCsv('sats_kseab')} />
                <Button label="Export Staff Leaves CSV" variant="outline" onPress={() => downloadCsv('leaves')} />
                <Button label="Export Temp ID Logs CSV" variant="outline" onPress={() => downloadCsv('temp_ids')} />
              </>
            ) : (
              <Text style={{ fontSize: 12.5, color: '#64748B' }}>View-only role: CSV export permission not granted.</Text>
            )}
          </View>
        </Card>

        {loading ? (
          <LoadingView />
        ) : summary ? (
          <>
            <Card>
              <Text style={styles.secTitle}>Class-Wise Attendance Summary ({(summary.byClass ?? []).length} classes)</Text>
              {(summary.byClass ?? []).length === 0 ? (
                <Text style={{ color: '#64748B', fontSize: 13 }}>No classes found yet for this unit.</Text>
              ) : (
                summary.byClass.map((c: any) => (
                  <View key={c.class_section} style={styles.rowItem}>
                    <Text style={{ fontWeight: '800', color: '#0F172A', flex: 1, minWidth: 140 }}>{c.class_section}</Text>
                    <Text style={{ fontSize: 12.5, color: '#475569' }}>
                      Rolls: {formatNumber(c.rolls_submitted)} · P: {formatNumber(c.present_total)} · L: {formatNumber(c.late_total)} · A: {formatNumber(c.absent_total)}
                    </Text>
                  </View>
                ))
              )}
            </Card>

            <Card>
              <Text style={styles.secTitle}>Scan Activity by Mode</Text>
              {(summary.byScanMode ?? []).length === 0 ? (
                <Text style={{ color: '#64748B', fontSize: 13 }}>No QR scans recorded in this date range.</Text>
              ) : (
                summary.byScanMode.map((m: any) => (
                  <View key={m.scan_mode} style={styles.rowItem}>
                    <Text style={{ fontWeight: '800', color: '#0F172A', flex: 1 }}>{formatStatusLabel(m.scan_mode)}</Text>
                    <Text style={{ fontSize: 12.5, color: '#166534', fontWeight: '700' }}>Allowed: {formatNumber(m.allowed_scans)}</Text>
                    <Text style={{ fontSize: 12.5, color: '#B91C1C', fontWeight: '700' }}>Blocked: {formatNumber(m.blocked_scans)}</Text>
                  </View>
                ))
              )}
            </Card>
          </>
        ) : null}

        {/* KSEAB / SATS Government Portal Setup Card (Admin / Portal Config Only) */}
        {canConfigureGovtPortal ? (
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>🏛 KSEAB / SATS Government Portal Setup</Text>
              <Badge label={`Saved Format: ${persistedFormat}`} color="#0D9488" />
            </View>
            <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10 }}>
              Compulsory fields for Karnataka SATS / KSEAB portal uploads are marked with <Text style={{ color: '#DC2626', fontWeight: '800' }}>*</Text>. Optional fields help auto-map district/API uploads.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label="UDISE / School Code" required value={govtCfg.udise_code} onChangeText={(v) => setGovtCfg((c) => ({ ...c, udise_code: v }))} placeholder="e.g. 29010100101" />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label="SATS Institute ID" required value={govtCfg.sats_institute_id} onChangeText={(v) => setGovtCfg((c) => ({ ...c, sats_institute_id: v }))} placeholder="e.g. SATS-BLG-042" />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label="Academic Year" required value={govtCfg.academic_year} onChangeText={(v) => setGovtCfg((c) => ({ ...c, academic_year: v }))} placeholder="e.g. 2026-27" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label={`KSEAB Center Code${govtCfg.export_format === 'KSEAB_V1' ? '' : ' (optional)'}`} required={govtCfg.export_format === 'KSEAB_V1'} value={govtCfg.kseab_center_code} onChangeText={(v) => setGovtCfg((c) => ({ ...c, kseab_center_code: v }))} placeholder="e.g. KSEAB-2026-09" />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label="District Code (optional)" value={govtCfg.district_code} onChangeText={(v) => setGovtCfg((c) => ({ ...c, district_code: v }))} placeholder="e.g. 2901" />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <FormField label="Block / Taluk Code (optional)" value={govtCfg.block_code} onChangeText={(v) => setGovtCfg((c) => ({ ...c, block_code: v }))} placeholder="e.g. 290101" />
              </View>
            </View>
            <FormField label="Portal API / Upload Endpoint URL (optional)" value={govtCfg.portal_api_url} onChangeText={(v) => setGovtCfg((c) => ({ ...c, portal_api_url: v }))} placeholder="https://sts.karnataka.gov.in/..." />
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 }}>
              Export File Format (persisted per unit &amp; used by Export SATS / KSEAB CSV)
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              {(['SATS_V1', 'KSEAB_V1', 'CSV'] as const).map((fmt) => (
                <Button key={fmt} label={`Format: ${fmt}`} variant={govtCfg.export_format === fmt ? 'accent' : 'outline'} onPress={() => setGovtCfg((c) => ({ ...c, export_format: fmt }))} />
              ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button label="Save KSEAB / SATS Config" variant="primary" loading={savingGovt} onPress={saveGovtPortal} />
              <Button label="Test Connection" variant="outline" loading={testingGovt} onPress={() => void testGovtConnection()} />
              <Button label="Run Manual Sync" variant="accent" loading={syncingGovt} onPress={() => void runGovtSync()} />
            </View>
            {syncLogs.length > 0 ? (
              <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>
                  Recent Sync Logs ({syncLogs.length})
                </Text>
                {syncLogs.slice(0, 6).map((lg) => (
                  <View key={lg.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingVertical: 5, borderBottomWidth: 1, borderColor: '#F1F5F9' }}>
                    <Text style={{ fontSize: 12, color: '#334155', flex: 1, minWidth: 180 }}>
                      {lg.sync_mode} · {lg.portal_type} · {formatNumber(lg.records_synced ?? 0)} records
                      {lg.error_message ? ` — ${lg.error_message}` : ''}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>{new Date(lg.created_at).toLocaleString()}</Text>
                    <Badge
                      label={lg.status}
                      color={lg.status === 'SUCCESS' || lg.status === 'TEST_OK' ? '#16A34A' : '#DC2626'}
                    />
                  </View>
                ))}
              </View>
            ) : null}
          </Card>
        ) : null}

        <Card>
          <Text style={styles.secTitle}>Campus Notices ({notices.length})</Text>
          {hasPermission('notices.send') ? (
            <View style={{ marginBottom: 14, paddingBottom: 12, borderBottomWidth: 1, borderColor: '#E2E8F0' }}>
              <FormField label="Title" value={nTitle} onChangeText={setNTitle} placeholder="e.g. Parent-Teacher Meet Saturday" />
              <FormField label="Message" value={nBody} onChangeText={setNBody} placeholder="Details..." multiline />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 5 }}>
                Send To Audience (Selected: {formatStatusLabel(nAud)})
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {(['ALL', 'PARENTS', 'STAFF', 'STUDENTS'] as const).map((a) => (
                  <Button key={a} label={formatStatusLabel(a)} variant={nAud === a ? 'accent' : 'outline'} onPress={() => setNAud(a)} />
                ))}
              </View>
              <Button label={`Publish Notice to ${formatStatusLabel(nAud)}`} variant="primary" onPress={publishNotice} />
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', alignSelf: 'center' }}>Filter:</Text>
            {(['ALL', 'PARENTS', 'STAFF', 'STUDENTS'] as const).map((a) => (
              <Pressable
                key={`nf-${a}`}
                onPress={() => setNoticeFilterAud(a)}
                style={[styles.chip, noticeFilterAud === a && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: noticeFilterAud === a ? '#FFFFFF' : '#334155' }}>
                  {formatStatusLabel(a)}
                </Text>
              </Pressable>
            ))}
          </View>
          {notices.filter((n) => noticeFilterAud === 'ALL' || n.audience === noticeFilterAud).length === 0 ? (
            <Text style={{ color: '#64748B', fontSize: 13 }}>No notices published for this audience yet.</Text>
          ) : (
            notices
              .filter((n) => noticeFilterAud === 'ALL' || n.audience === noticeFilterAud)
              .map((n) => (
              <View key={n.id} style={styles.rowItem}>
                <View style={{ flex: 1, minWidth: 200 }}>
                  <Text style={{ fontWeight: '800', color: '#0F172A' }}>{n.title}</Text>
                  <Text style={{ fontSize: 12.5, color: '#475569', marginTop: 2 }}>{n.body}</Text>
                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                    {formatDate(n.created_at)} · By {n.created_by_name}
                  </Text>
                </View>
                <Badge label={formatStatusLabel(n.audience)} color="#0D9488" />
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
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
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
