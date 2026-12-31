import React, { useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import {
  calculateA4Layout,
  CARD_BACK_FIELD_OPTIONS,
  CARD_CATEGORIES,
  CARD_CATEGORY_META,
  CARD_FRONT_FIELD_OPTIONS,
  CARD_QR_FRONT_FIELD_OPTIONS,
  computeSyncedFieldPositions,
  DUPLEX_ALIGNMENT_OPTIONS,
  PRINT_MODE_OPTIONS,
  resolveCardDimensions,
  type CardCategory,
  type DuplexAlignment,
  type FieldFormatRule,
  type NormalizationRules,
  type PrintMode,
  type SrnFormatRule,
  DEFAULT_NORMALIZATION_RULES,
  DEFAULT_SRN_FORMAT
} from '@campus/shared';
import { API_BASE_URL } from '@/api/client';
import { CanvaCardCanvas, type CanvaDraggableItem, type FieldPosition } from '@/components/CanvaCardCanvas';
import { Badge, Button, Card, FormField, NumberField, ToggleRow } from '@/components/ui';

export interface CardFieldStyle {
  side?: 'FRONT' | 'BACK';
  vpos?: 'TOP' | 'MIDDLE' | 'BOTTOM';
  align?: 'LEFT' | 'CENTER' | 'RIGHT';
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

export interface CardExtraNoteStyle {
  fontSize: number;
  bold: boolean;
  italic: boolean;
  color: string;
}

export interface CardDesignConfig {
  layout_style: 'MODERN_SPLIT' | 'CENTERED_CREST' | 'CLASSIC_BANNER';
  header_title: string;
  header_subtitle: string;
  header_align: 'LEFT' | 'CENTER' | 'RIGHT';
  header_height_px: number | null;
  footer_text: string;
  footer_align: 'LEFT' | 'CENTER' | 'RIGHT';
  footer_visible: boolean;
  footer_bg_color: string;
  footer_text_color: string;
  card_bg_color: string;
  card_bg_image_key: string | null;
  card_bg_opacity: number;
  card_bg_opacity_pct?: number | null;
  back_bg_color: string;
  back_bg_image_key: string | null;
  back_bg_opacity: number;
  back_bg_opacity_pct?: number | null;
  header_text_color: string;
  body_text_color: string;
  show_logo: boolean;
  photo_shape: 'SQUARE' | 'ROUNDED' | 'CIRCLE';
  photo_side: 'FRONT' | 'BACK';
  photo_align: 'LEFT' | 'CENTER' | 'RIGHT';
  photo_vpos: 'TOP' | 'MIDDLE' | 'BOTTOM';
  qr_position: 'RIGHT' | 'LEFT' | 'BOTTOM';
  qr_side: 'FRONT' | 'BACK';
  qr_vpos: 'TOP' | 'MIDDLE' | 'BOTTOM';
  qr_label_text: string;
  front_align: 'LEFT' | 'CENTER' | 'RIGHT';
  front_field_order: string[];
  front_field_labels: Record<string, string>;
  front_extra_text: string;
  extra_note_style: CardExtraNoteStyle;
  field_styles: Record<string, CardFieldStyle>;
  academic_year: string;
  back_title: string;
  back_header_title: string;
  back_footer_text: string;
  back_show_logo: boolean;
  back_align: 'LEFT' | 'CENTER' | 'RIGHT';
  back_field_order: string[];
  back_field_labels: Record<string, string>;
  back_include_qr: boolean;
  back_qr_position: 'LEFT' | 'RIGHT' | 'BOTTOM' | 'CENTER';
  back_extra_text: string;
  campus_address: string;
  emergency_phone: string;
  back_instructions: string;
  print_side_default: 'FRONT' | 'BACK' | 'BOTH';
  print_mode?: PrintMode;
  duplex_alignment?: DuplexAlignment;
  include_cut_guides?: boolean;
  free_move_enabled?: boolean;
  field_positions?: Record<string, FieldPosition>;
}

export interface CardExcelConfig {
  columns: string[];
  required_columns: string[];
  include_sample_row: boolean;
  field_rules?: Record<string, Partial<FieldFormatRule>>;
  issue_reasons?: string[];
  srn_format: SrnFormatRule;
  normalization: NormalizationRules;
}

export interface CardTemplateState {
  name: string;
  card_category: CardCategory;
  orientation: 'HORIZONTAL' | 'VERTICAL';
  card_size: 'CR80' | 'A7' | 'CUSTOM';
  width_mm: number | null;
  height_mm: number | null;
  include_back: boolean;
  show_fields: string[];
  back_fields: string[];
  primary_color: string;
  accent_color: string;
  qr_size_mm: number | null;
  quiet_zone_modules: number | null;
  show_cut_lines: boolean;
  show_scissors_icon: boolean;
  print_note: string;
  design_config: CardDesignConfig;
  excel_config: CardExcelConfig;
}

export interface CustomFieldDef {
  id: string;
  target_entity: string;
  field_key: string;
  label: string;
  is_required?: boolean;
}

export const DEFAULT_CARD_DESIGN: CardDesignConfig = {
  layout_style: 'MODERN_SPLIT',
  header_title: '',
  header_subtitle: 'IDENTITY CARD',
  header_align: 'LEFT',
  header_height_px: 54,
  footer_text: 'OFFICIAL SMART QR ID · ZERO PII',
  footer_align: 'CENTER',
  footer_visible: true,
  footer_bg_color: '',
  footer_text_color: '#FFFFFF',
  card_bg_color: '#FFFFFF',
  card_bg_image_key: null,
  card_bg_opacity: 0.35,
  card_bg_opacity_pct: 35,
  back_bg_color: '#FFFFFF',
  back_bg_image_key: null,
  back_bg_opacity: 0.35,
  back_bg_opacity_pct: 35,
  header_text_color: '#FFFFFF',
  body_text_color: '#0F172A',
  show_logo: true,
  photo_shape: 'ROUNDED',
  photo_side: 'FRONT',
  photo_align: 'LEFT',
  photo_vpos: 'TOP',
  qr_position: 'RIGHT',
  qr_side: 'FRONT',
  qr_vpos: 'MIDDLE',
  qr_label_text: '',
  front_align: 'LEFT',
  front_field_order: [],
  front_field_labels: {},
  front_extra_text: '',
  extra_note_style: { fontSize: 8, bold: false, italic: true, color: '' },
  field_styles: {},
  academic_year: '2026-27',
  back_title: 'Emergency & Return Info',
  back_header_title: '',
  back_footer_text: '',
  back_show_logo: false,
  back_align: 'LEFT',
  back_field_order: [],
  back_field_labels: {},
  back_include_qr: false,
  back_qr_position: 'CENTER',
  back_extra_text: '',
  campus_address: '',
  emergency_phone: '',
  back_instructions: 'If found, please return this ID card to the campus office. Do not fold or scratch the QR code.',
  print_side_default: 'BOTH',
  print_mode: 'duplex_same_sheet',
  duplex_alignment: 'mirror_flip_long_edge',
  include_cut_guides: true
};

export function createDefaultTemplate(category: CardCategory): CardTemplateState {
  const isQr = category === 'QR_ID';
  const isStaff = category === 'STAFF';
  const showFields = isQr
    ? ['pass_code', 'linked_person', 'issue_reason', 'valid_date', 'max_scans', 'qr']
    : isStaff
      ? ['photo', 'full_name', 'unique_id', 'person_type', 'class_section', 'blood_group', 'phone', 'qr']
      : ['photo', 'full_name', 'unique_id', 'class_section', 'blood_group', 'guardian_phone', 'qr'];
  const backFields = isQr ? ['emergency_phone', 'instructions', 'print_note'] : ['institution_address', 'emergency_phone', 'instructions'];

  return {
    name: isQr ? 'QR Pass Card' : isStaff ? 'Staff ID Card' : 'Default ID Card',
    card_category: category,
    orientation: isQr ? 'VERTICAL' : 'HORIZONTAL',
    card_size: 'CR80',
    width_mm: isQr ? 54 : 85.6,
    height_mm: isQr ? 85.6 : 54,
    include_back: true,
    show_fields: showFields,
    back_fields: backFields,
    primary_color: '#0F2747',
    accent_color: isQr ? '#EA580C' : '#0D9488',
    qr_size_mm: isQr ? 28 : 26,
    quiet_zone_modules: 4,
    show_cut_lines: true,
    show_scissors_icon: true,
    print_note: 'Matte lamination recommended to reduce scanner glare. Keep white border intact.',
    design_config: {
      ...DEFAULT_CARD_DESIGN,
      layout_style: isQr ? 'CENTERED_CREST' : isStaff ? 'CLASSIC_BANNER' : 'MODERN_SPLIT',
      header_subtitle: CARD_CATEGORY_META[category].defaultSubtitle,
      header_align: isQr ? 'CENTER' : 'LEFT',
      footer_text: isQr ? 'RETURN TO OFFICE · EC LEVEL Q' : isStaff ? 'OFFICIAL STAFF QR ID · ZERO PII' : 'OFFICIAL SMART QR ID · ZERO PII',
      qr_position: isQr ? 'BOTTOM' : 'RIGHT',
      front_align: isQr ? 'CENTER' : 'LEFT',
      front_field_order: showFields,
      back_field_order: backFields
    },
    excel_config: {
      columns: isStaff
        ? ['unique_id', 'full_name', 'class_name', 'blood_group', 'phone', 'guardian_phone', 'photo_url']
        : ['unique_id', 'full_name', 'class_name', 'section', 'blood_group', 'guardian_name', 'guardian_phone', 'photo_url'],
      required_columns: ['unique_id', 'full_name'],
      include_sample_row: true,
      srn_format: { ...DEFAULT_SRN_FORMAT },
      normalization: { ...DEFAULT_NORMALIZATION_RULES }
    }
  };
}

const COLOR_PRESETS = [
  { label: 'Navy & Teal', primary: '#0F2747', accent: '#0D9488' },
  { label: 'Classic Gold', primary: '#0B1A2E', accent: '#B45309' },
  { label: 'Royal Indigo', primary: '#1E1B4B', accent: '#4F46E5' },
  { label: 'Slate Silver', primary: '#1E293B', accent: '#475569' },
  { label: 'Emerald', primary: '#064E3B', accent: '#10B981' },
  { label: 'Amber Pass', primary: '#0F2747', accent: '#EA580C' }
] as const;

const LAYOUT_STYLES = [
  { key: 'MODERN_SPLIT', label: 'Modern Split', desc: 'Solid top header · Details & QR cleanly split' },
  { key: 'CENTERED_CREST', label: 'Centered Crest', desc: 'Centered emblem & photo · Clean crest badge' },
  { key: 'CLASSIC_BANNER', label: 'Classic Banner', desc: 'Side accent stripe · Light header & bold rule' }
] as const;

const SIZE_OPTIONS = [
  { key: 'CR80', label: 'Standard Wallet / Lanyard Card', sub: '85.6 × 54 mm (ATM / credit card size)' },
  { key: 'A7', label: 'Large Neck / Event Badge', sub: '105 × 74 mm (easy to read from afar)' },
  { key: 'CUSTOM', label: 'Custom Size', sub: 'Enter your own Width & Height in mm' }
] as const;

const ALIGN_OPTS = ['LEFT', 'CENTER', 'RIGHT'] as const;
const VPOS_OPTS = ['TOP', 'MIDDLE', 'BOTTOM'] as const;
const assetUrl = (key?: string | null) =>
  key ? `${API_BASE_URL}/api/v1/branding/asset?key=${encodeURIComponent(key)}` : null;

export function getCardTemplateValidationErrors(tpl: CardTemplateState): Record<string, string> {
  const errs: Record<string, string> = {};
  const dc = tpl.design_config;
  if (!tpl.name.trim()) errs.name = 'Required (*): Template name is missing.';
  if (tpl.card_size === 'CUSTOM') {
    if (tpl.width_mm === null || tpl.width_mm < 40 || tpl.width_mm > 210) {
      errs.width_mm = 'Not allowed: Width must be between 40 mm and 210 mm.';
    }
    if (tpl.height_mm === null || tpl.height_mm < 40 || tpl.height_mm > 297) {
      errs.height_mm = 'Not allowed: Height must be between 40 mm and 297 mm.';
    }
  }
  if (dc.header_height_px === null || dc.header_height_px < 36 || dc.header_height_px > 120) {
    errs.header_height_px = 'Not allowed: Header height must be between 36 px and 120 px.';
  }
  const fOp = dc.card_bg_opacity_pct === undefined ? Math.round((dc.card_bg_opacity ?? 0.35) * 100) : dc.card_bg_opacity_pct;
  if (fOp === null || fOp < 10 || fOp > 100) {
    errs.card_bg_opacity_pct = 'Not allowed: Front background opacity must be between 10% and 100%.';
  }
  const bOp = dc.back_bg_opacity_pct === undefined ? Math.round((dc.back_bg_opacity ?? 0.35) * 100) : dc.back_bg_opacity_pct;
  if (bOp === null || bOp < 10 || bOp > 100) {
    errs.back_bg_opacity_pct = 'Not allowed: Back background opacity must be between 10% and 100%.';
  }
  if (tpl.qr_size_mm === null || tpl.qr_size_mm < 25 || tpl.qr_size_mm > 60) {
    errs.qr_size_mm = 'Not allowed: Minimum QR size is 25 mm (2.5 cm × 2.5 cm). Max 60 mm.';
  }
  if (tpl.quiet_zone_modules === null || tpl.quiet_zone_modules < 4 || tpl.quiet_zone_modules > 10) {
    errs.quiet_zone_modules = 'Not allowed: Minimum quiet zone is 4 white modules. Max 10.';
  }
  return errs;
}

function ColorSwatch({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ flex: 1, minWidth: 155, marginBottom: 8 }}>
      <Text style={styles.lbl}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {Platform.OS === 'web' ? (
          // @ts-ignore web-only native colour input
          <input
            type="color"
            value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#0F2747'}
            onChange={(e: any) => onChange(e.target.value)}
            style={{ width: 34, height: 34, padding: 2, borderRadius: 6, border: '1px solid #CBD5E1', cursor: 'pointer' }}
          />
        ) : null}
        <TextInput value={value} onChangeText={onChange} placeholder="#0F2747" style={styles.compactInput} />
      </View>
    </View>
  );
}

function MiniDecimalInput({
  value,
  placeholder,
  min,
  max,
  fallback,
  height = 28,
  onChange
}: {
  value: number | undefined;
  placeholder?: string;
  min: number;
  max: number;
  fallback: number;
  height?: number;
  onChange: (n: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value));

  React.useEffect(() => {
    const dNum = draft.trim() === '' || draft === '.' ? undefined : Number(draft);
    const same = value === undefined ? draft.trim() === '' : dNum !== undefined && !Number.isNaN(dNum) && dNum === value;
    if (!same) setDraft(value === undefined ? '' : String(value));
  }, [value]);

  return (
    <TextInput
      value={draft}
      placeholder={placeholder}
      keyboardType="decimal-pad"
      onChangeText={(t) => {
        let cleaned = t.replace(/[^\d.]/g, '');
        const dotIdx = cleaned.indexOf('.');
        if (dotIdx !== -1) cleaned = cleaned.slice(0, dotIdx + 1) + cleaned.slice(dotIdx + 1).replace(/\./g, '');
        setDraft(cleaned);
        if (cleaned.trim() === '') {
          onChange(undefined);
          return;
        }
        if (cleaned === '.' || cleaned.endsWith('.')) return;
        const n = Number(cleaned);
        if (!Number.isNaN(n)) onChange(Math.max(min, Math.min(max, n || fallback)));
      }}
      style={[styles.compactInput, { height, fontSize: 11 }]}
    />
  );
}

function MiniColorDot({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  if (Platform.OS !== 'web') return null;
  return (
    // @ts-ignore web-only native colour input
    <input
      type="color"
      value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#0F172A'}
      onChange={(e: any) => onChange(e.target.value)}
      title="Pick text color"
      style={{ width: 28, height: 28, padding: 1, borderRadius: 6, border: '1px solid #CBD5E1', cursor: 'pointer' }}
    />
  );
}

function AlignPills({ label, value, onChange }: { label: string; value: 'LEFT' | 'CENTER' | 'RIGHT'; onChange: (v: 'LEFT' | 'CENTER' | 'RIGHT') => void }) {
  return (
    <View style={{ marginBottom: 8 }}>
      <Text style={styles.lbl}>{label}</Text>
      <View style={styles.pillRow}>
        {ALIGN_OPTS.map((a) => (
          <Pressable key={a} onPress={() => onChange(a)} style={[styles.pill, value === a && styles.pillActive]}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: value === a ? '#FFFFFF' : '#334155' }}>{a}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function CardDesignerPanel({
  institutionName,
  logoUrl,
  category,
  onSelectCategory,
  categoryCounts,
  value,
  onChange,
  sampleQrDataUrl,
  onRefreshQr,
  customFields,
  onAddCustomField,
  onRemoveCustomField,
  onUploadBackground,
  uploadingBg,
  calcCount,
  onChangeCalcCount,
  saving,
  onSave,
  onPrintSample,
  onClearError
}: {
  institutionName: string;
  logoUrl: string | null;
  category: CardCategory;
  onSelectCategory: (c: CardCategory) => void;
  categoryCounts: Record<CardCategory, number>;
  value: CardTemplateState;
  onChange: (next: CardTemplateState) => void;
  sampleQrDataUrl: string | null;
  onRefreshQr: (ec: 'H' | 'Q', qz: number) => void;
  customFields: CustomFieldDef[];
  onAddCustomField: (target: 'STUDENT' | 'STAFF', label: string, required: boolean) => Promise<void>;
  onRemoveCustomField: (id: string, label: string) => Promise<void>;
  onUploadBackground: (side: 'front' | 'back', file: any) => Promise<void>;
  uploadingBg: boolean;
  calcCount: number | null;
  onChangeCalcCount: (v: number | null) => void;
  saving: boolean;
  onSave: () => void;
  onPrintSample: (side: 'FRONT' | 'BACK' | 'BOTH') => void;
  onClearError?: () => void;
}) {
  const { width } = useWindowDimensions();
  const isSplitDesktop = Platform.OS === 'web' && width >= 980;
  const [mobilePane, setMobilePane] = useState<'EDIT' | 'PREVIEW'>('EDIT');
  const [side, setSide] = useState<'front' | 'back'>('front');
  const [expandedFieldKey, setExpandedFieldKey] = useState<string | null>(null);
  const [showAddField, setShowAddField] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldReq, setNewFieldReq] = useState(false);

  const dc = value.design_config;
  const setDc = (patch: Partial<CardDesignConfig>) =>
    onChange({ ...value, design_config: { ...dc, ...patch } });

  const buildSyncedPositions = (overrides?: {
    layout_style?: CardDesignConfig['layout_style'];
    orientation?: CardTemplateState['orientation'];
    qr_position?: CardDesignConfig['qr_position'];
    qr_vpos?: CardDesignConfig['qr_vpos'];
    photo_align?: CardDesignConfig['photo_align'];
  }) => {
    const activeFront = (dc.front_field_order?.length
      ? Array.from(new Set([...dc.front_field_order, ...value.show_fields]))
      : value.show_fields
    ).filter((k) => k !== 'photo' && k !== 'qr' && value.show_fields.includes(k));
    return computeSyncedFieldPositions({
      layoutStyle: overrides?.layout_style ?? dc.layout_style,
      orientation: overrides?.orientation ?? value.orientation,
      qrPosition: overrides?.qr_position ?? dc.qr_position,
      qrVpos: overrides?.qr_vpos ?? dc.qr_vpos,
      photoAlign: overrides?.photo_align ?? dc.photo_align,
      hasPhoto: value.show_fields.includes('photo'),
      textFieldKeys: activeFront,
      hasExtraNote: Boolean(dc.front_extra_text),
      hasQr: dc.qr_side === 'FRONT'
    });
  };

  const setFieldStyle = (key: string, patch: Partial<CardFieldStyle>) => {
    const prev = dc.field_styles?.[key] ?? {};
    setDc({ field_styles: { ...(dc.field_styles ?? {}), [key]: { ...prev, ...patch } } });
  };

  const validationErrors = getCardTemplateValidationErrors(value);
  const meta = CARD_CATEGORY_META[category];
  const isQrCard = category === 'QR_ID';

  const safeW = Math.max(40, Math.min(210, value.width_mm ?? 85.6));
  const safeH = Math.max(40, Math.min(297, value.height_mm ?? 54));
  const dims =
    value.card_size === 'CUSTOM'
      ? { widthMm: safeW, heightMm: safeH }
      : resolveCardDimensions(value.card_size, value.orientation, safeW, safeH);

  const activePrintMode: PrintMode = dc.print_mode ?? 'duplex_same_sheet';
  const activeDuplexAlign: DuplexAlignment = dc.duplex_alignment ?? 'mirror_flip_long_edge';
  const a4 = calculateA4Layout(calcCount ?? 0, dims.widthMm, dims.heightMm, value.include_back, activePrintMode);
  const maxPreviewW = 360;
  const maxPreviewH = 310;
  const scale = Math.min(maxPreviewW / dims.widthMm, maxPreviewH / dims.heightMm);
  const previewW = Math.round(dims.widthMm * scale);
  const previewH = Math.round(dims.heightMm * scale);

  const safeQrMm = Math.max(25, Math.min(60, value.qr_size_mm ?? 26));
  const safeQz = Math.max(4, Math.min(10, value.quiet_zone_modules ?? 4));
  const qrPx = Math.max(58, Math.min(Math.round(safeQrMm * scale * 0.9), Math.round(Math.min(previewW, previewH) * 0.46)));

  const safeHeadH = Math.max(36, Math.min(120, dc.header_height_px ?? 54));
  const frontOpPct = dc.card_bg_opacity_pct !== undefined ? dc.card_bg_opacity_pct : Math.round((dc.card_bg_opacity ?? 0.35) * 100);
  const backOpPct = dc.back_bg_opacity_pct !== undefined ? dc.back_bg_opacity_pct : Math.round((dc.back_bg_opacity ?? 0.35) * 100);
  const safeFrontOp = Math.max(0.1, Math.min(1, (frontOpPct ?? 35) / 100));
  const safeBackOp = Math.max(0.1, Math.min(1, (backOpPct ?? 35) / 100));

  const headerTitle = dc.header_title.trim() || institutionName || 'Campus Name';
  const backHeaderTitle = dc.back_header_title.trim() || `${headerTitle} — ${dc.back_title || 'Back'}`;
  const footerBg = /^#[0-9A-Fa-f]{6}$/.test(dc.footer_bg_color) ? dc.footer_bg_color : value.accent_color;
  const photoRadius = dc.photo_shape === 'CIRCLE' ? 999 : dc.photo_shape === 'SQUARE' ? 0 : 8;
  const frontBgUrl = assetUrl(dc.card_bg_image_key);
  const backBgUrl = assetUrl(dc.back_bg_image_key);

  const textAlignCss = (a?: 'LEFT' | 'CENTER' | 'RIGHT'): 'left' | 'center' | 'right' =>
    a === 'CENTER' ? 'center' : a === 'RIGHT' ? 'right' : 'left';
  const flexAlign = (a?: 'LEFT' | 'CENTER' | 'RIGHT'): 'flex-start' | 'center' | 'flex-end' =>
    a === 'CENTER' ? 'center' : a === 'RIGHT' ? 'flex-end' : 'flex-start';
  const flexVpos = (v?: 'TOP' | 'MIDDLE' | 'BOTTOM'): 'flex-start' | 'center' | 'flex-end' =>
    v === 'TOP' ? 'flex-start' : v === 'BOTTOM' ? 'flex-end' : 'center';

  const baseFrontOpts = isQrCard ? [...CARD_QR_FRONT_FIELD_OPTIONS] : [...CARD_FRONT_FIELD_OPTIONS];
  const baseKeys = new Set(baseFrontOpts.map((o) => o.key));
  const MIRROR_KEYS = new Set(['srn', 'class_section', 'gender', 'parent_phone', 'class_name', 'section', 'date_of_birth']);
  const catCustomOpts = isQrCard
    ? []
    : customFields
        .filter((f) => f.target_entity === category && !baseKeys.has(f.field_key as any) && !MIRROR_KEYS.has(f.field_key))
        .map((f) => ({ key: f.field_key, label: `${f.label} (Custom)`, customId: f.id }));
  const allFrontOpts: Array<{ key: string; label: string; customId?: string }> = [...baseFrontOpts, ...catCustomOpts];

  const frontOrder = Array.from(new Set([...(dc.front_field_order ?? []), ...value.show_fields, ...allFrontOpts.map((o) => o.key)]))
    .filter((k) => allFrontOpts.some((o) => o.key === k));
  const backOrder = Array.from(new Set([...(dc.back_field_order ?? []), ...value.back_fields, ...CARD_BACK_FIELD_OPTIONS.map((o) => o.key)]))
    .filter((k) => CARD_BACK_FIELD_OPTIONS.some((o) => o.key === k));

  const moveOrder = (targetSide: 'front' | 'back', key: string, dir: -1 | 1) => {
    const arr = targetSide === 'front' ? [...frontOrder] : [...backOrder];
    const idx = arr.indexOf(key);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= arr.length) return;
    [arr[idx], arr[nextIdx]] = [arr[nextIdx], arr[idx]];
    if (targetSide === 'front') setDc({ front_field_order: arr });
    else setDc({ back_field_order: arr });
  };

  const toggleFrontField = (key: string) => {
    if (key === 'qr') return;
    const exists = value.show_fields.includes(key);
    onChange({ ...value, show_fields: exists ? value.show_fields.filter((x) => x !== key) : [...value.show_fields, key] });
  };

  const toggleBackField = (key: string) => {
    const exists = value.back_fields.includes(key);
    onChange({ ...value, back_fields: exists ? value.back_fields.filter((x) => x !== key) : [...value.back_fields, key] });
  };

  const QrVisual = (sizeOverride?: number) => {
    const sz = sizeOverride ?? qrPx;
    return (
      <View
        style={{
          position: 'relative',
          zIndex: 10,
          alignSelf: flexVpos(dc.qr_vpos),
          backgroundColor: '#FFFFFF',
          padding: Math.max(4, Math.round(safeQz * 0.8)),
          borderWidth: 1,
          borderColor: '#000000',
          borderRadius: 4,
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {sampleQrDataUrl ? (
          <Image source={{ uri: sampleQrDataUrl }} style={{ width: sz, height: sz, backgroundColor: '#FFFFFF' }} resizeMode="contain" />
        ) : (
          <View style={{ width: sz, height: sz, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#000' }}>
            <Text style={{ fontSize: 9, fontWeight: '900', color: '#000' }}>QR {meta.ec}</Text>
          </View>
        )}
        <Text style={{ fontSize: 7, fontWeight: '900', color: '#000000', marginTop: 1 }} numberOfLines={1}>
          {dc.qr_label_text.trim() || `EC-${meta.ec} · ${safeQrMm}mm`}
        </Text>
      </View>
    );
  };

  const renderFieldPreviewForSide = (targetSide: 'FRONT' | 'BACK') => {
    const lines: React.ReactNode[] = [];
    for (const key of frontOrder) {
      if (key === 'qr' || !value.show_fields.includes(key)) continue;
      const fs = dc.field_styles?.[key] ?? {};
      const fSide = key === 'photo' ? dc.photo_side : (fs.side ?? 'FRONT');
      if (fSide !== targetSide) continue;

      if (key === 'photo') {
        lines.push(
          <View key={key} style={[styles.photoMock, { borderRadius: photoRadius, alignSelf: flexAlign(dc.photo_align) }]}>
            <Text style={{ fontSize: 7, color: '#64748B', fontWeight: '800' }}>PHOTO</Text>
          </View>
        );
        continue;
      }

      const lbl = dc.front_field_labels?.[key] || allFrontOpts.find((o) => o.key === key)?.label || key;
      const isName = key === 'full_name' || key === 'linked_person';
      const sampleVal =
        key === 'full_name' || key === 'linked_person' ? (category === 'STAFF' ? 'Dr. Sample Faculty' : 'Sample Student') :
        key === 'unique_id' ? (category === 'STAFF' ? 'EMP2026001' : 'SRN2026001') :
        key === 'pass_code' ? 'TMP-9A4F' :
        key === 'person_type' ? category :
        key === 'class_section' ? (category === 'STAFF' ? 'Science Dept' : '10 A') :
        key === 'blood_group' ? 'O+' :
        key === 'phone' ? '9876543210' :
        key === 'guardian_name' ? 'Parent Name' :
        key === 'guardian_phone' ? '9876543210' :
        key === 'valid_until' ? (dc.academic_year || '2026-27') :
        key === 'issue_reason' ? 'FORGOTTEN' :
        key === 'valid_date' ? '2026-12-26' :
        key === 'max_scans' ? '2' :
        key === 'issued_by' ? 'Admin' : 'Sample';

      const color = fs.color && /^#[0-9A-Fa-f]{6}$/.test(fs.color) ? fs.color : dc.body_text_color;
      const fontSize = fs.fontSize ?? (isName ? 12 : 9);
      const fontWeight = fs.bold !== undefined ? (fs.bold ? '900' : '400') : (isName ? '900' : '500');
      const fontStyle = fs.italic ? 'italic' : 'normal';
      const align = fs.align ?? dc.front_align;

      lines.push(
        <Text
          key={key}
          style={{
            width: '100%',
            color,
            fontSize,
            fontWeight: fontWeight as any,
            fontStyle: fontStyle as any,
            textAlign: textAlignCss(align)
          }}
          numberOfLines={1}
        >
          {isName ? sampleVal : <><Text style={{ fontWeight: '800' }}>{lbl}: </Text>{sampleVal}</>}
        </Text>
      );
    }

    if (targetSide === 'FRONT' && dc.front_extra_text) {
      const ns = dc.extra_note_style ?? { fontSize: 8, bold: false, italic: true, color: '' };
      lines.push(
        <Text
          key="extra_note"
          style={{
            width: '100%',
            fontSize: ns.fontSize || 8,
            fontWeight: ns.bold ? '800' : '400',
            fontStyle: ns.italic ? 'italic' : 'normal',
            color: ns.color && /^#[0-9A-Fa-f]{6}$/.test(ns.color) ? ns.color : dc.body_text_color,
            textAlign: textAlignCss(dc.front_align),
            marginTop: 2
          }}
        >
          {dc.front_extra_text}
        </Text>
      );
    }
    return lines;
  };

  const FrontCardPreview = () => {
    const isBottomQr = dc.qr_position === 'BOTTOM';
    const isLeftQr = dc.qr_position === 'LEFT';
    const footerEl = dc.footer_visible ? (
      <View style={{ backgroundColor: footerBg, paddingVertical: 4, paddingHorizontal: 8, zIndex: 4 }}>
        <Text style={{ color: dc.footer_text_color, fontSize: 8, fontWeight: '800', textAlign: textAlignCss(dc.footer_align) }} numberOfLines={1}>
          {dc.footer_text || 'OFFICIAL ID CARD'}
        </Text>
      </View>
    ) : null;

    const bodyEl = (
      <View style={{ flex: 1, padding: 9, flexDirection: isBottomQr ? 'column' : isLeftQr ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, zIndex: 4 }}>
        <View style={{ flex: 1, width: isBottomQr ? '100%' : undefined, justifyContent: 'center', gap: 1 }}>
          {renderFieldPreviewForSide('FRONT')}
        </View>
        {dc.qr_side === 'FRONT' ? QrVisual() : null}
      </View>
    );

    const bgEl = frontBgUrl ? (
      <Image source={{ uri: frontBgUrl }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: safeFrontOp, zIndex: 0 }} resizeMode="cover" />
    ) : null;
    const headH = Math.round(safeHeadH * 0.72);

    if (dc.layout_style === 'CLASSIC_BANNER') {
      return (
        <View style={[styles.cardFrame, { width: previewW, height: previewH, backgroundColor: dc.card_bg_color, flexDirection: 'row' }]}>
          {bgEl}
          <View style={{ width: 12, backgroundColor: value.primary_color, zIndex: 3 }} />
          <View style={{ flex: 1, zIndex: 4 }}>
            <View style={{ minHeight: headH, paddingHorizontal: 8, paddingVertical: 5, borderBottomWidth: 2, borderBottomColor: value.accent_color, flexDirection: 'row', alignItems: 'center', justifyContent: flexAlign(dc.header_align), gap: 6, backgroundColor: 'rgba(248,250,252,0.92)' }}>
              {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 24, height: 24, borderRadius: 4, backgroundColor: '#FFFFFF' }} resizeMode="contain" /> : null}
              <View>
                <Text style={{ color: value.primary_color, fontWeight: '900', fontSize: 11, textAlign: textAlignCss(dc.header_align) }} numberOfLines={1}>{headerTitle}</Text>
                <Text style={{ color: value.accent_color, fontSize: 7.5, fontWeight: '800', textAlign: textAlignCss(dc.header_align) }}>
                  {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
                </Text>
              </View>
            </View>
            {bodyEl}
            {footerEl}
          </View>
        </View>
      );
    }

    if (dc.layout_style === 'CENTERED_CREST') {
      return (
        <View style={[styles.cardFrame, { width: previewW, height: previewH, backgroundColor: dc.card_bg_color }]}>
          {bgEl}
          <View style={{ flex: 1, zIndex: 4 }}>
            <View style={{ minHeight: headH, backgroundColor: value.primary_color, paddingVertical: 6, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: value.accent_color }}>
              {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: '#FFFFFF', marginBottom: 2 }} resizeMode="contain" /> : null}
              <Text style={{ color: dc.header_text_color, fontWeight: '900', fontSize: 11, textAlign: 'center' }} numberOfLines={1}>{headerTitle}</Text>
              <Text style={{ color: dc.header_text_color, opacity: 0.9, fontSize: 7.5, fontWeight: '700', textAlign: 'center' }}>
                {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
              </Text>
            </View>
            {bodyEl}
            {footerEl}
          </View>
        </View>
      );
    }

    return (
      <View style={[styles.cardFrame, { width: previewW, height: previewH, backgroundColor: dc.card_bg_color }]}>
        {bgEl}
        <View style={{ flex: 1, zIndex: 4 }}>
          <View style={{ minHeight: headH, backgroundColor: value.primary_color, paddingHorizontal: 9, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', justifyContent: flexAlign(dc.header_align), gap: 7 }}>
            {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 24, height: 24, borderRadius: 5, backgroundColor: '#FFFFFF' }} resizeMode="contain" /> : null}
            <View>
              <Text style={{ color: dc.header_text_color, fontWeight: '900', fontSize: 11, textAlign: textAlignCss(dc.header_align) }} numberOfLines={1}>{headerTitle}</Text>
              <Text style={{ color: dc.header_text_color, opacity: 0.88, fontSize: 7.5, fontWeight: '700', textAlign: textAlignCss(dc.header_align) }}>
                {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
              </Text>
            </View>
          </View>
          {bodyEl}
          {footerEl}
        </View>
      </View>
    );
  };

  const BackCardPreview = () => {
    const bgEl = backBgUrl ? (
      <Image source={{ uri: backBgUrl }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: safeBackOp, zIndex: 0 }} resizeMode="cover" />
    ) : null;
    const backDir = dc.back_qr_position === 'LEFT' ? 'row-reverse' : dc.back_qr_position === 'RIGHT' ? 'row' : 'column';

    return (
      <View style={[styles.cardFrame, { width: previewW, height: previewH, backgroundColor: dc.back_bg_color }]}>
        {bgEl}
        <View style={{ flex: 1, zIndex: 4 }}>
          <View style={{ backgroundColor: value.primary_color, paddingHorizontal: 9, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', justifyContent: flexAlign(dc.header_align), gap: 6 }}>
            {dc.back_show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 20, height: 20, borderRadius: 4, backgroundColor: '#FFFFFF' }} resizeMode="contain" /> : null}
            <Text style={{ color: dc.header_text_color, fontWeight: '900', fontSize: 10 }} numberOfLines={1}>{backHeaderTitle}</Text>
          </View>
          <View style={{ flex: 1, padding: 9, flexDirection: backDir, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <View style={{ flex: 1, width: '100%', gap: 2, alignItems: flexAlign(dc.back_align) }}>
              {renderFieldPreviewForSide('BACK')}
              {backOrder.filter((k) => value.back_fields.includes(k)).map((k) => {
                const lbl = dc.back_field_labels?.[k] || CARD_BACK_FIELD_OPTIONS.find((x) => x.key === k)?.label || k;
                if (k === 'institution_address') return <Text key={k} style={{ fontSize: 8.5, color: dc.body_text_color, textAlign: textAlignCss(dc.back_align) }}><Text style={{ fontWeight: '800' }}>{lbl}: </Text>{dc.campus_address || 'Campus address'}</Text>;
                if (k === 'emergency_phone') return <Text key={k} style={{ fontSize: 8.5, color: dc.body_text_color, textAlign: textAlignCss(dc.back_align) }}><Text style={{ fontWeight: '800' }}>{lbl}: </Text>{dc.emergency_phone || '+91 Campus Office'}</Text>;
                if (k === 'instructions') return <Text key={k} style={{ fontSize: 8, color: dc.body_text_color, opacity: 0.9, textAlign: textAlignCss(dc.back_align) }}>{dc.back_instructions}</Text>;
                return <Text key={k} style={{ fontSize: 7.5, color: '#64748B', fontStyle: 'italic', textAlign: textAlignCss(dc.back_align) }}>{value.print_note}</Text>;
              })}
              {dc.back_extra_text ? <Text style={{ fontSize: 8, fontStyle: 'italic', color: dc.body_text_color }}>{dc.back_extra_text}</Text> : null}
            </View>
            {(dc.back_include_qr || dc.qr_side === 'BACK') ? QrVisual(Math.min(qrPx, 58)) : null}
          </View>
          {dc.footer_visible ? (
            <View style={{ backgroundColor: footerBg, paddingVertical: 4, paddingHorizontal: 8 }}>
              <Text style={{ color: dc.footer_text_color, fontSize: 8, fontWeight: '800', textAlign: textAlignCss(dc.footer_align) }} numberOfLines={1}>
                {dc.back_footer_text.trim() || dc.footer_text || 'OFFICIAL ID CARD'}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View style={{ gap: 12 }}>
      {/* Compact Category Switcher */}
      <Card style={{ padding: 12, marginBottom: 0 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {CARD_CATEGORIES.map((c) => {
              const active = category === c;
              const cm = CARD_CATEGORY_META[c];
              return (
                <Pressable
                  key={c}
                  onPress={() => onSelectCategory(c)}
                  style={[styles.catPill, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
                >
                  <Text style={{ fontWeight: '800', fontSize: 13, color: active ? '#FFFFFF' : '#0F2747' }}>
                    {cm.label}
                  </Text>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: active ? '#5EEAD4' : '#64748B' }}>
                    {categoryCounts[c] ?? 0} · EC-{cm.ec}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Button label={`Save ${meta.shortLabel} Design`} variant="accent" loading={saving} onPress={onSave} />
        </View>
      </Card>

      {/* MOBILE EDIT / PREVIEW TOGGLE (< 980px) */}
      {!isSplitDesktop ? (
        <View style={styles.sideSwitchBar}>
          <Pressable
            onPress={() => setMobilePane('EDIT')}
            style={[styles.sideTab, mobilePane === 'EDIT' && styles.sideTabActive]}
          >
            <Text style={{ fontWeight: '800', fontSize: 13, color: mobilePane === 'EDIT' ? '#FFFFFF' : '#334155' }}>
              ✏️ Edit Design
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setMobilePane('PREVIEW')}
            style={[styles.sideTab, mobilePane === 'PREVIEW' && styles.sideTabActive]}
          >
            <Text style={{ fontWeight: '800', fontSize: 13, color: mobilePane === 'PREVIEW' ? '#FFFFFF' : '#334155' }}>
              👁️ Live Preview
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* TRUE INDEPENDENT SPLIT SCROLL (Left Designer scrolls independently · Right Preview stays ALWAYS visible!) */}
      <View
        style={[
          styles.splitRow,
          isSplitDesktop ? ({ height: 'calc(100vh - 235px)', flexWrap: 'nowrap', overflow: 'hidden' } as any) : null
        ]}
      >
        {/* LEFT COLUMN — INDEPENDENT SCROLL */}
        {isSplitDesktop || mobilePane === 'EDIT' ? (
        <View
          style={[
            { flex: 1.3, minWidth: 240 },
            isSplitDesktop ? ({ height: '100%', overflowY: 'auto', paddingRight: 6 } as any) : { width: '100%' }
          ]}
        >
          <Card>
            <View style={styles.sideSwitchBar}>
              {(['front', 'back'] as const).map((s) => (
                <Pressable key={s} onPress={() => setSide(s)} style={[styles.sideTab, side === s && styles.sideTabActive]}>
                  <Text style={{ fontWeight: '800', fontSize: 13, color: side === s ? '#FFFFFF' : '#334155' }}>
                    {s === 'front' ? 'Front Side Design' : 'Back Side Design'}
                  </Text>
                </Pressable>
              ))}
            </View>

            <FormField label="Template Name" required error={validationErrors.name} value={value.name} onChangeText={(v) => onChange({ ...value, name: v })} />

            <Text style={styles.groupTitle}>Layout Style, Orientation & Size (Front + Back)</Text>
            <View style={{ gap: 6, marginBottom: 10 }}>
              {LAYOUT_STYLES.map((l) => {
                const active = dc.layout_style === l.key;
                return (
                  <Pressable
                  key={l.key}
                  onPress={() => setDc({ layout_style: l.key, field_positions: buildSyncedPositions({ layout_style: l.key }) })}
                  style={[styles.choiceRow, active && { borderColor: '#0F2747', borderWidth: 2, backgroundColor: '#F1F5F9' }]}
                >
                    <View style={[styles.radioDot, active && { borderColor: '#0D9488' }]}>{active ? <View style={styles.radioInner} /> : null}</View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '800', fontSize: 13, color: '#0F172A' }}>{l.label}</Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>{l.desc}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.lbl}>ID Card Orientation</Text>
            <View style={styles.pillRow}>
              {[
                { key: 'HORIZONTAL', label: '↔ Horizontal' },
                { key: 'VERTICAL', label: '↕ Vertical' }
              ].map((o) => {
                const active = value.orientation === o.key;
                return (
                  <Pressable
                    key={o.key}
                    onPress={() => {
                      const nextOrient = o.key as 'HORIZONTAL' | 'VERTICAL';
                      if (value.card_size === 'CUSTOM') {
                        const w = value.width_mm ?? 85.6;
                        const h = value.height_mm ?? 54;
                        const swap = (nextOrient === 'VERTICAL' && w > h) || (nextOrient === 'HORIZONTAL' && h > w);
                        onChange({
                          ...value,
                          orientation: nextOrient,
                          width_mm: swap ? h : w,
                          height_mm: swap ? w : h,
                          design_config: { ...dc, field_positions: buildSyncedPositions({ orientation: nextOrient }) }
                        });
                      } else {
                        onChange({
                          ...value,
                          orientation: nextOrient,
                          design_config: { ...dc, field_positions: buildSyncedPositions({ orientation: nextOrient }) }
                        });
                      }
                    }}
                    style={[styles.pill, active && styles.pillActive]}
                  >
                    <Text style={{ fontWeight: '700', fontSize: 12, color: active ? '#FFFFFF' : '#334155' }}>{o.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ gap: 6, marginBottom: 8 }}>
              {SIZE_OPTIONS.map((s) => {
                const active = value.card_size === s.key;
                return (
                  <Pressable key={s.key} onPress={() => onChange({ ...value, card_size: s.key })} style={[styles.choiceRow, active && { borderColor: '#0D9488', borderWidth: 2, backgroundColor: '#F0FDFA' }]}>
                    <View style={[styles.radioDot, active && { borderColor: '#0D9488' }]}>{active ? <View style={styles.radioInner} /> : null}</View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '800', fontSize: 13, color: '#0F172A' }}>{s.label}</Text>
                      <Text style={{ fontSize: 11, color: '#64748B' }}>{s.sub}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            {value.card_size === 'CUSTOM' ? (
              <View style={styles.grid}>
                <NumberField label="Width (mm)" required allowEmpty allowDecimal placeholder="e.g. 85.6" helper="Min 40 mm · Max 210 mm (decimals ok)" error={validationErrors.width_mm} value={value.width_mm} onChange={(v) => onChange({ ...value, width_mm: v })} />
                <NumberField label="Height (mm)" required allowEmpty allowDecimal placeholder="e.g. 54" helper="Min 40 mm · Max 297 mm (decimals ok)" error={validationErrors.height_mm} value={value.height_mm} onChange={(v) => onChange({ ...value, height_mm: v })} />
              </View>
            ) : null}

            {/* Colours & Background */}
            <Text style={styles.groupTitle}>Colours & {side === 'front' ? 'Front' : 'Back'} Background Image</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {COLOR_PRESETS.map((pr) => (
                <Pressable key={pr.label} onPress={() => onChange({ ...value, primary_color: pr.primary, accent_color: pr.accent })} style={styles.presetChip}>
                  <View style={{ width: 11, height: 11, borderRadius: 3, backgroundColor: pr.primary }} />
                  <View style={{ width: 11, height: 11, borderRadius: 3, backgroundColor: pr.accent }} />
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#0F172A' }}>{pr.label}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.grid}>
              <ColorSwatch label="Header Primary" value={value.primary_color} onChange={(v) => onChange({ ...value, primary_color: v })} />
              <ColorSwatch label="Accent Ribbon" value={value.accent_color} onChange={(v) => onChange({ ...value, accent_color: v })} />
              {side === 'front' ? (
                <ColorSwatch label="Front Background" value={dc.card_bg_color} onChange={(v) => setDc({ card_bg_color: v })} />
              ) : (
                <ColorSwatch label="Back Background" value={dc.back_bg_color} onChange={(v) => setDc({ back_bg_color: v })} />
              )}
              <ColorSwatch label="Header Text" value={dc.header_text_color} onChange={(v) => setDc({ header_text_color: v })} />
              <ColorSwatch label="Body Text" value={dc.body_text_color} onChange={(v) => setDc({ body_text_color: v })} />
              <ColorSwatch label="Footer Bg (opt.)" value={dc.footer_bg_color} onChange={(v) => setDc({ footer_bg_color: v })} />
            </View>

            <View style={styles.bgUploadBox}>
              <Text style={styles.lbl}>{side === 'front' ? 'Front' : 'Back'} Background Image (PNG/JPG/WebP/SVG, max 2 MB)</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                {Platform.OS === 'web' ? (
                  // @ts-ignore web-only hidden input wrapped by clean button
                  <label style={{ background: '#0F2747', color: '#FFF', padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                    {uploadingBg ? 'Uploading...' : 'Upload Background Image'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      disabled={uploadingBg}
                      style={{ display: 'none' }}
                      onChange={(e: any) => {
                        const f = e.target.files?.[0];
                        if (f) void onUploadBackground(side, f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                ) : null}
                {(side === 'front' ? dc.card_bg_image_key : dc.back_bg_image_key) ? (
                  <Button label="Remove Image" variant="outline" onPress={() => setDc(side === 'front' ? { card_bg_image_key: null } : { back_bg_image_key: null })} />
                ) : null}
              </View>
              <View style={{ marginTop: 10, maxWidth: 260 }}>
                <NumberField
                  label="Background Image Opacity (%)"
                  required
                  allowEmpty
                  allowDecimal
                  placeholder="e.g. 35.5"
                  helper="Min allowed: 10% · Max: 100% (decimals ok)"
                  error={side === 'front' ? validationErrors.card_bg_opacity_pct : validationErrors.back_bg_opacity_pct}
                  value={
                    side === 'front'
                      ? (dc.card_bg_opacity_pct === undefined ? 35 : dc.card_bg_opacity_pct)
                      : (dc.back_bg_opacity_pct === undefined ? 35 : dc.back_bg_opacity_pct)
                  }
                  onChange={(v) => {
                    if (side === 'front') {
                      setDc({ card_bg_opacity_pct: v, ...(v !== null && v >= 10 && v <= 100 ? { card_bg_opacity: v / 100 } : {}) });
                    } else {
                      setDc({ back_bg_opacity_pct: v, ...(v !== null && v >= 10 && v <= 100 ? { back_bg_opacity: v / 100 } : {}) });
                    }
                  }}
                />
              </View>
            </View>

            {/* Header & Footer */}
            <Text style={styles.groupTitle}>Header & Footer</Text>
            {side === 'front' ? (
              <>
                <View style={styles.grid}>
                  <FormField label="Header Title" placeholder={institutionName} value={dc.header_title} onChangeText={(v) => setDc({ header_title: v })} />
                  <FormField label="Header Subtitle" value={dc.header_subtitle} onChangeText={(v) => setDc({ header_subtitle: v })} />
                  <FormField label="Academic Year" value={dc.academic_year} onChangeText={(v) => setDc({ academic_year: v })} />
                  <NumberField
                    label="Header Height (px)"
                    required
                    allowEmpty
                    allowDecimal
                    placeholder="e.g. 54.5"
                    helper="Min allowed: 36 px · Max: 120 px"
                    error={validationErrors.header_height_px}
                    value={dc.header_height_px}
                    onChange={(v) => setDc({ header_height_px: v })}
                  />
                </View>
                <AlignPills label="Header Alignment" value={dc.header_align} onChange={(v) => setDc({ header_align: v })} />
                <ToggleRow label="Show Organization Logo in Header" value={dc.show_logo} onChange={(v) => setDc({ show_logo: v })} />
                <ToggleRow label="Show Footer Strip" value={dc.footer_visible} onChange={(v) => setDc({ footer_visible: v })} />
                {dc.footer_visible ? (
                  <>
                    <FormField label="Footer Text" value={dc.footer_text} onChangeText={(v) => setDc({ footer_text: v })} />
                    <AlignPills label="Footer Alignment" value={dc.footer_align} onChange={(v) => setDc({ footer_align: v })} />
                  </>
                ) : null}
              </>
            ) : (
              <>
                <View style={styles.grid}>
                  <FormField label="Back Header Title" placeholder={`${headerTitle} — ${dc.back_title}`} value={dc.back_header_title} onChangeText={(v) => setDc({ back_header_title: v })} />
                  <FormField label="Back Heading Label" value={dc.back_title} onChangeText={(v) => setDc({ back_title: v })} />
                  <FormField label="Back Footer Text" placeholder={dc.footer_text} value={dc.back_footer_text} onChangeText={(v) => setDc({ back_footer_text: v })} />
                </View>
                <ToggleRow label="Show Organization Logo on Back Header" value={dc.back_show_logo} onChange={(v) => setDc({ back_show_logo: v })} />
              </>
            )}

            {/* Dynamic Fields + Inline + Button + Per-Field Placement & Font Styling */}
            {side === 'front' ? (
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10, marginBottom: 8 }}>
                  <Text style={[styles.groupTitle, { marginTop: 0, marginBottom: 0, borderTopWidth: 0, paddingTop: 0 }]}>
                    Card Fields, Placement & Font Style
                  </Text>
                  {!isQrCard ? (
                    <Pressable onPress={() => setShowAddField((v) => !v)} style={styles.plusBtn}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 16 }}>+</Text>
                      <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 12 }}>Add Field</Text>
                    </Pressable>
                  ) : null}
                </View>

                {showAddField && !isQrCard ? (
                  <View style={styles.addFieldBox}>
                    <Text style={styles.lbl}>New Custom {meta.shortLabel} Field</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <TextInput
                        value={newFieldLabel}
                        onChangeText={(txt) => {
                          setNewFieldLabel(txt);
                          onClearError?.();
                        }}
                        placeholder={category === 'STAFF' ? 'e.g. Designation' : 'e.g. House / Bus Route'}
                        style={[styles.compactInput, { flex: 1, minWidth: 150 }]}
                      />
                      <Pressable onPress={() => setNewFieldReq((v) => !v)} style={[styles.pill, newFieldReq && { backgroundColor: '#EA580C', borderColor: '#EA580C' }]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: newFieldReq ? '#FFFFFF' : '#334155' }}>Required *</Text>
                      </Pressable>
                      <Button
                        label="Add"
                        variant="accent"
                        onPress={async () => {
                          if (!newFieldLabel.trim()) return;
                          await onAddCustomField(category as 'STUDENT' | 'STAFF', newFieldLabel.trim(), newFieldReq);
                          setNewFieldLabel('');
                          setNewFieldReq(false);
                          setShowAddField(false);
                        }}
                      />
                    </View>
                  </View>
                ) : null}

                <AlignPills label="Default Front Text Alignment" value={dc.front_align} onChange={(v) => setDc({ front_align: v })} />

                {frontOrder.map((key, idx) => {
                  const fieldMeta = allFrontOpts.find((o) => o.key === key);
                  if (!fieldMeta) return null;
                  const locked = key === 'qr';
                  const checked = locked || value.show_fields.includes(key);
                  const fs = dc.field_styles?.[key] ?? {};
                  const isOpen = expandedFieldKey === key;

                  return (
                    <View key={key} style={styles.fieldCard}>
                      <View style={styles.fieldRow}>
                        <Pressable disabled={locked} onPress={() => toggleFrontField(key)} style={[styles.checkBox, checked && styles.checkBoxOn]}>
                          <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>{checked ? '✓' : ''}</Text>
                        </Pressable>
                        <Text style={{ width: 20, fontSize: 11, color: '#64748B', fontWeight: '700' }}>{idx + 1}.</Text>
                        <TextInput
                          value={dc.front_field_labels?.[key] ?? fieldMeta.label}
                          onChangeText={(txt) => setDc({ front_field_labels: { ...(dc.front_field_labels ?? {}), [key]: txt } })}
                          style={styles.fieldLabelInput}
                        />
                        <Pressable onPress={() => setExpandedFieldKey(isOpen ? null : key)} style={[styles.styleBtn, isOpen && { backgroundColor: '#0F2747' }]}>
                          <Text style={{ fontSize: 10, fontWeight: '800', color: isOpen ? '#FFFFFF' : '#0F2747' }}>
                            {isOpen ? 'Hide' : 'Style / Move'}
                          </Text>
                        </Pressable>
                        <Pressable onPress={() => moveOrder('front', key, -1)} style={styles.miniBtn}><Text>↑</Text></Pressable>
                        <Pressable onPress={() => moveOrder('front', key, 1)} style={styles.miniBtn}><Text>↓</Text></Pressable>
                        {fieldMeta.customId ? (
                          <Pressable onPress={() => void onRemoveCustomField(fieldMeta.customId!, fieldMeta.label)} style={styles.miniBtn}>
                            <Text style={{ color: '#DC2626', fontWeight: '900' }}>✕</Text>
                          </Pressable>
                        ) : null}
                      </View>

                      {isOpen ? (
                        <View style={styles.styleDrawer}>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                            <View>
                              <Text style={styles.miniLbl}>Side</Text>
                              <View style={{ flexDirection: 'row', gap: 4 }}>
                                {(['FRONT', 'BACK'] as const).map((sd) => {
                                  const curSide = key === 'photo' ? dc.photo_side : key === 'qr' ? dc.qr_side : (fs.side ?? 'FRONT');
                                  return (
                                    <Pressable
                                      key={sd}
                                      onPress={() => {
                                        if (key === 'photo') setDc({ photo_side: sd });
                                        else if (key === 'qr') setDc({ qr_side: sd });
                                        else setFieldStyle(key, { side: sd });
                                      }}
                                      style={[styles.miniPill, curSide === sd && styles.pillActive]}
                                    >
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: curSide === sd ? '#FFF' : '#334155' }}>{sd}</Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            </View>

                            <View>
                              <Text style={styles.miniLbl}>Align</Text>
                              <View style={{ flexDirection: 'row', gap: 4 }}>
                                {ALIGN_OPTS.map((al) => {
                                  const curAl = key === 'photo' ? dc.photo_align : key === 'qr' ? (dc.qr_position === 'LEFT' ? 'LEFT' : dc.qr_position === 'BOTTOM' ? 'CENTER' : 'RIGHT') : (fs.align ?? dc.front_align);
                                  return (
                                    <Pressable
                                      key={al}
                                      onPress={() => {
                                        if (key === 'photo') {
                                          setDc({ photo_align: al, field_positions: buildSyncedPositions({ photo_align: al }) });
                                        } else if (key === 'qr') {
                                          const nextQrPos = al === 'CENTER' ? 'BOTTOM' : al;
                                          setDc({ qr_position: nextQrPos, field_positions: buildSyncedPositions({ qr_position: nextQrPos }) });
                                        } else {
                                          setFieldStyle(key, { align: al });
                                        }
                                      }}
                                      style={[styles.miniPill, curAl === al && styles.pillActive]}
                                    >
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: curAl === al ? '#FFF' : '#334155' }}>{al[0]}</Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            </View>

                            {key === 'photo' ? (
                              <View>
                                <Text style={styles.miniLbl}>Shape</Text>
                                <View style={{ flexDirection: 'row', gap: 4 }}>
                                  {(['SQUARE', 'ROUNDED', 'CIRCLE'] as const).map((ps) => (
                                    <Pressable key={ps} onPress={() => setDc({ photo_shape: ps })} style={[styles.miniPill, dc.photo_shape === ps && styles.pillActive]}>
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: dc.photo_shape === ps ? '#FFF' : '#334155' }}>{ps[0]}</Text>
                                    </Pressable>
                                  ))}
                                </View>
                              </View>
                            ) : null}

                            {key === 'qr' ? (
                              <View>
                                <Text style={styles.miniLbl}>Vertical</Text>
                                <View style={{ flexDirection: 'row', gap: 4 }}>
                                  {VPOS_OPTS.map((vp) => (
                                    <Pressable
                                      key={vp}
                                      onPress={() => setDc({ qr_vpos: vp, field_positions: buildSyncedPositions({ qr_vpos: vp }) })}
                                      style={[styles.miniPill, dc.qr_vpos === vp && styles.pillActive]}
                                    >
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: dc.qr_vpos === vp ? '#FFF' : '#334155' }}>{vp}</Text>
                                    </Pressable>
                                  ))}
                                </View>
                              </View>
                            ) : null}

                            {key !== 'photo' && key !== 'qr' ? (
                              <>
                                <View style={{ width: 64 }}>
                                  <Text style={styles.miniLbl}>Size (px)</Text>
                                  <MiniDecimalInput
                                    value={fs.fontSize}
                                    placeholder="9"
                                    min={6}
                                    max={24}
                                    fallback={9}
                                    height={28}
                                    onChange={(n) => setFieldStyle(key, { fontSize: n })}
                                  />
                                </View>
                                <Pressable onPress={() => setFieldStyle(key, { bold: !fs.bold })} style={[styles.miniPill, fs.bold && styles.pillActive]}>
                                  <Text style={{ fontSize: 11, fontWeight: '900', color: fs.bold ? '#FFF' : '#0F172A' }}>B</Text>
                                </Pressable>
                                <Pressable onPress={() => setFieldStyle(key, { italic: !fs.italic })} style={[styles.miniPill, fs.italic && styles.pillActive]}>
                                  <Text style={{ fontSize: 11, fontStyle: 'italic', fontWeight: '700', color: fs.italic ? '#FFF' : '#0F172A' }}>I</Text>
                                </Pressable>
                                <MiniColorDot value={fs.color || dc.body_text_color} onChange={(c) => setFieldStyle(key, { color: c })} />
                              </>
                            ) : null}
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );
                })}

                {/* Extra Note Line + Color / Bold / Italic / Size */}
                <Text style={styles.groupTitle}>Extra Note Line on Front (Styled)</Text>
                <FormField label="Note Text (optional)" value={dc.front_extra_text} onChangeText={(v) => setDc({ front_extra_text: v })} placeholder="e.g. Valid Only For Campus Entry" />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <View style={{ width: 78 }}>
                    <Text style={styles.miniLbl}>Size (px)</Text>
                    <MiniDecimalInput
                      value={dc.extra_note_style?.fontSize ?? 8}
                      placeholder="8"
                      min={6}
                      max={20}
                      fallback={8}
                      height={30}
                      onChange={(n) => setDc({ extra_note_style: { ...dc.extra_note_style, fontSize: n ?? 8 } })}
                    />
                  </View>
                  <Pressable onPress={() => setDc({ extra_note_style: { ...dc.extra_note_style, bold: !dc.extra_note_style?.bold } })} style={[styles.miniPill, dc.extra_note_style?.bold && styles.pillActive]}>
                    <Text style={{ fontWeight: '900', color: dc.extra_note_style?.bold ? '#FFF' : '#0F172A' }}>Bold</Text>
                  </Pressable>
                  <Pressable onPress={() => setDc({ extra_note_style: { ...dc.extra_note_style, italic: !dc.extra_note_style?.italic } })} style={[styles.miniPill, dc.extra_note_style?.italic && styles.pillActive]}>
                    <Text style={{ fontStyle: 'italic', fontWeight: '700', color: dc.extra_note_style?.italic ? '#FFF' : '#0F172A' }}>Italic</Text>
                  </Pressable>
                  <MiniColorDot value={dc.extra_note_style?.color || dc.body_text_color} onChange={(c) => setDc({ extra_note_style: { ...dc.extra_note_style, color: c } })} />
                </View>

                <Text style={styles.groupTitle}>QR Code Size & Quiet Zone (EC-{meta.ec})</Text>
                <View style={styles.grid}>
                  <NumberField label="QR Size (mm)" required allowEmpty allowDecimal placeholder="e.g. 26.5" helper="Min 25 mm · Max 60 mm (decimals ok)" error={validationErrors.qr_size_mm} value={value.qr_size_mm} onChange={(v) => onChange({ ...value, qr_size_mm: v })} />
                  <NumberField
                    label="Quiet Zone (modules)"
                    required
                    allowEmpty
                    allowDecimal
                    placeholder="e.g. 4.5"
                    helper="Min 4 · Max 10 (decimals ok)"
                    error={validationErrors.quiet_zone_modules}
                    value={value.quiet_zone_modules}
                    onChange={(v) => {
                      onChange({ ...value, quiet_zone_modules: v });
                      if (v && v >= 4 && v <= 10) onRefreshQr(meta.ec, v);
                    }}
                  />
                  <FormField label="QR Caption (optional)" placeholder={`EC-${meta.ec} · ${safeQrMm}mm`} value={dc.qr_label_text} onChangeText={(v) => setDc({ qr_label_text: v })} />
                </View>
              </>
            ) : (
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10, marginBottom: 8 }}>
                  <Text style={[styles.groupTitle, { marginTop: 0, marginBottom: 0, borderTopWidth: 0, paddingTop: 0 }]}>
                    Back Side Fields & Layout
                  </Text>
                  {!isQrCard ? (
                    <Pressable onPress={() => setShowAddField((v) => !v)} style={styles.plusBtn}>
                      <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 16 }}>+</Text>
                      <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 12 }}>Add Field</Text>
                    </Pressable>
                  ) : null}
                </View>
                {showAddField && !isQrCard ? (
                  <View style={styles.addFieldBox}>
                    <Text style={styles.lbl}>New Custom {meta.shortLabel} Back Field</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <TextInput
                        value={newFieldLabel}
                        onChangeText={(txt) => {
                          setNewFieldLabel(txt);
                          onClearError?.();
                        }}
                        placeholder="e.g. Medical Note / Bus Stop"
                        style={[styles.compactInput, { flex: 1, minWidth: 150 }]}
                      />
                      <Pressable onPress={() => setNewFieldReq((v) => !v)} style={[styles.pill, newFieldReq && { backgroundColor: '#EA580C', borderColor: '#EA580C' }]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: newFieldReq ? '#FFFFFF' : '#334155' }}>Required *</Text>
                      </Pressable>
                      <Button
                        label="Add"
                        variant="accent"
                        onPress={async () => {
                          if (!newFieldLabel.trim()) return;
                          await onAddCustomField(category as 'STUDENT' | 'STAFF', newFieldLabel.trim(), newFieldReq);
                          setNewFieldLabel('');
                          setNewFieldReq(false);
                          setShowAddField(false);
                        }}
                      />
                    </View>
                  </View>
                ) : null}
                <ToggleRow label="Include Back Side When Printing" value={value.include_back} onChange={(v) => onChange({ ...value, include_back: v })} />
                <AlignPills label="Back Fields Alignment" value={dc.back_align} onChange={(v) => setDc({ back_align: v })} />
                {backOrder.map((key, idx) => {
                  const fieldMeta = CARD_BACK_FIELD_OPTIONS.find((o) => o.key === key);
                  if (!fieldMeta) return null;
                  const checked = value.back_fields.includes(key);
                  return (
                    <View key={key} style={styles.fieldRow}>
                      <Pressable onPress={() => toggleBackField(key)} style={[styles.checkBox, checked && styles.checkBoxOn]}>
                        <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>{checked ? '✓' : ''}</Text>
                      </Pressable>
                      <Text style={{ width: 20, fontSize: 11, color: '#64748B', fontWeight: '700' }}>{idx + 1}.</Text>
                      <TextInput value={dc.back_field_labels?.[key] ?? fieldMeta.label} onChangeText={(txt) => setDc({ back_field_labels: { ...(dc.back_field_labels ?? {}), [key]: txt } })} style={styles.fieldLabelInput} />
                      <Pressable onPress={() => moveOrder('back', key, -1)} style={styles.miniBtn}><Text>↑</Text></Pressable>
                      <Pressable onPress={() => moveOrder('back', key, 1)} style={styles.miniBtn}><Text>↓</Text></Pressable>
                    </View>
                  );
                })}
                <View style={[styles.grid, { marginTop: 8 }]}>
                  <FormField label="Emergency Phone" placeholder="+91-..." value={dc.emergency_phone} onChangeText={(v) => setDc({ emergency_phone: v })} />
                  <FormField label="Campus Address" value={dc.campus_address} onChangeText={(v) => setDc({ campus_address: v })} />
                </View>
                <FormField label="Return / Usage Instructions" value={dc.back_instructions} onChangeText={(v) => setDc({ back_instructions: v })} />
                <FormField label="Extra Back Note (optional)" value={dc.back_extra_text} onChangeText={(v) => setDc({ back_extra_text: v })} />
                <ToggleRow label="Also Display QR Code on Back Side" value={dc.back_include_qr} onChange={(v) => setDc({ back_include_qr: v })} />
                {dc.back_include_qr ? (
                  <View style={styles.pillRow}>
                    {(['LEFT', 'CENTER', 'RIGHT', 'BOTTOM'] as const).map((qp) => (
                      <Pressable key={qp} onPress={() => setDc({ back_qr_position: qp })} style={[styles.pill, dc.back_qr_position === qp && styles.pillActive]}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: dc.back_qr_position === qp ? '#FFFFFF' : '#334155' }}>Back QR: {qp}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </>
            )}

            <Text style={styles.groupTitle}>Print Defaults</Text>
            <Text style={styles.lbl}>Print Layout Mode</Text>
            <View style={{ gap: 6, marginBottom: 10 }}>
              {PRINT_MODE_OPTIONS.map((pm) => {
                const active = activePrintMode === pm.value;
                return (
                  <Pressable
                    key={pm.value}
                    onPress={() => setDc({ print_mode: pm.value })}
                    style={[styles.choiceRow, active && { borderColor: '#0D9488', borderWidth: 2, backgroundColor: '#F0FDFA' }]}
                  >
                    <View style={[styles.radioDot, active && { borderColor: '#0D9488' }]}>{active ? <View style={styles.radioInner} /> : null}</View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '800', fontSize: 12.5, color: '#0F172A' }}>{pm.label}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {activePrintMode === 'duplex_same_sheet' || activePrintMode === 'separate_sheets' ? (
              <View style={{ marginBottom: 10 }}>
                <Text style={styles.lbl}>Duplex Alignment (Back Page Ordering)</Text>
                <View style={{ gap: 6 }}>
                  {DUPLEX_ALIGNMENT_OPTIONS.map((da) => {
                    const active = activeDuplexAlign === da.value;
                    return (
                      <Pressable
                        key={da.value}
                        onPress={() => setDc({ duplex_alignment: da.value })}
                        style={[styles.choiceRow, active && { borderColor: '#0F2747', borderWidth: 2, backgroundColor: '#F1F5F9' }]}
                      >
                        <View style={[styles.radioDot, active && { borderColor: '#0F2747' }]}>{active ? <View style={[styles.radioInner, { backgroundColor: '#0F2747' }]} /> : null}</View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontWeight: '800', fontSize: 12, color: '#0F172A' }}>{da.label}</Text>
                          <Text style={{ fontSize: 10.5, color: '#64748B' }}>{da.desc}</Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
            <ToggleRow label="Dotted Cut Boundaries" value={value.show_cut_lines} onChange={(v) => onChange({ ...value, show_cut_lines: v, design_config: { ...dc, include_cut_guides: v } })} />
            <ToggleRow label="Show Scissors (✂) Icon" value={value.show_scissors_icon} onChange={(v) => onChange({ ...value, show_scissors_icon: v })} />
            <FormField label="Print Instructions Note" value={value.print_note} onChangeText={(v) => onChange({ ...value, print_note: v })} />
            <View style={{ marginTop: 10, alignItems: 'flex-end' }}>
              <Button label="Save Card Design" variant="accent" size="lg" loading={saving} onPress={onSave} />
            </View>
          </Card>
        </View>
        ) : null}

        {/* RIGHT COLUMN — PINNED / INDEPENDENTLY SCROLLING LIVE PREVIEW */}
        {isSplitDesktop || mobilePane === 'PREVIEW' ? (
        <View
          style={[
            { flex: 1, minWidth: 240, gap: 12 },
            isSplitDesktop ? ({ height: '100%', overflowY: 'auto', paddingLeft: 4 } as any) : { width: '100%' }
          ]}
        >
          <Card style={{ marginBottom: 0 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>👁️ Live Front Preview ({meta.shortLabel})</Text>
              <Badge label={`${dims.widthMm} × ${dims.heightMm} mm · ${value.orientation === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL'}`} color="#0F2747" />
            </View>

            {/* Unified Design Mode Toggle (TRUE 2-way auto-sync between Fixed Layout, Canva Drag & Print!) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <Pressable
                onPress={() => setDc({ free_move_enabled: false })}
                style={[styles.pill, !dc.free_move_enabled && styles.pillActive]}
              >
                <Text style={{ fontSize: 12, fontWeight: '800', color: !dc.free_move_enabled ? '#FFFFFF' : '#0F2747' }}>
                  🔒 Fixed Layout
                </Text>
              </Pressable>
              <Pressable
                onPress={() =>
                  setDc({
                    free_move_enabled: true,
                    field_positions:
                      dc.field_positions && Object.keys(dc.field_positions).length > 0
                        ? dc.field_positions
                        : buildSyncedPositions()
                  })
                }
                style={[styles.pill, dc.free_move_enabled && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '800', color: dc.free_move_enabled ? '#FFFFFF' : '#0F2747' }}>
                  ✋ Free Move (Canva)
                </Text>
              </Pressable>
            </View>
            <Text style={{ fontSize: 11, color: '#64748B', marginBottom: 8 }}>
              ✨ True 2-way sync: Both views render the exact same saved card used by Print &amp; Temp Passes.
            </Text>

            {(() => {
                const iconFor = (k: string) =>
                  k === 'photo' ? '📷' :
                  k === 'qr' ? '📱' :
                  k === 'full_name' || k === 'linked_person' ? '👤' :
                  k === 'unique_id' || k === 'pass_code' ? '🪪' :
                  k === 'class_section' ? '🏫' :
                  k === 'blood_group' ? '🩸' :
                  k === 'phone' || k === 'guardian_phone' ? '📞' :
                  k === 'extra_note' ? '📝' : '•';

                const textFields = frontOrder.filter((k) => k !== 'photo' && k !== 'qr' && value.show_fields.includes(k));
                const syncedDefaults = buildSyncedPositions();
                const canvaItems: CanvaDraggableItem[] = [];

                if (value.show_fields.includes('photo')) {
                  canvaItems.push({
                    key: 'photo',
                    label: 'Photo',
                    icon: '📷',
                    defaultPos: syncedDefaults.photo ?? { xPct: 16, yPct: 48, scale: 1 },
                    render: () => (
                      <View style={[styles.photoMock, { borderRadius: photoRadius, marginBottom: 0 }]}>
                        <Text style={{ fontSize: 7, color: '#64748B', fontWeight: '800' }}>PHOTO</Text>
                      </View>
                    )
                  });
                }

                textFields.forEach((key, idx) => {
                  const lbl = dc.front_field_labels?.[key] || allFrontOpts.find((o) => o.key === key)?.label || key;
                  const isName = key === 'full_name' || key === 'linked_person';
                  const sampleVal =
                    isName ? (category === 'STAFF' ? 'Dr. Sample Faculty' : 'Sample Student') :
                    key === 'unique_id' ? (category === 'STAFF' ? 'EMP2026001' : 'SRN2026001') :
                    key === 'pass_code' ? 'TMP-9A4F' :
                    key === 'class_section' ? (category === 'STAFF' ? 'Science Dept' : '10 A') :
                    key === 'blood_group' ? 'O+' :
                    key === 'phone' || key === 'guardian_phone' ? '9876543210' :
                    key === 'valid_until' ? (dc.academic_year || '2026-27') : 'Sample';
                  const fs = dc.field_styles?.[key] ?? {};
                  canvaItems.push({
                    key,
                    label: lbl,
                    icon: iconFor(key),
                    defaultPos: syncedDefaults[key] ?? { xPct: 46, yPct: Math.min(82, 34 + idx * 11), scale: 1 },
                    render: () => (
                      <Text
                        style={{
                          color: fs.color && /^#[0-9A-Fa-f]{6}$/.test(fs.color) ? fs.color : dc.body_text_color,
                          fontSize: fs.fontSize ?? (isName ? 12 : 9),
                          fontWeight: (fs.bold !== undefined ? (fs.bold ? '900' : '400') : (isName ? '900' : '700')) as any,
                          fontStyle: (fs.italic ? 'italic' : 'normal') as any
                        }}
                        numberOfLines={1}
                      >
                        {isName ? sampleVal : `${lbl}: ${sampleVal}`}
                      </Text>
                    )
                  });
                });

                if (dc.front_extra_text) {
                  canvaItems.push({
                    key: 'extra_note',
                    label: 'Extra Note',
                    icon: '📝',
                    defaultPos: syncedDefaults.extra_note ?? { xPct: 46, yPct: 80, scale: 1 },
                    render: () => (
                      <Text style={{ fontSize: dc.extra_note_style?.fontSize || 8, fontWeight: dc.extra_note_style?.bold ? '800' : '500', fontStyle: dc.extra_note_style?.italic ? 'italic' : 'normal', color: dc.extra_note_style?.color || dc.body_text_color }} numberOfLines={1}>
                        {dc.front_extra_text}
                      </Text>
                    )
                  });
                }

                if (dc.qr_side === 'FRONT') {
                  canvaItems.push({
                    key: 'qr',
                    label: 'QR Code',
                    icon: '📱',
                    defaultPos: syncedDefaults.qr ?? { xPct: 82, yPct: 54, scale: 0.85 },
                    render: () => QrVisual(Math.min(qrPx, value.orientation === 'VERTICAL' ? 50 : 58))
                  });
                }

                const headH = Math.round(safeHeadH * 0.72);
                const bgEl = frontBgUrl ? (
                  <Image source={{ uri: frontBgUrl }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: safeFrontOp, zIndex: 0 }} resizeMode="cover" />
                ) : null;
                const isClassic = dc.layout_style === 'CLASSIC_BANNER';
                const isCrest = dc.layout_style === 'CENTERED_CREST';
                const headerEl = isClassic ? (
                  <View style={{ minHeight: headH, backgroundColor: 'rgba(248,250,252,0.95)', borderBottomWidth: 2, borderBottomColor: value.accent_color, paddingHorizontal: 8, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', justifyContent: flexAlign(dc.header_align), gap: 6 }}>
                    {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 22, height: 22, borderRadius: 4, backgroundColor: '#FFFFFF' }} resizeMode="contain" /> : null}
                    <View>
                      <Text style={{ color: value.primary_color, fontWeight: '900', fontSize: 10.5, textAlign: textAlignCss(dc.header_align) }} numberOfLines={1}>{headerTitle}</Text>
                      <Text style={{ color: value.accent_color, fontSize: 7, fontWeight: '800', textAlign: textAlignCss(dc.header_align) }}>
                        {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
                      </Text>
                    </View>
                  </View>
                ) : isCrest ? (
                  <View style={{ minHeight: headH, backgroundColor: value.primary_color, borderBottomWidth: 3, borderBottomColor: value.accent_color, paddingHorizontal: 8, paddingVertical: 5, alignItems: 'center', justifyContent: 'center' }}>
                    {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF', marginBottom: 2 }} resizeMode="contain" /> : null}
                    <Text style={{ color: dc.header_text_color, fontWeight: '900', fontSize: 10.5, textAlign: 'center' }} numberOfLines={1}>{headerTitle}</Text>
                    <Text style={{ color: dc.header_text_color, opacity: 0.9, fontSize: 7, fontWeight: '700', textAlign: 'center' }}>
                      {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
                    </Text>
                  </View>
                ) : (
                  <View style={{ minHeight: headH, backgroundColor: value.primary_color, paddingHorizontal: 9, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', justifyContent: flexAlign(dc.header_align), gap: 6 }}>
                    {dc.show_logo && logoUrl ? <Image source={{ uri: logoUrl }} style={{ width: 22, height: 22, borderRadius: 4, backgroundColor: '#FFFFFF' }} resizeMode="contain" /> : null}
                    <View>
                      <Text style={{ color: dc.header_text_color, fontWeight: '900', fontSize: 10.5, textAlign: textAlignCss(dc.header_align) }} numberOfLines={1}>{headerTitle}</Text>
                      <Text style={{ color: dc.header_text_color, opacity: 0.88, fontSize: 7, fontWeight: '700', textAlign: textAlignCss(dc.header_align) }}>
                        {dc.header_subtitle}{dc.academic_year ? ` · ${dc.academic_year}` : ''}
                      </Text>
                    </View>
                  </View>
                );
                const footerEl = dc.footer_visible ? (
                  <View style={{ backgroundColor: footerBg, paddingVertical: 3, paddingHorizontal: 8 }}>
                    <Text style={{ color: dc.footer_text_color, fontSize: 7.5, fontWeight: '800', textAlign: textAlignCss(dc.footer_align) }} numberOfLines={1}>
                      {dc.footer_text || 'OFFICIAL ID CARD'}
                    </Text>
                  </View>
                ) : null;

                const maxCanvasW = isSplitDesktop ? previewW : Math.max(240, Math.min(previewW, width - 64));
                const scaleFactor = maxCanvasW / Math.max(previewW, 1);
                const canvasH = Math.round(previewH * scaleFactor);
                return (
                  <View style={{ alignItems: 'center', width: '100%' }}>
                    <CanvaCardCanvas
                      width={maxCanvasW}
                      height={canvasH}
                      readOnly={!dc.free_move_enabled}
                      bgColor={dc.card_bg_color}
                      leftStripeColor={isClassic ? value.primary_color : null}
                      background={bgEl}
                      header={headerEl}
                      footer={footerEl}
                      items={canvaItems}
                      positions={{ ...syncedDefaults, ...(dc.field_positions ?? {}) }}
                      onChangePositions={(next) => setDc({ field_positions: next })}
                      onResetPositions={() => setDc({ field_positions: buildSyncedPositions() })}
                    />
                  </View>
                );
              })()}

            <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
              <Button label="🖨️ Print Front" variant="outline" onPress={() => onPrintSample('FRONT')} />
              <Button label="🖨️ Print Back" variant="outline" onPress={() => onPrintSample('BACK')} />
              <Button label="🖨️ Print Both" variant="primary" onPress={() => onPrintSample('BOTH')} />
            </View>
          </Card>

          {value.include_back ? (
            <Card style={{ marginBottom: 0 }}>
              <Text style={styles.secTitle}>Live Back Preview</Text>
              <View style={{ alignItems: 'center', paddingVertical: 4 }}>
                <View style={[styles.cutWrap, { width: previewW + 20, height: previewH + 20 }, value.show_cut_lines && styles.dottedBorder]}>
                  {value.show_scissors_icon ? <Text style={styles.scissorIcon}>✂</Text> : null}
                  {BackCardPreview()}
                </View>
              </View>
            </Card>
          ) : null}

          <Card style={{ backgroundColor: '#F0FDFA', borderColor: '#0D9488', marginBottom: 0 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <Text style={[styles.secTitle, { marginBottom: 0 }]}>A4 Sheet Count Calculator</Text>
              <Badge
                label={PRINT_MODE_OPTIONS.find((p) => p.value === activePrintMode)?.short ?? 'Duplex Paired'}
                color="#0F2747"
              />
            </View>
            <NumberField
              label="Cards to Print"
              allowEmpty
              allowDecimal={false}
              placeholder="e.g. 15"
              value={calcCount}
              onChange={onChangeCalcCount}
            />
            {calcCount && calcCount > 0 ? (
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 15, fontWeight: '900', color: '#0D9488' }}>
                  {activePrintMode === 'side_by_side_same_page' && value.include_back
                    ? `${a4.totalSheets} A4 Sheet(s) total (Front & Back paired per slot)`
                    : value.include_back
                      ? `${a4.totalSheets} A4 Sheet(s) total (${a4.frontSheets} front + ${a4.backSheets} back)`
                      : `${a4.frontSheets} A4 Sheet(s) (front only)`}
                </Text>
                <Text style={{ fontSize: 11.5, color: '#475569' }}>
                  Fits {a4.perSheet} cards / sheet ({a4.cols} × {a4.rows}) · {activePrintMode === 'side_by_side_same_page' ? 'Single-sided pouch layout' : `Back align: ${activeDuplexAlign.replace(/_/g, ' ')}`}
                </Text>
              </View>
            ) : (
              <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '700' }}>
                Fits {a4.perSheet} cards / A4 sheet ({a4.cols} × {a4.rows}) · Enter number of cards above
              </Text>
            )}
          </Card>
        </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  splitRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, alignItems: 'flex-start' },
  secTitle: { fontSize: 15, fontWeight: '900', color: '#0F2747', marginBottom: 4 },
  groupTitle: { fontSize: 13.5, fontWeight: '900', color: '#0D9488', marginTop: 14, marginBottom: 8, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 10 },
  lbl: { fontSize: 12, fontWeight: '700', color: '#0F172A', marginBottom: 4 },
  miniLbl: { fontSize: 10, fontWeight: '800', color: '#475569', marginBottom: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  catPill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', minWidth: 120, flexShrink: 1, maxWidth: '100%' },
  pill: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  miniPill: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  pillActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  sideSwitchBar: { flexDirection: 'row', backgroundColor: '#E2E8F0', borderRadius: 10, padding: 4, gap: 4, marginBottom: 12 },
  sideTab: { flex: 1, paddingVertical: 9, borderRadius: 8, alignItems: 'center' },
  sideTabActive: { backgroundColor: '#0F2747' },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 9, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  radioDot: { width: 15, height: 15, borderRadius: 8, borderWidth: 2, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center' },
  radioInner: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#0D9488' },
  presetChip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC' },
  compactInput: { flex: 1, height: 34, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 6, paddingHorizontal: 8, backgroundColor: '#FFFFFF', fontSize: 12 },
  bgUploadBox: { padding: 10, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#94A3B8', backgroundColor: '#F8FAFC', marginBottom: 8 },
  fieldCard: { borderBottomWidth: 1, borderColor: '#F1F5F9', paddingVertical: 4 },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  checkBox: { width: 19, height: 19, borderRadius: 5, borderWidth: 1.5, borderColor: '#94A3B8', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  checkBoxOn: { backgroundColor: '#0D9488', borderColor: '#0D9488' },
  fieldLabelInput: { flex: 1, height: 30, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 6, paddingHorizontal: 7, fontSize: 12, backgroundColor: '#FFFFFF' },
  styleBtn: { paddingHorizontal: 7, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: '#0F2747', backgroundColor: '#F1F5F9' },
  styleDrawer: { marginTop: 6, marginLeft: 24, padding: 8, borderRadius: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  miniBtn: { width: 26, height: 26, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  plusBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#0D9488' },
  addFieldBox: { padding: 10, borderRadius: 8, borderWidth: 1, borderColor: '#0D9488', backgroundColor: '#F0FDFA', marginBottom: 10 },
  cutWrap: { padding: 9, position: 'relative', alignItems: 'center', justifyContent: 'center' },
  dottedBorder: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#64748B', borderRadius: 8 },
  scissorIcon: { position: 'absolute', top: -11, left: 10, backgroundColor: '#FFFFFF', paddingHorizontal: 3, fontSize: 13, zIndex: 12 },
  cardFrame: { position: 'relative', borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', overflow: 'hidden' },
  photoMock: { width: 34, height: 40, backgroundColor: '#E2E8F0', borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center', marginBottom: 2 }
});
