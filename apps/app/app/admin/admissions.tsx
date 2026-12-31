import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { normalizeClassKey } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { PhoneField } from '@/components/PhoneField';
import { Badge, Banner, Button, Card, FormField, LoadingView, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';

type AdmTab = 'directory' | 'format' | 'import';

const ALL_ADMISSION_FIELDS = [
  { key: 'unique_id', label: 'SRN / Student ID' },
  { key: 'roll_no', label: 'Roll No (Auto-filled)' },
  { key: 'full_name', label: 'Student Full Name' },
  { key: 'class_name', label: 'Grade / Class' },
  { key: 'section', label: 'Division / Section' },
  { key: 'date_of_birth', label: 'Date of Birth' },
  { key: 'gender', label: 'Gender' },
  { key: 'blood_group', label: 'Blood Group' },
  { key: 'guardian_name', label: 'Parent / Guardian Name' },
  { key: 'guardian_phone', label: 'Parent / Guardian Phone' },
  { key: 'phone', label: 'Student Phone' },
  { key: 'photo_url', label: 'Student Photo' }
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
  const [extraClasses, setExtraClasses] = useState<string[]>([]);
  const [newClassInput, setNewClassInput] = useState('');

  // Config state
  const [columns, setColumns] = useState<string[]>(['unique_id', 'roll_no', 'full_name', 'class_name', 'section', 'date_of_birth', 'gender', 'blood_group', 'guardian_name', 'guardian_phone', 'phone', 'photo_url']);
  const [requiredCols, setRequiredCols] = useState<string[]>(['unique_id', 'full_name', 'class_name', 'section']);
  const [includeSampleRow, setIncludeSampleRow] = useState(true);
  const [savingCfg, setSavingCfg] = useState(false);

  // Inline + Add Field Builder state
  const [showAddField, setShowAddField] = useState(false);
  const [nfLabel, setNfLabel] = useState('');
  const [nfType, setNfType] = useState<'TEXT' | 'NUMBER' | 'DATE' | 'SELECT'>('TEXT');
  const [nfReq, setNfReq] = useState(false);
  const [addingField, setAddingField] = useState(false);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [divFilter, setDivFilter] = useState('ALL');

  // Manual Entry Form (default date = today, default time = current time!)
  const [admDate, setAdmDate] = useState(getTodayISO);
  const [admTime, setAdmTime] = useState(getCurrentHHMM);
  const [form, setForm] = useState<Record<string, string>>({
    unique_id: '',
    roll_no: '01',
    full_name: '',
    class_name: '',
    section: '',
    date_of_birth: getTodayISO(),
    gender: '',
    blood_group: '',
    guardian_name: '',
    guardian_phone: '',
    phone: '',
    photo_url: ''
  });
  const [savingStudent, setSavingStudent] = useState(false);

  // Camera capture state
  const [camOpen, setCamOpen] = useState(false);
  const [camFacing, setCamFacing] = useState<'user' | 'environment'>('user');
  const [camStreamVer, setCamStreamVer] = useState(0);
  const [camNotice, setCamNotice] = useState<string | null>(null);
  const videoRef = useRef<any>(null);
  const canvasRef = useRef<any>(null);
  const streamRef = useRef<any>(null);
  const photoUploadRef = useRef<any>(null);
  const camCaptureInputRef = useRef<any>(null);

  const isInsecureHttp =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    window.isSecureContext === false;

  const stopCam = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks?.() ?? []) t.stop();
      streamRef.current = null;
    }
    setCamOpen(false);
  }, []);

  useEffect(() => () => stopCam(), [stopCam]);

  // Attach active MediaStream reliably once <video> mounts (fixes black/blank preview!)
  useEffect(() => {
    if (!camOpen || Platform.OS !== 'web' || !streamRef.current) return;
    const v = videoRef.current;
    if (!v) return;
    v.srcObject = streamRef.current;
    void v.play?.().catch(() => {});
  }, [camOpen, camStreamVer]);

  const startPhotoCam = async (overrideFacing?: 'user' | 'environment') => {
    setErr(null);
    setCamNotice(null);
    const desired = overrideFacing ?? camFacing;
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      if (!isInsecureHttp) {
        setCamNotice('Live camera is unavailable in this browser. Tap "Snap Photo (Phone Cam)" or "Upload Image".');
      }
      return;
    }
    try {
      let s: MediaStream;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: desired } }, audio: false });
      } catch {
        // Fallback for desktop/laptop webcams that reject facingMode constraints
        s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks?.() ?? []) t.stop();
      }
      streamRef.current = s;
      setCamFacing(desired);
      setCamOpen(true);
      setCamStreamVer((n) => n + 1);
    } catch (e: any) {
      setCamNotice(
        e?.name === 'NotAllowedError'
          ? 'Camera permission blocked in browser. Click the camera/lock icon in the address bar → Allow Camera, OR tap "Snap Photo (Phone Cam)".'
          : e?.name === 'NotFoundError'
            ? 'No webcam detected on this device. Tap "Snap Photo (Phone Cam)" or "Upload Image".'
            : `Could not start live camera (${e?.message || 'error'}). Tap "Snap Photo (Phone Cam)" or "Upload Image".`
      );
    }
  };

  const flipPhotoCam = () => {
    const next: 'user' | 'environment' = camFacing === 'user' ? 'environment' : 'user';
    setCamFacing(next);
    if (camOpen) void startPhotoCam(next);
  };

  const compressToDataUrl = (source: any, srcW: number, srcH: number): string => {
    const maxW = 360;
    const maxH = 420;
    const scale = Math.min(1, maxW / Math.max(1, srcW), maxH / Math.max(1, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
    }
    return out.toDataURL('image/jpeg', 0.82);
  };

  const snapPhoto = () => {
    const v = videoRef.current;
    if (!v || Platform.OS !== 'web') return;
    if (!v.videoWidth || !v.videoHeight || (typeof v.readyState === 'number' && v.readyState < 2)) {
      setCamNotice('Camera is still warming up — wait 1 second until you see yourself, then tap Capture Photo.');
      return;
    }
    const dataUrl = compressToDataUrl(v, v.videoWidth, v.videoHeight);
    setForm((cur) => ({ ...cur, photo_url: dataUrl }));
    setCamNotice(null);
    setToast('Student photo captured — live ID preview updated!');
    stopCam();
  };

  const handlePhotoFile = (e: any) => {
    const f = e.target?.files?.[0];
    if (!f || Platform.OS !== 'web') return;
    setCamNotice(null);
    const objUrl = URL.createObjectURL(f);
    const img = new window.Image();
    img.onload = () => {
      try {
        const dataUrl = compressToDataUrl(img, img.naturalWidth || img.width || 360, img.naturalHeight || img.height || 420);
        setForm((cur) => ({ ...cur, photo_url: dataUrl }));
        setToast('Student photo loaded — live ID preview updated!');
      } catch (err: any) {
        setCamNotice(`Could not process image: ${err?.message || 'Try another photo.'}`);
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      // Fallback: raw FileReader for edge image formats
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setForm((cur) => ({ ...cur, photo_url: reader.result as string }));
          setToast('Student photo loaded — live ID preview updated!');
        }
      };
      reader.readAsDataURL(f);
    };
    img.src = objUrl;
    e.target.value = '';
  };

  // Import state
  const [fileObj, setFileObj] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importRes, setImportRes] = useState<any>(null);
  const fileRef = useRef<any>(null);

  const loadAll = useCallback(async () => {
    if (!activeInstitution) {
      setLoading(false);
      return;
    }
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
      if (stRes.nextRollNo && !form.roll_no) {
        setForm((cur) => ({ ...cur, roll_no: stRes.nextRollNo }));
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, searchQ, gradeFilter, divFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Auto-generate next unique Roll No whenever class/section changes
  const gradeOptions = useMemo(
    () => Array.from(new Set([...grades, ...extraClasses, 'VIII', 'IX', 'X', 'XI', 'XII'])).filter(Boolean).sort(),
    [grades, extraClasses]
  );

  const selectGradeAndAutoRoll = (nextGrade: string) => {
    const classStudents = students.filter(
      (s) => String(s.class_name ?? '').toLowerCase() === nextGrade.toLowerCase() &&
        (!form.section || String(s.section ?? '').toLowerCase() === form.section.toLowerCase())
    );
    const maxNum = classStudents.reduce((acc, s) => {
      const n = Number(String(s.roll_no ?? '').replace(/\D/g, ''));
      return Number.isFinite(n) && n > acc ? n : acc;
    }, classStudents.length);
    const autoRoll = String(maxNum + 1).padStart(2, '0');
    setForm((cur) => ({ ...cur, class_name: nextGrade, roll_no: autoRoll }));
  };

  // Deduplicate built-in vs custom fields cleanly (fixes duplicate `blood_group` in screenshot!)
  const allAvailableFields = useMemo(() => {
    const seen = new Set<string>();
    const merged: Array<{ key: string; label: string }> = [];
    for (const f of [...ALL_ADMISSION_FIELDS, ...customFields.map((cf) => ({ key: cf.field_key, label: cf.label }))]) {
      if (!seen.has(f.key)) {
        seen.add(f.key);
        merged.push(f);
      }
    }
    return merged;
  }, [customFields]);

  const labelFor = (k: string) => allAvailableFields.find((f) => f.key === k)?.label ?? k;

  // Duplicate roll no warning live
  const rollDuplicate = useMemo(() => {
    const r = (form.roll_no ?? '').trim().toLowerCase();
    const cls = (form.class_name ?? '').trim().toLowerCase();
    if (!r || !cls) return null;
    return students.find(
      (s) => String(s.class_name ?? '').toLowerCase() === cls &&
        String(s.section ?? '').toLowerCase() === (form.section ?? '').trim().toLowerCase() &&
        String(s.roll_no ?? '').toLowerCase() === r
    ) ?? null;
  }, [form.roll_no, form.class_name, form.section, students]);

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

  const addCustomAdmissionField = async () => {
    const cleanLabel = nfLabel.trim();
    const cleanKey = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (cleanLabel.length < 2 || cleanKey.length < 2) {
      setErr('Enter a field name (min 2 characters).');
      return;
    }
    setAddingField(true);
    setErr(null);
    try {
      await apiRequest('/api/v1/custom-fields', {
        method: 'POST',
        body: JSON.stringify({
          target_entity: 'STUDENT',
          field_key: cleanKey,
          label: cleanLabel,
          data_type: nfType,
          is_required: nfReq,
          is_visible: true,
          appears_in: ['ADMISSION_FORM', 'ADD_STUDENT', 'EXCEL']
        })
      });
      setColumns((cur) => (cur.includes(cleanKey) ? cur : [...cur, cleanKey]));
      if (nfReq) setRequiredCols((cur) => (cur.includes(cleanKey) ? cur : [...cur, cleanKey]));
      setNfLabel('');
      setNfReq(false);
      setShowAddField(false);
      setToast(`Added field "${cleanLabel}" to Admission Form!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setAddingField(false);
    }
  };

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
      setErr('Required (*): Enter SRN / ID, Student Name, and select a Grade / Class.');
      return;
    }
    if (form.guardian_phone?.trim() && form.guardian_phone.replace(/\D/g, '').length !== 10) {
      setErr('Parent / Guardian Phone must be exactly 10 digits (excluding +91).');
      return;
    }
    if (form.phone?.trim() && form.phone.replace(/\D/g, '').length !== 10) {
      setErr('Student Phone must be exactly 10 digits (excluding +91).');
      return;
    }
    if (rollDuplicate) {
      setErr(`Roll No "${form.roll_no}" is already assigned to ${rollDuplicate.full_name} in ${form.class_name}.`);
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
          photo_url: form.photo_url || null,
          custom_data: { ...customData, admission_date: admDate, admission_time: admTime }
        })
      });
      setForm({
        unique_id: '', roll_no: String(students.length + 2).padStart(2, '0'), full_name: '', class_name: form.class_name,
        section: form.section, date_of_birth: getTodayISO(), gender: '', blood_group: '', guardian_name: '', guardian_phone: '', phone: '', photo_url: ''
      });
      setToast(
        res.student.assigned_teacher_name
          ? `Admitted ${res.student.full_name} → Auto-assigned to Class Teacher ${res.student.assigned_teacher_name}!`
          : `Admitted ${res.student.full_name} successfully!`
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
      setToast(`Imported ${json.imported_count} student(s) (${json.auto_assigned_teachers} auto-assigned)!`);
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
      subtitle="Auto Roll No, Grade dropdown, camera photo capture, live ID preview & automatic Class Teacher link"
      headerRight={<Button label="Refresh" variant="outline" onPress={loadAll} />}
    >
      {err ? <Banner message={err} tone="error" /> : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: 12 }} contentContainerStyle={{ gap: 8 }}>
        {[
          { k: 'directory' as const, label: '1. Manual Admission & Directory' },
          { k: 'format' as const, label: '2. Admission Form & Excel Setup' },
          { k: 'import' as const, label: '3. Import & Download' }
        ].map((t) => (
          <Pressable key={t.k} onPress={() => setTab(t.k)} style={[styles.tabPill, tab === t.k && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
            <Text style={{ fontWeight: '800', fontSize: 13, color: tab === t.k ? '#FFFFFF' : '#334155' }}>{t.label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {tab === 'directory' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>+ Admit Student Manually</Text>
              <Button label={showAddField ? 'Close Field Builder' : '+ Add Custom Field'} variant="outline" onPress={() => setShowAddField((v) => !v)} />
            </View>

            {showAddField ? (
              <View style={{ padding: 12, borderRadius: 10, borderWidth: 1.5, borderColor: '#0D9488', backgroundColor: '#F0FDFA', marginBottom: 12, gap: 8 }}>
                <Text style={{ fontWeight: '800', color: '#0F766E', fontSize: 13 }}>+ Add New Admission Field</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 2, minWidth: 180 }}><FormField label="Field Label" required value={nfLabel} onChangeText={setNfLabel} placeholder="e.g. Hostel Room, Bus Stop" /></View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
                    {(['TEXT', 'NUMBER', 'DATE', 'SELECT'] as const).map((tp) => (
                      <Pressable key={tp} onPress={() => setNfType(tp)} style={[styles.chip, nfType === tp && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: nfType === tp ? '#FFFFFF' : '#334155' }}>{tp}</Text>
                      </Pressable>
                    ))}
                    <Pressable onPress={() => setNfReq((v) => !v)} style={[styles.chip, nfReq && { backgroundColor: '#DC2626', borderColor: '#DC2626' }]}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: nfReq ? '#FFFFFF' : '#334155' }}>{nfReq ? '* Required' : 'Optional'}</Text>
                    </Pressable>
                  </View>
                  <View style={{ marginBottom: 10 }}><Button label="Save Field" variant="accent" loading={addingField} onPress={addCustomAdmissionField} /></View>
                </View>
              </View>
            ) : null}

            {/* Date & Clock-Style Time Picker (pre-filled with Today & Current Time!) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
              <View style={{ flex: 1, minWidth: 170 }}>
                <CalendarDatePickerField label="Admission Date (Default: Today)" value={admDate} onChange={setAdmDate} />
              </View>
              <View style={{ flex: 1, minWidth: 170 }}>
                <ClockTimePicker label="Admission Time (Clock Picker)" value={admTime} onChange={setAdmTime} />
              </View>
            </View>

            {/* Grade / Class Dropdown + inline Add Class */}
            <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 5 }}>
              Grade / Class <Text style={{ color: '#DC2626' }}>*</Text>
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
              {gradeOptions.map((g) => (
                <Pressable key={g} onPress={() => selectGradeAndAutoRoll(g)} style={[styles.chip, form.class_name === g && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: form.class_name === g ? '#FFFFFF' : '#334155' }}>{g}</Text>
                </Pressable>
              ))}
              <TextInput
                value={newClassInput}
                onChangeText={setNewClassInput}
                placeholder="+ New class"
                placeholderTextColor="#94A3B8"
                onSubmitEditing={() => {
                  const c = newClassInput.trim();
                  if (c) { setExtraClasses((prev) => Array.from(new Set([...prev, c]))); selectGradeAndAutoRoll(c); setNewClassInput(''); }
                }}
                style={{ width: 110, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, fontSize: 12, color: '#0F172A', backgroundColor: '#FFFFFF' }}
              />
            </View>

            {/* Dynamic fields grid (excluding class_name which uses dropdown above & photo_url which uses camera block below) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {columns.filter((c) => c !== 'class_name' && c !== 'photo_url').map((colKey) => (
                <View key={colKey} style={{ flex: 1, minWidth: 185 }}>
                  {colKey === 'phone' || colKey === 'guardian_phone' ? (
                    <PhoneField
                      label={labelFor(colKey)}
                      required={requiredCols.includes(colKey)}
                      value={form[colKey] ?? ''}
                      onChangeDigits={(d) => setForm((cur) => ({ ...cur, [colKey]: d }))}
                    />
                  ) : (
                    <FormField
                      label={labelFor(colKey)}
                      required={requiredCols.includes(colKey)}
                      error={colKey === 'roll_no' && rollDuplicate ? `Duplicate! Used by ${rollDuplicate.full_name}` : undefined}
                      value={form[colKey] ?? ''}
                      onChangeText={(v) => setForm((cur) => ({ ...cur, [colKey]: v }))}
                      placeholder={colKey === 'section' ? 'e.g. A, B' : colKey === 'unique_id' ? 'e.g. SRN2026101' : colKey === 'roll_no' ? 'Auto-generated (editable)' : ''}
                    />
                  )}
                </View>
              ))}
            </View>

            {/* Camera Capture + Live ID Card Photo Preview */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginVertical: 10, padding: 12, borderRadius: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' }}>
              <View style={{ flex: 1, minWidth: 200, gap: 8 }}>
                <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13.5 }}>📸 Student Photo (Camera Capture / Upload)</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {!isInsecureHttp ? (
                    <Button label={camOpen ? '📸 Capture Photo' : '📷 Live Camera'} variant="accent" onPress={camOpen ? snapPhoto : () => void startPhotoCam()} />
                  ) : null}
                  {camOpen ? <Button label={`↺ Flip (${camFacing === 'user' ? 'Front' : 'Back'})`} variant="outline" onPress={flipPhotoCam} /> : null}
                  {camOpen ? <Button label="Cancel" variant="outline" onPress={stopCam} /> : null}
                  {Platform.OS === 'web' ? (
                    <>
                      <input ref={camCaptureInputRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoFile} />
                      <input ref={photoUploadRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoFile} />
                      <Button label="📱 Snap Photo (Phone Cam)" variant="primary" onPress={() => camCaptureInputRef.current?.click?.()} />
                      <Button label="Upload Image" variant="outline" onPress={() => photoUploadRef.current?.click?.()} />
                      {form.photo_url ? (
                        <Button label="Clear Photo" variant="danger" onPress={() => setForm((cur) => ({ ...cur, photo_url: '' }))} />
                      ) : null}
                      {isInsecureHttp ? (
                        <Button
                          label="Open on localhost (Live Camera)"
                          variant="accent"
                          onPress={() => {
                            if (typeof window !== 'undefined') {
                              const nextUrl = `${window.location.protocol}//localhost${window.location.port ? `:${window.location.port}` : ''}${window.location.pathname}${window.location.search}`;
                              window.location.href = nextUrl;
                            }
                          }}
                        />
                      ) : null}
                    </>
                  ) : null}
                </View>
                {isInsecureHttp ? (
                  <View style={{ padding: 9, borderRadius: 8, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D' }}>
                    <Text style={{ fontSize: 11.5, color: '#92400E', fontWeight: '700', lineHeight: 17 }}>
                      Browsers block live webcam on plain HTTP IPs ({typeof window !== 'undefined' ? window.location.host : 'LAN IP'}).
                      On this laptop, click &quot;Open on localhost (Live Camera)&quot; to use the webcam immediately.
                      On a phone, tap &quot;Snap Photo (Phone Cam)&quot; — it works directly over Wi-Fi!
                    </Text>
                  </View>
                ) : camNotice ? (
                  <View style={{ padding: 9, borderRadius: 8, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5' }}>
                    <Text style={{ fontSize: 11.5, color: '#991B1B', fontWeight: '700' }}>{camNotice}</Text>
                  </View>
                ) : null}
                {camOpen && Platform.OS === 'web' ? (
                  <View style={{ borderRadius: 8, overflow: 'hidden', maxWidth: 260, backgroundColor: '#000000', borderWidth: 2, borderColor: '#0D9488' }}>
                    {React.createElement('video', { ref: videoRef, autoPlay: true, playsInline: true, muted: true, style: { width: '100%', minHeight: 160, objectFit: 'cover', display: 'block' } })}
                    {React.createElement('canvas', { ref: canvasRef, style: { display: 'none' } })}
                  </View>
                ) : null}
              </View>

              {/* Live ID Card Mini Preview */}
              <View style={{ width: 220, borderRadius: 10, overflow: 'hidden', borderWidth: 1.5, borderColor: '#0F2747', backgroundColor: '#FFFFFF' }}>
                <View style={{ backgroundColor: '#0F2747', paddingVertical: 6, paddingHorizontal: 10 }}>
                  <Text style={{ color: '#FCD34D', fontSize: 8.5, fontWeight: '900' }}>LIVE ID CARD PREVIEW</Text>
                  <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }} numberOfLines={1}>{activeInstitution?.name ?? 'Campus'}</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 8, padding: 8, alignItems: 'center' }}>
                  {form.photo_url ? (
                    Platform.OS === 'web' ? (
                      React.createElement('img', {
                        src: form.photo_url,
                        alt: form.full_name || 'Student photo',
                        style: { width: 52, height: 60, borderRadius: 6, objectFit: 'cover', display: 'block', backgroundColor: '#E2E8F0', flexShrink: 0 }
                      })
                    ) : (
                      <Image source={{ uri: form.photo_url }} style={{ width: 52, height: 60, borderRadius: 6, backgroundColor: '#E2E8F0' }} resizeMode="cover" />
                    )
                  ) : (
                    <View style={{ width: 52, height: 60, borderRadius: 6, backgroundColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ fontSize: 9, fontWeight: '800', color: '#64748B' }}>PHOTO</Text>
                    </View>
                  )}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontWeight: '900', fontSize: 12, color: '#0F2747' }} numberOfLines={1}>{form.full_name || 'Student Name'}</Text>
                    <Text style={{ fontSize: 10, color: '#475569' }} numberOfLines={1}>SRN: {form.unique_id || '—'}</Text>
                    <Text style={{ fontSize: 10, color: '#475569' }} numberOfLines={1}>Roll: {form.roll_no || '—'} · {form.class_name || '—'}{form.section ? `-${form.section}` : ''}</Text>
                  </View>
                </View>
              </View>
            </View>

            {form.class_name?.trim() ? (
              <View style={{ padding: 10, borderRadius: 8, marginBottom: 10, backgroundColor: matchedTeacher ? '#F0FDFA' : '#FEF3C7', borderWidth: 1, borderColor: matchedTeacher ? '#0D9488' : '#F59E0B' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: matchedTeacher ? '#0F766E' : '#92400E' }}>
                  {matchedTeacher
                    ? `✓ Auto-Assigned Class Teacher: ${matchedTeacher.full_name}`
                    : `No Class Teacher assigned for ${form.class_name}${form.section ? `-${form.section}` : ''} yet — assign one in Staff Logins anytime.`}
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
            ) : !activeInstitution ? (
              <Banner
                tone="info"
                message="No campus unit selected. If you switched to Super Admin in another tab, please sign back in as an Organization Admin to manage admissions."
              />
            ) : students.length === 0 ? (
              <Text style={{ color: '#64748B', fontSize: 13 }}>No students match your filters yet.</Text>
            ) : (
              students.map((st) => (
                <View key={st.id} style={styles.row}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 180 }}>
                    {st.photo_url ? (
                      Platform.OS === 'web' ? (
                        React.createElement('img', {
                          src: st.photo_url,
                          alt: st.full_name,
                          style: { width: 34, height: 40, borderRadius: 6, objectFit: 'cover', display: 'block', backgroundColor: '#E2E8F0', flexShrink: 0 }
                        })
                      ) : (
                        <Image source={{ uri: st.photo_url }} style={{ width: 34, height: 40, borderRadius: 6 }} />
                      )
                    ) : null}
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '800', color: '#0F2747' }}>{st.full_name} {st.roll_no ? `(#${st.roll_no})` : ''}</Text>
                      <Text style={{ fontSize: 12, color: '#475569' }}>
                        SRN: {st.unique_id} · Class: {st.class_name || '—'}{st.section ? `-${st.section}` : ''}
                        {st.guardian_phone ? ` · Parent: ${st.guardian_phone}` : ''}
                      </Text>
                    </View>
                  </View>
                  <Badge label={st.assigned_teacher_name ? `👩‍🏫 ${st.assigned_teacher_name}` : 'No Class Teacher'} color={st.assigned_teacher_name ? '#0D9488' : '#64748B'} />
                </View>
              ))
            )}
          </Card>
        </View>
      ) : null}

      {tab === 'format' ? (
        <View style={{ gap: 14 }}>
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>Configure Admission Form &amp; Excel Columns</Text>
              <Button label={showAddField ? 'Close' : '+ Add Field'} variant="accent" onPress={() => setShowAddField((v) => !v)} />
            </View>
            {showAddField ? (
              <View style={{ padding: 12, borderRadius: 10, borderWidth: 1.5, borderColor: '#0D9488', backgroundColor: '#F0FDFA', marginBottom: 12, gap: 8 }}>
                <Text style={{ fontWeight: '800', color: '#0F766E', fontSize: 13 }}>+ Add New Column / Field</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 2, minWidth: 180 }}><FormField label="Column / Field Name" required value={nfLabel} onChangeText={setNfLabel} placeholder="e.g. Caste, House, Bus Stop" /></View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
                    {(['TEXT', 'NUMBER', 'DATE', 'SELECT'] as const).map((tp) => (
                      <Pressable key={tp} onPress={() => setNfType(tp)} style={[styles.chip, nfType === tp && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: nfType === tp ? '#FFFFFF' : '#334155' }}>{tp}</Text>
                      </Pressable>
                    ))}
                    <Pressable onPress={() => setNfReq((v) => !v)} style={[styles.chip, nfReq && { backgroundColor: '#DC2626', borderColor: '#DC2626' }]}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: nfReq ? '#FFFFFF' : '#334155' }}>{nfReq ? '* Required' : 'Optional'}</Text>
                    </Pressable>
                  </View>
                  <View style={{ marginBottom: 10 }}><Button label="Add Column" variant="accent" loading={addingField} onPress={addCustomAdmissionField} /></View>
                </View>
              </View>
            ) : null}

            {allAvailableFields.map((f) => {
              const inc = columns.includes(f.key);
              const req = requiredCols.includes(f.key);
              return (
                <View key={f.key} style={styles.row}>
                  <Text style={{ flex: 1, fontWeight: '700', color: '#0F172A' }}>{f.label} <Text style={{ color: '#64748B', fontSize: 11 }}>({f.key})</Text></Text>
                  <Button label={inc ? '✓ Included' : '+ Include'} variant={inc ? 'accent' : 'outline'} onPress={() => setColumns((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))} />
                  {inc ? (
                    <Button label={req ? '* Required' : 'Optional'} variant={req ? 'danger' : 'outline'} onPress={() => setRequiredCols((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))} />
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
                    <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>{labelFor(c)}{requiredCols.includes(c) ? ' *' : ''}</Text>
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              <Button label="⬇ Download Blank Template" variant="outline" onPress={() => downloadCsvFile('template', 'student-admission-template.csv')} />
              <Button label="⬇ Download Saved Students" variant="outline" onPress={() => downloadCsvFile('export', 'student-admissions-roster.csv')} />
            </View>
            {Platform.OS === 'web' ? (
              // @ts-ignore web-only file input
              <input ref={fileRef} type="file" accept=".csv,.xlsx" onChange={(e: any) => setFileObj(e.target.files?.[0] ?? null)} style={{ marginBottom: 12 }} />
            ) : null}
            <Button label="Import Students & Auto-Assign Class Teachers" variant="accent" loading={importing} onPress={runImport} />
            {importRes ? <Banner tone="success" message={`Imported ${importRes.imported_count} / ${importRes.total_rows} row(s). Auto-assigned ${importRes.auto_assigned_teachers} to existing Class Teachers.`} /> : null}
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
