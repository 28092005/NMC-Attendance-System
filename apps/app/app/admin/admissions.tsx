import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { BLOOD_GROUP_OPTIONS, composeFullName, extractIndianPhoneDigits, GENDER_OPTIONS, normalizeBloodGroup, normalizeClassKey, normalizeDobToIso, splitFullNameParts } from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AdminPasswordVerifyModal } from '@/components/AdminPasswordVerifyModal';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { ClockTimePicker, getCurrentHHMM, getTodayISO } from '@/components/ClockTimePicker';
import { ConfirmActionModal } from '@/components/ConfirmActionModal';
import { DeactivateAccountModal } from '@/components/DeactivateAccountModal';
import { PhoneField } from '@/components/PhoneField';
import { TypeaheadSearch, type TypeaheadItem } from '@/components/TypeaheadSearch';
import { Badge, Banner, Button, Card, FormField, LoadingView, SelectField, Toast } from '@/components/ui';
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
  const { activeInstitution, accessToken, user, hasPermission } = useAuth();
  const router = useRouter();
  const pathname = usePathname() || '';
  const tenantSlugPrefix = pathname.split('/')[1] && !['admin', 'super'].includes(pathname.split('/')[1]) ? `/${pathname.split('/')[1]}` : '/admin';
  const isAdmAdmin = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin);
  const canCreateAdmission = isAdmAdmin || hasPermission('admissions.create') || hasPermission('users.manage');
  const canEditFormat = isAdmAdmin || hasPermission('admissions.edit');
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

  // Config state (including Admin-configurable Student & Staff ID Prefix formats!)
  const [columns, setColumns] = useState<string[]>(['unique_id', 'roll_no', 'full_name', 'class_name', 'section', 'date_of_birth', 'gender', 'blood_group', 'guardian_name', 'guardian_phone', 'phone', 'photo_url']);
  const [requiredCols, setRequiredCols] = useState<string[]>(['unique_id', 'full_name', 'class_name', 'section']);
  const [includeSampleRow, setIncludeSampleRow] = useState(true);
  const [studentPrefix, setStudentPrefix] = useState('SRN2026');
  const [staffPrefix, setStaffPrefix] = useState('EMP2026');
  const [savingCfg, setSavingCfg] = useState(false);
  const [personType, setPersonType] = useState<'STUDENT' | 'STAFF'>('STUDENT');
  const [nextStudentSuffix, setNextStudentSuffix] = useState('101');
  const [nextStaffSuffix, setNextStaffSuffix] = useState('101');
  const [rollMeta, setRollMeta] = useState<{ currentCount: number; nextNumber: number } | null>(null);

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
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  // Password-verified Edit Modal + Soft Deactivate Confirm Modal for Students
  const [verifyEditTarget, setVerifyEditTarget] = useState<any | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<any | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [editSaving, setEditSaving] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);
  const [statusTarget, setStatusTarget] = useState<any | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusErr, setStatusErr] = useState<string | null>(null);

  // Manual Entry Form (default date = today, default time = current time!)
  const [admDate, setAdmDate] = useState(getTodayISO);
  const [admTime, setAdmTime] = useState(getCurrentHHMM);
  const [form, setForm] = useState<Record<string, string>>({
    id_suffix: '101',
    unique_id: '',
    roll_no: '01',
    first_name: '',
    middle_name: '',
    last_name: '',
    full_name: '',
    class_name: '',
    section: '',
    date_of_birth: '',
    gender: '',
    blood_group: '',
    guardian_first_name: '',
    guardian_middle_name: '',
    guardian_last_name: '',
    guardian_name: '',
    guardian_phone: '',
    phone: '',
    photo_url: ''
  });
  const [savingStudent, setSavingStudent] = useState(false);

  // Separate in-page Camera Capture Modal (desktop webcam & phone front/back camera)
  const [camOpen, setCamOpen] = useState(false);
  const [camSourceMode, setCamSourceMode] = useState<'desktop' | 'phone'>('desktop');
  const [camFacing, setCamFacing] = useState<'user' | 'environment'>('user');
  const [camDeviceId, setCamDeviceId] = useState<string | null>(null);
  const [camDevices, setCamDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [camCapturedUrl, setCamCapturedUrl] = useState<string | null>(null);
  const [camStreamVer, setCamStreamVer] = useState(0);
  const [camNotice, setCamNotice] = useState<string | null>(null);
  const videoRef = useRef<any>(null);
  const canvasRef = useRef<any>(null);
  const streamRef = useRef<any>(null);
  const photoUploadRef = useRef<any>(null);
  const photoCaptureUserRef = useRef<any>(null);
  const photoCaptureEnvRef = useRef<any>(null);

  const isInsecureHttp =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    window.isSecureContext === false;

  const stopCamTracks = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks?.() ?? []) t.stop();
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const closeCamModal = useCallback(() => {
    stopCamTracks();
    setCamCapturedUrl(null);
    setCamOpen(false);
  }, [stopCamTracks]);

  useEffect(() => () => stopCamTracks(), [stopCamTracks]);

  // Attach active MediaStream reliably once <video> mounts inside modal
  useEffect(() => {
    if (!camOpen || camCapturedUrl || Platform.OS !== 'web' || !streamRef.current) return;
    const v = videoRef.current;
    if (!v) return;
    v.srcObject = streamRef.current;
    void v.play?.().catch(() => {});
  }, [camOpen, camStreamVer, camCapturedUrl]);

  const isMobileBrowser =
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

  const startPhotoCam = async (desiredFacing: 'user' | 'environment', sourceMode: 'desktop' | 'phone' = camSourceMode, explicitDeviceId?: string) => {
    setErr(null);
    setCamNotice(null);
    setCamCapturedUrl(null);
    setCamSourceMode(sourceMode);
    setCamFacing(desiredFacing);

    const hasGetUserMedia =
      Platform.OS === 'web' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia);

    if (!hasGetUserMedia) {
      stopCamTracks();
      // On mobile browsers over insecure HTTP LAN, open native camera directly instead of showing an error popup.
      if (Platform.OS === 'web' && isMobileBrowser) {
        const capRef = desiredFacing === 'environment' ? photoCaptureEnvRef.current : photoCaptureUserRef.current;
        if (capRef) {
          capRef.click();
          setToast('Opened mobile camera capture.');
          return;
        }
      }
      setCamOpen(true);
      setCamNotice(
        isInsecureHttp
          ? 'Your browser blocks live webcam access on plain HTTP LAN URLs. Click "Switch to HTTPS (:8443)" or "Open on localhost" below to open the live camera directly.'
          : 'Live camera API is unavailable in this browser. Tap "Upload Image Fallback" below.'
      );
      return;
    }

    setCamOpen(true);

    stopCamTracks();

    try {
      const videoConstraint: MediaTrackConstraints | boolean = explicitDeviceId
        ? { deviceId: { exact: explicitDeviceId } }
        : { facingMode: { ideal: desiredFacing } };

      let s: MediaStream;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      } catch {
        // Fallback when facingMode exact/ideal is rejected on multi-cam or desktop webcams
        try {
          const allDevs = await navigator.mediaDevices.enumerateDevices?.();
          const videoDevs = (allDevs ?? []).filter((d) => d.kind === 'videoinput');
          if (videoDevs.length > 0) {
            const pick =
              desiredFacing === 'environment'
                ? videoDevs.find((d) => /back|rear|environment/i.test(d.label)) ?? videoDevs[videoDevs.length - 1]
                : videoDevs.find((d) => /front|user|integrated|webcam/i.test(d.label)) ?? videoDevs[0];
            s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: pick.deviceId } }, audio: false });
          } else {
            s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }
        } catch {
          s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
      }

      streamRef.current = s;
      // Enumerate available cameras AFTER permission grant (for multi-camera Flip fallback)
      if (navigator.mediaDevices.enumerateDevices) {
        const list = await navigator.mediaDevices.enumerateDevices();
        const vids = list
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
        setCamDevices(vids);
        const activeTrack = s.getVideoTracks?.()[0];
        const devId = activeTrack?.getSettings?.()?.deviceId ?? null;
        setCamDeviceId(devId);
      }
      setCamStreamVer((n) => n + 1);
    } catch (e: any) {
      stopCamTracks();
      setCamNotice(
        e?.name === 'NotAllowedError'
          ? 'Camera permission blocked. Click the lock/camera icon in your browser bar → Allow Camera, OR use "Upload Image" below.'
          : e?.name === 'NotFoundError'
            ? 'No camera device detected. Please connect a camera or tap "Upload Image" below.'
            : isInsecureHttp
              ? 'Phone/browser camera requires HTTPS or http://localhost. Over HTTP Wi-Fi, tap "Upload Image" below or open via HTTPS/localhost.'
              : `Could not start camera (${e?.message || 'error'}). Tap "Upload Image" below.`
      );
    }
  };

  const flipPhotoCam = () => {
    const nextFacing: 'user' | 'environment' = camFacing === 'user' ? 'environment' : 'user';
    if (camDevices.length > 1 && camDeviceId) {
      // Try finding labeled device for target facing, otherwise cycle to next videoinput device!
      const labeledTarget = camDevices.find((d) =>
        nextFacing === 'environment' ? /back|rear|environment/i.test(d.label) : /front|user|face/i.test(d.label)
      );
      const curIdx = camDevices.findIndex((d) => d.deviceId === camDeviceId);
      const fallbackNext = camDevices[(curIdx + 1) % camDevices.length];
      const chosen = labeledTarget && labeledTarget.deviceId !== camDeviceId ? labeledTarget : fallbackNext;
      void startPhotoCam(nextFacing, camSourceMode, chosen?.deviceId);
    } else {
      void startPhotoCam(nextFacing, camSourceMode);
    }
  };

  const compressToDataUrl = (source: any, srcW: number, srcH: number, mirrorHoriz = false): string => {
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
      if (mirrorHoriz) {
        ctx.save();
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(source, 0, 0, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(source, 0, 0, w, h);
      }
    }
    return out.toDataURL('image/jpeg', 0.82);
  };

  const snapPhoto = () => {
    const v = videoRef.current;
    if (!v || Platform.OS !== 'web') return;
    if (!v.videoWidth || !v.videoHeight || (typeof v.readyState === 'number' && v.readyState < 2)) {
      setCamNotice('Camera is still warming up — wait 1 second until live video appears, then tap Capture.');
      return;
    }
    // Mirror captured canvas ONLY when front camera ("user") is active; keep back camera unmirrored!
    const dataUrl = compressToDataUrl(v, v.videoWidth, v.videoHeight, camFacing === 'user');
    stopCamTracks();
    setCamCapturedUrl(dataUrl);
    setCamNotice(null);
  };

  const useCapturedPhoto = () => {
    if (!camCapturedUrl) return;
    setForm((cur) => ({ ...cur, photo_url: camCapturedUrl }));
    setToast('Photo attached — Live ID Card Preview updated!');
    closeCamModal();
  };

  const retakeCapturedPhoto = () => {
    setCamCapturedUrl(null);
    void startPhotoCam(camFacing, camSourceMode, camDeviceId ?? undefined);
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
      const qs = new URLSearchParams({ institutionId: activeInstitution.id, personType: 'ALL', status: statusFilter });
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
        if (cfgRes.config.student_id_prefix) setStudentPrefix(cfgRes.config.student_id_prefix);
        if (cfgRes.config.staff_id_prefix) setStaffPrefix(cfgRes.config.staff_id_prefix);
      }
      setCustomFields(cfgRes.customFields ?? []);
      setClassTeachers(cfgRes.classTeachers ?? []);
      setStudents(stRes.items ?? []);
      setGrades(stRes.grades ?? []);
      setDivisions(stRes.divisions ?? []);
      if (stRes.nextStudentSuffix) setNextStudentSuffix(stRes.nextStudentSuffix);
      if (stRes.nextStaffSuffix) setNextStaffSuffix(stRes.nextStaffSuffix);
      setForm((cur) => ({
        ...cur,
        id_suffix: cur.id_suffix || (personType === 'STAFF' ? stRes.nextStaffSuffix : stRes.nextStudentSuffix) || '101',
        roll_no: stRes.nextRollNo || cur.roll_no || '01'
      }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  }, [activeInstitution?.id, searchQ, gradeFilter, divFilter, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openStudentEditAfterVerify = (st: any) => {
    const pSplit = splitFullNameParts(st.full_name || '', 'three');
    const gSplit = splitFullNameParts(st.guardian_name || '', 'three');
    const dobParsed = normalizeDobToIso(st.date_of_birth || '');
    setEditingStudent(st);
    setEditForm({
      unique_id: st.unique_id || '',
      first_name: st.first_name || pSplit.first || '',
      middle_name: st.middle_name || pSplit.middle || '',
      last_name: st.last_name || pSplit.last || '',
      class_name: st.class_name || '',
      section: st.section || '',
      roll_no: st.roll_no || '',
      date_of_birth: dobParsed.iso || '',
      gender: (st.gender || '').toUpperCase(),
      blood_group: (st.blood_group || '').toUpperCase(),
      phone: extractIndianPhoneDigits(st.phone),
      guardian_first_name: st.guardian_first_name || gSplit.first || '',
      guardian_middle_name: st.guardian_middle_name || gSplit.middle || '',
      guardian_last_name: st.guardian_last_name || gSplit.last || '',
      guardian_phone: extractIndianPhoneDigits(st.guardian_phone)
    });
    setEditErr(null);
    setEditModalOpen(true);
  };

  const saveStudentEdit = async () => {
    if (!editingStudent) return;
    setEditErr(null);
    if (!editForm.first_name?.trim() || !editForm.last_name?.trim()) {
      setEditErr('Required (*): First Name and Last Name cannot be empty.');
      return;
    }
    if (editingStudent.person_type !== 'STAFF' && !editForm.class_name?.trim()) {
      setEditErr('Required (*): Grade / Class is required for students.');
      return;
    }
    let normalizedDob: string | null = null;
    if (editForm.date_of_birth?.trim()) {
      const dobRes = normalizeDobToIso(editForm.date_of_birth.trim());
      if (dobRes.error || !dobRes.iso) {
        setEditErr(dobRes.error || 'Date of Birth must be a valid past/today date in DD-MM-YYYY format.');
        return;
      }
      normalizedDob = dobRes.iso;
    }
    if (editForm.phone?.trim() && editForm.phone.replace(/\D/g, '').length !== 10) {
      setEditErr('Phone number must be exactly 10 digits (excluding +91).');
      return;
    }
    if (editForm.guardian_phone?.trim() && editForm.guardian_phone.replace(/\D/g, '').length !== 10) {
      setEditErr('Parent / Guardian Phone must be exactly 10 digits (excluding +91).');
      return;
    }

    setEditSaving(true);
    try {
      await apiRequest(`/api/v1/admissions/students/${editingStudent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          first_name: editForm.first_name.trim(),
          middle_name: editForm.middle_name?.trim() || null,
          last_name: editForm.last_name.trim(),
          class_name: editForm.class_name?.trim() || '',
          section: editForm.section?.trim() || null,
          date_of_birth: normalizedDob,
          gender: ['MALE', 'FEMALE', 'OTHER'].includes((editForm.gender || '').toUpperCase()) ? editForm.gender.toUpperCase() : null,
          blood_group: normalizeBloodGroup(editForm.blood_group),
          phone: editForm.phone?.trim() ? `+91-${editForm.phone.trim()}` : null,
          guardian_first_name: editForm.guardian_first_name?.trim() || null,
          guardian_middle_name: editForm.guardian_middle_name?.trim() || null,
          guardian_last_name: editForm.guardian_last_name?.trim() || null,
          guardian_phone: editForm.guardian_phone?.trim() ? `+91-${editForm.guardian_phone.trim()}` : null
        })
      });
      setToast(`Updated ${editForm.first_name.trim()} ${editForm.last_name.trim()}!`);
      setEditModalOpen(false);
      setEditingStudent(null);
      await loadAll();
    } catch (e: any) {
      setEditErr(e?.message || 'Could not save changes.');
    } finally {
      setEditSaving(false);
    }
  };

  const confirmDeactivateStudent = async (payload: { reason: string; notes: string; adminPassword: string }) => {
    if (!statusTarget) return;
    setStatusBusy(true);
    setStatusErr(null);
    try {
      await apiRequest(`/api/v1/admissions/students/${statusTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          is_active: false,
          reason: payload.reason,
          notes: payload.notes || null,
          admin_password: payload.adminPassword
        })
      });
      setToast(`${statusTarget.full_name} account deactivated (reason & audit logged).`);
      setStatusTarget(null);
      await loadAll();
    } catch (e: any) {
      setStatusErr(e?.message || 'Verification failed or could not deactivate student.');
    } finally {
      setStatusBusy(false);
    }
  };

  const confirmReactivateStudent = async () => {
    if (!statusTarget) return;
    setStatusBusy(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/admissions/students/${statusTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: true })
      });
      setToast(`${statusTarget.full_name} account reactivated.`);
      setStatusTarget(null);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || 'Failed to reactivate account.');
    } finally {
      setStatusBusy(false);
    }
  };

  const searchStudentsAutocomplete = useCallback(
    async (query: string): Promise<TypeaheadItem[]> => {
      if (!activeInstitution) return [];
      const res = await apiRequest<{ items: any[] }>(
        `/api/v1/admissions/students?institutionId=${encodeURIComponent(activeInstitution.id)}&personType=ALL&status=${statusFilter}&search=${encodeURIComponent(query)}`
      );
      return (res.items ?? []).map((st) => ({
        id: st.id,
        title: st.full_name,
        subtitle: `${st.unique_id}${st.roll_no ? ` · Roll #${st.roll_no}` : ''}${st.class_name ? ` · ${st.class_name}${st.section ? `-${st.section}` : ''}` : ''}`,
        badge: st.person_type === 'STAFF' ? 'Staff' : 'Student',
        raw: st
      }));
    },
    [activeInstitution?.id, statusFilter]
  );

  // Auto-generate next unique Roll No (locked / non-editable for Students) whenever Grade or Section changes
  const computeAutoRoll = useCallback(
    (gradeVal: string, secVal: string) => {
      const classStudents = students.filter(
        (s) =>
          s.person_type === 'STUDENT' &&
          String(s.class_name ?? '').toLowerCase() === gradeVal.trim().toLowerCase() &&
          String(s.section ?? '').toLowerCase() === secVal.trim().toLowerCase()
      );
      const maxNum = classStudents.reduce((acc, s) => {
        const n = Number(String(s.roll_no ?? '').replace(/\D/g, ''));
        return Number.isFinite(n) && n > acc ? n : acc;
      }, classStudents.length);
      return String(maxNum + 1).padStart(2, '0');
    },
    [students]
  );

  // Real-time backend sequential Roll No & SRN lookup whenever Class or Section changes
  useEffect(() => {
    if (!activeInstitution?.id || personType !== 'STUDENT') return;
    const cls = (form.class_name ?? '').trim();
    const sec = (form.section ?? '').trim();
    if (!cls) {
      setRollMeta(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        institutionId: activeInstitution.id,
        className: cls,
        section: sec
      });
      apiRequest<{
        currentCount: number;
        nextNumber: number;
        nextRollNo: string;
        nextStudentSuffix?: string;
      }>(`/api/v1/admissions/next-roll-number?${qs.toString()}`)
        .then((res) => {
          if (cancelled) return;
          setRollMeta({ currentCount: res.currentCount ?? 0, nextNumber: res.nextNumber ?? 1 });
          setForm((cur) => ({
            ...cur,
            roll_no: res.nextRollNo || cur.roll_no || '01',
            id_suffix: cur.id_suffix || res.nextStudentSuffix || cur.id_suffix
          }));
        })
        .catch(() => {
          if (cancelled) return;
          const fallbackRoll = computeAutoRoll(cls, sec);
          setForm((cur) => ({ ...cur, roll_no: fallbackRoll }));
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeInstitution?.id, personType, form.class_name, form.section, students.length, computeAutoRoll]);

  const activePrefix = (personType === 'STAFF' ? staffPrefix : studentPrefix).toUpperCase();
  const cleanIdSuffix = (form.id_suffix ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const composedUniqueId = cleanIdSuffix
    ? cleanIdSuffix.startsWith(activePrefix)
      ? cleanIdSuffix
      : `${activePrefix}${cleanIdSuffix}`
    : '';

  const srnDuplicate = useMemo(() => {
    if (!composedUniqueId) return null;
    return students.find((s) => String(s.unique_id ?? '').toUpperCase() === composedUniqueId) ?? null;
  }, [composedUniqueId, students]);

  const gradeOptions = useMemo(
    () => Array.from(new Set([...grades, ...extraClasses, 'VIII', 'IX', 'X', 'XI', 'XII'])).filter(Boolean).sort(),
    [grades, extraClasses]
  );

  const selectGradeAndAutoRoll = (nextGrade: string) => {
    const autoRoll = computeAutoRoll(nextGrade, form.section ?? '');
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
    if (!studentPrefix.trim() || !staffPrefix.trim()) {
      setErr('Student ID Prefix and Staff ID Prefix cannot be empty.');
      return;
    }
    setSavingCfg(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/institutions/${activeInstitution.id}/admission-config`, {
        method: 'PUT',
        body: JSON.stringify({
          columns,
          required_columns: requiredCols,
          include_sample_row: includeSampleRow,
          student_id_prefix: studentPrefix.trim().toUpperCase(),
          staff_id_prefix: staffPrefix.trim().toUpperCase()
        })
      });
      setToast('Admission form, ID prefixes & Excel format saved!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingCfg(false);
    }
  };

  const composedFullName = useMemo(
    () =>
      composeFullName(
        form.first_name,
        form.middle_name,
        form.last_name
      ) || form.full_name?.trim() || '',
    [form.first_name, form.middle_name, form.last_name, form.full_name]
  );

  const composedGuardianName = useMemo(
    () =>
      composeFullName(
        form.guardian_first_name,
        form.guardian_middle_name,
        form.guardian_last_name
      ) || form.guardian_name?.trim() || '',
    [form.guardian_first_name, form.guardian_middle_name, form.guardian_last_name, form.guardian_name]
  );

  const addStudent = async () => {
    if (!activeInstitution) return;
    setErr(null);
    const isStaff = personType === 'STAFF';
    if (!cleanIdSuffix || !form.first_name?.trim() || !form.last_name?.trim()) {
      setErr(`Required (*): Enter remaining ${isStaff ? 'Staff ID' : 'SRN'} number after "${activePrefix}", First Name, and Last Name.`);
      return;
    }
    if (!isStaff && !form.class_name?.trim()) {
      setErr('Required (*): Select a Grade / Class for student admission.');
      return;
    }
    if (srnDuplicate) {
      setErr(`${isStaff ? 'Staff ID' : 'SRN'} "${composedUniqueId}" is already assigned to ${srnDuplicate.full_name}. IDs cannot repeat.`);
      return;
    }
    let normalizedDob: string | null = null;
    if (form.date_of_birth?.trim()) {
      const dobRes = normalizeDobToIso(form.date_of_birth.trim());
      if (dobRes.error || !dobRes.iso) {
        setErr(dobRes.error || 'Date of Birth must be a valid past/today date in DD-MM-YYYY format.');
        return;
      }
      normalizedDob = dobRes.iso;
    }
    if (!isStaff && form.guardian_phone?.trim() && form.guardian_phone.replace(/\D/g, '').length !== 10) {
      setErr('Parent / Guardian Phone must be exactly 10 digits (excluding +91).');
      return;
    }
    if (form.phone?.trim() && form.phone.replace(/\D/g, '').length !== 10) {
      setErr(`${isStaff ? 'Staff' : 'Student'} Phone must be exactly 10 digits (excluding +91).`);
      return;
    }
    if (!isStaff && rollDuplicate) {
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
          person_type: personType,
          id_suffix: cleanIdSuffix,
          unique_id: composedUniqueId,
          roll_no: isStaff ? null : (form.roll_no?.trim() || null),
          first_name: form.first_name.trim(),
          middle_name: form.middle_name?.trim() || null,
          last_name: form.last_name.trim(),
          full_name: composedFullName,
          class_name: isStaff ? '' : form.class_name.trim(),
          section: isStaff ? '' : (form.section?.trim() || ''),
          date_of_birth: normalizedDob,
          gender: ['MALE', 'FEMALE', 'OTHER'].includes((form.gender || '').toUpperCase()) ? form.gender.toUpperCase() : null,
          blood_group: normalizeBloodGroup(form.blood_group),
          guardian_first_name: isStaff ? null : (form.guardian_first_name?.trim() || null),
          guardian_middle_name: isStaff ? null : (form.guardian_middle_name?.trim() || null),
          guardian_last_name: isStaff ? null : (form.guardian_last_name?.trim() || null),
          guardian_name: isStaff ? null : (composedGuardianName || null),
          guardian_phone: isStaff ? null : (form.guardian_phone?.trim() || null),
          phone: form.phone?.trim() || null,
          photo_url: form.photo_url || null,
          custom_data: { ...customData, admission_date: admDate, admission_time: admTime }
        })
      });
      setForm({
        id_suffix: '',
        unique_id: '',
        roll_no: isStaff ? '' : String(students.length + 2).padStart(2, '0'),
        first_name: '',
        middle_name: '',
        last_name: '',
        full_name: '',
        class_name: isStaff ? '' : form.class_name,
        section: isStaff ? '' : form.section,
        date_of_birth: '',
        gender: '',
        blood_group: '',
        guardian_first_name: '',
        guardian_middle_name: '',
        guardian_last_name: '',
        guardian_name: '',
        guardian_phone: '',
        phone: '',
        photo_url: ''
      });
      setToast(
        isStaff
          ? `Added Staff/Faculty ${res.student.full_name} (${res.student.unique_id})!`
          : res.student.assigned_teacher_name
            ? `Admitted ${res.student.full_name} (${res.student.unique_id}, Roll #${res.student.roll_no}) → Auto-assigned to Class Teacher ${res.student.assigned_teacher_name}!`
            : `Admitted ${res.student.full_name} (${res.student.unique_id}, Roll #${res.student.roll_no}) successfully!`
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
          { k: 'directory' as const, label: canCreateAdmission ? '1. Manual Admission & Directory' : '1. Admissions Directory', show: true },
          { k: 'format' as const, label: '2. Admission Form & Excel Setup', show: canEditFormat },
          { k: 'import' as const, label: '3. Import & Download', show: canCreateAdmission || canEditFormat || hasPermission('admissions.read') }
        ]
          .filter((t) => t.show)
          .map((t) => (
            <Pressable key={t.k} onPress={() => setTab(t.k)} style={[styles.tabPill, tab === t.k && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
              <Text style={{ fontWeight: '800', fontSize: 13, color: tab === t.k ? '#FFFFFF' : '#334155' }}>{t.label}</Text>
            </Pressable>
          ))}
      </ScrollView>

      {tab === 'directory' ? (
        <View style={{ gap: 14 }}>
          {canCreateAdmission ? (
          <Card>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Text style={[styles.secTitle, { marginBottom: 0 }]}>
                  {personType === 'STAFF' ? '+ Admit Staff / Faculty' : '+ Admit Student Manually'}
                </Text>
                <Pressable
                  onPress={() => {
                    setPersonType('STUDENT');
                    setForm((c) => ({ ...c, id_suffix: nextStudentSuffix || '101' }));
                  }}
                  style={[styles.chip, personType === 'STUDENT' && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '800', color: personType === 'STUDENT' ? '#FFFFFF' : '#334155' }}>🎓 Student</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setPersonType('STAFF');
                    setForm((c) => ({ ...c, id_suffix: nextStaffSuffix || '101', roll_no: '' }));
                  }}
                  style={[styles.chip, personType === 'STAFF' && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: '800', color: personType === 'STAFF' ? '#FFFFFF' : '#334155' }}>👩‍🏫 Staff / Faculty</Text>
                </Pressable>
              </View>
              {canEditFormat ? (
                <Button label={showAddField ? 'Close Field Builder' : '+ Add Custom Field'} variant="outline" onPress={() => setShowAddField((v) => !v)} />
              ) : null}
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
                    <Pressable onPress={() => setNfReq((v) => !v)} style={[styles.chip, nfReq && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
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

            {/* Grade / Class Dropdown (Students ONLY) */}
            {personType === 'STUDENT' ? (
              <>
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
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginBottom: 4 }}>
                  Quick Division / Section (Updates Roll No immediately)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8, alignItems: 'center' }}>
                  {Array.from(new Set(['A', 'B', 'C', 'D', ...divisions])).filter(Boolean).map((sec) => {
                    const active = (form.section ?? '').trim().toUpperCase() === sec.toUpperCase();
                    return (
                      <Pressable
                        key={`sec-${sec}`}
                        onPress={() => {
                          const nextRoll = computeAutoRoll(form.class_name ?? '', sec);
                          setForm((cur) => ({ ...cur, section: sec, roll_no: nextRoll }));
                        }}
                        style={[styles.chip, active && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                          {sec}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            {/* Prefix + Remaining ID Suffix (Strictly unique!) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 8, alignItems: 'flex-start' }}>
              <View style={{ flex: 1.4, minWidth: 250 }}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 4 }}>
                  {personType === 'STAFF' ? 'Staff / Faculty ID *' : 'SRN / Student ID *'}{' '}
                  <Text style={{ fontSize: 11, color: '#64748B', fontWeight: '600' }}>(Prefix set by Admin — enter remaining digits)</Text>
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: srnDuplicate ? '#DC2626' : '#CBD5E1', borderRadius: 8, overflow: 'hidden', backgroundColor: '#FFFFFF' }}>
                  <View style={{ backgroundColor: '#0F2747', paddingHorizontal: 11, paddingVertical: 10 }}>
                    <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 13 }}>{activePrefix}</Text>
                  </View>
                  <TextInput
                    value={form.id_suffix ?? ''}
                    onChangeText={(v) => setForm((cur) => ({ ...cur, id_suffix: v.toUpperCase().replace(/[^A-Z0-9-]/g, '') }))}
                    placeholder="Remaining no. (e.g. 101)"
                    placeholderTextColor="#94A3B8"
                    style={{ flex: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, fontWeight: '700', color: '#0F172A', minWidth: 100 }}
                  />
                </View>
                <Text style={{ fontSize: 11, marginTop: 3, fontWeight: '700', color: srnDuplicate ? '#DC2626' : '#0D9488' }}>
                  {srnDuplicate
                    ? `Duplicate! "${composedUniqueId}" is already used by ${srnDuplicate.full_name}.`
                    : composedUniqueId
                      ? `Full ID Preview: ${composedUniqueId} (Unique)`
                      : `Enter remaining number after "${activePrefix}"`}
                </Text>
              </View>

              {/* Locked Auto-Generated Roll No for Students ONLY (NO Roll No for Staff!) */}
              {personType === 'STUDENT' ? (
                <View style={{ flex: 0.9, minWidth: 185 }}>
                  <FormField
                    label="Roll No (Auto-generated · Locked)"
                    editable={false}
                    value={form.roll_no ?? '01'}
                    onChangeText={() => {}}
                    helper={
                      form.class_name?.trim() && rollMeta
                        ? `${rollMeta.currentCount} student(s) in ${form.class_name}${form.section ? `-${form.section}` : ''} → Next Roll #${rollMeta.nextNumber}`
                        : 'Select Class & Division to auto-assign next sequential Roll No'
                    }
                  />
                </View>
              ) : null}
            </View>

            {/* Dynamic fields grid (excluding unique_id, roll_no, class_name, photo_url handled cleanly above/below; Staff hides guardian/section) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {columns
                .filter((c) => {
                  if (c === 'class_name' || c === 'photo_url' || c === 'unique_id' || c === 'roll_no') return false;
                  if (personType === 'STAFF' && (c === 'section' || c === 'guardian_name' || c === 'guardian_phone')) return false;
                  return true;
                })
                .map((colKey) => {
                  if (colKey === 'full_name') {
                    return (
                      <React.Fragment key={colKey}>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label={personType === 'STAFF' ? 'Staff First Name' : 'First Name'}
                            required
                            value={form.first_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, first_name: v }))}
                            placeholder="First name"
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label={personType === 'STAFF' ? 'Staff Middle Name' : 'Middle Name'}
                            value={form.middle_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, middle_name: v }))}
                            placeholder="Optional"
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label={personType === 'STAFF' ? 'Staff Last Name' : 'Last Name'}
                            required
                            value={form.last_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, last_name: v }))}
                            placeholder="Last name"
                          />
                        </View>
                      </React.Fragment>
                    );
                  }
                  if (colKey === 'guardian_name') {
                    return (
                      <React.Fragment key={colKey}>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label="Parent / Guardian First Name"
                            required={requiredCols.includes('guardian_name')}
                            value={form.guardian_first_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, guardian_first_name: v }))}
                            placeholder="First name"
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label="Parent Middle Name"
                            value={form.guardian_middle_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, guardian_middle_name: v }))}
                            placeholder="Optional"
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 185 }}>
                          <FormField
                            label="Parent / Guardian Last Name"
                            required={requiredCols.includes('guardian_name')}
                            value={form.guardian_last_name ?? ''}
                            onChangeText={(v) => setForm((cur) => ({ ...cur, guardian_last_name: v }))}
                            placeholder="Last name"
                          />
                        </View>
                      </React.Fragment>
                    );
                  }
                  if (colKey === 'date_of_birth') {
                    return (
                      <View key={colKey} style={{ flex: 1, minWidth: 205 }}>
                        <CalendarDatePickerField
                          label={requiredCols.includes('date_of_birth') ? 'Date of Birth (DD-MM-YYYY) *' : 'Date of Birth (DD-MM-YYYY)'}
                          value={form.date_of_birth ?? ''}
                          onChange={(v) => setForm((cur) => ({ ...cur, date_of_birth: v }))}
                          displayFormat="dd-mm-yyyy"
                          minYear={1940}
                          maxYear={new Date().getFullYear()}
                          maxDate={getTodayISO()}
                          allowManualTyping
                          placeholder="DD-MM-YYYY"
                        />
                      </View>
                    );
                  }
                  if (colKey === 'gender') {
                    return (
                      <View key={colKey} style={{ flex: 1, minWidth: 185 }}>
                        <SelectField
                          label={labelFor(colKey)}
                          required={requiredCols.includes(colKey)}
                          value={(form.gender ?? '').toUpperCase()}
                          placeholder="Select Gender"
                          options={[...GENDER_OPTIONS]}
                          onChangeValue={(v) => setForm((cur) => ({ ...cur, gender: v }))}
                        />
                      </View>
                    );
                  }
                  if (colKey === 'blood_group') {
                    return (
                      <View key={colKey} style={{ flex: 1, minWidth: 185 }}>
                        <SelectField
                          label={labelFor(colKey)}
                          required={requiredCols.includes(colKey)}
                          value={(form.blood_group ?? '').toUpperCase()}
                          placeholder="Select Blood Group"
                          options={[...BLOOD_GROUP_OPTIONS]}
                          onChangeValue={(v) => setForm((cur) => ({ ...cur, blood_group: v }))}
                        />
                      </View>
                    );
                  }
                  return (
                    <View key={colKey} style={{ flex: 1, minWidth: 185 }}>
                      {colKey === 'phone' || colKey === 'guardian_phone' ? (
                        <PhoneField
                          label={personType === 'STAFF' && colKey === 'phone' ? 'Staff Phone' : labelFor(colKey)}
                          required={requiredCols.includes(colKey)}
                          value={form[colKey] ?? ''}
                          onChangeDigits={(d) => setForm((cur) => ({ ...cur, [colKey]: d }))}
                        />
                      ) : (
                        <FormField
                          label={labelFor(colKey)}
                          required={requiredCols.includes(colKey)}
                          value={form[colKey] ?? ''}
                          onChangeText={(v) => {
                            if (colKey === 'section' && personType === 'STUDENT' && form.class_name) {
                              setForm((cur) => ({ ...cur, section: v, roll_no: computeAutoRoll(cur.class_name, v) }));
                            } else {
                              setForm((cur) => ({ ...cur, [colKey]: v }));
                            }
                          }}
                          placeholder={colKey === 'section' ? 'e.g. A, B' : ''}
                        />
                      )}
                    </View>
                  );
                })}
            </View>

            {/* Camera Capture + Live ID Card Photo Preview */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginVertical: 10, padding: 12, borderRadius: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' }}>
              <View style={{ flex: 1, minWidth: 200, gap: 8 }}>
                <Text style={{ fontWeight: '800', color: '#0F2747', fontSize: 13.5 }}>
                  📸 {personType === 'STAFF' ? 'Staff' : 'Student'} Photo (Camera Capture / Upload)
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button label="📷 Live Camera" variant="accent" onPress={() => void startPhotoCam('user', 'desktop')} />
                  <Button label="📱 Snap Photo (Phone Cam)" variant="primary" onPress={() => void startPhotoCam('environment', 'phone')} />
                  {Platform.OS === 'web' ? (
                    <>
                      <input ref={photoUploadRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoFile} />
                      <input ref={photoCaptureUserRef} type="file" accept="image/*" capture="user" style={{ display: 'none' }} onChange={handlePhotoFile} />
                      <input ref={photoCaptureEnvRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoFile} />
                      <Button label="Upload Image" variant="outline" onPress={() => photoUploadRef.current?.click?.()} />
                      {form.photo_url ? (
                        <Button label="Clear Photo" variant="outline" onPress={() => setForm((cur) => ({ ...cur, photo_url: '' }))} />
                      ) : null}
                      {isInsecureHttp ? (
                        <>
                          <Button
                            label="🔒 Enable Live Camera (HTTPS :8443)"
                            variant="accent"
                            onPress={() => {
                              if (typeof window !== 'undefined') {
                                window.location.href = `https://${window.location.hostname}:8443${window.location.pathname}${window.location.search}`;
                              }
                            }}
                          />
                          <Button
                            label="Open on localhost"
                            variant="outline"
                            onPress={() => {
                              if (typeof window !== 'undefined') {
                                const nextUrl = `${window.location.protocol}//localhost${window.location.port ? `:${window.location.port}` : ''}${window.location.pathname}${window.location.search}`;
                                window.location.href = nextUrl;
                              }
                            }}
                          />
                        </>
                      ) : null}
                    </>
                  ) : null}
                </View>
                {camNotice && !camOpen ? (
                  <View style={{ padding: 9, borderRadius: 8, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5' }}>
                    <Text style={{ fontSize: 11.5, color: '#991B1B', fontWeight: '700' }}>{camNotice}</Text>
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
                        alt: form.full_name || 'Photo',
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
                    <Text style={{ fontWeight: '900', fontSize: 12, color: '#0F2747' }} numberOfLines={1}>{composedFullName || (personType === 'STAFF' ? 'Staff Name' : 'Student Name')}</Text>
                    <Text style={{ fontSize: 10, color: '#475569' }} numberOfLines={1}>{personType === 'STAFF' ? 'ID' : 'SRN'}: {composedUniqueId || '—'}</Text>
                    <Text style={{ fontSize: 10, color: '#475569' }} numberOfLines={1}>
                      {personType === 'STAFF'
                        ? 'STAFF / FACULTY'
                        : `Roll: ${form.roll_no || '01'} · ${form.class_name || '—'}${form.section ? `-${form.section}` : ''}`}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {personType === 'STUDENT' && form.class_name?.trim() ? (
              <View style={{ padding: 10, borderRadius: 8, marginBottom: 10, backgroundColor: matchedTeacher ? '#F0FDFA' : '#F8FAFC', borderWidth: 1, borderColor: matchedTeacher ? '#0D9488' : '#CBD5E1' }}>
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: matchedTeacher ? '#0F766E' : '#475569' }}>
                  {matchedTeacher
                    ? `✓ Auto-Assigned Class Teacher: ${matchedTeacher.full_name}`
                    : `No Class Teacher assigned for ${form.class_name}${form.section ? `-${form.section}` : ''} yet — assign one in Staff Logins anytime.`}
                </Text>
              </View>
            ) : null}
            <Button label={personType === 'STAFF' ? 'Admit Staff / Faculty' : 'Admit Student & Auto-Assign Teacher'} variant="accent" loading={savingStudent} onPress={addStudent} />
          </Card>
          ) : null}

          <Card style={{ overflow: 'visible' as any }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>Students &amp; Records Directory ({students.length})</Text>
              <Button label="Download Roster CSV" variant="outline" onPress={() => downloadCsvFile('export', 'student-admissions-roster.csv')} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 10, alignItems: 'flex-end', position: 'relative', zIndex: 100, overflow: 'visible' as any }}>
              <View style={{ flex: 1, minWidth: 240 }}>
                <TypeaheadSearch
                  label="Search Students & Records (Autocomplete)"
                  value={searchQ}
                  onChangeText={setSearchQ}
                  onFetch={searchStudentsAutocomplete}
                  onSelect={(item) => setSearchQ(item.title)}
                  onSubmitQuery={(q) => setSearchQ(q)}
                  placeholder="Type Student Name, SRN, or Roll No..."
                />
              </View>
              {(['ALL', 'ACTIVE', 'INACTIVE'] as const).map((stOpt) => (
                <Pressable
                  key={`st-${stOpt}`}
                  onPress={() => setStatusFilter(stOpt)}
                  style={[styles.chip, statusFilter === stOpt && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontSize: 11.5, fontWeight: '700', color: statusFilter === stOpt ? '#FFFFFF' : '#334155' }}>
                    {stOpt === 'ALL' ? 'All Status' : stOpt === 'ACTIVE' ? 'Active' : 'Deactivated'}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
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
              <Text style={{ color: '#64748B', fontSize: 13 }}>No records match your filters yet.</Text>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View style={{ minWidth: 920, width: '100%' }}>
                  <View style={styles.thead}>
                    <Text style={[styles.th, { width: 205 }]}>STUDENT / NAME</Text>
                    <Text style={[styles.th, { width: 125 }]}>SRN / ROLL NO</Text>
                    <Text style={[styles.th, { width: 155 }]}>CLASS &amp; TEACHER</Text>
                    <Text style={[styles.th, { width: 145 }]}>CONTACT</Text>
                    <Text style={[styles.th, { width: 100 }]}>STATUS</Text>
                    <Text style={[styles.th, { flex: 1, minWidth: 190, textAlign: 'right' }]}>ACTIONS</Text>
                  </View>
                  {students.map((st) => {
                    const activeAcc = st.is_active !== false;
                    return (
                      <View key={st.id} style={styles.tr}>
                        <View style={{ width: 205, flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 8 }}>
                          {st.photo_url && /^(https?:\/\/|\/|data:image\/)/i.test(String(st.photo_url)) ? (
                            Platform.OS === 'web' ? (
                              React.createElement('img', {
                                src: st.photo_url,
                                alt: st.full_name,
                                style: { width: 34, height: 38, borderRadius: 6, objectFit: 'cover', display: 'block', backgroundColor: '#E2E8F0', flexShrink: 0 }
                              })
                            ) : (
                              <Image source={{ uri: st.photo_url }} style={{ width: 34, height: 38, borderRadius: 6 }} />
                            )
                          ) : (
                            <View style={{ width: 34, height: 38, borderRadius: 6, backgroundColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' }}>
                              <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>
                                {(st.full_name || 'S').slice(0, 2).toUpperCase()}
                              </Text>
                            </View>
                          )}
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ fontWeight: '800', color: '#0F2747' }} numberOfLines={1}>{st.full_name}</Text>
                            <Text style={{ fontSize: 11.5, color: '#64748B' }} numberOfLines={1}>
                              {st.person_type === 'STAFF' ? 'Staff' : 'Student'}{st.gender ? ` · ${st.gender}` : ''}
                            </Text>
                          </View>
                        </View>
                        <View style={{ width: 125, paddingRight: 8 }}>
                          <Text style={{ fontWeight: '700', color: '#0F172A', fontSize: 12.5 }}>{st.unique_id}</Text>
                          <Text style={{ fontSize: 11.5, color: '#64748B' }}>{st.roll_no ? `Roll #${st.roll_no}` : '—'}</Text>
                        </View>
                        <View style={{ width: 155, paddingRight: 8 }}>
                          <Text style={{ fontWeight: '700', color: '#0F172A', fontSize: 12.5 }}>
                            {st.class_name || '—'}{st.section ? `-${st.section}` : ''}
                          </Text>
                          <Text style={{ fontSize: 11.5, color: st.assigned_teacher_name ? '#0F766E' : '#64748B' }} numberOfLines={1}>
                            {st.assigned_teacher_name ? `Teacher: ${st.assigned_teacher_name}` : 'Unassigned'}
                          </Text>
                        </View>
                        <View style={{ width: 145, paddingRight: 8 }}>
                          <Text style={{ fontSize: 12, color: '#334155' }} numberOfLines={1}>
                            {st.guardian_phone || st.phone || '—'}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#64748B' }} numberOfLines={1}>
                            {st.guardian_name || '—'}
                          </Text>
                        </View>
                        <View style={{ width: 100, paddingRight: 8 }}>
                          <Badge label={activeAcc ? 'Active' : 'Deactivated'} color={activeAcc ? '#16A34A' : '#DC2626'} />
                        </View>
                        <View style={{ flex: 1, minWidth: 190, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
                          {st.person_type !== 'STAFF' ? (
                            <Button
                              label="Logs"
                              variant="outline"
                              onPress={() =>
                                router.push(`${tenantSlugPrefix}/reports?tab=student-logs&studentId=${encodeURIComponent(st.id)}` as any)
                              }
                            />
                          ) : null}
                          {canCreateAdmission || canEditFormat ? (
                            <>
                              <Button label="Edit" variant="outline" onPress={() => setVerifyEditTarget(st)} />
                              <Button
                                label={activeAcc ? 'Deactivate' : 'Reactivate'}
                                variant={activeAcc ? 'danger' : 'accent'}
                                onPress={() => {
                                  setStatusErr(null);
                                  setStatusTarget(st);
                                }}
                              />
                            </>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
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
                    <Pressable onPress={() => setNfReq((v) => !v)} style={[styles.chip, nfReq && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: nfReq ? '#FFFFFF' : '#334155' }}>{nfReq ? '* Required' : 'Optional'}</Text>
                    </Pressable>
                  </View>
                  <View style={{ marginBottom: 10 }}><Button label="Add Column" variant="accent" loading={addingField} onPress={addCustomAdmissionField} /></View>
                </View>
              </View>
            ) : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14, padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1' }}>
              <View style={{ flex: 1, minWidth: 200 }}>
                <FormField
                  label="Student SRN Prefix Format *"
                  value={studentPrefix}
                  onChangeText={(v) => setStudentPrefix(v.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
                  placeholder="e.g. SRN2026"
                  helper="Students enter only remaining numbers after this prefix."
                />
              </View>
              <View style={{ flex: 1, minWidth: 200 }}>
                <FormField
                  label="Staff / Faculty ID Prefix Format *"
                  value={staffPrefix}
                  onChangeText={(v) => setStaffPrefix(v.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
                  placeholder="e.g. EMP2026"
                  helper="Faculty/Staff get IDs only (no Roll No)."
                />
              </View>
            </View>

            {allAvailableFields.map((f) => {
              const inc = columns.includes(f.key);
              const req = requiredCols.includes(f.key);
              return (
                <View key={f.key} style={styles.row}>
                  <Text style={{ flex: 1, fontWeight: '700', color: '#0F172A' }}>{f.label} <Text style={{ color: '#64748B', fontSize: 11 }}>({f.key})</Text></Text>
                  <Button label={inc ? '✓ Included' : '+ Include'} variant={inc ? 'accent' : 'outline'} onPress={() => setColumns((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))} />
                  {inc ? (
                    <Button label={req ? '* Required' : 'Optional'} variant={req ? 'primary' : 'outline'} onPress={() => setRequiredCols((cur) => (cur.includes(f.key) ? cur.filter((x) => x !== f.key) : [...cur, f.key]))} />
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
              {canEditFormat ? (
                <Button label="⬇ Download Blank Template" variant="outline" onPress={() => downloadCsvFile('template', 'student-admission-template.csv')} />
              ) : null}
              <Button label="⬇ Download Saved Students" variant="outline" onPress={() => downloadCsvFile('export', 'student-admissions-roster.csv')} />
            </View>
            {canCreateAdmission || canEditFormat ? (
              <>
                {Platform.OS === 'web' ? (
                  // @ts-ignore web-only file input
                  <input ref={fileRef} type="file" accept=".csv,.xlsx" onChange={(e: any) => setFileObj(e.target.files?.[0] ?? null)} style={{ marginBottom: 12 }} />
                ) : null}
                <Button label="Import Students & Auto-Assign Class Teachers" variant="accent" loading={importing} onPress={runImport} />
                {importRes ? <Banner tone="success" message={`Imported ${importRes.imported_count} / ${importRes.total_rows} row(s). Auto-assigned ${importRes.auto_assigned_teachers} to existing Class Teachers.`} /> : null}
              </>
            ) : null}
          </Card>
        </View>
      ) : null}

      {/* Mobile-First In-Page Camera Capture Modal (Front & Back Camera) */}
      <Modal visible={camOpen} transparent animationType="fade" onRequestClose={closeCamModal}>
        <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.78)', justifyContent: 'center', alignItems: 'center', padding: 14 }}>
          <View style={{ width: '100%', maxWidth: 460, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 12, borderWidth: 1.5, borderColor: '#0D9488' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: '#0F2747' }}>
                  {camSourceMode === 'phone' ? '📱 Phone Camera Capture' : '📷 Live Camera Capture'}
                </Text>
                <Text style={{ fontSize: 11.5, color: '#64748B' }}>
                  Active Lens: {camFacing === 'environment' ? 'Back / Rear (unmirrored)' : 'Front / Selfie (mirrored)'}
                </Text>
              </View>
              <Button label="Cancel" variant="outline" onPress={closeCamModal} />
            </View>

            {camNotice ? (
              <View style={{ padding: 12, borderRadius: 10, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FCA5A5', gap: 8 }}>
                <Text style={{ fontSize: 12.5, color: '#991B1B', fontWeight: '700', lineHeight: 18 }}>{camNotice}</Text>
                  {Platform.OS === 'web' ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {isMobileBrowser ? (
                      <Button
                        label="📱 Snap with Phone Camera"
                        variant="accent"
                        onPress={() => {
                          closeCamModal();
                          (camFacing === 'environment' ? photoCaptureEnvRef : photoCaptureUserRef).current?.click?.();
                        }}
                      />
                    ) : null}
                    <Button
                      label="Upload Image Fallback"
                      variant="primary"
                      onPress={() => {
                        closeCamModal();
                        photoUploadRef.current?.click?.();
                      }}
                    />
                    {isInsecureHttp ? (
                      <>
                        <Button
                          label="🔒 Enable Live Camera (HTTPS :8443)"
                          variant="accent"
                          onPress={() => {
                            if (typeof window !== 'undefined') {
                              window.location.href = `https://${window.location.hostname}:8443${window.location.pathname}${window.location.search}`;
                            }
                          }}
                        />
                        <Button
                          label="Open on localhost"
                          variant="outline"
                          onPress={() => {
                            if (typeof window !== 'undefined') {
                              const nextUrl = `${window.location.protocol}//localhost${window.location.port ? `:${window.location.port}` : ''}${window.location.pathname}${window.location.search}`;
                              window.location.href = nextUrl;
                            }
                          }}
                        />
                      </>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : camCapturedUrl ? (
              <>
                <View style={{ borderRadius: 12, overflow: 'hidden', borderWidth: 2, borderColor: '#16A34A', backgroundColor: '#0F172A', alignItems: 'center' }}>
                  {Platform.OS === 'web'
                    ? React.createElement('img', {
                        src: camCapturedUrl,
                        alt: 'Captured photo preview',
                        style: { width: '100%', maxHeight: 340, objectFit: 'contain', display: 'block' }
                      })
                    : null}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                  <Button label="↺ Retake" variant="outline" onPress={retakeCapturedPhoto} />
                  <Button label="✓ Use Photo" variant="accent" onPress={useCapturedPhoto} />
                </View>
              </>
            ) : Platform.OS === 'web' ? (
              <>
                <View style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: '#000000', borderWidth: 2, borderColor: '#0F2747' }}>
                  {React.createElement('video', {
                    ref: videoRef,
                    autoPlay: true,
                    playsInline: true,
                    muted: true,
                    style: {
                      width: '100%',
                      maxHeight: 340,
                      minHeight: 220,
                      objectFit: 'cover',
                      display: 'block',
                      transform: camFacing === 'user' ? 'scaleX(-1)' : 'none'
                    }
                  })}
                  {React.createElement('canvas', { ref: canvasRef, style: { display: 'none' } })}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
                  <Button
                    label={`↺ Flip (${camFacing === 'environment' ? 'Use Front' : 'Use Back'})`}
                    variant="outline"
                    onPress={flipPhotoCam}
                  />
                  <Button label="📸 Capture" variant="accent" onPress={snapPhoto} />
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>

      <AdminPasswordVerifyModal
        visible={Boolean(verifyEditTarget)}
        targetLabel={verifyEditTarget ? `${verifyEditTarget.full_name} (${verifyEditTarget.unique_id})` : undefined}
        onCancel={() => setVerifyEditTarget(null)}
        onVerified={() => {
          const target = verifyEditTarget;
          setVerifyEditTarget(null);
          if (target) openStudentEditAfterVerify(target);
        }}
      />

      <DeactivateAccountModal
        visible={Boolean(statusTarget && statusTarget.is_active !== false)}
        entityLabel={statusTarget?.person_type === 'STAFF' ? 'Staff Account' : 'Student Account'}
        targetName={statusTarget ? `${statusTarget.full_name} (${statusTarget.unique_id})` : undefined}
        busy={statusBusy}
        serverError={statusErr}
        onCancel={() => {
          setStatusTarget(null);
          setStatusErr(null);
        }}
        onConfirm={confirmDeactivateStudent}
      />

      <ConfirmActionModal
        visible={Boolean(statusTarget && statusTarget.is_active === false)}
        title="Reactivate Account"
        message={`Are you sure you want to reactivate ${statusTarget?.full_name}'s account? They will regain attendance and portal access.`}
        confirmLabel="Reactivate"
        confirmVariant="accent"
        busy={statusBusy}
        onCancel={() => setStatusTarget(null)}
        onConfirm={() => void confirmReactivateStudent()}
      />

      <Modal visible={editModalOpen} transparent animationType="fade" onRequestClose={() => setEditModalOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.58)', justifyContent: 'center', alignItems: 'center', padding: 14 }} onPress={() => setEditModalOpen(false)}>
          <Pressable style={{ width: '100%', maxWidth: 720, maxHeight: '92%', backgroundColor: '#FFFFFF', borderRadius: 14, overflow: 'hidden', borderWidth: 1, borderColor: '#CBD5E1' }} onPress={() => {}}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: '#0F2747' }}>
                Edit {editingStudent?.person_type === 'STAFF' ? 'Staff' : 'Student'} — {editingStudent?.unique_id}
              </Text>
              <Button label="Cancel" variant="outline" onPress={() => setEditModalOpen(false)} />
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 18, gap: 10 }}>
              {editErr ? <Banner message={editErr} tone="error" /> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 170 }}>
                  <FormField
                    label="SRN / ID (Locked)"
                    value={editForm.unique_id ?? ''}
                    editable={false}
                    helper="Auto-generated ID cannot be changed."
                  />
                </View>
                {editingStudent?.person_type !== 'STAFF' ? (
                  <>
                    <View style={{ flex: 1, minWidth: 140 }}>
                      <FormField label="Class / Grade" required value={editForm.class_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, class_name: v }))} />
                    </View>
                    <View style={{ flex: 1, minWidth: 120 }}>
                      <FormField label="Division / Section" value={editForm.section ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, section: v }))} />
                    </View>
                    <View style={{ flex: 0.8, minWidth: 110 }}>
                      <FormField label="Roll No (Locked)" value={editForm.roll_no ?? ''} editable={false} />
                    </View>
                  </>
                ) : null}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 170 }}>
                  <FormField label="First Name" required value={editForm.first_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, first_name: v }))} />
                </View>
                <View style={{ flex: 1, minWidth: 160 }}>
                  <FormField label="Middle Name" value={editForm.middle_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, middle_name: v }))} />
                </View>
                <View style={{ flex: 1, minWidth: 170 }}>
                  <FormField label="Last Name" required value={editForm.last_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, last_name: v }))} />
                </View>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 170 }}>
                  <SelectField label="Gender" value={editForm.gender ?? ''} placeholder="Select Gender" options={[...GENDER_OPTIONS]} onChangeValue={(v) => setEditForm((c) => ({ ...c, gender: v }))} />
                </View>
                <View style={{ flex: 1, minWidth: 170 }}>
                  <SelectField label="Blood Group" value={editForm.blood_group ?? ''} placeholder="Select Blood Group" options={[...BLOOD_GROUP_OPTIONS]} onChangeValue={(v) => setEditForm((c) => ({ ...c, blood_group: v }))} />
                </View>
                <View style={{ flex: 1, minWidth: 190 }}>
                  <CalendarDatePickerField
                    label="Date of Birth (DD-MM-YYYY)"
                    value={editForm.date_of_birth ?? ''}
                    onChange={(v) => setEditForm((c) => ({ ...c, date_of_birth: v }))}
                    displayFormat="dd-mm-yyyy"
                    minYear={1940}
                    maxYear={new Date().getFullYear()}
                    maxDate={getTodayISO()}
                    allowManualTyping
                    placeholder="DD-MM-YYYY"
                  />
                </View>
              </View>
              <PhoneField label="Student / Contact Phone" value={editForm.phone ?? ''} onChangeDigits={(d) => setEditForm((c) => ({ ...c, phone: d }))} />
              {editingStudent?.person_type !== 'STAFF' ? (
                <>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 170 }}>
                      <FormField label="Parent First Name" value={editForm.guardian_first_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, guardian_first_name: v }))} />
                    </View>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <FormField label="Parent Middle Name" value={editForm.guardian_middle_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, guardian_middle_name: v }))} />
                    </View>
                    <View style={{ flex: 1, minWidth: 170 }}>
                      <FormField label="Parent Last Name" value={editForm.guardian_last_name ?? ''} onChangeText={(v) => setEditForm((c) => ({ ...c, guardian_last_name: v }))} />
                    </View>
                  </View>
                  <PhoneField label="Parent / Guardian Phone" value={editForm.guardian_phone ?? ''} onChangeDigits={(d) => setEditForm((c) => ({ ...c, guardian_phone: d }))} />
                </>
              ) : null}
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 8 }}>
                <Button label="Cancel" variant="outline" onPress={() => setEditModalOpen(false)} />
                <Button label="Save Changes" variant="primary" loading={editSaving} onPress={() => void saveStudentEdit()} />
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 16, fontWeight: '800', color: '#0F2747', marginBottom: 10 },
  tabPill: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  thead: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 10, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  th: { fontSize: 11, fontWeight: '800', color: '#64748B', letterSpacing: 0.5 },
  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderColor: '#E2E8F0' }
});
