import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { normalizeClassKey } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';

type AdmTab = 'directory' | 'format' | 'import';

const ALL_ADMISSION_FIELDS = [
  { key: 'unique_id', label: 'SRN / Student ID' },
  { key: 'roll_no', label: 'Roll No' },
  { key: 'full_name', label: 'Student Full Name' },
  { key: 'class_name', label: 'Grade / Class' },
  { key: 'section', label: 'Division / Section' },
  { key: 'date_of_birth', label: 'Date of Birth (YYYY-MM-DD)' },
  { key: 'gender', label: 'Gender' },
  { key: 'blood_group', label: 'Blood Group' },
  { key: 'guardian_name', label: 'Parent / Guardian Name' },
  { key: 'guardian_phone', label: 'Parent / Guardian Phone' },
  { key: 'phone', label: 'Student Phone' },
  { key: 'photo_url', label: 'Photo URL' }
];

export default function StudentAdmissionsScreen() {
  const { activeInstitution, accessToken } = useAuth();
  const [tab, setTab] = useState<AdmTab>('directory');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [students, setStudents] = useState<any[]>([]);
  const [grades, setGrades] = useState<string[]>([]);
  const [divisions, setDivisions] = useState<string[]>([]);
  const [classTeachers, setClassTeachers] = useState<any[]>([]);
  const [customFields, setCustomFields] = useState<any[]>([]);

  // Config state
  const [columns, setColumns] = useState<string[]>(['unique_id', 'roll_no', 'full_name', 'class_name', 'section', 'date_of_birth', 'gender', 'blood_group', 'guardian_name', 'guardian_phone', 'phone']);
  const [requiredCols, setRequiredCols] = useState<string[]>(['unique_id', 'full_name', 'class_name', 'section']);
  const [includeSampleRow, setIncludeSampleRow] = useState(true);
  const [savingCfg, setSavingCfg] = useState(false);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [divFilter, setDivFilter] = useState('ALL');

  // Manual Entry Form
  const [form, setForm] = useState<Record<string, string>>({
    unique_id: '',
    roll_no: '',
    full_name: '',
    class_name: '',
    section: '',
    date_of_birth: '',
    gender: '',
    blood_group: '',
    guardian_name: '',
    guardian_phone: '',
    phone: ''
  });
  const [savingStudent, setSavingStudent] = useState(false);

  // Import state
  const [fileObj, setFileObj] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importRes, setImportRes] = useState<any>(null);
  const fileRef = useRef<any>(null);

  const loadAll = useCallback(async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id });
      if (searchQ.trim()) qs.set('search', searchQ.trim());
      if (gradeFilter !== 'ALL') qs.set('className', gradeFilter);
      if (divFilter !== 'ALL') qs.set('section', divFilter);
      const [cfgRes, stRes] = await Promise.all([
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/admission-config`),
        apiRequest<any>(`/api/v1/admissions/students?${qs.toString()}`)
      ]);
      if (cfgRes.config) {
        if (Array.isArray(cfgRes.config.columns)) setColumns(cfgRes.config.columns);
        if (Array.isArray(cfgRes.config.required_columns)) setRequiredCols(cfgRes.config.required_columns);
        setIncludeSampleRow(cfgRes.config.include_sample_row !== false);
      }
      setCustomFields(cfgRes.customFields ?? []);
      setClassTeachers(cfgRes.classTeachers ?? []);
      setStudents(stRes.items ?? []);
      setGrades(stRes.grades ?? []);
      setDivisions(stRes.divisions ?? []);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, searchQ, gradeFilter, divFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Auto-resolve Class Teacher matching chosen Grade + Division in manual entry!
  const matchedTeacher = useMemo(() => {
    const cls = (form.class_name ?? '').trim();
    const div = (form.section ?? '').trim();
    if (!cls) return null;
    const keyA = normalizeClassKey(div ? `${cls}-${div}` : cls);
    const keyB = normalizeClassKey(div ? `${cls} ${div}` : cls);
    return (
      classTeachers.find((t) => {
        const list = (t.assigned_classes ?? []).map(normalizeClassKey);
        return list.includes(keyA) || list.includes(keyB);
      }) ?? null
    );
  }, [form.class_name, form.section, classTeachers]);

  const allAvailableFields = useMemo(
    () => [
      ...ALL_ADMISSION_FIELDS,
      ...customFields.map((cf) => ({ key: cf.field_key, label: cf.label }))
    ],
    [customFields]
  );

  const labelFor = (k: string) => allAvailableFields.find((f) => f.key === k)?.label ?? k;

  const saveConfig = async () => {
    if (!activeInstitution) return;
    setSavingCfg(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/admission-config`, {
        method: 'PUT',
        body: JSON.stringify({
          columns,
          required_columns: requiredCols,
          include_sample_row: includeSampleRow
        })
      });
      setToast('Admission form & Excel format saved!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingCfg(false);
    }
  };

  const addStudent = async () => {
    if (!activeInstitution) return;
    setErr(null);
    if (!form.unique_id?.trim() || !form.full_name?.trim() || !form.class_name?.trim()) {
      setErr('Required (*): Enter SRN / ID, Student Name, and Grade / Class.');
      return;
    }
    setSavingStudent(true);
    try {
      const customData: Record<string, string> = {};
      for (const cf of customFields) {
        if (form[cf.field_key]?.trim()) customData[cf.field_key] = form[cf.field_key].trim();
      }
      const res = await apiRequest<any>('/api/v1/admissions/students', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          unique_id: form.unique_id.trim(),
          roll_no: form.roll_no?.trim() || null,
          full_name: form.full_name.trim(),
          class_name: form.class_name.trim(),
          section: form.section?.trim() || '',
          date_of_birth: form.date_of_birth?.trim() || null,
          gender: ['MALE', 'FEMALE', 'OTHER'].includes((form.gender || '').toUpperCase()) ? form.gender.toUpperCase() : null,
          blood_group: form.blood_group?.trim() || null,
          guardian_name: form.guardian_name?.trim() || null,
          guardian_phone: form.guardian_phone?.trim() || null,
          phone: form.phone?.trim() || null,
          custom_data: customData
        })
      });
      setForm({ unique_id: '', roll_no: '', full_name: '', class_name: '', section: '', date_of_birth: '', gender: '', blood_group: '', guardian_name: '', guardian_phone: '', phone: '' });
      setToast(
        res.student.assigned_teacher_name
          ? `Admitted ${res.student.full_name} → Auto-assigned to Class Teacher ${res.student.assigned_teacher_name}!`
          : `Admitted ${res.student.full_name} (no Class Teacher assigned for ${res.student.class_name}${res.student.section ? `-${res.student.section}` : ''} yet).`
      );
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingStudent(false);
    }
  };

  const downloadCsvFile = async (endpoint: 'template' | 'export', filename: string) => {
    if (!activeInstitution) return;
    setErr(null);
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id });
      if (endpoint === 'export') {
        if (gradeFilter !== 'ALL') qs.set('className', gradeFilter);
        if (divFilter !== 'ALL') qs.set('section', divFilter);
      }
      const res = await fetch(`${API_BASE_URL}/api/v1/admissions/${endpoint}?${qs.toString()}`, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
      });
      if (!res.ok) throw new Error('Download failed');
      const text = await res.text();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8;' }));
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
      setToast(`Downloaded ${filename}`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const runImport = async () => {
    if (!activeInstitution || !fileObj) {
      setErr('Choose a .csv or .xlsx file first.');
      return;
    }
    setImporting(true);
    setErr(null);
    try {
      const fd = new FormData();
      fd.append('file', fileObj);
      const res = await fetch(`${API_BASE_URL}/api/v1/admissions/import?institutionId=${encodeURIComponent(activeInstitution.id)}`, {
        method: 'POST',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        body: fd
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message ?? 'Import failed');
      setImportRes(json);
      setFileObj(null);
      if (fileRef.current) fileRef.current.value = '';
      setToast(`Imported ${json.imported_count} student(s) (${json.auto_assigned_teachers} auto-assigned to Class Teachers)!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <AppShell
      title="Student Admissions"
      subtitle="Manual & bulk student admissions with automatic Class Teacher assignment"
      headerRight={<Button label="Refresh" variant="outline" onPress={loadAll} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: 12 }} contentContainerStyle={{ gap: 8 }}>
        {[
          { k: 'directory' as const, label: '1. Manual Admission & Directory' },
          { k: 'format' as const, label: '2. Admission Form & Excel Setup' },
          { k: 'import' as const, label: '3. Import & Download' }
        ].map((t) => (
          <Pressable
            key={t.k}
            onPress={() => setTab(t.k)}
            style={[styles.tabPill, tab === t.k && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
          >
            <Text style={{ fontWeight: '800', fontSize: 13, color: tab === t.k ? '#FFFFFF' : '#334155' }}>{t.label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {tab === 'directory' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={styles.secTitle}>+ Admit Student Manually</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {columns.map((colKey) => (
                <View key={colKey} style={{ flex: 1, minWidth: 185 }}>
                  <FormField
                    label={labelFor(colKey)}
                    required={requiredCols.includes(colKey)}
                    value={form[colKey] ?? ''}
                    onChangeText={(v) => setForm((cur) => ({ ...cur, [colKey]: v }))}
                    placeholder={colKey === 'class_name' ? 'e.g. X or IX' : colKey === 'section' ? 'e.g. A or B' : colKey === 'unique_id' ? 'e.g. SRN2026101' : ''}
                  />
                </View>
              ))}
            </View>
            {form.class_name?.trim() ? (
              <View style={{ padding: 10, borderRadius: 8, marginBottom: 10, backgroundColor: matchedTeacher ? '#F0FDFA' : '#FEF3C7', borderWidth: 1, borderColor: matchedTeacher ? '#0D9488' : '#F59E0B' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: matchedTeacher ? '#0F766E' : '#92400E' }}>
                  {matchedTeacher
                    ? `✓ Auto-Assigned Class Teacher: ${matchedTeacher.full_name} (for ${form.class_name}${form.section ? `-${form.section}` : ''})`
                    : `No Class Teacher assigned for ${form.class_name}${form.section ? `-${form.section}` : ''} yet — create/assign one in Staff Logins anytime.`}
                </Text>
              </View>
            ) : null}
            <Button label="Admit Student & Auto-Assign Teacher" variant="accent" loading={savingStudent} onPress={addStudent} />
          </Card>

          <Card>
            <Text style={styles.secTitle}>Admitted Students ({students.length})</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10, alignItems: 'center' }}>
              <TextInput
                value={searchQ}
                onChangeText={setSearchQ}
                placeholder="Search by Student Name, SRN, or Roll No..."
                placeholderTextColor="#94A3B8"
                style={{ flex: 1, minWidth: 220, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, color: '#0F172A', backgroundColor: '#FFFFFF' }}
              />
              <Button label="Download Roster CSV" variant="outline" onPress={() => downloadCsvFile('export', 'student-admissions-roster.csv')} />
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', alignSelf: 'center' }}>Grade:</Text>
              {['ALL', ...grades].map((g) => (
                <Pressable key={`g-${g}`} onPress={() => setGradeFilter(g)} style={[styles.chip, gradeFilter === g && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: gradeFilter === g ? '#FFFFFF' : '#334155' }}>{g === 'ALL' ? 'All Grades' : g}</Text>
                </Pressable>
              ))}
              {divisions.length > 0 ? (
                <>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', alignSelf: 'center', marginLeft: 6 }}>Div:</Text>
                  {['ALL', ...divisions].map((d) => (
                    <Pressable key={`d-${d}`} onPress={() => setDivFilter(d)} style={[styles.chip, divFilter === d && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}>
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: divFilter === d ? '#FFFFFF' : '#334155' }}>{d === 'ALL' ? 'All Divs' : d}</Text>
                    </Pressable>
                  ))}
                </>
              ) : null}
            </View>

            {loading ? (
              <LoadingView />
            ) : students.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No students match your filters yet.</Text>
            ) : (
              students.map((st) => (
                <View key={st.id} style={styles.row}>
                  <View style={{ flex: 1, minWidth: 180 }}>
                    <Text style={{ fontWeight: '800', color: '#0F2747' }}>
                      {st.full_name} {st.roll_no ? `(#${st.roll_no})` : ''}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#475569' }}>
                      SRN: {st.unique_id} · Class: {st.class_name || '—'}{st.section ? `-${st.section}` : ''}
                      {st.guardian_phone ? ` · Parent: ${st.guardian_phone}` : ''}
                    </Text>
                  </View>
                  <Badge
                    label={st.assigned_teacher_name ? `👩‍🏫 ${st.assigned_teacher_name}` : 'No Class Teacher'}
                    color={st.assigned_teacher_name ? '#0D9488' : '#64748B'}
                  />
                </View>
              ))
            )}
          </Card>
        </View>
      ) : null}

      {tab === 'format' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={styles.secTitle}>Configure Admission Form &amp; Excel Columns</Text>
            <Text style={{ fontSize: 12.5, color: '#64748B', marginBottom: 10 }}>
              Toggle which fields appear in the manual admission form and Excel template. Mark mandatory fields with *.
            </Text>
            {allAvailableFields.map((f) => {
              const inc = columns.includes(f.key);
              const req = requiredCols.includes(f.key);
              return (
                <View key={f.key} style={styles.row}>
                  <Text style={{ flex: 1, fontWeight: '700', color: '#0F172A' }}>{f.label} <Text style={{ color: '#64748B', fontSize: 11 }}>({f.key})</Text></Text>
                  <Button
                    label={inc ? '✓ Included' : '+ Include'}
                    variant={inc ? 'accent' : 'outline'}
                    onPress={() => setColumns((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))}
                  />
                  {inc ? (
                    <Button
                      label={req ? '* Required' : 'Optional'}
                      variant={req ? 'danger' : 'outline'}
                      onPress={() => setRequiredCols((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))}
                    />
                  ) : null}
                </View>
              );
            })}
            <View style={{ marginTop: 12 }}>
              <Button label="Save Admission Format" variant="primary" loading={savingCfg} onPress={saveConfig} />
            </View>
          </Card>

          <Card>
            <Text style={styles.secTitle}>Live Column Preview</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {columns.map((c, idx) => (
                  <View key={c} style={{ paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#F1F5F9', borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1' }}>
                    <Text style={{ fontSize: 10, color: '#64748B', fontWeight: '700' }}>Col {idx + 1}</Text>
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>
                      {labelFor(c)}{requiredCols.includes(c) ? ' *' : ''}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </Card>
        </View>
      ) : null}

      {tab === 'import' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <Text style={styles.secTitle}>Bulk Import &amp; Download Students</Text>
            <Text style={{ fontSize: 12.5, color: '#475569', marginBottom: 12 }}>
              1. Download the blank template matching your configured columns.{'\n'}
              2. Fill in student details (Grade/Class &amp; Division).{'\n'}
              3. Upload CSV/Excel — every student is automatically routed to their Class &amp; Division and linked to that class&apos;s Teacher!
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              <Button label="⬇ Download Blank Template" variant="outline" onPress={() => downloadCsvFile('template', 'student-admission-template.csv')} />
              <Button label="⬇ Download Saved Students" variant="outline" onPress={() => downloadCsvFile('export', 'student-admissions-roster.csv')} />
            </View>
            {Platform.OS === 'web' ? (
              // @ts-ignore web-only file input
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.xlsx"
                onChange={(e: any) => setFileObj(e.target.files?.[0] ?? null)}
                style={{ marginBottom: 12 }}
              />
            ) : null}
            <Button label="Import Students & Auto-Assign Class Teachers" variant="accent" loading={importing} onPress={runImport} />
            {importRes ? (
              <Banner
                tone="success"
                message={`Imported ${importRes.imported_count} / ${importRes.total_rows} row(s). Auto-assigned ${importRes.auto_assigned_teachers} to existing Class Teachers.${importRes.errors?.length ? ` (${importRes.errors.length} skipped)` : ''}`}
              />
            ) : null}
          </Card>
        </View>
      ) : null}

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 10 },
  tabPill: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderColor: '#E2E8F0' }
});
