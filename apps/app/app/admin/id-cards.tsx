import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  applyFieldRule,
  BLOOD_GROUP_OPTIONS,
  CARD_CATEGORY_META,
  CARD_ISSUE_REASONS,
  composeFullName,
  DEFAULT_NORMALIZATION_RULES,
  DEFAULT_SRN_FORMAT,
  DEFAULT_TEMP_PASS_REASONS,
  deriveSrnPatternFromExample,
  EXPORT_COLUMN_OPTIONS,
  extractPrefixAndDigits,
  formatIssueReasonLabel,
  GENDER_OPTIONS,
  getEffectiveFieldRule,
  normalizeBloodGroup,
  normalizeDobToIso,
  resolveCardDimensions,
  splitFullNameParts,
  summarizeFieldRule,
  type CardCategory,
  type FieldFormatRule,
  type FieldSpaceMode,
  type NormalizationRules,
  type SrnFormatRule,
  type TextCaseMode
} from '@campus/shared';
import { API_BASE_URL, apiRequest } from '@/api/client';
import { AdminPasswordVerifyModal } from '@/components/AdminPasswordVerifyModal';
import { AppShell } from '@/components/AppShell';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { getTodayISO } from '@/components/ClockTimePicker';
import { ConfirmActionModal } from '@/components/ConfirmActionModal';
import { DeactivateAccountModal } from '@/components/DeactivateAccountModal';
import { PhoneField } from '@/components/PhoneField';
import {
  CardDesignerPanel,
  createDefaultTemplate,
  DEFAULT_CARD_DESIGN,
  getCardTemplateValidationErrors,
  type CardTemplateState,
  type CustomFieldDef
} from '@/components/CardDesignerPanel';
import { TempPassHub } from '@/components/TempPassHub';
import { Badge, Banner, Button, Card, FormField, LoadingView, NumberField, SelectField, Toast } from '@/components/ui';
import { useAuth } from '@/state/AuthContext';
import { useTheme } from '@/theme/ThemeContext';
import { plural } from '@/utils/format';

type TabKey = 'designer' | 'excel_setup' | 'import_qr' | 'temp';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'designer', label: '1. Card Designer & Preview' },
  { key: 'excel_setup', label: '2. Excel Format Setup' },
  { key: 'import_qr', label: '3. Import & Issue QRs' },
  { key: 'temp', label: '4. Temp / 1-Day Passes' }
];

const DEFAULT_STUDENT_COLS = ['unique_id', 'full_name', 'class_name', 'section', 'blood_group', 'guardian_name', 'guardian_phone', 'photo_url'];
const DEFAULT_STAFF_COLS = ['unique_id', 'full_name', 'class_name', 'blood_group', 'phone', 'guardian_phone', 'photo_url'];
const STD_MIRROR_KEYS = new Set([
  'srn', 'unique_id', 'student_id', 'employee_id', 'full_name', 'class_name', 'section',
  'class_section', 'gender', 'date_of_birth', 'blood_group', 'phone', 'guardian_name',
  'guardian_phone', 'parent_phone', 'photo_url', 'person_type', 'valid_until', 'qr'
]);

const colLetter = (idx: number): string => {
  let n = idx;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
};

const sampleForCol = (
  key: string,
  type: 'STUDENT' | 'STAFF',
  excelCfg?: { field_rules?: Record<string, Partial<FieldFormatRule>>; srn_format?: Partial<SrnFormatRule>; normalization?: Partial<NormalizationRules> }
): string => {
  const rule = getEffectiveFieldRule(key, excelCfg);
  if (rule.example.trim()) {
    return applyFieldRule(key, rule.example.trim(), excelCfg).value;
  }
  const base =
    key === 'unique_id' ? (type === 'STAFF' ? 'EMP2026001' : '02FE23BCS127') :
    key === 'full_name' ? (type === 'STAFF' ? 'Dr. Ramesh Rao' : 'Aarav Sharma') :
    key === 'person_type' ? type :
    key === 'class_name' ? (type === 'STAFF' ? 'Science Dept' : 'CSE') :
    key === 'section' ? 'A' :
    key === 'gender' ? 'MALE' :
    key === 'date_of_birth' ? '2010-05-15' :
    key === 'blood_group' ? 'O+' :
    key === 'phone' ? '9876543210' :
    key === 'guardian_name' ? 'Suresh Sharma' :
    key === 'guardian_phone' ? '9845012345' :
    key === 'photo_url' ? 'https://...jpg' :
    'Sample Value';
  return applyFieldRule(key, base, excelCfg).value;
};

function normalizeTplFromApi(raw: any, cat: CardCategory): CardTemplateState {
  const fallback = createDefaultTemplate(cat);
  if (!raw) return fallback;
  const rawDc = raw.design_config ?? {};
  const fOpPct = rawDc.card_bg_opacity_pct !== undefined ? rawDc.card_bg_opacity_pct : Math.round(Number(rawDc.card_bg_opacity ?? 0.35) * 100);
  const bOpPct = rawDc.back_bg_opacity_pct !== undefined ? rawDc.back_bg_opacity_pct : Math.round(Number(rawDc.back_bg_opacity ?? 0.35) * 100);
  const dc = {
    ...DEFAULT_CARD_DESIGN,
    ...fallback.design_config,
    ...rawDc,
    header_height_px: rawDc.header_height_px !== undefined ? Number(rawDc.header_height_px) : 54,
    card_bg_opacity_pct: fOpPct,
    back_bg_opacity_pct: bOpPct,
    extra_note_style: { ...DEFAULT_CARD_DESIGN.extra_note_style, ...(rawDc.extra_note_style ?? {}) },
    field_styles: rawDc.field_styles ?? {}
  };
  const ec = raw.excel_config && Array.isArray(raw.excel_config.columns) && raw.excel_config.columns.length > 0
    ? {
        columns: raw.excel_config.columns.map(String),
        required_columns: Array.isArray(raw.excel_config.required_columns) ? raw.excel_config.required_columns.map(String) : ['unique_id', 'full_name'],
        include_sample_row: raw.excel_config.include_sample_row !== false,
        field_rules: raw.excel_config.field_rules && typeof raw.excel_config.field_rules === 'object' ? raw.excel_config.field_rules : {},
        issue_reasons: Array.isArray(raw.excel_config.issue_reasons) ? raw.excel_config.issue_reasons.map(String).filter(Boolean) : undefined,
        srn_format: { ...DEFAULT_SRN_FORMAT, ...(raw.excel_config.srn_format ?? {}) },
        normalization: { ...DEFAULT_NORMALIZATION_RULES, ...(raw.excel_config.normalization ?? {}) }
      }
    : {
        ...fallback.excel_config,
        field_rules: raw.excel_config?.field_rules && typeof raw.excel_config.field_rules === 'object' ? raw.excel_config.field_rules : {},
        issue_reasons: Array.isArray(raw.excel_config?.issue_reasons) ? raw.excel_config.issue_reasons.map(String).filter(Boolean) : undefined,
        srn_format: { ...DEFAULT_SRN_FORMAT, ...(raw.excel_config?.srn_format ?? {}) },
        normalization: { ...DEFAULT_NORMALIZATION_RULES, ...(raw.excel_config?.normalization ?? {}) }
      };
  return {
    name: raw.name || fallback.name,
    card_category: cat,
    orientation: raw.orientation === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL',
    card_size: raw.card_size === 'A7' || raw.card_size === 'CUSTOM' ? raw.card_size : 'CR80',
    width_mm: Number(raw.width_mm) || fallback.width_mm,
    height_mm: Number(raw.height_mm) || fallback.height_mm,
    include_back: raw.include_back !== false,
    show_fields: Array.isArray(raw.show_fields) && raw.show_fields.length > 0 ? raw.show_fields : fallback.show_fields,
    back_fields: Array.isArray(raw.back_fields) ? raw.back_fields : fallback.back_fields,
    primary_color: raw.primary_color || '#0F2747',
    accent_color: raw.accent_color || '#0D9488',
    qr_size_mm: Math.max(25, Number(raw.qr_size_mm) || fallback.qr_size_mm || 26),
    quiet_zone_modules: Math.max(4, Number(raw.quiet_zone_modules) || 4),
    show_cut_lines: raw.show_cut_lines !== false,
    show_scissors_icon: raw.show_scissors_icon !== false,
    print_note: raw.print_note || fallback.print_note,
    design_config: dc,
    excel_config: ec
  };
}

export default function IdCardsScreen() {
  const { activeInstitution, accessToken, user, hasPermission } = useAuth();
  const { theme } = useTheme();
  const isCardsAdmin = Boolean(user?.isSuperAdmin || user?.isTenantAdmin || user?.isUnitAdmin);
  const canDesignCards = isCardsAdmin || hasPermission('cards.design');
  const canIssueCards = isCardsAdmin || hasPermission('cards.issue') || canDesignCards;
  const canTempCards = isCardsAdmin || hasPermission('cards.temp_issue') || hasPermission('passes.forgotten_issue') || canIssueCards;
  const visibleTabs = TABS.filter((t) => {
    if (t.key === 'designer') return canDesignCards || hasPermission('cards.read');
    if (t.key === 'excel_setup') return canDesignCards;
    if (t.key === 'import_qr') return canIssueCards;
    if (t.key === 'temp') return canTempCards;
    return false;
  });

  const [tab, setTab] = useState<TabKey>(() => visibleTabs[0]?.key ?? 'designer');
  useEffect(() => {
    if (visibleTabs.length > 0 && !visibleTabs.some((t) => t.key === tab)) {
      setTab(visibleTabs[0].key);
    }
  }, [canDesignCards, canIssueCards, canTempCards, tab]);
  const [loading, setLoading] = useState(true);
  const shellScrollRef = useRef<ScrollView>(null);
  const scrollToTop = () => {
    shellScrollRef.current?.scrollTo({ y: 0, animated: true });
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };
  // Scoped per-tab errors so an error on Tab 1 NEVER leaks onto Tabs 2, 3, or 4!
  const [tabErrors, setTabErrors] = useState<Partial<Record<TabKey, string | null>>>({});
  const err = tabErrors[tab] ?? null;
  const [toastState, setToastState] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);
  const setToast = (msg: string | null, tone: 'success' | 'error' = 'success') =>
    setToastState(msg ? { msg, tone } : null);
  const setErr = (msg: string | null, targetTab?: TabKey) => {
    setTabErrors((prev) => ({ ...prev, [targetTab ?? tab]: msg }));
    if (msg) {
      scrollToTop();
      setToast(msg, 'error');
    }
  };

  // Unified Templates (persisted across all tabs!)
  const [activeCategory, setActiveCategory] = useState<CardCategory>('STUDENT');
  const [templates, setTemplates] = useState<Record<CardCategory, CardTemplateState>>({
    STUDENT: createDefaultTemplate('STUDENT'),
    STAFF: createDefaultTemplate('STAFF'),
    QR_ID: createDefaultTemplate('QR_ID')
  });
  const [sampleQrUrls, setSampleQrUrls] = useState<Record<CardCategory, string | null>>({ STUDENT: null, STAFF: null, QR_ID: null });
  const [categoryCounts, setCategoryCounts] = useState<Record<CardCategory, number>>({ STUDENT: 0, STAFF: 0, QR_ID: 0 });
  const [calcCount, setCalcCount] = useState<number | null>(null);
  const [savingTpl, setSavingTpl] = useState(false);
  const [uploadingBg, setUploadingBg] = useState(false);

  // People + Custom Fields
  const [people, setPeople] = useState<any[]>([]);
  const [customFields, setCustomFields] = useState<CustomFieldDef[]>([]);
  const [directoryType, setDirectoryType] = useState<'ALL' | 'STUDENT' | 'STAFF' | 'MISSING_QR'>('ALL');
  const [searchQ, setSearchQ] = useState('');
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [formType, setFormType] = useState<'STUDENT' | 'STAFF'>('STUDENT');
  const [editingPerson, setEditingPerson] = useState<any | null>(null);
  const [verifyEditPerson, setVerifyEditPerson] = useState<any | null>(null);
  const [statusPerson, setStatusPerson] = useState<any | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [personForm, setPersonForm] = useState({
    unique_id: '', first_name: '', middle_name: '', last_name: '', full_name: '', class_name: '', section: '', gender: '', date_of_birth: '', blood_group: '', phone: '', guardian_first_name: '', guardian_middle_name: '', guardian_last_name: '', guardian_name: '', guardian_phone: '', photo_url: ''
  });
  const [customDraft, setCustomDraft] = useState<Record<string, string>>({});
  const [personErrors, setPersonErrors] = useState<Record<string, string>>({});
  const [savingPerson, setSavingPerson] = useState(false);
  const [issuedPreview, setIssuedPreview] = useState<{ name: string; uniqueId: string; version: number; payload: string; dataUrl: string; ec: string } | null>(null);
  const [reissueTarget, setReissueTarget] = useState<any | null>(null);
  const [reissueReason, setReissueReason] = useState<string>('');
  const [newPermReason, setNewPermReason] = useState('');
  const [showAddPermReason, setShowAddPermReason] = useState(false);
  const [editingReason, setEditingReason] = useState<{ scope: 'PERM' | 'TEMP'; oldVal: string; draft: string } | null>(null);

  // Excel Format Setup (Tab 2) + 4-Step Import Wizard (Tab 3)
  const [excelType, setExcelType] = useState<'STUDENT' | 'STAFF'>('STUDENT');
  const [newExcelFieldLabel, setNewExcelFieldLabel] = useState('');
  const [newExcelFieldReq, setNewExcelFieldReq] = useState(false);
  const [savingExcelFmt, setSavingExcelFmt] = useState(false);
  const [expandedColKey, setExpandedColKey] = useState<string | null>(null);
  const [colTestInput, setColTestInput] = useState('');

  const [importStep, setImportStep] = useState<1 | 2 | 3 | 4>(1);
  const [selectedFile, setSelectedFile] = useState<any>(null);
  const [validating, setValidating] = useState(false);
  const [validationReport, setValidationReport] = useState<any | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<'UPDATE' | 'SKIP'>('UPDATE');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [importJobs, setImportJobs] = useState<any[]>([]);
  const fileInputRef = useRef<any>(null);
  const directoryScrollRef = useRef<View | null>(null);

  // Temp 1-Day Passes (Tab 4)
  const [tempPasses, setTempPasses] = useState<any[]>([]);
  const [tempQrPreviews, setTempQrPreviews] = useState<Record<string, string>>({});
  const [loadingQrId, setLoadingQrId] = useState<string | null>(null);
  const [selectedTempIds, setSelectedTempIds] = useState<string[]>([]);
  const [tempFilter, setTempFilter] = useState<'ALL' | 'NOT_RETURNED_EXIT' | 'ASSIGNED' | 'BLANK' | 'PENDING' | 'RETURNED'>('ALL');
  const [tempSearch, setTempSearch] = useState('');
  const [tempAppliedSearch, setTempAppliedSearch] = useState('');
  const [tempVisiblePassIds, setTempVisiblePassIds] = useState<string[]>([]);
  const [assignModalPass, setAssignModalPass] = useState<any | null>(null);
  const [assignSearch, setAssignSearch] = useState('');
  const [assignValidDate, setAssignValidDate] = useState('');
  const [assignMaxScans, setAssignMaxScans] = useState<number | null>(null);
  const [assignReason, setAssignReason] = useState('');
  const [assigningPerson, setAssigningPerson] = useState(false);
  const [tempMode, setTempMode] = useState<'BULK_PEOPLE' | 'ANON'>('BULK_PEOPLE');
  const [tempBulkSearch, setTempBulkSearch] = useState('');
  const [tempBulkAppliedSearch, setTempBulkAppliedSearch] = useState('');
  const [tempBulkPersonIds, setTempBulkPersonIds] = useState<string[]>([]);
  const [tempCount, setTempCount] = useState<number | null>(null);
  const [tempValidDate, setTempValidDate] = useState('');
  const [tempHour12, setTempHour12] = useState('');
  const [tempMin, setTempMin] = useState('');
  const [tempPeriod, setTempPeriod] = useState<'AM' | 'PM'>('PM');
  const [tempReason, setTempReason] = useState<string>('');
  const [newTempReason, setNewTempReason] = useState('');
  const [showAddTempReason, setShowAddTempReason] = useState(false);
  const [tempMaxScans, setTempMaxScans] = useState<number | null>(null);
  const [issuingTemp, setIssuingTemp] = useState(false);
  const [lastIssuedTempIds, setLastIssuedTempIds] = useState<string[]>([]);
  const [undoConfirmPass, setUndoConfirmPass] = useState<any | null>(null);
  const [undoingTemp, setUndoingTemp] = useState(false);

  // Pre-Print Modal
  const [printModal, setPrintModal] = useState<{
    open: boolean;
    category: CardCategory;
    personIds?: string[];
    tempPassIds?: string[];
    eventBatchId?: string;
    label: string;
    side: 'FRONT' | 'BACK' | 'BOTH';
    extraLabel: string;
    extraValue: string;
    extraNote: string;
  } | null>(null);
  const [printing, setPrinting] = useState(false);

  const logoKey = activeInstitution?.branding?.logo_object_key ?? null;
  const logoUrl = logoKey ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(logoKey)}` : null;

  const loadAll = async () => {
    if (!activeInstitution) return;
    setLoading(true);
    setErr(null);
    try {
      const qs = `institutionId=${encodeURIComponent(activeInstitution.id)}`;
      const [tRes, pRes, cfRes, jRes, tpRes] = await Promise.all([
        apiRequest<any>(`/api/v1/institutions/${activeInstitution.id}/card-templates`),
        apiRequest<any>(`/api/v1/people?${qs}`),
        apiRequest<any>('/api/v1/custom-fields').catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/people/import-jobs?${qs}`).catch(() => ({ items: [] })),
        apiRequest<any>(`/api/v1/cards/temp-passes?${qs}`).catch(() => ({ items: [] }))
      ]);
      if (tRes.templates) {
        setTemplates({
          STUDENT: normalizeTplFromApi(tRes.templates.STUDENT, 'STUDENT'),
          STAFF: normalizeTplFromApi(tRes.templates.STAFF, 'STAFF'),
          QR_ID: normalizeTplFromApi(tRes.templates.QR_ID, 'QR_ID')
        });
      }
      if (tRes.sampleQrDataUrls) {
        setSampleQrUrls({
          STUDENT: tRes.sampleQrDataUrls.STUDENT ?? null,
          STAFF: tRes.sampleQrDataUrls.STAFF ?? null,
          QR_ID: tRes.sampleQrDataUrls.QR_ID ?? null
        });
      }
      if (tRes.counts) setCategoryCounts(tRes.counts);
      setPeople(pRes.items ?? []);
      setCustomFields(cfRes.items ?? []);
      setImportJobs(jRes.items ?? []);
      setTempPasses(tpRes.items ?? []);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [activeInstitution?.id]);

  const currentTpl = templates[activeCategory];
  const updateCurrentTpl = (next: CardTemplateState) => setTemplates((prev) => ({ ...prev, [activeCategory]: next }));

  const refreshSampleQr = async (ec: 'H' | 'Q', qz: number) => {
    try {
      const cat = activeCategory;
      const res = await apiRequest<{ dataUrl: string }>(`/api/v1/cards/preview-qr?ec=${ec}&qz=${qz}`);
      setSampleQrUrls((prev) => ({ ...prev, [cat]: res.dataUrl }));
    } catch {
      // silent
    }
  };

  const persistTemplate = async (cat: CardCategory, tplObj: CardTemplateState, successMsg?: string) => {
    if (!activeInstitution) return;
    setErr(null);
    const vErrs = getCardTemplateValidationErrors(tplObj);
    if (Object.keys(vErrs).length > 0) {
      setErr(`Cannot save — ${Object.values(vErrs)[0]}`);
      return;
    }
    const dims =
      tplObj.card_size === 'CUSTOM'
        ? { widthMm: tplObj.width_mm ?? 85.6, heightMm: tplObj.height_mm ?? 54 }
        : resolveCardDimensions(tplObj.card_size, tplObj.orientation, tplObj.width_mm ?? 85.6, tplObj.height_mm ?? 54);
    const dc = tplObj.design_config;
    const fPct = dc.card_bg_opacity_pct ?? 35;
    const bPct = dc.back_bg_opacity_pct ?? 35;

    setSavingTpl(true);
    try {
      const res = await apiRequest<any>(
        `/api/v1/institutions/${activeInstitution.id}/card-template?category=${cat}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            ...tplObj,
            card_category: cat,
            width_mm: dims.widthMm,
            height_mm: dims.heightMm,
            qr_size_mm: tplObj.qr_size_mm ?? 26,
            quiet_zone_modules: tplObj.quiet_zone_modules ?? 4,
            design_config: {
              ...dc,
              header_height_px: dc.header_height_px ?? 54,
              card_bg_opacity: Math.max(0.1, Math.min(1, fPct / 100)),
              back_bg_opacity: Math.max(0.1, Math.min(1, bPct / 100))
            }
          })
        }
      );
      if (res.template) setTemplates((prev) => ({ ...prev, [cat]: normalizeTplFromApi(res.template, cat) }));
      setToast(successMsg ?? `${CARD_CATEGORY_META[cat].label} design saved!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingTpl(false);
    }
  };

  const uploadBackground = async (side: 'front' | 'back', file: any) => {
    if (!activeInstitution || !file) return;
    setErr(null);
    setUploadingBg(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(
        `${API_BASE_URL}/api/v1/institutions/${activeInstitution.id}/card-background?category=${activeCategory}&side=${side}`,
        { method: 'POST', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined, body: form }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message ?? 'Background upload failed');
      const keyField = side === 'back' ? 'back_bg_image_key' : 'card_bg_image_key';
      setTemplates((prev) => ({
        ...prev,
        [activeCategory]: { ...prev[activeCategory], design_config: { ...prev[activeCategory].design_config, [keyField]: json.objectKey } }
      }));
      setToast(`Uploaded ${side} background image!`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setUploadingBg(false);
    }
  };

  const addCustomField = async (targetEntity: 'STUDENT' | 'STAFF', label: string, isRequired: boolean) => {
    setErr(null);
    const cleanLabel = label.trim();
    const cleanKey = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (cleanLabel.length < 2 || cleanKey.length < 2) {
      setErr('Enter a valid field name (min 2 characters).');
      return;
    }
    try {
      await apiRequest('/api/v1/custom-fields', {
        method: 'POST',
        body: JSON.stringify({
          institution_id: activeInstitution?.id ?? null,
          target_entity: targetEntity,
          field_key: cleanKey,
          label: cleanLabel,
          data_type: 'TEXT',
          is_required: isRequired,
          is_sensitive_pii: false,
          include_in_export: true,
          sort_order: customFields.length + 1
        })
      });
      setTemplates((prev) => {
        const curCols = prev[targetEntity].excel_config.columns;
        const curReq = prev[targetEntity].excel_config.required_columns;
        return {
          ...prev,
          [targetEntity]: {
            ...prev[targetEntity],
            excel_config: {
              ...prev[targetEntity].excel_config,
              columns: curCols.includes(cleanKey) ? curCols : [...curCols, cleanKey],
              required_columns: isRequired && !curReq.includes(cleanKey) ? [...curReq, cleanKey] : curReq
            }
          }
        };
      });
      setToast(`Added "${cleanLabel}"!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const removeCustomField = async (id: string, label: string) => {
    try {
      await apiRequest(`/api/v1/custom-fields/${id}`, { method: 'DELETE' });
      setToast(`Removed "${label}"`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const studentCustomFields = customFields.filter((f) => f.target_entity === 'STUDENT' && !STD_MIRROR_KEYS.has(f.field_key));
  const staffCustomFields = customFields.filter((f) => f.target_entity === 'STAFF' && !STD_MIRROR_KEYS.has(f.field_key));

  // Excel Format Setup Helpers (Tab 2) — unified per-column rules for ANY column
  const excelCfg = templates[excelType].excel_config;
  const activeExcelCols = excelCfg.columns.length > 0 ? excelCfg.columns : (excelType === 'STAFF' ? DEFAULT_STAFF_COLS : DEFAULT_STUDENT_COLS);
  const activeReqCols = excelCfg.required_columns ?? ['unique_id', 'full_name'];
  const allExcelColOptions = [
    ...EXPORT_COLUMN_OPTIONS,
    ...(excelType === 'STUDENT' ? studentCustomFields : staffCustomFields).map((f) => ({ key: f.field_key, label: `${f.label} (Custom)` }))
  ];
  const getColLabel = (k: string) => allExcelColOptions.find((c) => c.key === k)?.label ?? k;

  const updateFieldRule = (colKey: string, patch: Partial<FieldFormatRule>) =>
    setTemplates((prev) => {
      const curCfg = prev[excelType].excel_config;
      const curRules = curCfg.field_rules ?? {};
      const nextRule = { ...(curRules[colKey] ?? {}), ...patch };
      return {
        ...prev,
        [excelType]: {
          ...prev[excelType],
          excel_config: {
            ...curCfg,
            field_rules: { ...curRules, [colKey]: nextRule }
          }
        }
      };
    });

  const resetFieldRule = (colKey: string) =>
    setTemplates((prev) => {
      const curCfg = prev[excelType].excel_config;
      const nextRules = { ...(curCfg.field_rules ?? {}) };
      delete nextRules[colKey];
      return {
        ...prev,
        [excelType]: {
          ...prev[excelType],
          excel_config: { ...curCfg, field_rules: nextRules }
        }
      };
    });

  const setActiveExcelCols = (cols: string[]) => setTemplates((prev) => ({
    ...prev, [excelType]: { ...prev[excelType], excel_config: { ...prev[excelType].excel_config, columns: cols } }
  }));

  const toggleReqCol = (key: string) => {
    if (key === 'unique_id' || key === 'full_name') return;
    const isReq = activeReqCols.includes(key);
    const nextReq = isReq ? activeReqCols.filter((x) => x !== key) : [...activeReqCols, key];
    setTemplates((prev) => ({
      ...prev, [excelType]: { ...prev[excelType], excel_config: { ...prev[excelType].excel_config, required_columns: nextReq } }
    }));
  };

  const moveExcelCol = (key: string, dir: -1 | 1) => {
    const idx = activeExcelCols.indexOf(key);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= activeExcelCols.length) return;
    const next = [...activeExcelCols];
    [next[idx], next[nextIdx]] = [next[nextIdx], next[idx]];
    setActiveExcelCols(next);
  };

  const saveExcelFormat = async () => {
    setSavingExcelFmt(true);
    try {
      await persistTemplate(excelType, templates[excelType], `${excelType === 'STAFF' ? 'Staff' : 'Student'} Excel format saved!`);
    } finally {
      setSavingExcelFmt(false);
    }
  };

  // Download Blank Template (.xlsx or .csv)
  const downloadTemplate = async (format: 'xlsx' | 'csv') => {
    if (!activeInstitution) return;
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id, personType: excelType, columns: activeExcelCols.join(','), includeSample: 'true', format });
      const res = await fetch(`${API_BASE_URL}/api/v1/people/template?${qs.toString()}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) throw new Error('Template download failed');
      const blob = await res.blob();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${excelType.toLowerCase()}-blank-template.${format}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
      setToast(`Downloaded ${excelType.toLowerCase()}-blank-template.${format}!`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const exportRoster = async (format: 'xlsx' | 'csv') => {
    if (!activeInstitution) return;
    try {
      const qs = new URLSearchParams({ institutionId: activeInstitution.id, personType: excelType, columns: activeExcelCols.join(','), format, headerMode: 'label' });
      const res = await fetch(`${API_BASE_URL}/api/v1/people/export?${qs.toString()}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `saved-${excelType.toLowerCase()}-list.${format}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
      setToast(`Exported saved-${excelType.toLowerCase()}-list.${format}!`);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  // Dry-Run Check File BEFORE Import (zero DB writes!)
  const runValidateFile = async () => {
    if (!activeInstitution || !selectedFile) {
      setErr('Choose an Excel (.xlsx) or CSV (.csv) file first.');
      return;
    }
    setErr(null);
    setValidating(true);
    setValidationReport(null);
    setImportResult(null);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      const res = await fetch(
        `${API_BASE_URL}/api/v1/people/import/validate?institutionId=${encodeURIComponent(activeInstitution.id)}&personType=${excelType}`,
        { method: 'POST', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined, body: form }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message ?? 'Validation failed');
      setValidationReport(json);
      setToast(`Checked ${json.total_rows} rows: ${json.valid_count} valid, ${json.invalid_count} invalid.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setValidating(false);
    }
  };

  const downloadErrorReportCsv = () => {
    if (!validationReport?.invalid_rows?.length || Platform.OS !== 'web') return;
    const lines = ['Row,ID,Column,Reason'];
    for (const r of validationReport.invalid_rows) {
      lines.push(`${r.row},"${String(r.unique_id || '').replace(/"/g, '""')}","${String(r.field || '').replace(/"/g, '""')}","${String(r.reason || '').replace(/"/g, '""')}"`);
    }
    const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${excelType.toLowerCase()}-import-errors.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const runConfirmImport = async () => {
    if (!activeInstitution || !selectedFile) return;
    setImporting(true);
    setErr(null);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      const res = await fetch(
        `${API_BASE_URL}/api/v1/people/import?institutionId=${encodeURIComponent(activeInstitution.id)}&personType=${excelType}&duplicateMode=${duplicateMode}`,
        { method: 'POST', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined, body: form }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message ?? 'Import failed');
      setImportResult(json);
      setImportStep(4);
      setValidationReport(null);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setToast(`Issued ${plural(json.cards_issued_count, 'Permanent QR ID card')}! (+${json.created_count} new, ${json.updated_count} updated)`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setImporting(false);
    }
  };

  // Add / Edit / Delete / Reissue Person
  const savePerson = async () => {
    if (!activeInstitution) return;
    setErr(null);
    const cfs = formType === 'STUDENT' ? studentCustomFields : staffCustomFields;
    const fe: Record<string, string> = {};
    const formExcelCfg = templates[formType].excel_config;
    const srnCheck = applyFieldRule('unique_id', personForm.unique_id, formExcelCfg, formType === 'STUDENT' ? 'SRN / Student ID' : 'Employee ID');
    if (!srnCheck.valid) fe.unique_id = srnCheck.reason ?? `Required (*): Enter ${formType === 'STUDENT' ? 'SRN / Student ID' : 'Employee ID'}.`;
    if (!personForm.first_name.trim()) fe.first_name = 'Required (*): Enter first name.';
    if (!personForm.last_name.trim()) fe.last_name = 'Required (*): Enter last name.';
    let normalizedDob: string | null = null;
    if (personForm.date_of_birth.trim()) {
      const dobRes = normalizeDobToIso(personForm.date_of_birth.trim());
      if (dobRes.error || !dobRes.iso) {
        fe.date_of_birth = dobRes.error || 'Use valid past/today DD-MM-YYYY format.';
      } else {
        normalizedDob = dobRes.iso;
      }
    }
    const composedName = composeFullName(
      personForm.first_name,
      personForm.middle_name,
      personForm.last_name
    );
    const composedGuardian = composeFullName(
      personForm.guardian_first_name,
      personForm.guardian_middle_name,
      personForm.guardian_last_name
    );
    const extra: Record<string, string> = {};
    for (const cf of cfs) {
      const val = (customDraft[cf.field_key] ?? '').trim();
      if (cf.is_required && !val) fe[`cf_${cf.field_key}`] = `Required (*): ${cf.label} is missing.`;
      if (val) extra[cf.field_key] = val;
    }
    setPersonErrors(fe);
    if (Object.keys(fe).length > 0) {
      setErr('Please fill in all required (*) fields highlighted in red.');
      return;
    }
    setSavingPerson(true);
    try {
      const payload: any = {
        person_type: formType,
        unique_id: srnCheck.value,
        first_name: personForm.first_name.trim(),
        middle_name: personForm.middle_name.trim() || null,
        last_name: personForm.last_name.trim(),
        full_name: composedName,
        class_name: personForm.class_name || null,
        section: formType === 'STUDENT' ? (personForm.section || null) : null,
        gender: ['MALE', 'FEMALE', 'OTHER'].includes((personForm.gender || '').toUpperCase()) ? personForm.gender.toUpperCase() : null,
        date_of_birth: normalizedDob,
        blood_group: normalizeBloodGroup(personForm.blood_group),
        phone: personForm.phone || null,
        guardian_first_name: formType === 'STUDENT' ? (personForm.guardian_first_name.trim() || null) : null,
        guardian_middle_name: formType === 'STUDENT' ? (personForm.guardian_middle_name.trim() || null) : null,
        guardian_last_name: formType === 'STUDENT' ? (personForm.guardian_last_name.trim() || null) : null,
        guardian_name: formType === 'STUDENT' ? (composedGuardian || null) : null,
        guardian_phone: personForm.guardian_phone || null,
        photo_url: personForm.photo_url || null,
        custom_data: extra
      };
      if (editingPerson) {
        await apiRequest(`/api/v1/people/${editingPerson.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        setEditingPerson(null);
        setToast(`Updated ${payload.full_name}!`);
      } else {
        const res = await apiRequest<any>('/api/v1/people', { method: 'POST', body: JSON.stringify({ ...payload, institution_id: activeInstitution.id }) });
        setIssuedPreview({ name: res.person.full_name, uniqueId: res.person.unique_id, version: res.card.card_version, payload: res.qrPayload, dataUrl: res.qrDataUrl, ec: 'H' });
        setToast(`Added ${res.person.full_name} & issued Permanent QR ID!`);
      }
      setPersonForm({ unique_id: '', first_name: '', middle_name: '', last_name: '', full_name: '', class_name: '', section: '', gender: '', date_of_birth: '', blood_group: '', phone: '', guardian_first_name: '', guardian_middle_name: '', guardian_last_name: '', guardian_name: '', guardian_phone: '', photo_url: '' });
      setCustomDraft({});
      setPersonErrors({});
      setShowAddForm(false);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSavingPerson(false);
    }
  };

  const startEditPerson = (p: any) => {
    setEditingPerson(p);
    const ft = p.person_type === 'STAFF' ? 'STAFF' : 'STUDENT';
    setFormType(ft);
    const splitPerson = splitFullNameParts(p.full_name || '', ft === 'STUDENT' ? 'three' : 'two');
    const splitGuard = splitFullNameParts(p.guardian_name || '', 'three');
    const dobParsed = normalizeDobToIso(p.date_of_birth || '');
    setPersonForm({
      unique_id: p.unique_id || '',
      first_name: p.first_name || splitPerson.first,
      middle_name: p.middle_name || splitPerson.middle,
      last_name: p.last_name || splitPerson.last,
      full_name: p.full_name || '',
      class_name: p.class_name || '',
      section: p.section || '',
      gender: (p.gender || '').toUpperCase(),
      date_of_birth: dobParsed.iso || '',
      blood_group: (p.blood_group || '').toUpperCase(),
      phone: p.phone || '',
      guardian_first_name: p.guardian_first_name || splitGuard.first,
      guardian_middle_name: p.guardian_middle_name || splitGuard.middle,
      guardian_last_name: p.guardian_last_name || splitGuard.last,
      guardian_name: p.guardian_name || '',
      guardian_phone: p.guardian_phone || '',
      photo_url: p.photo_url || ''
    });
    const cd: Record<string, string> = {};
    if (p.custom_data && typeof p.custom_data === 'object') {
      for (const [k, v] of Object.entries(p.custom_data)) cd[k] = String(v ?? '');
    }
    setCustomDraft(cd);
    setPersonErrors({});
    setShowAddForm(true);
    setTimeout(() => {
      if (Platform.OS === 'web' && typeof (directoryScrollRef.current as any)?.scrollIntoView === 'function') {
        (directoryScrollRef.current as any).scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        scrollToTop();
      }
    }, 60);
  };

  const confirmDeactivatePerson = async (payload: { reason: string; notes: string; adminPassword: string }) => {
    if (!statusPerson) return;
    setStatusBusy(true);
    setStatusErr(null);
    try {
      await apiRequest(`/api/v1/people/${statusPerson.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          is_active: false,
          reason: payload.reason,
          notes: payload.notes || null,
          admin_password: payload.adminPassword
        })
      });
      setSelectedPersonIds((prev) => prev.filter((id) => id !== statusPerson.id));
      setToast(`Deactivated ${statusPerson.full_name} (reason & audit logged).`);
      setStatusPerson(null);
      await loadAll();
    } catch (e: any) {
      setStatusErr(e?.message || 'Verification failed or could not deactivate record.');
    } finally {
      setStatusBusy(false);
    }
  };

  const confirmReactivatePerson = async () => {
    if (!statusPerson) return;
    setStatusBusy(true);
    try {
      await apiRequest(`/api/v1/people/${statusPerson.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: true })
      });
      setToast(`Reactivated ${statusPerson.full_name}.`);
      setStatusPerson(null);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || 'Could not reactivate record.');
    } finally {
      setStatusBusy(false);
    }
  };

  const confirmReissue = async () => {
    if (!reissueTarget) return;
    if (!reissueReason.trim()) {
      setErr('Please select or add a reissue reason.');
      return;
    }
    setErr(null);
    try {
      const res = await apiRequest<any>('/api/v1/cards/issue-permanent', { method: 'POST', body: JSON.stringify({ person_id: reissueTarget.id, reason: reissueReason.trim() }) });
      setIssuedPreview({ name: res.person.full_name, uniqueId: res.person.unique_id, version: res.card.card_version, payload: res.qrPayload, dataUrl: res.qrDataUrl, ec: 'H' });
      setReissueTarget(null);
      setReissueReason('');
      setToast(`Issued new Permanent QR v${res.card.card_version}!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  // Configurable Issue / Reissue & Temp Pass Reasons (persisted in card_templates.excel_config.issue_reasons)
  const permReasons = templates.STUDENT.excel_config.issue_reasons?.length
    ? templates.STUDENT.excel_config.issue_reasons
    : [...CARD_ISSUE_REASONS];
  const tempReasons = templates.QR_ID.excel_config.issue_reasons?.length
    ? templates.QR_ID.excel_config.issue_reasons
    : [...DEFAULT_TEMP_PASS_REASONS];
  const customClasses: string[] = Array.isArray((templates.QR_ID.excel_config as any).class_list)
    ? (templates.QR_ID.excel_config as any).class_list
    : [];

  const saveClassList = async (nextClasses: string[]) => {
    const clean = Array.from(new Set(nextClasses.map((c) => c.trim()).filter((c) => c.length >= 1 && c.length <= 40)));
    const updatedTpl: CardTemplateState = {
      ...templates.QR_ID,
      excel_config: { ...templates.QR_ID.excel_config, class_list: clean } as any
    };
    setTemplates((prev) => ({ ...prev, QR_ID: updatedTpl }));
    await persistTemplate('QR_ID', updatedTpl, 'Class list saved!');
  };

  const saveReasonsList = async (scope: 'PERM' | 'TEMP', nextList: string[]) => {
    const cat: CardCategory = scope === 'PERM' ? 'STUDENT' : 'QR_ID';
    const clean = Array.from(new Set(nextList.map((r) => r.trim()).filter((r) => r.length >= 2)));
    if (clean.length === 0) {
      setErr('Keep at least one reason.');
      return;
    }
    const updatedTpl: CardTemplateState = {
      ...templates[cat],
      excel_config: { ...templates[cat].excel_config, issue_reasons: clean }
    };
    setTemplates((prev) => ({ ...prev, [cat]: updatedTpl }));
    await persistTemplate(cat, updatedTpl, 'Reasons list saved!');
  };

  // Pre-Print Modal
  const openPrintModal = (opts: { category: CardCategory; personIds?: string[]; tempPassIds?: string[]; eventBatchId?: string; label: string; side?: 'FRONT' | 'BACK' | 'BOTH' }) => {
    const defSide = opts.side ?? templates[opts.category]?.design_config?.print_side_default ?? 'BOTH';
    setPrintModal({ open: true, category: opts.category, personIds: opts.personIds, tempPassIds: opts.tempPassIds, eventBatchId: opts.eventBatchId, label: opts.label, side: defSide, extraLabel: '', extraValue: '', extraNote: '' });
  };

  const executePrint = async () => {
    if (!activeInstitution || !printModal) return;
    setPrinting(true);
    setErr(null);
    try {
      const extraFields = printModal.extraLabel.trim() && printModal.extraValue.trim() ? [{ label: printModal.extraLabel.trim(), value: printModal.extraValue.trim() }] : undefined;
      const res = await fetch(`${API_BASE_URL}/api/v1/cards/print-sheet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
        body: JSON.stringify({
          institution_id: activeInstitution.id,
          category: printModal.category,
          person_ids: printModal.personIds,
          temp_pass_ids: printModal.tempPassIds,
          event_batch_id: printModal.eventBatchId,
          side: printModal.side,
          print_mode: templates[printModal.category]?.design_config?.print_mode ?? 'duplex_same_sheet',
          duplex_alignment: templates[printModal.category]?.design_config?.duplex_alignment ?? 'mirror_flip_long_edge',
          extra_fields: extraFields,
          extra_note: printModal.extraNote.trim() || undefined
        })
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.message ?? 'Print failed');
      }
      const html = await res.text();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.open(URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })), '_blank');
      }
      setPrintModal(null);
      setToast(`Opened print-ready A4 PDF (${printModal.side})!`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setPrinting(false);
    }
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

  // Temp 1-Day Passes Actions
  const issueTempPasses = async () => {
    if (!activeInstitution) return;
    setErr(null);
    if (!tempValidDate) {
      setErr('Please select a valid date for the temporary pass.');
      return;
    }
    const validTime24 = tempHour12.trim() ? to24HourHHMM(tempHour12, tempMin, tempPeriod) : undefined;
    if (tempHour12.trim() && !validTime24) {
      setErr('Enter a valid 12-hour time (Hour 1–12, Minute 00–59) with AM/PM.');
      return;
    }
    const tzOffset = new Date().getTimezoneOffset();
    if (!tempMaxScans || tempMaxScans < 1) {
      setErr('Enter Max Gate Entry / Exit Scans (e.g. 2 = 1 entry + 1 exit).');
      return;
    }
    if (!tempReason.trim()) {
      setErr('Please select or add a reason for issuing the pass.');
      return;
    }
    if (tempMode === 'ANON' && (!tempCount || tempCount < 1)) {
      setErr('Enter how many blank visitor passes you need (min 1).');
      return;
    }
    setIssuingTemp(true);
    try {
      if (tempMode === 'BULK_PEOPLE') {
        if (tempBulkPersonIds.length === 0) {
          setErr('Select at least one student or staff member below.');
          return;
        }
        const res = await apiRequest<any>('/api/v1/cards/temp-passes/bulk-for-people', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: activeInstitution.id,
            person_ids: tempBulkPersonIds,
            reason: tempReason.trim(),
            valid_date: tempValidDate,
            ...(validTime24 ? { valid_time: validTime24 } : {}),
            timezone_offset_minutes: tzOffset,
            max_scans: tempMaxScans
          })
        });
        const qrMap: Record<string, string> = {};
        const newIds: string[] = [];
        for (const g of res.items ?? []) {
          qrMap[g.card.id] = g.qrDataUrl;
          newIds.push(g.card.id);
        }
        setTempQrPreviews((prev) => ({ ...prev, ...qrMap }));
        setLastIssuedTempIds(newIds);
        setTempVisiblePassIds((prev) => Array.from(new Set([...newIds, ...prev])));
        setTempBulkPersonIds([]);
        setTempBulkSearch('');
        setTempBulkAppliedSearch('');
        setTempReason('');
        setTempMaxScans(null);
        setTempHour12('');
        setTempMin('');
        setToast(`Issued ${plural(res.items.length, 'Temp 1-Day Pass', 'Temp 1-Day Passes')}!`);
        await loadAll();
      } else {
        const res = await apiRequest<any>('/api/v1/cards/temp-passes', {
          method: 'POST',
          body: JSON.stringify({
            institution_id: activeInstitution.id,
            count: tempCount!,
            reason: tempReason.trim(),
            valid_date: tempValidDate,
            ...(validTime24 ? { valid_time: validTime24 } : {}),
            timezone_offset_minutes: tzOffset,
            max_scans: tempMaxScans,
            is_given: true
          })
        });
        const qrMap: Record<string, string> = {};
        const newIds: string[] = [];
        for (const g of res.items ?? []) {
          qrMap[g.card.id] = g.qrDataUrl;
          newIds.push(g.card.id);
        }
        setTempQrPreviews((prev) => ({ ...prev, ...qrMap }));
        setLastIssuedTempIds(newIds);
        setTempVisiblePassIds((prev) => Array.from(new Set([...newIds, ...prev])));
        setTempCount(null);
        setTempReason('');
        setTempMaxScans(null);
        setTempHour12('');
        setTempMin('');
        setToast(`Generated ${plural(res.items.length, 'blank visitor pass', 'blank visitor passes')}!`);
        await loadAll();
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setIssuingTemp(false);
    }
  };

  const undoTempPass = async (passId: string, label?: string) => {
    setUndoingTemp(true);
    setErr(null);
    try {
      await apiRequest(`/api/v1/cards/temp-passes/${passId}`, { method: 'DELETE' });
      setTempQrPreviews((prev) => {
        const next = { ...prev };
        delete next[passId];
        return next;
      });
      setSelectedTempIds((prev) => prev.filter((id) => id !== passId));
      setLastIssuedTempIds((prev) => prev.filter((id) => id !== passId));
      setTempVisiblePassIds((prev) => prev.filter((id) => id !== passId));
      setUndoConfirmPass(null);
      setToast(`Undone & removed temp pass${label ? ` ${label}` : ''} ✓`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setUndoingTemp(false);
    }
  };

  const undoLastTempBatch = async () => {
    if (lastIssuedTempIds.length === 0) return;
    setUndoingTemp(true);
    setErr(null);
    try {
      const ids = [...lastIssuedTempIds];
      for (const id of ids) {
        await apiRequest(`/api/v1/cards/temp-passes/${id}`, { method: 'DELETE' });
      }
      setLastIssuedTempIds([]);
      setSelectedTempIds((prev) => prev.filter((id) => !ids.includes(id)));
      setToast(`Undone last batch (${plural(ids.length, 'temp pass', 'temp passes')} removed) ✓`);
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setUndoingTemp(false);
    }
  };

  const revealTempQr = async (passId: string) => {
    setLoadingQrId(passId);
    try {
      const res = await apiRequest<any>(`/api/v1/cards/temp-passes/${passId}/preview-qr`, { method: 'POST' });
      setTempQrPreviews((prev) => ({ ...prev, [passId]: res.qrDataUrl }));
      setToast('Fresh scannable QR ready — print now to match!');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoadingQrId(null);
    }
  };

  const toggleTempReturned = async (pass: any) => {
    try {
      await apiRequest(`/api/v1/cards/temp-passes/${pass.id}`, { method: 'PATCH', body: JSON.stringify({ is_returned: !pass.is_returned }) });
      if (!pass.is_returned) {
        setTempQrPreviews((prev) => {
          const next = { ...prev };
          delete next[pass.id];
          return next;
        });
      }
      setToast(pass.is_returned ? 'Reactivated pass (QR restored)' : 'Marked RETURNED ✓ — person details cleared & QR deactivated');
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const openAssignModal = (tp: any) => {
    setAssignModalPass(tp);
    setAssignSearch('');
    setAssignValidDate(new Date().toISOString().slice(0, 10));
    setAssignMaxScans(tp.max_scans ?? null);
    setAssignReason(tp.issue_reason ? formatIssueReasonLabel(tp.issue_reason) : '');
  };

  const assignTempPassToPerson = async (passId: string, personId: string | null, label: string) => {
    const pass = assignModalPass;
    const isReactivating = Boolean(
      pass &&
      (pass.is_returned || pass.status === 'EXPIRED' || (pass.expires_at && new Date(pass.expires_at).getTime() < Date.now()))
    );
    if (personId && isReactivating && !assignValidDate) {
      setErr('Choose a new valid date before reassigning/reactivating this pass.');
      return;
    }
    setAssigningPerson(true);
    setErr(null);
    try {
      const payload: Record<string, unknown> = { person_id: personId };
      if (personId) {
        if (assignValidDate) payload.valid_date = assignValidDate;
        if (assignMaxScans && assignMaxScans >= 1) payload.max_scans = assignMaxScans;
        if (assignReason.trim().length >= 2) payload.reason = assignReason.trim();
      }
      await apiRequest(`/api/v1/cards/temp-passes/${passId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      setTempQrPreviews((prev) => {
        const next = { ...prev };
        delete next[passId];
        return next;
      });
      setAssignModalPass(null);
      setAssignSearch('');
      setTempVisiblePassIds((prev) => Array.from(new Set([passId, ...prev])));
      setToast(
        personId
          ? isReactivating
            ? `Reassigned & reactivated for ${label} with fresh QR!`
            : `Pass assigned to ${label}!`
          : 'Pass cleared back to Blank / Visitor (inactive until reassigned)'
      );
      await loadAll();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setAssigningPerson(false);
    }
  };

  const formatShortDateTime = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  };

  // Live KPI counts — Tab 3 (People & Permanent QRs)
  const kpiTotalPeople = people.length;
  const kpiActivePermQr = people.filter((p) => Boolean(p.active_card)).length;
  const kpiMissingQr = kpiTotalPeople - kpiActivePermQr;
  const kpiStudentsCount = people.filter((p) => p.person_type === 'STUDENT').length;
  const kpiStaffCount = people.filter((p) => p.person_type === 'STAFF').length;

  const filteredPeople = people
    .filter((p) => {
      if (directoryType === 'ALL') return true;
      if (directoryType === 'MISSING_QR') return !p.active_card;
      return p.person_type === directoryType;
    })
    .filter((p) => {
      if (!searchQ.trim()) return true;
      const q = searchQ.trim().toLowerCase();
      return String(p.full_name).toLowerCase().includes(q) || String(p.unique_id).toLowerCase().includes(q) || String(p.class_name ?? '').toLowerCase().includes(q);
    });

  // Live KPI counts — Tab 4 (Temp 1-Day Passes)
  const kpiTempActive = tempPasses.filter((tp) => !tp.is_returned && tp.status === 'ACTIVE' && (!tp.expires_at || new Date(tp.expires_at).getTime() >= Date.now())).length;
  const kpiTempExitUnreturned = tempPasses.filter((tp) => !tp.is_returned && Boolean(tp.exit_scanned_at)).length;
  const kpiTempAssigned = tempPasses.filter((tp) => !tp.is_returned && Boolean(tp.person_id)).length;
  const kpiTempBlank = tempPasses.filter((tp) => !tp.is_returned && !tp.person_id).length;
  const kpiTempPendingReturn = tempPasses.filter((tp) => !tp.is_returned).length;
  const kpiTempReturned = tempPasses.filter((tp) => Boolean(tp.is_returned)).length;

  const hasTempTableQuery =
    tempAppliedSearch.trim().length > 0 ||
    tempFilter !== 'ALL' ||
    tempVisiblePassIds.length > 0;

  const filteredTempPasses = !hasTempTableQuery
    ? []
    : tempPasses
        .filter((tp) => {
          if (tempFilter === 'NOT_RETURNED_EXIT') return !tp.is_returned && Boolean(tp.exit_scanned_at);
          if (tempFilter === 'ASSIGNED') return !tp.is_returned && Boolean(tp.person_id);
          if (tempFilter === 'BLANK') return !tp.is_returned && !tp.person_id;
          if (tempFilter === 'PENDING') return !tp.is_returned;
          if (tempFilter === 'RETURNED') return Boolean(tp.is_returned);
          if (tempAppliedSearch.trim()) return true;
          return tempVisiblePassIds.includes(tp.id);
        })
        .filter((tp) => {
          if (!tempAppliedSearch.trim()) return true;
          const q = tempAppliedSearch.trim().toLowerCase();
          return (
            String(tp.unique_id ?? '').toLowerCase().includes(q) ||
            String(tp.person_name ?? '').toLowerCase().includes(q) ||
            String(tp.person_unique_id ?? '').toLowerCase().includes(q) ||
            String(tp.issued_by_name ?? '').toLowerCase().includes(q) ||
            String(tp.issue_reason ?? '').toLowerCase().includes(q) ||
            String(tp.class_name ?? '').toLowerCase().includes(q)
          );
        });

  const assignCandidates = people.filter((p) => {
    if (!assignSearch.trim()) return true;
    const q = assignSearch.trim().toLowerCase();
    return (
      String(p.full_name ?? '').toLowerCase().includes(q) ||
      String(p.unique_id ?? '').toLowerCase().includes(q) ||
      String(p.class_name ?? '').toLowerCase().includes(q)
    );
  });

  const tempFilteredPeople = !tempBulkAppliedSearch.trim()
    ? []
    : people.filter((p) => {
        const q = tempBulkAppliedSearch.trim().toLowerCase();
        return String(p.full_name).toLowerCase().includes(q) || String(p.unique_id).toLowerCase().includes(q) || String(p.class_name ?? '').toLowerCase().includes(q);
      });

  const stickyTabBar = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', gap: 8 }}>
      {visibleTabs.map((t) => {
        const active = tab === t.key;
        return (
          <Pressable key={t.key} onPress={() => { setTab(t.key); setPersonErrors({}); setErr(null, t.key); }} style={[styles.tabBtn, active && { backgroundColor: theme.primary, borderColor: theme.primary }]}>
            <Text style={{ fontWeight: '800', fontSize: 13, color: active ? '#FFFFFF' : theme.text }}>{t.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );

  return (
    <AppShell
      title="ID Cards & Signed QR"
      subtitle={activeInstitution ? `${activeInstitution.name} · Design → Excel Setup → Import & Issue QRs → Temp Passes` : 'Select an institution unit'}
      stickySubHeader={stickyTabBar}
      scrollRef={shellScrollRef}
      headerRight={
        tab === 'designer' && canDesignCards ? (
          <Button label={`Save ${CARD_CATEGORY_META[activeCategory].shortLabel} Design`} variant="accent" loading={savingTpl} onPress={() => void persistTemplate(activeCategory, currentTpl)} />
        ) : tab === 'excel_setup' && canDesignCards ? (
          <Button label="Save Excel Format" variant="accent" loading={savingExcelFmt} onPress={() => void saveExcelFormat()} />
        ) : canIssueCards ? (
          <Button label="Bulk Print A4" variant="primary" onPress={() => openPrintModal({ category: tab === 'temp' ? 'QR_ID' : (directoryType === 'STAFF' ? 'STAFF' : 'STUDENT'), label: 'All Active Cards' })} />
        ) : undefined
      }
    >
      {err ? <Banner message={err} tone="error" /> : null}

      {loading ? (
        <LoadingView label="Loading ID card workspace..." />
      ) : (
        <>
          {issuedPreview ? (
            <Card style={{ borderColor: '#16A34A', borderWidth: 2 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
                <Image source={{ uri: issuedPreview.dataUrl }} style={{ width: 120, height: 120, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1' }} />
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Badge label={`PERMANENT ID · EC-${issuedPreview.ec}`} color="#16A34A" />
                  <Text style={{ fontSize: 17, fontWeight: '900', color: '#0F2747', marginTop: 4 }}>{issuedPreview.name} ({issuedPreview.uniqueId}) — v{issuedPreview.version}</Text>
                  <Text style={styles.payloadBox}>{issuedPreview.payload}</Text>
                  <Button label="Done" variant="outline" onPress={() => setIssuedPreview(null)} />
                </View>
              </View>
            </Card>
          ) : null}

          {/* TAB 1: UNIFIED DESIGNER */}
          {tab === 'designer' ? (
            <CardDesignerPanel
              institutionName={activeInstitution?.name ?? 'Campus'}
              logoUrl={logoUrl}
              category={activeCategory}
              onSelectCategory={setActiveCategory}
              categoryCounts={categoryCounts}
              value={currentTpl}
              onChange={updateCurrentTpl}
              sampleQrDataUrl={sampleQrUrls[activeCategory]}
              onRefreshQr={refreshSampleQr}
              customFields={customFields}
              onAddCustomField={addCustomField}
              onRemoveCustomField={removeCustomField}
              onUploadBackground={uploadBackground}
              uploadingBg={uploadingBg}
              calcCount={calcCount}
              onChangeCalcCount={setCalcCount}
              saving={savingTpl}
              onSave={() => void persistTemplate(activeCategory, currentTpl)}
              onPrintSample={(side) => openPrintModal({ category: activeCategory, label: `${CARD_CATEGORY_META[activeCategory].label} (${side})`, side })}
              onClearError={() => setErr(null, 'designer')}
            />
          ) : null}

          {/* TAB 2: DEDICATED EXCEL FORMAT SETUP & LIVE SPREADSHEET PREVIEW */}
          {tab === 'excel_setup' ? (
            <View style={{ gap: 14 }}>
              <Card>
                <View style={styles.cardTop}>
                  <View>
                    <Text style={styles.secTitle}>Excel Sheet Format Setup & Live Preview</Text>
                    <Text style={{ fontSize: 12, color: '#64748B' }}>
                      Decide which columns appear, their exact order (Col A, B, C...), and whether each column can be left blank or is Required (*).
                    </Text>
                  </View>
                  <View style={styles.pillRow}>
                    {(['STUDENT', 'STAFF'] as const).map((t) => (
                      <Pressable key={t} onPress={() => setExcelType(t)} style={[styles.pill, excelType === t && styles.pillActive]}>
                        <Text style={{ fontWeight: '700', fontSize: 12, color: excelType === t ? '#FFF' : '#334155' }}>
                          {t === 'STUDENT' ? 'Students Sheet' : 'Staff / Faculty Sheet'}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
                  {/* Column Configurator */}
                  <View style={{ flex: 1.1, minWidth: 240 }}>
                    <Text style={styles.lbl}>Active Columns (Tap &quot;Format&quot; on any column to set case, spaces, or pattern)</Text>
                    {activeExcelCols.map((key, idx) => {
                      const locked = key === 'unique_id' || key === 'full_name';
                      const isReq = locked || activeReqCols.includes(key);
                      const effRule = getEffectiveFieldRule(key, excelCfg);
                      const isOpen = expandedColKey === key;
                      const isPhone = key === 'phone' || key === 'guardian_phone';
                      const isUrl = key === 'photo_url';
                      const isDate = key === 'date_of_birth';
                      const testRes = isOpen ? applyFieldRule(key, colTestInput, excelCfg, getColLabel(key)) : null;

                      return (
                        <View key={key} style={[styles.colCardWrap, isOpen && styles.colCardWrapOpen]}>
                          <View style={styles.colRow}>
                            <Text style={styles.colLetterBadge}>{colLetter(idx)}</Text>
                            <View style={{ flex: 1, minWidth: 120 }}>
                              <Text style={{ fontWeight: '800', fontSize: 13, color: '#0F172A' }}>
                                {getColLabel(key)} {locked ? <Text style={{ color: '#DC2626' }}>*</Text> : null}
                              </Text>
                              <Text style={{ fontSize: 10.5, color: '#64748B' }} numberOfLines={1}>
                                {summarizeFieldRule(key, effRule)}
                              </Text>
                            </View>
                            <Pressable
                              onPress={() => {
                                if (isOpen) {
                                  setExpandedColKey(null);
                                } else {
                                  setExpandedColKey(key);
                                  setColTestInput(
                                    effRule.example ||
                                      (key === 'unique_id' ? '02fe23bcs 127' : key === 'full_name' ? 'aARAv  shARMA' : isPhone ? '+91 98765-43210' : 'sample text')
                                  );
                                }
                              }}
                              style={[styles.fmtToggleBtn, isOpen && styles.fmtToggleBtnOpen]}
                            >
                              <Text style={{ fontSize: 10.5, fontWeight: '800', color: isOpen ? '#FFFFFF' : '#0F2747' }}>
                                {isOpen ? 'Done' : 'Format'}
                              </Text>
                            </Pressable>
                            <Pressable
                              disabled={locked}
                              onPress={() => toggleReqCol(key)}
                              style={[styles.reqToggle, isReq ? styles.reqToggleOn : styles.reqToggleOff, locked && { opacity: 0.7 }]}
                            >
                              <Text style={{ fontSize: 10, fontWeight: '800', color: isReq ? '#FFFFFF' : '#475569' }}>
                                {isReq ? 'REQUIRED' : 'OPTIONAL'}
                              </Text>
                            </Pressable>
                            <Pressable onPress={() => moveExcelCol(key, -1)} style={styles.miniBtn}><Text>↑</Text></Pressable>
                            <Pressable onPress={() => moveExcelCol(key, 1)} style={styles.miniBtn}><Text>↓</Text></Pressable>
                            <Pressable disabled={locked} onPress={() => setActiveExcelCols(activeExcelCols.filter((c) => c !== key))} style={[styles.miniBtn, locked && { opacity: 0.35 }]}>
                              <Text style={{ color: '#DC2626', fontWeight: '900' }}>✕</Text>
                            </Pressable>
                          </View>

                          {isOpen ? (
                            <View style={styles.colDrawer}>
                              {isUrl ? (
                                <Text style={{ fontSize: 12, color: '#475569' }}>Photo URLs are trimmed only — upper/lower case is always preserved so links keep working.</Text>
                              ) : isDate ? (
                                <Text style={{ fontSize: 12, color: '#475569' }}>Accepts Excel dates, DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD and saves as YYYY-MM-DD.</Text>
                              ) : isPhone ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>Clean phone numbers (keep digits & leading + only)</Text>
                                  <Pressable
                                    onPress={() => updateFieldRule(key, { strip_non_digits_phone: !effRule.strip_non_digits_phone })}
                                    style={[styles.pill, effRule.strip_non_digits_phone && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                                  >
                                    <Text style={{ fontSize: 11, fontWeight: '800', color: effRule.strip_non_digits_phone ? '#FFF' : '#334155' }}>
                                      {effRule.strip_non_digits_phone ? 'ON' : 'OFF'}
                                    </Text>
                                  </Pressable>
                                </View>
                              ) : (
                                <View style={{ gap: 8 }}>
                                  {/* Row 1: Text Case */}
                                  <View style={{ gap: 4 }}>
                                    <Text style={styles.drawerLbl}>Text Case</Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                      {([['TITLE', 'Title Case (Aarav)'], ['UPPER', 'UPPERCASE (ABC)'], ['LOWER', 'lowercase (abc)'], ['AS_TYPED', 'As Typed']] as Array<[TextCaseMode, string]>).map(([m, lbl]) => (
                                        <Pressable key={m} onPress={() => updateFieldRule(key, { text_case: m })} style={[styles.chip, effRule.text_case === m && styles.chipActive]}>
                                          <Text style={{ fontSize: 11, fontWeight: '700', color: effRule.text_case === m ? '#FFF' : '#334155' }}>{lbl}</Text>
                                        </Pressable>
                                      ))}
                                    </View>
                                  </View>

                                  {/* Row 2: Spaces */}
                                  <View style={{ gap: 4 }}>
                                    <Text style={styles.drawerLbl}>Spaces</Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                      {([['COLLAPSE', 'Clean extra spaces'], ['REMOVE', 'Remove all spaces'], ['DISALLOW', 'Reject spaces'], ['KEEP', 'Keep as typed']] as Array<[FieldSpaceMode, string]>).map(([m, lbl]) => (
                                        <Pressable key={m} onPress={() => updateFieldRule(key, { space_mode: m })} style={[styles.chip, effRule.space_mode === m && styles.chipActive]}>
                                          <Text style={{ fontSize: 11, fontWeight: '700', color: effRule.space_mode === m ? '#FFF' : '#334155' }}>{lbl}</Text>
                                        </Pressable>
                                      ))}
                                    </View>
                                  </View>

                                  {/* Row 3: Optional Example / Pattern */}
                                  <View style={{ gap: 6, paddingTop: 6, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                      <Text style={styles.drawerLbl}>Restrict to a specific format (optional)</Text>
                                      <Pressable
                                        onPress={() => updateFieldRule(key, { pattern_enabled: !effRule.pattern_enabled })}
                                        style={[styles.chip, effRule.pattern_enabled && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                                      >
                                        <Text style={{ fontSize: 11, fontWeight: '800', color: effRule.pattern_enabled ? '#FFF' : '#334155' }}>
                                          {effRule.pattern_enabled ? '✓ Pattern ON' : 'OFF (Any text)'}
                                        </Text>
                                      </Pressable>
                                    </View>

                                    {effRule.pattern_enabled ? (
                                      <View style={{ gap: 6 }}>
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                                          <TextInput
                                            value={effRule.example}
                                            onChangeText={(v) => {
                                              const pat = v.trim() ? deriveSrnPatternFromExample(v, effRule.space_mode === 'DISALLOW' ? 'DISALLOW' : effRule.space_mode === 'REMOVE' ? 'REMOVE' : 'KEEP_SINGLE') : '';
                                              const pd = v.trim() ? extractPrefixAndDigits(v, effRule.space_mode === 'REMOVE' ? 'REMOVE' : 'KEEP_SINGLE') : null;
                                              updateFieldRule(key, {
                                                example: v,
                                                pattern: pat,
                                                prefix: pd?.prefix ?? effRule.prefix,
                                                pad_digits: pd?.digits ?? effRule.pad_digits
                                              });
                                            }}
                                            placeholder="Example: e.g. 02FE23BCS127 or ROUTE-04"
                                            style={[styles.compactInput, { flex: 1, minWidth: 190 }]}
                                          />
                                          {effRule.pattern ? (
                                            <Text style={{ fontSize: 10.5, color: '#0F766E', fontWeight: '800' }}>
                                              Rule: {effRule.pattern}
                                            </Text>
                                          ) : null}
                                        </View>
                                        <Text style={{ fontSize: 10.5, color: '#64748B' }}>
                                          Just type one valid example — we build the rule automatically (# = digit, A = letter).
                                        </Text>

                                        {/* Optional short-code prefix (e.g. 070 -> 02FE23BCS070) */}
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                          <Pressable
                                            onPress={() => updateFieldRule(key, { auto_prefix_enabled: !effRule.auto_prefix_enabled })}
                                            style={[styles.chip, effRule.auto_prefix_enabled && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                                          >
                                            <Text style={{ fontSize: 10.5, fontWeight: '800', color: effRule.auto_prefix_enabled ? '#FFF' : '#334155' }}>
                                              {effRule.auto_prefix_enabled ? '✓ Short numbers auto-complete' : '+ Auto-complete short numbers (e.g. 070)'}
                                            </Text>
                                          </Pressable>
                                          {effRule.auto_prefix_enabled ? (
                                            <>
                                              <TextInput
                                                value={effRule.prefix}
                                                onChangeText={(v) => updateFieldRule(key, { prefix: v })}
                                                placeholder="Prefix e.g. 02FE23BCS"
                                                style={[styles.compactInput, { width: 135 }]}
                                              />
                                              <TextInput
                                                value={String(effRule.pad_digits ?? 3)}
                                                onChangeText={(v) => {
                                                  const n = Number(v.replace(/\D+/g, ''));
                                                  updateFieldRule(key, { pad_digits: n > 0 ? Math.min(10, n) : null });
                                                }}
                                                placeholder="Digits"
                                                keyboardType="numeric"
                                                style={[styles.compactInput, { width: 60 }]}
                                              />
                                              <Text style={{ fontSize: 10.5, color: '#64748B' }}>digits</Text>
                                            </>
                                          ) : null}
                                        </View>
                                      </View>
                                    ) : null}
                                  </View>

                                  {/* Quick inline test */}
                                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 6, borderTopWidth: 1, borderColor: '#E2E8F0' }}>
                                    <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Test:</Text>
                                    <TextInput
                                      value={colTestInput}
                                      onChangeText={setColTestInput}
                                      placeholder="Type sample value..."
                                      style={[styles.compactInput, { flex: 1, minWidth: 150, height: 32 }]}
                                    />
                                    {testRes && colTestInput.trim() ? (
                                      <Badge
                                        label={testRes.valid ? `✓ ${testRes.value}` : `✕ ${testRes.reason ?? 'Invalid'}`}
                                        color={testRes.valid ? '#16A34A' : '#DC2626'}
                                      />
                                    ) : null}
                                    <Pressable onPress={() => resetFieldRule(key)}>
                                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B', textDecorationLine: 'underline' }}>Reset</Text>
                                    </Pressable>
                                  </View>
                                </View>
                              )}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}

                    <Text style={[styles.lbl, { marginTop: 12, marginBottom: 6 }]}>Add Existing Columns</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                      {allExcelColOptions.filter((c) => !activeExcelCols.includes(c.key)).map((c) => (
                        <Pressable key={c.key} onPress={() => setActiveExcelCols([...activeExcelCols, c.key])} style={styles.pill}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>+ {c.label}</Text>
                        </Pressable>
                      ))}
                    </View>

                    <View style={styles.addFieldBox}>
                      <Text style={styles.lbl}>+ Create Brand-New Custom Column for {excelType === 'STUDENT' ? 'Students' : 'Staff'}</Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 6 }}>
                        <TextInput
                          value={newExcelFieldLabel}
                          onChangeText={setNewExcelFieldLabel}
                          placeholder={excelType === 'STAFF' ? 'e.g. Qualification' : 'e.g. Bus Route'}
                          style={[styles.compactInput, { flex: 1, minWidth: 150 }]}
                        />
                        <Pressable onPress={() => setNewExcelFieldReq((v) => !v)} style={[styles.pill, newExcelFieldReq && { backgroundColor: '#DC2626', borderColor: '#DC2626' }]}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: newExcelFieldReq ? '#FFF' : '#334155' }}>
                            {newExcelFieldReq ? 'Required *' : 'Optional'}
                          </Text>
                        </Pressable>
                        <Button
                          label="Add Column"
                          variant="accent"
                          onPress={async () => {
                            if (!newExcelFieldLabel.trim()) return;
                            await addCustomField(excelType, newExcelFieldLabel.trim(), newExcelFieldReq);
                            setNewExcelFieldLabel('');
                            setNewExcelFieldReq(false);
                          }}
                        />
                      </View>
                    </View>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                      <Button label="Save Excel Format" variant="accent" size="lg" loading={savingExcelFmt} onPress={() => void saveExcelFormat()} />
                      <Button label="Next: Download & Import →" variant="primary" size="lg" onPress={() => setTab('import_qr')} />
                    </View>
                  </View>

                  {/* Live Spreadsheet Preview */}
                  <View style={{ flex: 1, minWidth: 240 }}>
                    <Text style={styles.lbl}>Live Excel Sheet Preview</Text>
                    <Text style={{ fontSize: 11, color: '#64748B', marginBottom: 8 }}>
                      This is exactly how your downloaded Excel (.xlsx) and CSV templates will look.
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator>
                      <View style={styles.sheetWrap}>
                        {/* Letters Row */}
                        <View style={{ flexDirection: 'row' }}>
                          <View style={[styles.sheetCell, styles.sheetIndexCell]}><Text style={styles.sheetIndexTxt}> </Text></View>
                          {activeExcelCols.map((k, idx) => (
                            <View key={`l-${k}`} style={[styles.sheetCell, styles.sheetLetterCell]}>
                              <Text style={styles.sheetLetterTxt}>{colLetter(idx)}</Text>
                            </View>
                          ))}
                        </View>
                        {/* Row 1: Headers */}
                        <View style={{ flexDirection: 'row' }}>
                          <View style={[styles.sheetCell, styles.sheetIndexCell]}><Text style={styles.sheetIndexTxt}>1</Text></View>
                          {activeExcelCols.map((k) => {
                            const isReq = k === 'unique_id' || k === 'full_name' || activeReqCols.includes(k);
                            return (
                              <View key={`h-${k}`} style={[styles.sheetCell, styles.sheetHeadCell]}>
                                <Text style={styles.sheetHeadTxt} numberOfLines={1}>
                                  {getColLabel(k)}{isReq ? ' *' : ''}
                                </Text>
                                <Text style={{ fontSize: 9, fontWeight: '800', color: isReq ? '#FCA5A5' : '#94A3B8' }}>
                                  {isReq ? 'REQUIRED' : 'blank ok'}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                        {/* Row 2: Sample Data */}
                        <View style={{ flexDirection: 'row' }}>
                          <View style={[styles.sheetCell, styles.sheetIndexCell]}><Text style={styles.sheetIndexTxt}>2</Text></View>
                          {activeExcelCols.map((k) => (
                            <View key={`s-${k}`} style={styles.sheetCell}>
                              <Text style={{ fontSize: 11, color: '#475569', fontStyle: 'italic' }} numberOfLines={1}>
                                {sampleForCol(k, excelType, excelCfg)}
                              </Text>
                            </View>
                          ))}
                        </View>
                        {/* Row 3: Blank entry example */}
                        <View style={{ flexDirection: 'row' }}>
                          <View style={[styles.sheetCell, styles.sheetIndexCell]}><Text style={styles.sheetIndexTxt}>3</Text></View>
                          {activeExcelCols.map((k) => {
                            const isReq = k === 'unique_id' || k === 'full_name' || activeReqCols.includes(k);
                            return (
                              <View key={`b-${k}`} style={[styles.sheetCell, { backgroundColor: isReq ? '#FEF2F2' : '#FFFFFF' }]}>
                                <Text style={{ fontSize: 10, color: isReq ? '#DC2626' : '#CBD5E1' }}>
                                  {isReq ? 'must fill' : 'optional'}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      </View>
                    </ScrollView>
                    <Text style={{ fontSize: 11, color: '#475569', marginTop: 8 }}>
                      • <Text style={{ fontWeight: '800', color: '#DC2626' }}>REQUIRED *</Text> columns cannot be left blank during upload.{'\n'}
                      • Click <Text style={{ fontWeight: '800', color: '#0F2747' }}>Format</Text> on any column to control text casing, spaces, or an example pattern (like <Text style={{ fontWeight: '700' }}>02FE23BCS127</Text> or <Text style={{ fontWeight: '700' }}>070 → 02FE23BCS070</Text>).{'\n'}
                      • All changes apply automatically during Excel Check, Bulk Import, and manual Add/Edit.
                    </Text>
                  </View>
                </View>
              </Card>
            </View>
          ) : null}

          {/* TAB 3: 4-STEP BULK IMPORT WIZARD & READY ID CARDS DIRECTORY */}
          {tab === 'import_qr' ? (
            <View style={{ gap: 14 }}>
              {/* Top KPI Summary Strip */}
              <View style={styles.kpiRow}>
                <View style={[styles.kpiCard, { borderTopColor: '#0F2747' }]}>
                  <Text style={styles.kpiVal}>{kpiTotalPeople}</Text>
                  <Text style={styles.kpiLbl}>Total People</Text>
                </View>
                <View style={[styles.kpiCard, { borderTopColor: '#16A34A' }]}>
                  <Text style={[styles.kpiVal, { color: '#15803D' }]}>{kpiActivePermQr}</Text>
                  <Text style={styles.kpiLbl}>Active Permanent QRs</Text>
                </View>
                <Pressable onPress={() => setDirectoryType('MISSING_QR')} style={[styles.kpiCard, { borderTopColor: kpiMissingQr > 0 ? '#DC2626' : '#94A3B8' }]}>
                  <Text style={[styles.kpiVal, { color: kpiMissingQr > 0 ? '#DC2626' : '#475569' }]}>{kpiMissingQr}</Text>
                  <Text style={styles.kpiLbl}>Missing QR</Text>
                </Pressable>
                <View style={[styles.kpiCard, { borderTopColor: '#0D9488' }]}>
                  <Text style={[styles.kpiVal, { color: '#0F766E' }]}>{kpiStudentsCount} / {kpiStaffCount}</Text>
                  <Text style={styles.kpiLbl}>Students / Staff</Text>
                </View>
              </View>

              {/* 4-Step Visual Progress Wizard */}
              <Card>
                <View style={styles.cardTop}>
                  <View style={{ flex: 1, minWidth: 260 }}>
                    <Text style={styles.secTitle}>Bulk Import & Issue Permanent QR ID Cards (EC-H)</Text>
                    <Text style={{ fontSize: 12, color: '#64748B' }}>
                      Follow the 4 quick steps below to import Students or Staff and generate long-term laminated QR ID cards.{' '}
                      <Text onPress={() => setTab('temp')} style={{ color: '#0D9488', fontWeight: '800', textDecorationLine: 'underline' }}>
                        Need a 1-day temp pass? Go to Tab 4 →
                      </Text>
                    </Text>
                  </View>
                  <View style={styles.pillRow}>
                    {(['STUDENT', 'STAFF'] as const).map((t) => (
                      <Pressable
                        key={t}
                        onPress={() => {
                          setExcelType(t);
                          setSelectedFile(null);
                          setValidationReport(null);
                          setImportResult(null);
                          setImportStep(1);
                        }}
                        style={[styles.pill, excelType === t && styles.pillActive]}
                      >
                        <Text style={{ fontWeight: '700', fontSize: 12, color: excelType === t ? '#FFF' : '#334155' }}>
                          {t === 'STUDENT' ? 'Students' : 'Staff / Faculty'}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                {/* Step Progress Bar */}
                <View style={styles.wizardBar}>
                  {[
                    { n: 1 as const, title: '1. Get Template' },
                    { n: 2 as const, title: '2. Upload & Check' },
                    { n: 3 as const, title: '3. Confirm & Issue' },
                    { n: 4 as const, title: '4. Ready to Print' }
                  ].map((s, idx) => {
                    const isActive = importStep === s.n;
                    const isDone =
                      importStep > s.n ||
                      (s.n === 2 && Boolean(validationReport)) ||
                      (s.n === 4 && Boolean(importResult));
                    return (
                      <React.Fragment key={s.n}>
                        <Pressable
                          onPress={() => {
                            if (s.n === 3 && !selectedFile) { setImportStep(2); return; }
                            if (s.n === 4 && !importResult) return;
                            setImportStep(s.n);
                          }}
                          style={[
                            styles.wizardNode,
                            isActive && styles.wizardNodeActive,
                            isDone && !isActive && styles.wizardNodeDone
                          ]}
                        >
                          <View style={[styles.wizardCircle, isActive && styles.wizardCircleActive, isDone && !isActive && styles.wizardCircleDone]}>
                            <Text style={{ fontSize: 11, fontWeight: '900', color: isActive || isDone ? '#FFFFFF' : '#475569' }}>
                              {isDone && !isActive ? '✓' : s.n}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 12, fontWeight: isActive ? '900' : '700', color: isActive ? '#0F2747' : isDone ? '#15803D' : '#64748B' }}>
                            {s.title}
                          </Text>
                        </Pressable>
                        {idx < 3 ? <View style={[styles.wizardLine, importStep > s.n && { backgroundColor: '#16A34A' }]} /> : null}
                      </React.Fragment>
                    );
                  })}
                </View>

                {/* Active Wizard Step Body */}
                <View style={styles.wizardBody}>
                  {importStep === 1 ? (
                    <View style={{ gap: 12 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>
                        Step 1: Download the {excelType === 'STAFF' ? 'Staff / Faculty' : 'Student'} Template
                      </Text>
                      <Text style={{ fontSize: 13, color: '#475569' }}>
                        Fill one row per person using your <Text style={{ fontWeight: '800' }}>{activeExcelCols.length} configured columns</Text> (includes a <Text style={{ fontWeight: '800' }}>Field Guide</Text> tab inside Excel showing which columns are Required *).
                      </Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Badge
                          label={`${activeExcelCols.length} columns · Auto-formatted using your Tab 2 rules`}
                          color="#0D9488"
                        />
                        {getEffectiveFieldRule('unique_id', excelCfg).pattern_enabled && getEffectiveFieldRule('unique_id', excelCfg).example ? (
                          <Badge label={`ID example: ${getEffectiveFieldRule('unique_id', excelCfg).example}`} color="#0F2747" />
                        ) : null}
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                        <Button label="Download Blank Excel (.xlsx)" variant="primary" size="lg" onPress={() => void downloadTemplate('xlsx')} />
                        <Button label="Download Blank CSV (.csv)" variant="outline" size="lg" onPress={() => void downloadTemplate('csv')} />
                        <Pressable onPress={() => setTab('excel_setup')} style={styles.linkChip}>
                          <Text style={{ fontSize: 12, fontWeight: '800', color: '#0D9488' }}>Edit Columns in Tab 2 →</Text>
                        </Pressable>
                      </View>
                      <View style={styles.subtleDivider} />
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <Text style={{ fontSize: 12, color: '#64748B' }}>
                          Want to edit existing records in bulk? Export your saved list first:
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <Button label="Export Saved (.xlsx)" variant="outline" onPress={() => void exportRoster('xlsx')} />
                          <Button label="Export Saved (.csv)" variant="outline" onPress={() => void exportRoster('csv')} />
                        </View>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 6 }}>
                        <Button label="I Have My Filled File → Next: Upload & Check" variant="accent" size="lg" onPress={() => setImportStep(2)} />
                      </View>
                    </View>
                  ) : null}

                  {importStep === 2 ? (
                    <View style={{ gap: 12 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>
                        Step 2: Upload & Check Your File (No Changes Saved Yet)
                      </Text>
                      <Text style={{ fontSize: 13, color: '#475569' }}>
                        We verify every row for missing required fields, bad dates, and duplicate IDs before saving anything to the database.
                      </Text>

                      <View style={styles.dropZone}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>
                          {selectedFile ? `Selected: ${selectedFile.name}` : `Choose your filled ${excelType === 'STAFF' ? 'Staff' : 'Student'} Excel (.xlsx) or CSV (.csv) file`}
                        </Text>
                        {selectedFile ? (
                          <Badge label={`${Math.max(1, Math.round((selectedFile.size || 0) / 1024))} KB · Ready to check`} color="#0D9488" />
                        ) : (
                          <Text style={{ fontSize: 11, color: '#64748B', marginBottom: 8 }}>Up to 1,000 rows per batch</Text>
                        )}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 10 }}>
                          {Platform.OS === 'web' ? (
                            // @ts-ignore web-only clean file picker button
                            <label style={{ background: '#0F2747', color: '#FFFFFF', padding: '10px 18px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                              {selectedFile ? 'Choose Different File' : 'Choose Excel / CSV File'}
                              <input
                                ref={fileInputRef}
                                type="file"
                                accept=".xlsx,.csv"
                                style={{ display: 'none' }}
                                onChange={(e: any) => {
                                  setSelectedFile(e.target.files?.[0] ?? null);
                                  setValidationReport(null);
                                  setImportResult(null);
                                  setErr(null);
                                }}
                              />
                            </label>
                          ) : null}
                          {selectedFile ? (
                            <Button label={validating ? 'Checking...' : 'Check File Now'} variant="accent" size="lg" loading={validating} onPress={() => void runValidateFile()} />
                          ) : null}
                        </View>
                      </View>

                      {validationReport ? (
                        <View style={styles.valReportBox}>
                          <View style={styles.cardTop}>
                            <Text style={{ fontWeight: '900', fontSize: 14, color: '#0F2747' }}>
                              Dry-Run Report — {validationReport.filename}
                            </Text>
                            {validationReport.invalid_count > 0 ? (
                              <Button label="Download Errors (.csv)" variant="outline" onPress={downloadErrorReportCsv} />
                            ) : null}
                          </View>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                            <Badge label={`Total Rows: ${validationReport.total_rows}`} color="#0F2747" />
                            <Badge label={`✓ Valid & New: ${validationReport.new_count}`} color="#16A34A" />
                            <Badge label={`⚠ Duplicates in DB: ${validationReport.duplicate_count}`} color="#D97706" />
                            <Badge label={`✕ Invalid: ${validationReport.invalid_count}`} color="#DC2626" />
                            {validationReport.auto_fixed_count > 0 ? (
                              <Badge label={`✨ Auto-Normalized: ${validationReport.auto_fixed_count}`} color="#0D9488" />
                            ) : null}
                          </View>
                          {validationReport.normalized_preview?.length > 0 ? (
                            <View style={{ backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', borderRadius: 8, padding: 10, marginBottom: 10 }}>
                              <Text style={{ fontWeight: '800', fontSize: 12, color: '#0F766E', marginBottom: 4 }}>
                                Auto-Normalization Preview (Before → After)
                              </Text>
                              {validationReport.normalized_preview.slice(0, 10).map((n: any, i: number) => (
                                <Text key={i} style={{ fontSize: 11, color: '#115E59', marginBottom: 2 }}>
                                  • Row {n.row} [{n.field}]: <Text style={{ color: '#64748B' }}>{n.before}</Text> → <Text style={{ fontWeight: '900' }}>{n.after}</Text>
                                </Text>
                              ))}
                            </View>
                          ) : null}
                          {validationReport.invalid_rows?.length > 0 ? (
                            <ScrollView style={{ maxHeight: 170, backgroundColor: '#FEF2F2', borderRadius: 8, padding: 10 }}>
                              <Text style={{ fontWeight: '800', fontSize: 12, color: '#991B1B', marginBottom: 4 }}>
                                Invalid Rows (Fix in Excel or they will be skipped):
                              </Text>
                              {validationReport.invalid_rows.map((r: any, i: number) => (
                                <Text key={i} style={{ fontSize: 11, color: '#7F1D1D', marginBottom: 2 }}>
                                  • Row {r.row} ({r.unique_id || 'no ID'}) — <Text style={{ fontWeight: '800' }}>{r.field}</Text>: {r.reason}
                                </Text>
                              ))}
                            </ScrollView>
                          ) : (
                            <Text style={{ fontSize: 12, fontWeight: '800', color: '#166534' }}>
                              Every row passed validation! Click Next to confirm duplicate handling and issue QR cards.
                            </Text>
                          )}
                        </View>
                      ) : null}

                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                        <Button label="← Back to Template" variant="outline" onPress={() => setImportStep(1)} />
                        <Button
                          label="Next: Confirm & Issue →"
                          variant="accent"
                          size="lg"
                          disabled={!selectedFile}
                          onPress={() => setImportStep(3)}
                        />
                      </View>
                    </View>
                  ) : null}

                  {importStep === 3 ? (
                    <View style={{ gap: 12 }}>
                      <Text style={{ fontSize: 15, fontWeight: '900', color: '#0F2747' }}>
                        Step 3: Choose Duplicate Handling & Issue Permanent QRs
                      </Text>
                      <Text style={{ fontSize: 13, color: '#475569' }}>
                        File ready: <Text style={{ fontWeight: '800', color: '#0F2747' }}>{selectedFile?.name ?? 'None selected'}</Text>
                        {validationReport ? ` · ${validationReport.valid_count} valid (${validationReport.new_count} new, ${validationReport.duplicate_count} existing, ${validationReport.invalid_count} invalid)` : ''}
                      </Text>

                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                        <Pressable
                          onPress={() => setDuplicateMode('UPDATE')}
                          style={[styles.radioCard, duplicateMode === 'UPDATE' && styles.radioCardActive]}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                            <View style={[styles.radioDot, duplicateMode === 'UPDATE' && styles.radioDotActive]} />
                            <Text style={{ fontWeight: '900', fontSize: 13, color: '#0F2747' }}>Update Existing Records</Text>
                          </View>
                          <Text style={{ fontSize: 12, color: '#475569' }}>
                            If an ID/SRN already exists, update their name, class, phone & custom fields. Existing active QR stays valid.
                          </Text>
                        </Pressable>

                        <Pressable
                          onPress={() => setDuplicateMode('SKIP')}
                          style={[styles.radioCard, duplicateMode === 'SKIP' && styles.radioCardActive]}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                            <View style={[styles.radioDot, duplicateMode === 'SKIP' && styles.radioDotActive]} />
                            <Text style={{ fontWeight: '900', fontSize: 13, color: '#0F2747' }}>Skip Duplicate Rows</Text>
                          </View>
                          <Text style={{ fontSize: 12, color: '#475569' }}>
                            Leave existing records completely untouched and only add brand-new rows with new Permanent QR ID cards.
                          </Text>
                        </Pressable>
                      </View>

                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                        <Button label="← Back to Upload & Check" variant="outline" onPress={() => setImportStep(2)} />
                        <Button
                          label={
                            importing
                              ? 'Importing & Generating QRs...'
                              : validationReport
                                ? `Import & Issue Permanent QRs (${validationReport.valid_count} Valid)`
                                : 'Import & Issue Permanent QRs'
                          }
                          variant="accent"
                          size="lg"
                          loading={importing}
                          onPress={() => void runConfirmImport()}
                        />
                      </View>
                    </View>
                  ) : null}

                  {importStep === 4 ? (
                    <View style={{ gap: 12 }}>
                      <View style={styles.doneBanner}>
                        <Text style={{ fontSize: 18, fontWeight: '900', color: '#166534' }}>
                          ✓ Import Complete & Permanent QRs Issued!
                        </Text>
                        {importResult ? (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
                            <Badge label={`+${importResult.created_count} New Added`} color="#16A34A" />
                            <Badge label={`${importResult.updated_count} Updated`} color="#0F2747" />
                            <Badge label={`${importResult.skipped_count ?? 0} Skipped`} color="#64748B" />
                            <Badge label={`${importResult.cards_issued_count} Permanent QR(s) Issued`} color="#0D9488" />
                            {importResult.error_count > 0 ? <Badge label={`${importResult.error_count} Error(s)`} color="#DC2626" /> : null}
                          </View>
                        ) : null}
                      </View>

                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        <Button
                          label={
                            importResult?.affected_person_ids?.length
                              ? `Print Newly Imported Cards (${importResult.affected_person_ids.length}) — A4 PDF`
                              : 'Open Print Sheet (A4 PDF)'
                          }
                          variant="accent"
                          size="lg"
                          onPress={() =>
                            openPrintModal({
                              category: excelType === 'STAFF' ? 'STAFF' : 'STUDENT',
                              personIds: importResult?.affected_person_ids?.length ? importResult.affected_person_ids : undefined,
                              label: importResult?.affected_person_ids?.length
                                ? `${plural(importResult.affected_person_ids.length, `newly imported ${excelType.toLowerCase()} card`)}`
                                : `All ${excelType.toLowerCase()} cards`
                            })
                          }
                        />
                        <Button
                          label="Import Another Batch"
                          variant="outline"
                          size="lg"
                          onPress={() => {
                            setImportResult(null);
                            setValidationReport(null);
                            setSelectedFile(null);
                            setImportStep(1);
                          }}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              </Card>

              {/* Ready ID Cards Directory */}
              <View ref={directoryScrollRef}>
                <Card>
                  <View style={styles.cardTop}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <Text style={[styles.secTitle, { marginBottom: 0, marginRight: 6 }]}>Ready ID Cards Directory ({filteredPeople.length})</Text>
                      {[
                        { key: 'ALL' as const, label: `All (${kpiTotalPeople})` },
                        { key: 'STUDENT' as const, label: `Students (${kpiStudentsCount})` },
                        { key: 'STAFF' as const, label: `Staff (${kpiStaffCount})` },
                        { key: 'MISSING_QR' as const, label: `Missing QR (${kpiMissingQr})` }
                      ].map((f) => (
                        <Pressable key={f.key} onPress={() => setDirectoryType(f.key)} style={[styles.pill, directoryType === f.key && styles.pillActive]}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: directoryType === f.key ? '#FFF' : '#334155' }}>
                            {f.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <TextInput value={searchQ} onChangeText={setSearchQ} placeholder="Search name, ID, class..." style={styles.searchBox} />
                      <Button
                        label={selectedPersonIds.length > 0 && selectedPersonIds.length === filteredPeople.length ? 'Clear Sel.' : 'Select All'}
                        variant="outline"
                        onPress={() =>
                          setSelectedPersonIds(
                            selectedPersonIds.length === filteredPeople.length && filteredPeople.length > 0
                              ? []
                              : filteredPeople.map((p) => p.id)
                          )
                        }
                      />
                      <Button
                        label="+ Add Person"
                        variant="accent"
                        onPress={() => {
                          setEditingPerson(null);
                          setPersonErrors({});
                          const nextOpen = !showAddForm;
                          setShowAddForm(nextOpen);
                          if (nextOpen) {
                            setTimeout(() => {
                              if (Platform.OS === 'web' && typeof (directoryScrollRef.current as any)?.scrollIntoView === 'function') {
                                (directoryScrollRef.current as any).scrollIntoView({ behavior: 'smooth', block: 'start' });
                              } else {
                                scrollToTop();
                              }
                            }, 60);
                          }
                        }}
                      />
                      {selectedPersonIds.length > 0 ? (
                        <Button
                          label={`Print Selected (${selectedPersonIds.length})`}
                          variant="primary"
                          onPress={() =>
                            openPrintModal({
                              category: directoryType === 'STAFF' ? 'STAFF' : 'STUDENT',
                              personIds: selectedPersonIds,
                              label: `${selectedPersonIds.length} selected Permanent ID cards`
                            })
                          }
                        />
                      ) : null}
                    </View>
                  </View>

                  {showAddForm ? (
                    <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: '#CBD5E1', paddingVertical: 14, marginBottom: 12 }}>
                      <View style={styles.pillRow}>
                        {(['STUDENT', 'STAFF'] as const).map((ft) => (
                          <Pressable key={ft} disabled={Boolean(editingPerson)} onPress={() => setFormType(ft)} style={[styles.pill, formType === ft && styles.pillActive]}>
                            <Text style={{ fontWeight: '700', fontSize: 12, color: formType === ft ? '#FFF' : '#334155' }}>{ft === 'STUDENT' ? 'Student' : 'Staff / Faculty'}</Text>
                          </Pressable>
                        ))}
                      </View>
                      <View style={styles.grid}>
                        <View style={{ minWidth: 200, flex: 1 }}>
                          <FormField
                            label={formType === 'STUDENT' ? (editingPerson ? 'SRN / Student ID (Locked)' : 'SRN / Student ID') : (editingPerson ? 'Employee ID (Locked)' : 'Employee ID')}
                            required={!editingPerson}
                            editable={!editingPerson}
                            error={personErrors.unique_id}
                            placeholder={getEffectiveFieldRule('unique_id', templates[formType].excel_config).example || (formType === 'STUDENT' ? 'e.g. 02FE23BCS127' : 'e.g. EMP2026001')}
                            value={personForm.unique_id}
                            onChangeText={(v) => setPersonForm({ ...personForm, unique_id: v })}
                          />
                          {(() => {
                            const r = getEffectiveFieldRule('unique_id', templates[formType].excel_config);
                            return r.pattern_enabled && (r.example || r.pattern) ? (
                              <Text style={{ fontSize: 10.5, color: '#0F766E', marginTop: -6, marginBottom: 6 }}>
                                Format: {r.example || r.pattern} · auto-cleaned on save
                              </Text>
                            ) : null;
                          })()}
                        </View>
                        <FormField label="First Name" required error={personErrors.first_name} value={personForm.first_name} onChangeText={(v) => setPersonForm({ ...personForm, first_name: v })} />
                        <FormField label="Middle Name" value={personForm.middle_name} onChangeText={(v) => setPersonForm({ ...personForm, middle_name: v })} />
                        <FormField label="Last Name" required error={personErrors.last_name} value={personForm.last_name} onChangeText={(v) => setPersonForm({ ...personForm, last_name: v })} />
                        <View style={{ minWidth: 200, flex: 1 }}>
                          <CalendarDatePickerField
                            label="Date of Birth (DD-MM-YYYY)"
                            value={personForm.date_of_birth}
                            onChange={(v) => setPersonForm({ ...personForm, date_of_birth: v })}
                            displayFormat="dd-mm-yyyy"
                            minYear={1940}
                            maxYear={new Date().getFullYear()}
                            maxDate={getTodayISO()}
                            allowManualTyping
                            placeholder="DD-MM-YYYY"
                            error={personErrors.date_of_birth}
                          />
                        </View>
                        <FormField label={formType === 'STUDENT' ? 'Class / Grade' : 'Class'} value={personForm.class_name} onChangeText={(v) => setPersonForm({ ...personForm, class_name: v })} />
                        <FormField label="Division / Section" value={personForm.section} onChangeText={(v) => setPersonForm({ ...personForm, section: v })} />
                        {formType === 'STUDENT' ? (
                          <>
                            <FormField label="Parent First Name" value={personForm.guardian_first_name} onChangeText={(v) => setPersonForm({ ...personForm, guardian_first_name: v })} />
                            <FormField label="Parent Middle Name" value={personForm.guardian_middle_name} onChangeText={(v) => setPersonForm({ ...personForm, guardian_middle_name: v })} />
                            <FormField label="Parent Last Name" value={personForm.guardian_last_name} onChangeText={(v) => setPersonForm({ ...personForm, guardian_last_name: v })} />
                          </>
                        ) : null}
                        <View style={{ minWidth: 185, flex: 1 }}>
                          <SelectField
                            label="Gender"
                            value={(personForm.gender || '').toUpperCase()}
                            placeholder="Select Gender"
                            options={[...GENDER_OPTIONS]}
                            onChangeValue={(v) => setPersonForm({ ...personForm, gender: v })}
                          />
                        </View>
                        <View style={{ minWidth: 185, flex: 1 }}>
                          <SelectField
                            label="Blood Group"
                            value={(personForm.blood_group || '').toUpperCase()}
                            placeholder="Select Blood Group"
                            options={[...BLOOD_GROUP_OPTIONS]}
                            onChangeValue={(v) => setPersonForm({ ...personForm, blood_group: v })}
                          />
                        </View>
                        <PhoneField
                    label={formType === 'STUDENT' ? 'Parent Phone' : 'Mobile Phone'}
                    value={formType === 'STUDENT' ? personForm.guardian_phone : personForm.phone}
                    onChangeDigits={(d) => setPersonForm(formType === 'STUDENT' ? { ...personForm, guardian_phone: d } : { ...personForm, phone: d })}
                  />
                        <FormField label="Photo URL / Drive Link" value={personForm.photo_url} onChangeText={(v) => setPersonForm({ ...personForm, photo_url: v })} />
                        {(formType === 'STUDENT' ? studentCustomFields : staffCustomFields).map((cf) => {
                          if (cf.field_key === 'gender') {
                            return (
                              <SelectField
                                key={cf.id}
                                label={cf.label}
                                required={Boolean(cf.is_required)}
                                error={personErrors[`cf_${cf.field_key}`]}
                                value={(customDraft[cf.field_key] ?? '').toUpperCase()}
                                placeholder="Select Gender"
                                options={[...GENDER_OPTIONS]}
                                onChangeValue={(v) => setCustomDraft((cur) => ({ ...cur, [cf.field_key]: v }))}
                              />
                            );
                          }
                          if (cf.field_key === 'blood_group') {
                            return (
                              <SelectField
                                key={cf.id}
                                label={cf.label}
                                required={Boolean(cf.is_required)}
                                error={personErrors[`cf_${cf.field_key}`]}
                                value={(customDraft[cf.field_key] ?? '').toUpperCase()}
                                placeholder="Select Blood Group"
                                options={[...BLOOD_GROUP_OPTIONS]}
                                onChangeValue={(v) => setCustomDraft((cur) => ({ ...cur, [cf.field_key]: v }))}
                              />
                            );
                          }
                          return (
                            <FormField key={cf.id} label={cf.label} required={Boolean(cf.is_required)} error={personErrors[`cf_${cf.field_key}`]} value={customDraft[cf.field_key] ?? ''} onChangeText={(v) => setCustomDraft((cur) => ({ ...cur, [cf.field_key]: v }))} />
                          );
                        })}
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <Button label={editingPerson ? 'Save Changes' : 'Add & Issue Permanent QR'} variant="accent" loading={savingPerson} onPress={() => void savePerson()} />
                        <Button label="Cancel" variant="outline" onPress={() => { setShowAddForm(false); setEditingPerson(null); }} />
                      </View>
                    </View>
                  ) : null}

                  {reissueTarget ? (
                    <View style={{ borderWidth: 1.5, borderColor: '#0D9488', borderRadius: 10, padding: 12, marginBottom: 12, backgroundColor: '#F8FAFC' }}>
                      <Text style={{ fontWeight: '800', color: '#0F2747', marginBottom: 6 }}>Reissue Permanent QR for {reissueTarget.full_name}</Text>
                      <Text style={{ fontSize: 11.5, color: '#64748B', marginBottom: 8 }}>Select a reason (or tap <b>+ Add Reason</b> / ✎ to customize the list):</Text>
                      <View style={[styles.pillRow, { alignItems: 'center' }]}>
                        {permReasons.map((r) => {
                          const label = formatIssueReasonLabel(r);
                          const active = reissueReason === r;
                          const isEditing = editingReason?.scope === 'PERM' && editingReason.oldVal === r;
                          if (isEditing) {
                            return (
                              <View key={r} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <TextInput
                                  value={editingReason.draft}
                                  onChangeText={(txt) => setEditingReason({ ...editingReason, draft: txt })}
                                  style={[styles.compactInput, { width: 140, height: 32 }]}
                                />
                                <Pressable
                                  onPress={async () => {
                                    const next = editingReason.draft.trim();
                                    if (next.length < 2) return;
                                    const updated = permReasons.map((x) => (x === r ? next : x));
                                    await saveReasonsList('PERM', updated);
                                    if (active) setReissueReason(next);
                                    setEditingReason(null);
                                  }}
                                  style={[styles.miniBtn, { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
                                >
                                  <Text style={{ color: '#FFF', fontWeight: '900' }}>✓</Text>
                                </Pressable>
                                <Pressable onPress={() => setEditingReason(null)} style={styles.miniBtn}><Text>✕</Text></Pressable>
                              </View>
                            );
                          }
                          return (
                            <View key={r} style={[styles.reasonChipWrap, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                              <Pressable onPress={() => setReissueReason(r)} style={{ paddingHorizontal: 8, paddingVertical: 5 }}>
                                <Text style={{ fontWeight: '700', fontSize: 12, color: active ? '#FFF' : '#334155' }}>{label}</Text>
                              </Pressable>
                              <Pressable onPress={() => setEditingReason({ scope: 'PERM', oldVal: r, draft: label })} style={{ paddingHorizontal: 4 }}>
                                <Text style={{ fontSize: 11, color: active ? '#CBD5E1' : '#64748B' }}>✎</Text>
                              </Pressable>
                              {permReasons.length > 1 ? (
                                <Pressable
                                  onPress={() => {
                                    const updated = permReasons.filter((x) => x !== r);
                                    void saveReasonsList('PERM', updated);
                                    if (active) setReissueReason('');
                                  }}
                                  style={{ paddingRight: 6 }}
                                >
                                  <Text style={{ fontSize: 11, fontWeight: '900', color: active ? '#FCA5A5' : '#DC2626' }}>✕</Text>
                                </Pressable>
                              ) : null}
                            </View>
                          );
                        })}
                        <Pressable onPress={() => setShowAddPermReason((v) => !v)} style={[styles.pill, { borderColor: '#0D9488', backgroundColor: '#F0FDFA' }]}>
                          <Text style={{ fontWeight: '800', fontSize: 12, color: '#0D9488' }}>+ Add Reason</Text>
                        </Pressable>
                      </View>
                      {showAddPermReason ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                          <TextInput
                            value={newPermReason}
                            onChangeText={setNewPermReason}
                            placeholder="e.g. Name Correction, Card Upgrade"
                            style={[styles.compactInput, { flex: 1, minWidth: 180, height: 34 }]}
                          />
                          <Button
                            label="Save Reason"
                            variant="accent"
                            onPress={async () => {
                              const next = newPermReason.trim();
                              if (next.length < 2) return;
                              await saveReasonsList('PERM', [...permReasons, next]);
                              setReissueReason(next);
                              setNewPermReason('');
                              setShowAddPermReason(false);
                            }}
                          />
                        </View>
                      ) : null}
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <Button label="Confirm Reissue" variant="danger" onPress={() => void confirmReissue()} />
                        <Button label="Cancel" variant="outline" onPress={() => { setReissueTarget(null); setReissueReason(''); setShowAddPermReason(false); }} />
                      </View>
                    </View>
                  ) : null}

                  {filteredPeople.length === 0 ? (
                    <View style={styles.emptyBox}>
                      <Text style={{ color: '#475569', fontSize: 13, fontWeight: '700' }}>No matching students or staff found.</Text>
                      <Text style={{ color: '#94A3B8', fontSize: 12, marginTop: 2 }}>Use the 4-step import wizard above or click "+ Add Person".</Text>
                    </View>
                  ) : (
                    filteredPeople.map((p) => {
                      const checked = selectedPersonIds.includes(p.id);
                      return (
                        <View key={p.id} style={styles.listRow}>
                          <Pressable onPress={() => setSelectedPersonIds((prev) => (checked ? prev.filter((id) => id !== p.id) : [...prev, p.id]))} style={[styles.checkBox, checked && styles.checkBoxOn]}>
                            <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>{checked ? '✓' : ''}</Text>
                          </Pressable>
                          <View style={{ flex: 1, minWidth: 180 }}>
                            <Text style={{ fontWeight: '800', color: '#0F2747' }}>{p.full_name} <Text style={{ color: '#64748B', fontWeight: '700' }}>({p.unique_id})</Text></Text>
                            <Text style={{ fontSize: 12, color: '#64748B' }}>
                              {p.person_type} · {p.class_name || '—'} {p.section || ''}{p.guardian_phone || p.phone ? ` · ${p.guardian_phone || p.phone}` : ''}
                            </Text>
                          </View>
                          <Badge label={p.active_card ? `v${p.active_card.card_version} · EC-${p.active_card.error_correction}` : 'NO CARD'} color={p.active_card ? '#16A34A' : '#DC2626'} />
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            <Button label="Print ID" variant="accent" onPress={() => openPrintModal({ category: p.person_type === 'STAFF' ? 'STAFF' : 'STUDENT', personIds: [p.id], label: p.full_name })} />
                            <Button label="Edit" variant="outline" onPress={() => setVerifyEditPerson(p)} />
                            <Button
                              label="Reissue"
                              variant="outline"
                              onPress={() => {
                                setReissueTarget(p);
                                setTimeout(() => {
                                  if (Platform.OS === 'web' && typeof (directoryScrollRef.current as any)?.scrollIntoView === 'function') {
                                    (directoryScrollRef.current as any).scrollIntoView({ behavior: 'smooth', block: 'start' });
                                  } else {
                                    scrollToTop();
                                  }
                                }, 60);
                              }}
                            />
                            <Button
                              label={p.is_active === false ? 'Reactivate' : 'Deactivate'}
                              variant={p.is_active === false ? 'accent' : 'danger'}
                              onPress={() => {
                                setStatusErr(null);
                                setStatusPerson(p);
                              }}
                            />
                          </View>
                        </View>
                      );
                    })
                  )}
                </Card>
              </View>
            </View>
          ) : null}

          {/* TAB 4: REAL-TIME TEMP PASSES, VISITOR DESK & EVENT BATCHES */}
          {tab === 'temp' && activeInstitution ? (
            <TempPassHub
              institutionId={activeInstitution.id}
              people={people}
              customReasons={tempReasons}
              onSaveReasons={(next) => saveReasonsList('TEMP', next)}
              customClasses={customClasses}
              onSaveClasses={saveClassList}
              onOpenPrintModal={(opts) => openPrintModal({ category: 'QR_ID', tempPassIds: opts.tempPassIds, eventBatchId: opts.eventBatchId, label: opts.label })}
              onCustomizeDesign={() => { setActiveCategory('QR_ID'); setTab('designer'); }}
              onToast={(msg, tone) => setToast(msg, tone)}
              onError={(msg) => setErr(msg)}
              onGoToTab3={() => setTab('import_qr')}
              scrollToTop={() => shellScrollRef.current?.scrollTo?.({ y: 0, animated: true })}
            />
          ) : null}
        </>
      )}

      {/* PRE-PRINT MODAL */}
      <Modal visible={Boolean(printModal?.open)} transparent animationType="fade" onRequestClose={() => setPrintModal(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.secTitle}>Configure & Print A4 Sheet</Text>
            <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 10 }}>
              Target: <b>{printModal?.label}</b> · Template: <b>{printModal ? CARD_CATEGORY_META[printModal.category].label : ''}</b>
            </Text>
            <View style={styles.pillRow}>
              {(['FRONT', 'BACK', 'BOTH'] as const).map((s) => (
                <Pressable key={s} onPress={() => setPrintModal((p) => (p ? { ...p, side: s } : p))} style={[styles.pill, printModal?.side === s && styles.pillActive]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: printModal?.side === s ? '#FFF' : '#334155' }}>
                    {s === 'BOTH' ? 'Front + Back' : s === 'FRONT' ? 'Front Only' : 'Back Only'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <Button label="Cancel" variant="outline" onPress={() => setPrintModal(null)} />
              <Button label={printing ? 'Preparing...' : 'Open Print Sheet'} variant="accent" loading={printing} onPress={() => void executePrint()} />
            </View>
          </View>
        </View>
      </Modal>

      <AdminPasswordVerifyModal
        visible={Boolean(verifyEditPerson)}
        targetLabel={verifyEditPerson ? `${verifyEditPerson.full_name} (${verifyEditPerson.unique_id})` : undefined}
        onCancel={() => setVerifyEditPerson(null)}
        onVerified={() => {
          const target = verifyEditPerson;
          setVerifyEditPerson(null);
          if (target) startEditPerson(target);
        }}
      />

      <DeactivateAccountModal
        visible={Boolean(statusPerson && statusPerson.is_active !== false)}
        entityLabel={statusPerson?.person_type === 'STAFF' ? 'Staff Profile' : 'Student Profile'}
        targetName={statusPerson ? `${statusPerson.full_name} (${statusPerson.unique_id})` : undefined}
        busy={statusBusy}
        serverError={statusErr}
        onCancel={() => {
          setStatusPerson(null);
          setStatusErr(null);
        }}
        onConfirm={confirmDeactivatePerson}
      />

      <ConfirmActionModal
        visible={Boolean(statusPerson && statusPerson.is_active === false)}
        title="Reactivate Profile"
        message={`Reactivate ${statusPerson?.full_name}'s (${statusPerson?.unique_id}) profile and access?`}
        confirmLabel="Reactivate"
        confirmVariant="accent"
        busy={statusBusy}
        onCancel={() => setStatusPerson(null)}
        onConfirm={() => void confirmReactivatePerson()}
      />

      <Toast message={toastState?.msg ?? null} tone={toastState?.tone ?? 'success'} durationMs={3000} onDismiss={() => setToast(null)} />
    </AppShell>
  );
}

const styles = StyleSheet.create({
  tabBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  cardTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 },
  secTitle: { fontSize: 16, fontWeight: '900', color: '#0F2747', marginBottom: 4 },
  lbl: { fontSize: 12, fontWeight: '700', color: '#0F172A' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  stepsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 6 },
  stepBox: { flex: 1, minWidth: 240, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  stepNum: { fontSize: 11, fontWeight: '900', color: '#0D9488', letterSpacing: 0.5, marginBottom: 6 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  pill: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  pillActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  checkBox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  checkBoxOn: { backgroundColor: '#0D9488', borderColor: '#0D9488' },
  searchBox: { minWidth: 190, height: 38, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 12, backgroundColor: '#FFFFFF' },
  compactInput: { height: 34, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, paddingHorizontal: 8, backgroundColor: '#FFFFFF', fontSize: 12 },
  listRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  payloadBox: { fontSize: 11, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined, backgroundColor: '#F1F5F9', padding: 8, borderRadius: 6, marginVertical: 8, color: '#0F172A' },
  colCardWrap: { borderBottomWidth: 1, borderColor: '#E2E8F0' },
  colCardWrapOpen: { backgroundColor: '#F8FAFC', borderRadius: 8, borderWidth: 1, borderColor: '#0D9488', marginVertical: 4, paddingHorizontal: 8 },
  colRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 },
  colDrawer: { paddingTop: 8, paddingBottom: 12, paddingHorizontal: 4, borderTopWidth: 1, borderColor: '#E2E8F0' },
  drawerLbl: { fontSize: 11, fontWeight: '800', color: '#334155' },
  fmtToggleBtn: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  fmtToggleBtnOpen: { backgroundColor: '#0D9488', borderColor: '#0D9488' },
  chip: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  chipActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  colLetterBadge: { width: 24, height: 24, borderRadius: 4, backgroundColor: '#E2E8F0', textAlign: 'center', lineHeight: 24, fontSize: 11, fontWeight: '900', color: '#0F2747' },
  reqToggle: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1 },
  reqToggleOn: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  reqToggleOff: { backgroundColor: '#F1F5F9', borderColor: '#CBD5E1' },
  miniBtn: { width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  addFieldBox: { padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
  srnRuleBox: { padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', gap: 6 },
  prefixBox: { marginTop: 4, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#99F6E4', backgroundColor: '#F0FDFA' },
  testerBox: { padding: 12, borderRadius: 10, borderWidth: 1.5, borderColor: '#0F2747', backgroundColor: '#F8FAFC' },
  normBox: { padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', gap: 4 },
  normLbl: { fontSize: 11, fontWeight: '800', color: '#334155', marginTop: 4, marginBottom: 2 },
  sheetWrap: { borderWidth: 1, borderColor: '#94A3B8', borderRadius: 6, overflow: 'hidden' },
  sheetCell: { width: 128, minHeight: 34, borderRightWidth: 1, borderBottomWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 8, paddingVertical: 5, justifyContent: 'center', backgroundColor: '#FFFFFF' },
  sheetIndexCell: { width: 32, alignItems: 'center', backgroundColor: '#E2E8F0' },
  sheetIndexTxt: { fontSize: 10, fontWeight: '800', color: '#475569' },
  sheetLetterCell: { minHeight: 24, alignItems: 'center', backgroundColor: '#F1F5F9' },
  sheetLetterTxt: { fontSize: 10, fontWeight: '900', color: '#0F2747' },
  sheetHeadCell: { backgroundColor: '#0F2747', minHeight: 42 },
  sheetHeadTxt: { fontSize: 11, fontWeight: '800', color: '#FFFFFF' },
  valReportBox: { marginTop: 12, padding: 12, borderRadius: 8, borderWidth: 1.5, borderColor: '#0F2747', backgroundColor: '#F8FAFC' },
  importSummary: { marginTop: 12, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: '#16A34A', backgroundColor: '#F0FDF4' },
  bulkBox: { marginTop: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  miniCheckRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  qrRevealBox: { width: 68, height: 68, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#0F2747', borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F8FAFC' },
  qrLiveThumb: { width: 68, height: 68, backgroundColor: '#FFFFFF', borderWidth: 1.5, borderColor: '#0F2747', borderRadius: 6 },
  qrRetiredBox: { width: 68, height: 68, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F1F5F9' },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: { flex: 1, minWidth: 145, backgroundColor: '#FFFFFF', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', borderTopWidth: 3, paddingHorizontal: 14, paddingVertical: 12 },
  kpiVal: { fontSize: 24, fontWeight: '900', color: '#0F2747' },
  kpiLbl: { fontSize: 11, fontWeight: '700', color: '#64748B', marginTop: 2 },
  wizardBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 12 },
  wizardNode: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 },
  wizardNodeActive: { backgroundColor: '#FFFFFF', borderWidth: 1.5, borderColor: '#0F2747' },
  wizardNodeDone: { backgroundColor: '#F0FDF4' },
  wizardCircle: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  wizardCircleActive: { backgroundColor: '#0F2747' },
  wizardCircleDone: { backgroundColor: '#16A34A' },
  wizardLine: { flex: 1, minWidth: 14, height: 2, backgroundColor: '#CBD5E1' },
  wizardBody: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  dropZone: { borderWidth: 2, borderStyle: 'dashed', borderColor: '#0D9488', borderRadius: 12, backgroundColor: '#F0FDFA', paddingVertical: 20, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  linkChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
  subtleDivider: { height: 1, backgroundColor: '#E2E8F0', marginVertical: 4 },
  radioCard: { flex: 1, minWidth: 250, padding: 14, borderRadius: 10, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  radioCardActive: { borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
  radioDot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: '#94A3B8', backgroundColor: '#FFFFFF' },
  radioDotActive: { borderColor: '#0D9488', backgroundColor: '#0D9488' },
  doneBanner: { padding: 16, borderRadius: 10, borderWidth: 1.5, borderColor: '#16A34A', backgroundColor: '#F0FDF4' },
  emptyBox: { padding: 20, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  tempTableHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  tempColHead: { fontSize: 10.5, fontWeight: '900', color: '#475569', letterSpacing: 0.4 },
  tempPassRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#FFFFFF' },
  rowActionOutline: { height: 32, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: '#0F2747', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  rowActionOutlineTxt: { fontSize: 11.5, fontWeight: '800', color: '#0F2747' },
  rowActionBtn: { height: 32, paddingHorizontal: 11, borderRadius: 7, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  rowActionBtnTxt: { fontSize: 11.5, fontWeight: '800' },
  amPmBtn: { height: 46, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  amPmBtnActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  assignInlineBtn: { backgroundColor: '#0D9488', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  assignOptionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderColor: '#E2E8F0' },
  reasonChipWrap: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  scopeNotice: { marginTop: 4, marginBottom: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: '#99F6E4', backgroundColor: '#F0FDFA' },
  reactivateNotice: { marginBottom: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#99F6E4', backgroundColor: '#F0FDFA' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  modalCard: { width: '100%', maxWidth: 500, maxHeight: '85%', backgroundColor: '#FFFFFF', borderRadius: 14, padding: 20, borderWidth: 1, borderColor: '#CBD5E1' }
});
