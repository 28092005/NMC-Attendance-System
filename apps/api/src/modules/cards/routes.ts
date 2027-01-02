import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  applyFieldRule,
  buildPassExpiryIso,
  buildPrintSheetPages,
  calculateA4Layout,
  CARD_BACK_FIELD_OPTIONS,
  type DuplexAlignment,
  type PrintMode,
  CARD_CATEGORIES,
  CARD_CATEGORY_META,
  CARD_FRONT_FIELD_OPTIONS,
  CARD_QR_FRONT_FIELD_OPTIONS,
  cardTemplateUpdateSchema,
  composeFullName,
  computeSyncedFieldPositions,
  DEFAULT_NORMALIZATION_RULES,
  DEFAULT_SRN_FORMAT,
  EXPORT_COLUMN_OPTIONS,
  getEffectiveFieldRule,
  issuePermanentCardSchema,
  issueTempPassesSchema,
  normalizeDobToIso,
  personCreateSchema,
  personUpdateSchema,
  resolveCardDimensions,
  splitFullNameParts,
  summarizeFieldRule,
  type CardCategory
} from '@campus/shared';
import { withDbContext } from '../../db/pool.js';
import { CHANNELS, publishEvent } from '../../db/redis.js';
import { requirePermission } from '../../plugins/auth.js';
import { storageProvider } from '../../providers/storage.js';
import { verifyActingAdminPassword } from '../../utils/admin-verify.js';
import { writeAuditLog } from '../../utils/audit.js';
import { decryptTempQrPayload, encryptTempQrPayload } from '../../utils/crypto.js';
import { generateCardQrToken, parseCardQrPayload, renderQrDataUrl, verifyTokenHash } from '../../utils/qr.js';
import { validateUploadByMagicBytes } from '../../utils/uploads.js';

const csvSafe = (val: unknown): string => {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const htmlEsc = (val: unknown): string =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const normalizeHeader = (raw: string): string =>
  raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const alignToCss = (a?: string): 'left' | 'center' | 'right' =>
  a === 'CENTER' ? 'center' : a === 'RIGHT' ? 'right' : 'left';

const alignToFlex = (a?: string): 'flex-start' | 'center' | 'flex-end' =>
  a === 'CENTER' ? 'center' : a === 'RIGHT' ? 'flex-end' : 'flex-start';

const STANDARD_EXPORT_LABELS = new Map<string, string>(
  EXPORT_COLUMN_OPTIONS.map((c) => [c.key, c.label])
);

const emitTempPassUpdate = (
  tenantId: string | null,
  institutionId: string,
  action: string,
  extra?: Record<string, unknown>
) => {
  void publishEvent(CHANNELS.TEMP_PASS_UPDATED, {
    tenantId,
    institutionId,
    action,
    ...(extra ?? {})
  });
};

function applyRowFieldRules(
  fields: {
    unique_id?: string | null;
    full_name?: string | null;
    class_name?: string | null;
    section?: string | null;
    blood_group?: string | null;
    phone?: string | null;
    guardian_name?: string | null;
    guardian_phone?: string | null;
    photo_url?: string | null;
  },
  customData: Record<string, unknown>,
  excelCfg: any,
  cfLabels: Map<string, string>
): {
  valid: boolean;
  errorField?: string;
  errorReason?: string;
  fields: {
    unique_id: string;
    full_name: string;
    class_name: string | null;
    section: string | null;
    blood_group: string | null;
    phone: string | null;
    guardian_name: string | null;
    guardian_phone: string | null;
    photo_url: string | null;
  };
  customData: Record<string, unknown>;
  changes: Array<{ field: string; before: string; after: string }>;
} {
  const changes: Array<{ field: string; before: string; after: string }> = [];
  const labelFor = (k: string) => STANDARD_EXPORT_LABELS.get(k) ?? cfLabels.get(k) ?? k;

  const checkOne = (key: string, val: string | null | undefined): { ok: boolean; value: string; reason?: string } => {
    const raw = val ?? '';
    if (!raw.trim()) return { ok: true, value: '' };
    const r = applyFieldRule(key, raw, excelCfg, labelFor(key));
    if (!r.valid) return { ok: false, value: r.value, reason: r.reason };
    if (r.transformed) changes.push({ field: labelFor(key), before: r.raw, after: r.value });
    return { ok: true, value: r.value };
  };

  const out: any = {};
  for (const key of ['unique_id', 'full_name', 'class_name', 'section', 'blood_group', 'phone', 'guardian_name', 'guardian_phone', 'photo_url'] as const) {
    const res = checkOne(key, fields[key]);
    if (!res.ok) {
      return {
        valid: false,
        errorField: key,
        errorReason: res.reason,
        fields: { unique_id: '', full_name: '', class_name: null, section: null, blood_group: null, phone: null, guardian_name: null, guardian_phone: null, photo_url: null },
        customData: {},
        changes
      };
    }
    out[key] = key === 'unique_id' || key === 'full_name' ? res.value : (res.value || null);
  }

  const outCustom: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(customData ?? {})) {
    if (v === undefined || v === null || String(v).trim() === '') continue;
    if (typeof v === 'string' || typeof v === 'number') {
      const res = checkOne(k, String(v));
      if (!res.ok) {
        return {
          valid: false,
          errorField: k,
          errorReason: res.reason,
          fields: out,
          customData: outCustom,
          changes
        };
      }
      outCustom[k] = res.value;
    } else {
      outCustom[k] = v;
    }
  }

  return { valid: true, fields: out, customData: outCustom, changes };
}

const DEFAULT_EXCEL_COLS: Record<'STUDENT' | 'STAFF', string[]> = {
  STUDENT: ['unique_id', 'full_name', 'class_name', 'section', 'blood_group', 'guardian_name', 'guardian_phone', 'photo_url'],
  STAFF: ['unique_id', 'full_name', 'class_name', 'blood_group', 'phone', 'guardian_phone', 'photo_url']
};

const STD_IMPORT_KEYS = new Set([
  'unique_id', 'srn', 'student_id', 'roll_no', 'employee_id', 'id',
  'full_name', 'name', 'student_name', 'staff_name',
  'person_type', 'type', 'role', 'student_staff',
  'class_name', 'class', 'grade', 'department', 'section', 'sec',
  'gender', 'sex', 'date_of_birth', 'dob', 'blood_group', 'blood',
  'phone', 'mobile', 'student_phone', 'guardian_name', 'parent_name', 'father_name',
  'guardian_phone', 'parent_phone', 'emergency_phone',
  'photo_url', 'photo', 'photo_drive_link', 'drive_link', 'image_url',
  'card_status', 'card_version'
]);

function mapRowFields(raw: Record<string, unknown>): {
  unique_id: string;
  full_name: string;
  person_type: 'STUDENT' | 'STAFF';
  class_name: string | null;
  section: string | null;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | null;
  date_of_birth: string | null;
  dob_invalid: string | null;
  blood_group: string | null;
  phone: string | null;
  guardian_name: string | null;
  guardian_phone: string | null;
  photo_url: string | null;
} {
  const get = (...keys: string[]): string => {
    for (const k of keys) {
      const v = raw[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  };

  const unique_id = get('unique_id', 'srn', 'student_id', 'roll_no', 'employee_id', 'id');
  const full_name = get('full_name', 'name', 'student_name', 'staff_name');
  const typeRaw = get('person_type', 'type', 'role', 'student_staff').toUpperCase();
  const person_type: 'STUDENT' | 'STAFF' = typeRaw === 'STAFF' || typeRaw === 'TEACHER' ? 'STAFF' : 'STUDENT';
  const genderRaw = get('gender', 'sex').toUpperCase();
  const gender =
    genderRaw === 'MALE' || genderRaw === 'M'
      ? 'MALE'
      : genderRaw === 'FEMALE' || genderRaw === 'F'
        ? 'FEMALE'
        : genderRaw === 'OTHER'
          ? 'OTHER'
          : null;

  let dobRaw = get('date_of_birth', 'dob');
  let date_of_birth: string | null = null;
  let dob_invalid: string | null = null;
  if (dobRaw) {
    // Support Date objects / ISO timestamps / DD/MM/YYYY / DD-MM-YYYY from ExcelJS
    if (/^\d{4}-\d{2}-\d{2}/.test(dobRaw)) {
      date_of_birth = dobRaw.slice(0, 10);
    } else if (/^\d{2}[/-]\d{2}[/-]\d{4}$/.test(dobRaw)) {
      const [dd, mm, yyyy] = dobRaw.split(/[/-]/);
      date_of_birth = `${yyyy}-${mm}-${dd}`;
    } else {
      dob_invalid = dobRaw;
    }
  }

  return {
    unique_id,
    full_name,
    person_type,
    class_name: get('class_name', 'class', 'grade', 'department') || null,
    section: get('section', 'sec') || null,
    gender,
    date_of_birth,
    dob_invalid,
    blood_group: get('blood_group', 'blood') || null,
    phone: get('phone', 'mobile', 'student_phone') || null,
    guardian_name: get('guardian_name', 'parent_name', 'father_name') || null,
    guardian_phone: get('guardian_phone', 'parent_phone', 'emergency_phone') || null,
    photo_url: get('photo_url', 'photo', 'photo_drive_link', 'drive_link', 'image_url') || null
  };
}

function parseSimpleCsv(text: string): Array<Record<string, string>> {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]).map(normalizeHeader);
  return lines.slice(1).map((line) => {
    const vals = parseLine(line);
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = (vals[idx] ?? '').trim();
    });
    return obj;
  });
}

async function resolveCardAssetDataUrl(assetKey?: string | null): Promise<string | null> {
  if (!assetKey || !(assetKey.startsWith('logos/') || assetKey.startsWith('cards/')) || assetKey.includes('..')) {
    return null;
  }
  const { content, exists } = await storageProvider.readObject(assetKey);
  if (!exists) return null;
  const mime = assetKey.endsWith('.png')
    ? 'image/png'
    : assetKey.endsWith('.svg')
      ? 'image/svg+xml'
      : assetKey.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
  return `data:${mime};base64,${content.toString('base64')}`;
}

function parseCategory(raw?: string | null): CardCategory {
  const up = String(raw ?? '').toUpperCase();
  if (up === 'STAFF') return 'STAFF';
  if (up === 'QR_ID' || up === 'TEMP') return 'QR_ID';
  return 'STUDENT';
}

async function ensureCategoryTemplate(
  client: any,
  tenantId: string,
  institutionId: string,
  category: CardCategory,
  brandPrimary = '#0F2747',
  brandAccent = '#0D9488'
) {
  const existing = await client.query(
    'SELECT * FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
    [tenantId, institutionId, category]
  );
  if (existing.rowCount) return existing.rows[0];

  const isQr = category === 'QR_ID';
  const isStaff = category === 'STAFF';
  const name = isQr ? 'QR Pass Card' : isStaff ? 'Staff ID Card' : 'Default ID Card';
  const showFields = isQr
    ? ['pass_code', 'linked_person', 'issue_reason', 'valid_date', 'max_scans', 'qr']
    : isStaff
      ? ['photo', 'full_name', 'unique_id', 'person_type', 'class_section', 'blood_group', 'phone', 'qr']
      : ['photo', 'full_name', 'unique_id', 'class_section', 'blood_group', 'guardian_phone', 'qr'];
  const defaultCols = isStaff ? DEFAULT_EXCEL_COLS.STAFF : DEFAULT_EXCEL_COLS.STUDENT;
  const designConfig = {
    layout_style: isQr ? 'CENTERED_CREST' : isStaff ? 'CLASSIC_BANNER' : 'MODERN_SPLIT',
    header_title: '',
    header_subtitle: CARD_CATEGORY_META[category].defaultSubtitle,
    header_align: isQr ? 'CENTER' : 'LEFT',
    header_height_px: 54,
    footer_text: isQr ? 'RETURN TO OFFICE · EC LEVEL Q' : isStaff ? 'OFFICIAL STAFF QR ID · ZERO PII' : 'OFFICIAL SMART QR ID · ZERO PII',
    footer_align: 'CENTER',
    footer_visible: true,
    footer_bg_color: '',
    footer_text_color: '#FFFFFF',
    card_bg_color: '#FFFFFF',
    card_bg_image_key: null,
    card_bg_opacity: 0.35,
    back_bg_color: '#FFFFFF',
    back_bg_image_key: null,
    back_bg_opacity: 0.35,
    header_text_color: '#FFFFFF',
    body_text_color: '#0F172A',
    show_logo: true,
    photo_shape: 'ROUNDED',
    qr_position: isQr ? 'BOTTOM' : 'RIGHT',
    qr_label_text: '',
    front_align: isQr ? 'CENTER' : 'LEFT',
    front_field_order: showFields,
    front_field_labels: {},
    front_extra_text: '',
    academic_year: '2026-27',
    back_title: isQr ? 'Pass Rules & Return' : 'Emergency & Return Info',
    back_header_title: '',
    back_footer_text: '',
    back_show_logo: false,
    back_align: 'LEFT',
    back_field_order: isQr ? ['emergency_phone', 'instructions', 'print_note'] : ['institution_address', 'emergency_phone', 'instructions'],
    back_field_labels: {},
    back_include_qr: false,
    back_qr_position: 'CENTER',
    back_extra_text: '',
    campus_address: '',
    emergency_phone: '',
    back_instructions: isQr
      ? 'Valid only on the printed date and up to the configured scan limit. Return to the main gate before leaving campus.'
      : 'If found, please return this ID card to the campus office. Do not fold or scratch the QR code.',
    print_side_default: 'BOTH'
  };

  const ins = await client.query(
    `INSERT INTO card_templates (
       tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
       include_back, show_fields, back_fields, primary_color, accent_color,
       qr_size_mm, quiet_zone_modules, design_config, excel_config, is_default
     ) VALUES ($1,$2,$3,$4,$5,'CR80',$6,$7,TRUE,$8::jsonb,$9::jsonb,$10,$11,$12,4,$13::jsonb,$14::jsonb,$15)
     ON CONFLICT (tenant_id, institution_id, card_category) DO UPDATE SET updated_at = card_templates.updated_at
     RETURNING *`,
    [
      tenantId,
      institutionId,
      name,
      category,
      isQr ? 'VERTICAL' : 'HORIZONTAL',
      isQr ? 54 : 85.6,
      isQr ? 85.6 : 54,
      JSON.stringify(showFields),
      JSON.stringify(designConfig.back_field_order),
      brandPrimary,
      isQr ? '#EA580C' : brandAccent,
      isQr ? 28 : 26,
      JSON.stringify(designConfig),
      JSON.stringify({
        columns: defaultCols,
        required_columns: ['unique_id', 'full_name'],
        include_sample_row: true,
        srn_format: DEFAULT_SRN_FORMAT,
        normalization: DEFAULT_NORMALIZATION_RULES
      }),
      category === 'STUDENT'
    ]
  );
  return ins.rows[0];
}

function getFieldLabel(key: string, customLabels: Record<string, string>, fallbackMap: Map<string, string>): string {
  const custom = customLabels?.[key];
  if (custom && custom.trim()) return custom.trim();
  return fallbackMap.get(key) ?? key.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

export function registerCardRoutes(app: FastifyInstance): void {
  // ==========================================
  // LIVE PREVIEW QR (TRUE SCANNABLE BLACK-ON-WHITE)
  // ==========================================
  app.get(
    '/api/v1/cards/preview-qr',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const q = req.query as { ec?: string; qz?: string; text?: string };
      const ec: 'H' | 'Q' = q.ec === 'Q' ? 'Q' : 'H';
      const qz = Math.max(4, Math.min(10, Number(q.qz) || 4));
      const text = (q.text && q.text.trim().slice(0, 120)) || 'CS1|v1|SAMPLE2026|PREVIEWTOKEN000001';
      const dataUrl = await renderQrDataUrl(text, ec, qz, 260);
      return { dataUrl, ec, quietZone: qz };
    }
  );

  // ==========================================
  // PEOPLE DIRECTORY (STUDENTS & STAFF)
  // ==========================================
  app.get(
    '/api/v1/people',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const q = req.query as {
        institutionId?: string;
        search?: string;
        personType?: string;
        limit?: string;
      };
      const u = req.authUser!;
      const maxRows = Math.min(2000, Math.max(1, Number(q.limit) || 500));

      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const conds = ['p.tenant_id = $1'];
        const params: unknown[] = [u.tenantId];

        if (q.institutionId) {
          params.push(q.institutionId);
          conds.push(`p.institution_id = $${params.length}`);
        }
        if (q.personType === 'STUDENT' || q.personType === 'STAFF') {
          params.push(q.personType);
          conds.push(`p.person_type = $${params.length}`);
        }
        if (q.search && q.search.trim()) {
          params.push(`%${q.search.trim().toLowerCase()}%`);
          const idx = params.length;
          conds.push(`(lower(p.full_name) LIKE $${idx} OR lower(p.unique_id) LIKE $${idx} OR lower(COALESCE(p.class_name,'')) LIKE $${idx})`);
        }

        params.push(maxRows);
        const res = await client.query(
          `SELECT p.*,
             (SELECT json_build_object(
               'id', c.id, 'card_version', c.card_version, 'status', c.status,
               'error_correction', c.error_correction, 'issue_reason', c.issue_reason,
               'created_at', c.created_at
             ) FROM id_cards c
               WHERE c.person_id = p.id AND c.card_kind = 'PERMANENT' AND c.status = 'ACTIVE'
               LIMIT 1) AS active_card
           FROM people p
           WHERE ${conds.join(' AND ')}
           ORDER BY p.full_name ASC
           LIMIT $${params.length}`,
          params
        );
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/people',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const body = personCreateSchema.parse(req.body);
      const u = req.authUser!;

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const tplCfgRes = await client.query(
          'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
          [u.tenantId, body.institution_id, body.person_type]
        );
        const excelCfg = tplCfgRes.rows[0]?.excel_config ?? null;
        const cfRes = await client.query<{ field_key: string; label: string }>(
          'SELECT field_key, label FROM custom_field_definitions WHERE tenant_id=$1 AND target_entity=$2',
          [u.tenantId, body.person_type]
        );
        const cfLabels = new Map(cfRes.rows.map((f) => [f.field_key, f.label]));
        const isStaff = body.person_type === 'STAFF';
        const composedName = composeFullName(body.first_name, body.middle_name, body.last_name) || (body.full_name ?? '').trim();
        const composedGuardian = isStaff
          ? null
          : (composeFullName(body.guardian_first_name, body.guardian_middle_name, body.guardian_last_name) || body.guardian_name || null);
        const dobCheck = normalizeDobToIso(body.date_of_birth);
        if (dobCheck.error) {
          return { validationError: dobCheck.error };
        }
        const checked = applyRowFieldRules(
          {
            unique_id: body.unique_id,
            full_name: composedName,
            class_name: body.class_name ?? null,
            section: body.section ?? null,
            blood_group: body.blood_group ?? null,
            phone: body.phone ?? null,
            guardian_name: composedGuardian,
            guardian_phone: body.guardian_phone ?? null,
            photo_url: body.photo_url ?? null
          },
          body.custom_data ?? {},
          excelCfg,
          cfLabels
        );
        if (!checked.valid) {
          return { validationError: checked.errorReason ?? 'Invalid field format' };
        }
        const normFields = checked.fields;
        const normCustom = checked.customData;
        const pParts = body.first_name
          ? { first: body.first_name.trim(), middle: isStaff ? '' : String(body.middle_name ?? '').trim(), last: String(body.last_name ?? '').trim() }
          : splitFullNameParts(normFields.full_name, isStaff ? 'two' : 'three');
        const gParts = normFields.guardian_name
          ? body.guardian_first_name
            ? { first: body.guardian_first_name.trim(), middle: String(body.guardian_middle_name ?? '').trim(), last: String(body.guardian_last_name ?? '').trim() }
            : splitFullNameParts(normFields.guardian_name, 'three')
          : { first: '', middle: '', last: '' };

        const res = await client.query(
          `INSERT INTO people (
             tenant_id, institution_id, unique_id, person_type, full_name,
             first_name, middle_name, last_name,
             class_name, section, gender, date_of_birth, blood_group,
             phone, guardian_name, guardian_first_name, guardian_middle_name, guardian_last_name,
             guardian_phone, photo_url, custom_data, created_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22)
           RETURNING *`,
          [
            u.tenantId,
            body.institution_id,
            normFields.unique_id,
            body.person_type,
            normFields.full_name,
            pParts.first || null,
            pParts.middle || null,
            pParts.last || null,
            normFields.class_name ?? null,
            normFields.section ?? null,
            body.gender ?? null,
            dobCheck.iso,
            normFields.blood_group ?? null,
            normFields.phone ?? null,
            normFields.guardian_name ?? null,
            isStaff ? null : (gParts.first || null),
            isStaff ? null : (gParts.middle || null),
            isStaff ? null : (gParts.last || null),
            normFields.guardian_phone ?? null,
            normFields.photo_url ?? null,
            JSON.stringify(normCustom),
            u.id
          ]
        );
        const person = res.rows[0];

        const qr = generateCardQrToken({
          uniqueId: person.unique_id,
          cardVersion: 1,
          cardKind: 'PERMANENT'
        });
        const cardRes = await client.query(
          `INSERT INTO id_cards (
             tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
             error_correction, token_hash, status, issue_reason, issued_by, issued_by_name
           ) VALUES ($1,$2,$3,$4,'PERMANENT',1,'H',$5,'ACTIVE','INITIAL',$6,$7)
           RETURNING id, card_version, error_correction, status, issue_reason, created_at`,
          [u.tenantId, body.institution_id, person.id, person.unique_id, qr.tokenHash, u.id, u.name]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'PERSON_CREATED_WITH_QR',
          entityType: 'people',
          entityId: person.id,
          newValue: { unique_id: person.unique_id, full_name: person.full_name, card_version: 1 },
          ipAddress: req.ip
        });

        return {
          person,
          card: cardRes.rows[0],
          qrPayload: qr.qrPayload,
          qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'H', 4, 280)
        };
      });

      if ('validationError' in out && out.validationError) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: out.validationError });
      }
      return reply.code(201).send(out);
    }
  );

  app.patch(
    '/api/v1/people/:id',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = personUpdateSchema.parse(req.body);
      const u = req.authUser!;

      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const oldRes = await client.query('SELECT * FROM people WHERE id=$1 AND tenant_id=$2', [id, u.tenantId]);
        if (!oldRes.rowCount) return null;
        const old = oldRes.rows[0];
        const nextType = body.person_type ?? old.person_type;
        const tplCfgRes = await client.query(
          'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
          [u.tenantId, old.institution_id, nextType]
        );
        const excelCfg = tplCfgRes.rows[0]?.excel_config ?? null;
        const cfRes = await client.query<{ field_key: string; label: string }>(
          'SELECT field_key, label FROM custom_field_definitions WHERE tenant_id=$1 AND target_entity=$2',
          [u.tenantId, nextType]
        );
        const cfLabels = new Map(cfRes.rows.map((f) => [f.field_key, f.label]));
        const isStaff = nextType === 'STAFF';
        const nextName =
          body.first_name !== undefined || body.last_name !== undefined
            ? composeFullName(
                body.first_name ?? old.first_name,
                isStaff ? null : (body.middle_name !== undefined ? body.middle_name : old.middle_name),
                body.last_name ?? old.last_name
              ) || old.full_name
            : (body.full_name ?? old.full_name);
        const nextGuardian = isStaff
          ? null
          : body.guardian_first_name !== undefined || body.guardian_last_name !== undefined
            ? composeFullName(
                body.guardian_first_name ?? old.guardian_first_name,
                body.guardian_middle_name !== undefined ? body.guardian_middle_name : old.guardian_middle_name,
                body.guardian_last_name ?? old.guardian_last_name
              ) || null
            : (body.guardian_name !== undefined ? body.guardian_name : old.guardian_name);
        const dobCheck: { iso: string | null; error?: string } =
          body.date_of_birth !== undefined ? normalizeDobToIso(body.date_of_birth) : { iso: old.date_of_birth };
        if (dobCheck.error) {
          return { validationError: dobCheck.error };
        }
        const checked = applyRowFieldRules(
          {
            unique_id: body.unique_id ?? old.unique_id,
            full_name: nextName,
            class_name: body.class_name !== undefined ? body.class_name : old.class_name,
            section: body.section !== undefined ? body.section : old.section,
            blood_group: body.blood_group !== undefined ? body.blood_group : old.blood_group,
            phone: body.phone !== undefined ? body.phone : old.phone,
            guardian_name: nextGuardian,
            guardian_phone: body.guardian_phone !== undefined ? body.guardian_phone : old.guardian_phone,
            photo_url: body.photo_url !== undefined ? body.photo_url : old.photo_url
          },
          body.custom_data ?? {},
          excelCfg,
          cfLabels
        );
        if (!checked.valid) {
          return { validationError: checked.errorReason ?? 'Invalid field format' };
        }
        const nextUniqueId = checked.fields.unique_id;
        if (nextUniqueId !== String(old.unique_id ?? '').toUpperCase()) {
          return { validationError: 'Existing Student/Staff ID is locked and cannot be changed.' };
        }
        const normPatch = checked.fields;
        const pParts =
          body.first_name !== undefined || body.last_name !== undefined
            ? {
                first: String(body.first_name ?? old.first_name ?? '').trim(),
                middle: isStaff ? '' : String(body.middle_name !== undefined ? (body.middle_name ?? '') : (old.middle_name ?? '')).trim(),
                last: String(body.last_name ?? old.last_name ?? '').trim()
              }
            : splitFullNameParts(normPatch.full_name, isStaff ? 'two' : 'three');
        const gParts = normPatch.guardian_name
          ? body.guardian_first_name !== undefined || body.guardian_last_name !== undefined
            ? {
                first: String(body.guardian_first_name ?? old.guardian_first_name ?? '').trim(),
                middle: String(body.guardian_middle_name !== undefined ? (body.guardian_middle_name ?? '') : (old.guardian_middle_name ?? '')).trim(),
                last: String(body.guardian_last_name ?? old.guardian_last_name ?? '').trim()
              }
            : splitFullNameParts(normPatch.guardian_name, 'three')
          : { first: '', middle: '', last: '' };
        const mergedCustom =
          body.custom_data !== undefined
            ? { ...(old.custom_data ?? {}), ...checked.customData }
            : (old.custom_data ?? {});

        const res = await client.query(
          `UPDATE people
           SET unique_id=$1, person_type=$2, full_name=$3,
               first_name=$4, middle_name=$5, last_name=$6,
               class_name=$7, section=$8,
               gender=$9, date_of_birth=$10, blood_group=$11, phone=$12,
               guardian_name=$13, guardian_first_name=$14, guardian_middle_name=$15, guardian_last_name=$16,
               guardian_phone=$17, photo_url=$18, custom_data=$19::jsonb
           WHERE id=$20 AND tenant_id=$21
           RETURNING *`,
          [
            nextUniqueId,
            nextType,
            normPatch.full_name,
            pParts.first || null,
            pParts.middle || null,
            pParts.last || null,
            normPatch.class_name,
            normPatch.section,
            body.gender !== undefined ? body.gender : old.gender,
            dobCheck.iso,
            normPatch.blood_group,
            normPatch.phone,
            normPatch.guardian_name,
            isStaff ? null : (gParts.first || null),
            isStaff ? null : (gParts.middle || null),
            isStaff ? null : (gParts.last || null),
            normPatch.guardian_phone,
            normPatch.photo_url,
            JSON.stringify(mergedCustom),
            id,
            u.tenantId
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: old.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'PERSON_UPDATED',
          entityType: 'people',
          entityId: id,
          oldValue: { full_name: old.full_name, unique_id: old.unique_id },
          newValue: { full_name: res.rows[0].full_name, unique_id: res.rows[0].unique_id },
          ipAddress: req.ip
        });
        return { person: res.rows[0] };
      });

      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Person not found' });
      if ('validationError' in updated && updated.validationError) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: updated.validationError });
      }
      return reply.send(updated);
    }
  );

  app.delete(
    '/api/v1/people/:id',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (_req, reply) => {
      return reply.code(403).send({
        error: 'PERMANENT_DELETE_DISABLED',
        message: 'Permanent deletion of student/staff profiles is disabled to protect historical logs. Use Deactivate instead.'
      });
    }
  );

  app.patch(
    '/api/v1/people/:id/status',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = z
        .object({
          is_active: z.boolean(),
          reason: z.string().trim().max(240).optional(),
          notes: z.string().trim().max(500).optional().nullable(),
          admin_password: z.string().optional()
        })
        .parse(req.body ?? {});
      const u = req.authUser!;
      if (!body.is_active && (!body.reason || body.reason.trim().length < 2)) {
        return reply.code(400).send({ error: 'REASON_REQUIRED', message: 'Deactivation reason is required.' });
      }
      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const oldRes = await client.query('SELECT id, institution_id, full_name, unique_id, is_active FROM people WHERE id=$1 AND tenant_id=$2 LIMIT 1', [id, u.tenantId]);
        if (!oldRes.rowCount) return { code: 404 as const, message: 'Person not found' };
        const old = oldRes.rows[0];
        if (!body.is_active) {
          const pwCheck = await verifyActingAdminPassword(client, u, body.admin_password, req.ip);
          if (!pwCheck.ok) return { code: pwCheck.statusCode as 400 | 401, message: pwCheck.message };
        }
        const upd = await client.query(
          `UPDATE people
           SET is_active = $1,
               admission_status = CASE WHEN $1 THEN 'ACTIVE' ELSE 'INACTIVE' END,
               deactivation_reason = CASE WHEN $1 = FALSE THEN $4 ELSE NULL END,
               deactivation_notes = CASE WHEN $1 = FALSE THEN $5 ELSE NULL END,
               deactivated_at = CASE WHEN $1 = FALSE THEN now() ELSE NULL END,
               deactivated_by = CASE WHEN $1 = FALSE THEN $6::uuid ELSE NULL END,
               updated_at = now()
           WHERE id = $2 AND tenant_id = $3
           RETURNING *`,
          [body.is_active, id, u.tenantId, body.reason?.trim() || null, body.notes?.trim() || null, u.id]
        );
        const linkedUsers = await client.query<{ id: string }>(
          'UPDATE users SET is_active = $1, deactivation_reason = CASE WHEN $1 = FALSE THEN $4 ELSE NULL END, deactivation_notes = CASE WHEN $1 = FALSE THEN $5 ELSE NULL END, deactivated_at = CASE WHEN $1 = FALSE THEN now() ELSE NULL END, deactivated_by = CASE WHEN $1 = FALSE THEN $6::uuid ELSE NULL END WHERE tenant_id = $2 AND linked_person_id = $3 RETURNING id',
          [body.is_active, u.tenantId, id, body.reason?.trim() || null, body.notes?.trim() || null, u.id]
        );
        if (!body.is_active && linkedUsers.rowCount) {
          await client.query('DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])', [linkedUsers.rows.map((r) => r.id)]);
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: old.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: body.is_active ? 'PERSON_REACTIVATED' : 'PERSON_DEACTIVATED',
          entityType: 'people',
          entityId: id,
          oldValue: { is_active: old.is_active },
          newValue: {
            is_active: body.is_active,
            ...(body.is_active ? {} : { reason: body.reason?.trim(), notes: body.notes?.trim() || null, acting_admin: u.name })
          },
          ipAddress: req.ip
        });
        return { code: 200 as const, person: upd.rows[0] };
      });
      if (out.code !== 200) return reply.code(out.code).send({ error: 'PERSON_STATUS_ERROR', message: out.message });
      return reply.send({ person: out.person });
    }
  );

  // ==========================================
  // CONFIGURABLE EXCEL / CSV EXPORT (LARGE DATASET SAFE + CUSTOM FIELDS)
  // ==========================================
  app.get(
    '/api/v1/people/export',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const q = req.query as {
        institutionId?: string;
        personType?: string;
        columns?: string;
        format?: string;
        headerMode?: string;
        search?: string;
      };
      const u = req.authUser!;
      const allowedStd = new Set(EXPORT_COLUMN_OPTIONS.map((c) => c.key));
      const filterType = q.personType === 'STAFF' ? 'STAFF' : q.personType === 'STUDENT' ? 'STUDENT' : null;

      const payload = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        // Resolve columns from query or saved excel_config on the category's template
        let cols: string[] = [];
        if (q.columns && q.columns.trim()) {
          cols = q.columns
            .split(',')
            .map((c) => c.trim())
            .filter((c) => allowedStd.has(c as any) || /^[a-z][a-z0-9_]{0,60}$/i.test(c));
        } else if (q.institutionId && filterType) {
          const tplRes = await client.query(
            'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
            [u.tenantId, q.institutionId, filterType]
          );
          const savedCols = tplRes.rows[0]?.excel_config?.columns;
          if (Array.isArray(savedCols) && savedCols.length > 0) cols = savedCols.map(String);
        }
        if (cols.length === 0) {
          cols = filterType ? [...DEFAULT_EXCEL_COLS[filterType]] : [...DEFAULT_EXCEL_COLS.STUDENT];
        }

        const cfRes = await client.query<{ field_key: string; label: string }>(
          'SELECT field_key, label FROM custom_field_definitions WHERE tenant_id=$1',
          [u.tenantId]
        );
        const cfLabels = new Map(cfRes.rows.map((r) => [r.field_key, r.label]));

        const conds = ['p.tenant_id = $1'];
        const params: unknown[] = [u.tenantId];
        if (q.institutionId) {
          params.push(q.institutionId);
          conds.push(`p.institution_id = $${params.length}`);
        }
        if (filterType) {
          params.push(filterType);
          conds.push(`p.person_type = $${params.length}`);
        }
        if (q.search && q.search.trim()) {
          params.push(`%${q.search.trim().toLowerCase()}%`);
          const idx = params.length;
          conds.push(`(lower(p.full_name) LIKE $${idx} OR lower(p.unique_id) LIKE $${idx} OR lower(COALESCE(p.class_name,'')) LIKE $${idx})`);
        }
        const res = await client.query(
          `SELECT p.unique_id, p.person_type, p.full_name, p.class_name, p.section, p.gender,
                  p.date_of_birth::text AS date_of_birth, p.blood_group, p.phone,
                  p.guardian_name, p.guardian_phone, p.photo_url, p.custom_data,
                  COALESCE(c.status, 'NO_CARD') AS card_status,
                  COALESCE(c.card_version, 0) AS card_version
           FROM people p
           LEFT JOIN id_cards c ON c.person_id = p.id AND c.card_kind = 'PERMANENT' AND c.status = 'ACTIVE'
           WHERE ${conds.join(' AND ')}
           ORDER BY p.class_name ASC NULLS LAST, p.full_name ASC
           LIMIT 10000`,
          params
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: q.institutionId ?? null,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'PEOPLE_EXPORTED',
          entityType: 'people',
          newValue: { count: res.rows.length, format: q.format ?? 'csv', personType: filterType ?? 'ALL', columns: cols },
          ipAddress: req.ip
        });

        return { cols, rows: res.rows, cfLabels };
      });

      const getVal = (r: Record<string, any>, col: string) => {
        if (allowedStd.has(col as any)) return r[col] ?? '';
        const cd = r.custom_data && typeof r.custom_data === 'object' ? r.custom_data : {};
        return cd[col] ?? '';
      };
      const getHeader = (col: string) =>
        q.headerMode === 'label'
          ? (STANDARD_EXPORT_LABELS.get(col) ?? payload.cfLabels.get(col) ?? col)
          : col;

      const filePrefix = filterType === 'STAFF' ? 'staff' : filterType === 'STUDENT' ? 'students' : 'campus-id-roster';

      if (q.format === 'xlsx') {
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Campus Smart Attendance';
        wb.created = new Date();
        const ws = wb.addWorksheet(filterType === 'STAFF' ? 'Staff' : filterType === 'STUDENT' ? 'Students' : 'Students & Staff');
        ws.columns = payload.cols.map((c) => ({ header: getHeader(c), key: c, width: 22 }));
        const headRow = ws.getRow(1);
        headRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2747' } };
        ws.views = [{ state: 'frozen', ySplit: 1 }];
        for (const r of payload.rows) {
          const obj: Record<string, unknown> = {};
          for (const c of payload.cols) obj[c] = getVal(r, c);
          ws.addRow(obj);
        }
        const buf = await wb.xlsx.writeBuffer();
        reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        reply.header('Content-Disposition', `attachment; filename="${filePrefix}.xlsx"`);
        return reply.send(Buffer.from(buf));
      }

      const header = payload.cols.map((c) => csvSafe(getHeader(c))).join(',');
      const lines = payload.rows.map((r) => payload.cols.map((c) => csvSafe(getVal(r, c))).join(','));
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${filePrefix}.csv"`);
      return reply.send([header, ...lines].join('\n') + '\n');
    }
  );

  // ==========================================
  // DOWNLOAD CUSTOMIZED EXCEL TEMPLATE (2 SHEETS: DATA + FIELD GUIDE)
  // ==========================================
  app.get(
    '/api/v1/people/template',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const q = req.query as {
        institutionId?: string;
        columns?: string;
        personType?: string;
        includeSample?: string;
        format?: string;
      };
      const u = req.authUser!;
      const personType: 'STUDENT' | 'STAFF' = q.personType === 'STAFF' ? 'STAFF' : 'STUDENT';
      const includeSample = q.includeSample !== 'false';

      const info = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        let cols: string[] = [];
        let requiredCols: string[] = ['unique_id', 'full_name'];
        let excelCfg: any = null;
        if (q.institutionId) {
          const tplRes = await client.query(
            'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
            [u.tenantId, q.institutionId, personType]
          );
          const ec = tplRes.rows[0]?.excel_config;
          excelCfg = ec ?? null;
          if (Array.isArray(ec?.columns) && ec.columns.length > 0 && !q.columns?.trim()) {
            cols = ec.columns.map(String);
          }
          if (Array.isArray(ec?.required_columns) && ec.required_columns.length > 0) {
            requiredCols = ec.required_columns.map(String);
          }
        }
        if (q.columns && q.columns.trim()) {
          cols = q.columns.split(',').map((c) => c.trim()).filter(Boolean);
        }
        if (cols.length === 0) cols = [...DEFAULT_EXCEL_COLS[personType]];

        const cfRes = await client.query<{ field_key: string; label: string; is_required: boolean; data_type: string }>(
          'SELECT field_key, label, is_required, data_type FROM custom_field_definitions WHERE tenant_id=$1 AND target_entity=$2',
          [u.tenantId, personType]
        );
        return { cols, requiredCols: new Set(requiredCols), customFields: cfRes.rows, excelCfg };
      });

      // Guarantee unique_id & full_name stay included in template header order
      const cols = info.cols.slice();
      if (!cols.includes('full_name')) cols.unshift('full_name');
      if (!cols.includes('unique_id')) cols.unshift('unique_id');

      const uidRule = getEffectiveFieldRule('unique_id', info.excelCfg);
      const sampleUniqueId = uidRule.example.trim()
        ? applyFieldRule('unique_id', uidRule.example.trim(), info.excelCfg).value
        : personType === 'STAFF' ? 'EMP2026001' : 'SRN2026001';

      const cfMap = new Map(info.customFields.map((f) => [f.field_key, f]));
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet(personType === 'STAFF' ? 'Staff Import' : 'Students Import');
      ws.columns = cols.map((c) => ({ header: c, key: c, width: 22 }));
      const headRow = ws.getRow(1);
      headRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      headRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2747' } };
      ws.views = [{ state: 'frozen', ySplit: 1 }];

      if (includeSample) {
        const sample: Record<string, string> = {};
        for (const c of cols) {
          sample[c] =
            c === 'unique_id'
              ? sampleUniqueId
              : c === 'full_name'
                ? personType === 'STAFF' ? 'Dr. Sample Faculty' : 'Sample Student'
                : c === 'person_type'
                  ? personType
                  : c === 'class_name'
                    ? personType === 'STAFF' ? 'Science Dept' : '10'
                    : c === 'section'
                      ? 'A'
                      : c === 'gender'
                        ? 'MALE'
                        : c === 'date_of_birth'
                          ? '2010-05-15'
                          : c === 'blood_group'
                            ? 'O+'
                            : c === 'phone' || c === 'guardian_phone'
                              ? '9876543210'
                              : c === 'photo_url'
                                ? 'https://drive.google.com/...'
                                : '';
        }
        const sRow = ws.addRow(sample);
        sRow.font = { italic: true, color: { argb: 'FF64748B' } };
      }

      // Sheet 2: Field Guide & Rules
      const guide = wb.addWorksheet('Field Guide & Rules');
      guide.columns = [
        { header: 'Column Key (Row 1)', key: 'key', width: 24 },
        { header: 'Display Name', key: 'label', width: 28 },
        { header: 'Required?', key: 'req', width: 18 },
        { header: 'Format / Auto-Normalization Notes', key: 'notes', width: 52 }
      ];
      guide.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      guide.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
      for (const c of cols) {
        const cf = cfMap.get(c);
        const req = c === 'unique_id' || c === 'full_name' || info.requiredCols.has(c) || Boolean(cf?.is_required);
        const effRule = getEffectiveFieldRule(c, info.excelCfg);
        guide.addRow({
          key: c,
          label: STANDARD_EXPORT_LABELS.get(c) ?? cf?.label ?? c,
          req: req ? 'REQUIRED *' : 'Optional (can be blank)',
          notes: summarizeFieldRule(c, effRule)
        });
      }

      if (q.format === 'csv') {
        const sampleObj: Record<string, string> = {};
        if (includeSample) {
          for (const c of cols) {
            sampleObj[c] = c === 'unique_id' ? sampleUniqueId : c === 'full_name' ? (personType === 'STAFF' ? 'Dr. Sample Faculty' : 'Sample Student') : '';
          }
        }
        const lines = [cols.map(csvSafe).join(',')];
        if (includeSample) lines.push(cols.map((c) => csvSafe(sampleObj[c] ?? '')).join(','));
        reply.header('Content-Type', 'text/csv; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="${personType.toLowerCase()}-import-template.csv"`);
        return reply.send(lines.join('\n') + '\n');
      }

      const buf = await wb.xlsx.writeBuffer();
      reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      reply.header(
        'Content-Disposition',
        `attachment; filename="${personType.toLowerCase()}-import-template.xlsx"`
      );
      return reply.send(Buffer.from(buf));
    }
  );

  // ==========================================
  // DRY-RUN VALIDATE EXCEL / CSV (ZERO DB WRITES -> COUNTS VALID / INVALID / DUPLICATES)
  // ==========================================
  app.post(
    '/api/v1/people/import/validate',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const { institutionId, personType } = req.query as { institutionId?: string; personType?: string };
      const defaultPersonType: 'STUDENT' | 'STAFF' = personType === 'STAFF' ? 'STAFF' : 'STUDENT';
      if (!institutionId) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'institutionId query param is required' });
      }
      const u = req.authUser!;
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Please choose an .xlsx or .csv file first.' });
      }
      const buf = await file.toBuffer();
      if (buf.length === 0) return reply.code(400).send({ error: 'EMPTY_FILE', message: 'Uploaded file is empty.' });

      const lowerName = (file.filename || '').toLowerCase();
      let parsedRows: Array<Record<string, unknown>> = [];
      try {
        if (lowerName.endsWith('.xlsx')) {
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(buf as any);
          const ws = wb.worksheets[0];
          if (!ws) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Excel workbook has no worksheets.' });
          const headers: string[] = [];
          ws.getRow(1).eachCell((cell, colNumber) => {
            headers[colNumber] = normalizeHeader(String(cell.value ?? ''));
          });
          ws.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const obj: Record<string, unknown> = {};
            row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
              const h = headers[colNumber];
              if (!h) return;
              const v = cell.value;
              if (v instanceof Date) obj[h] = v.toISOString().slice(0, 10);
              else if (v && typeof v === 'object' && 'text' in v) obj[h] = (v as any).text;
              else if (v && typeof v === 'object' && 'result' in v) obj[h] = (v as any).result;
              else obj[h] = v;
            });
            if (Object.values(obj).some((x) => x !== undefined && x !== null && String(x).trim() !== '')) parsedRows.push(obj);
          });
        } else if (lowerName.endsWith('.csv')) {
          parsedRows = parseSimpleCsv(buf.toString('utf8'));
        } else {
          return reply.code(400).send({ error: 'INVALID_FILE', message: 'Only .xlsx or .csv files are accepted.' });
        }
      } catch {
        return reply.code(400).send({ error: 'CORRUPT_FILE', message: 'Could not read file. Download the template, fill it, and re-upload.' });
      }

      if (parsedRows.length === 0) return reply.code(400).send({ error: 'EMPTY_FILE', message: 'No data rows found below Row 1 headers.' });
      if (parsedRows.length > 1000) return reply.code(400).send({ error: 'TOO_MANY_ROWS', message: 'Maximum 1,000 rows per batch.' });

      const report = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const tplRes = await client.query(
          'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
          [u.tenantId, institutionId, defaultPersonType]
        );
        const excelCfg = tplRes.rows[0]?.excel_config ?? null;
        const srnFmt = { ...DEFAULT_SRN_FORMAT, ...(excelCfg?.srn_format ?? {}) };
        const normCfg = { ...DEFAULT_NORMALIZATION_RULES, ...(excelCfg?.normalization ?? {}) };
        const requiredCols = new Set<string>(
          Array.isArray(excelCfg?.required_columns)
            ? excelCfg.required_columns.map(String)
            : ['unique_id', 'full_name']
        );
        requiredCols.add('unique_id');
        requiredCols.add('full_name');

        const existingRes = await client.query<{ unique_id: string }>(
          'SELECT unique_id FROM people WHERE tenant_id=$1 AND institution_id=$2',
          [u.tenantId, institutionId]
        );
        const existingSet = new Set(existingRes.rows.map((r) => r.unique_id.toUpperCase()));

        const cfRes = await client.query<{ field_key: string; label: string; is_required: boolean }>(
          'SELECT field_key, label, is_required FROM custom_field_definitions WHERE tenant_id=$1 AND target_entity=$2',
          [u.tenantId, defaultPersonType]
        );
        const cfLabels = new Map(cfRes.rows.map((f) => [f.field_key, f.label]));
        const MIRRORED = new Set([...STD_IMPORT_KEYS, 'class_section', 'parent_phone', 'guardian_phone', 'srn', 'student_id', 'employee_id']);

        const validPreview: Array<{ row: number; unique_id: string; full_name: string; status: 'NEW' | 'DUPLICATE_IN_DB' }> = [];
        const normalizedPreview: Array<{ row: number; field: string; before: string; after: string }> = [];
        const invalidRows: Array<{ row: number; unique_id: string; field: string; reason: string }> = [];
        const duplicateRows: Array<{ row: number; unique_id: string; full_name: string }> = [];
        const seenInFile = new Set<string>();
        let autoFixedRows = 0;

        for (let i = 0; i < parsedRows.length; i++) {
          const rowNum = i + 2;
          const rawRow = parsedRows[i];
          const mappedRaw = mapRowFields(rawRow);
          if (!mappedRaw.unique_id) {
            invalidRows.push({ row: rowNum, unique_id: '', field: 'unique_id', reason: 'Missing required ID / SRN' });
            continue;
          }

          const rawCustom: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rawRow)) {
            if (!MIRRORED.has(k) && v !== undefined && v !== null && String(v).trim() !== '') {
              rawCustom[k] = String(v).trim();
            }
          }

          const checked = applyRowFieldRules(mappedRaw, rawCustom, excelCfg, cfLabels);
          if (!checked.valid) {
            invalidRows.push({
              row: rowNum,
              unique_id: checked.fields.unique_id || mappedRaw.unique_id,
              field: checked.errorField ?? 'unknown',
              reason: checked.errorReason ?? 'Invalid value'
            });
            continue;
          }

          const mapped = { ...mappedRaw, ...checked.fields };
          const uidKey = mapped.unique_id;
          const uidLookup = uidKey.toUpperCase();

          const rowChanged = checked.changes.length > 0;
          for (const ch of checked.changes) {
            if (normalizedPreview.length < 30) {
              normalizedPreview.push({ row: rowNum, field: ch.field, before: ch.before, after: ch.after });
            }
          }

          if (!mapped.full_name) {
            invalidRows.push({ row: rowNum, unique_id: uidKey, field: 'full_name', reason: 'Missing required Full Name' });
            continue;
          }
          if (mapped.dob_invalid) {
            invalidRows.push({ row: rowNum, unique_id: uidKey, field: 'date_of_birth', reason: `Invalid date "${mapped.dob_invalid}" (use YYYY-MM-DD or DD/MM/YYYY)` });
            continue;
          }
          if (seenInFile.has(uidLookup)) {
            invalidRows.push({ row: rowNum, unique_id: uidKey, field: 'unique_id', reason: `Repeated duplicate ID inside this file (after normalization: "${uidKey}")` });
            continue;
          }
          seenInFile.add(uidLookup);

          // Check Admin-configured required columns (from Tab 2 Excel Format Setup)
          let missingCol: string | null = null;
          for (const reqCol of requiredCols) {
            if (reqCol === 'unique_id' || reqCol === 'full_name') continue;
            if (reqCol === 'class_name' && !mapped.class_name) { missingCol = 'Class / Department'; break; }
            if (reqCol === 'section' && !mapped.section) { missingCol = 'Section'; break; }
            if (reqCol === 'blood_group' && !mapped.blood_group) { missingCol = 'Blood Group'; break; }
            if (reqCol === 'phone' && !mapped.phone) { missingCol = 'Phone'; break; }
            if (reqCol === 'guardian_name' && !mapped.guardian_name) { missingCol = 'Parent / Guardian Name'; break; }
            if (reqCol === 'guardian_phone' && !mapped.guardian_phone) { missingCol = 'Parent / Emergency Phone'; break; }
            if (reqCol === 'photo_url' && !mapped.photo_url) { missingCol = 'Photo URL'; break; }
            if (reqCol === 'gender' && !mapped.gender) { missingCol = 'Gender'; break; }
            if (reqCol === 'date_of_birth' && !mapped.date_of_birth) { missingCol = 'Date of Birth'; break; }
            if (!MIRRORED.has(reqCol) && (!rawRow[reqCol] || String(rawRow[reqCol]).trim() === '')) {
              missingCol = cfLabels.get(reqCol) ?? reqCol;
              break;
            }
          }
          if (missingCol) {
            invalidRows.push({ row: rowNum, unique_id: uidKey, field: missingCol, reason: `Required column "${missingCol}" is blank` });
            continue;
          }

          if (rowChanged) autoFixedRows++;

          if (existingSet.has(uidLookup)) {
            duplicateRows.push({ row: rowNum, unique_id: uidKey, full_name: mapped.full_name });
            validPreview.push({ row: rowNum, unique_id: uidKey, full_name: mapped.full_name, status: 'DUPLICATE_IN_DB' });
          } else {
            validPreview.push({ row: rowNum, unique_id: uidKey, full_name: mapped.full_name, status: 'NEW' });
          }
        }

        return {
          filename: file.filename || 'upload.xlsx',
          total_rows: parsedRows.length,
          valid_count: validPreview.length,
          new_count: validPreview.filter((x) => x.status === 'NEW').length,
          duplicate_count: duplicateRows.length,
          invalid_count: invalidRows.length,
          auto_fixed_count: autoFixedRows,
          normalized_preview: normalizedPreview,
          srn_rule_active: Boolean(srnFmt.enabled && srnFmt.pattern.trim()),
          srn_rule_example: srnFmt.example || null,
          id_case: normCfg.id_case,
          valid_preview: validPreview.slice(0, 20),
          duplicate_rows: duplicateRows.slice(0, 50),
          invalid_rows: invalidRows.slice(0, 100)
        };
      });

      return reply.send(report);
    }
  );

  // ==========================================
  // BULK EXCEL (.xlsx) / CSV UPLOAD -> VALIDATE + DUPLICATE CONTROL + AUTO QR
  // ==========================================
  app.post(
    '/api/v1/people/import',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const { institutionId, personType, duplicateMode } = req.query as {
        institutionId?: string;
        personType?: string;
        duplicateMode?: string;
      };
      const defaultPersonType: 'STUDENT' | 'STAFF' = personType === 'STAFF' ? 'STAFF' : 'STUDENT';
      const skipDuplicates = String(duplicateMode ?? 'UPDATE').toUpperCase() === 'SKIP';
      if (!institutionId) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'institutionId query param is required' });
      }
      const u = req.authUser!;
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Please select an .xlsx or .csv file to upload.' });
      }
      const buf = await file.toBuffer();
      if (buf.length === 0) {
        return reply.code(400).send({ error: 'EMPTY_FILE', message: 'Uploaded file is empty (0 bytes).' });
      }
      const lowerName = (file.filename || '').toLowerCase();
      let parsedRows: Array<Record<string, unknown>> = [];

      try {
        if (lowerName.endsWith('.xlsx')) {
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(buf as any);
          const ws = wb.worksheets[0];
          if (!ws) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Excel workbook has no worksheets.' });
          const headers: string[] = [];
          ws.getRow(1).eachCell((cell, colNumber) => {
            headers[colNumber] = normalizeHeader(String(cell.value ?? ''));
          });
          if (headers.filter(Boolean).length === 0) {
            return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Row 1 must contain column headers.' });
          }
          ws.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const obj: Record<string, unknown> = {};
            row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
              const h = headers[colNumber];
              if (!h) return;
              const v = cell.value;
              if (v instanceof Date) {
                obj[h] = v.toISOString().slice(0, 10);
              } else if (v && typeof v === 'object' && 'text' in v) {
                obj[h] = (v as any).text;
              } else if (v && typeof v === 'object' && 'result' in v) {
                obj[h] = (v as any).result;
              } else {
                obj[h] = v;
              }
            });
            if (Object.values(obj).some((x) => x !== undefined && x !== null && String(x).trim() !== '')) {
              parsedRows.push(obj);
            }
          });
        } else if (lowerName.endsWith('.csv')) {
          parsedRows = parseSimpleCsv(buf.toString('utf8'));
        } else {
          return reply.code(400).send({ error: 'INVALID_FILE', message: 'Only .xlsx or .csv files are accepted.' });
        }
      } catch {
        return reply.code(400).send({
          error: 'CORRUPT_FILE',
          message: 'Could not read Excel/CSV file. Please download the template (.xlsx), fill it, and re-upload.'
        });
      }

      if (parsedRows.length === 0) {
        return reply.code(400).send({ error: 'EMPTY_FILE', message: 'No data rows found below row 1 headers.' });
      }
      if (parsedRows.length > 1000) {
        return reply.code(400).send({ error: 'TOO_MANY_ROWS', message: 'Maximum 1,000 rows per import batch.' });
      }

      const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const tplCfgRes = await client.query(
          'SELECT excel_config FROM card_templates WHERE tenant_id=$1 AND institution_id=$2 AND card_category=$3 LIMIT 1',
          [u.tenantId, institutionId, defaultPersonType]
        );
        const excelCfg = tplCfgRes.rows[0]?.excel_config ?? null;
        const savedRequiredCols = new Set<string>(
          Array.isArray(excelCfg?.required_columns)
            ? excelCfg.required_columns.map(String)
            : ['unique_id', 'full_name']
        );

        const cfRes = await client.query<{ field_key: string; label: string; is_required: boolean }>(
          'SELECT field_key, label, is_required FROM custom_field_definitions WHERE tenant_id=$1 AND target_entity=$2',
          [u.tenantId, defaultPersonType]
        );
        const cfLabels = new Map(cfRes.rows.map((f) => [f.field_key, f.label]));
        const reqCustomFields = cfRes.rows.filter((f) => f.is_required);

        let createdCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        let cardsIssuedCount = 0;
        const errors: Array<{ row: number; field?: string; reason: string }> = [];
        const seenIdsInFile = new Set<string>();
        const affectedPersonIds: string[] = [];

        for (let i = 0; i < parsedRows.length; i++) {
          const rowNum = i + 2;
          const rawRow = parsedRows[i];
          const mappedRaw = mapRowFields(rawRow);
          if (!rawRow.person_type && !rawRow.type && !rawRow.role && !rawRow.student_staff) {
            mappedRaw.person_type = defaultPersonType;
          }
          if (!mappedRaw.unique_id) {
            errors.push({ row: rowNum, field: 'unique_id', reason: 'Missing required unique_id (SRN / Employee ID)' });
            continue;
          }

          const rawCustom: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rawRow)) {
            if (!STD_IMPORT_KEYS.has(k) && v !== undefined && v !== null && String(v).trim() !== '') {
              rawCustom[k] = String(v).trim();
            }
          }

          const checked = applyRowFieldRules(mappedRaw, rawCustom, excelCfg, cfLabels);
          if (!checked.valid) {
            errors.push({ row: rowNum, field: checked.errorField, reason: checked.errorReason ?? 'Invalid value' });
            continue;
          }

          const mapped = { ...mappedRaw, ...checked.fields };
          if (!mapped.full_name) {
            errors.push({ row: rowNum, field: 'full_name', reason: 'Missing required full_name' });
            continue;
          }

          const uidUpper = mapped.unique_id;
          const uidLookup = uidUpper.toUpperCase();
          if (mapped.dob_invalid) {
            errors.push({ row: rowNum, field: 'date_of_birth', reason: `Invalid date "${mapped.dob_invalid}". Use YYYY-MM-DD or DD/MM/YYYY.` });
            continue;
          }
          if (seenIdsInFile.has(uidLookup)) {
            errors.push({ row: rowNum, field: 'unique_id', reason: `Duplicate ID "${uidUpper}" repeated inside uploaded file (after normalization).` });
            continue;
          }
          seenIdsInFile.add(uidLookup);

          const extraCustomData: Record<string, unknown> = checked.customData;

          // Validate genuinely custom required fields (skip keys already mapped to standard people columns)
          const MIRRORED_STD_CF_KEYS = new Set([
            ...STD_IMPORT_KEYS,
            'class_section', 'parent_phone', 'guardian_phone', 'srn', 'student_id', 'employee_id'
          ]);
          // Enforce Admin's per-column Required/Optional rules from Excel Format Setup
          let missingSavedCol: string | null = null;
          for (const rc of savedRequiredCols) {
            if (rc === 'unique_id' || rc === 'full_name') continue;
            if (rc === 'class_name' && !mapped.class_name) { missingSavedCol = 'Class / Department'; break; }
            if (rc === 'section' && !mapped.section) { missingSavedCol = 'Section'; break; }
            if (rc === 'blood_group' && !mapped.blood_group) { missingSavedCol = 'Blood Group'; break; }
            if (rc === 'phone' && !mapped.phone) { missingSavedCol = 'Phone'; break; }
            if (rc === 'guardian_name' && !mapped.guardian_name) { missingSavedCol = 'Parent / Guardian Name'; break; }
            if (rc === 'guardian_phone' && !mapped.guardian_phone) { missingSavedCol = 'Parent / Emergency Phone'; break; }
            if (rc === 'photo_url' && !mapped.photo_url) { missingSavedCol = 'Photo URL'; break; }
            if (rc === 'gender' && !mapped.gender) { missingSavedCol = 'Gender'; break; }
            if (rc === 'date_of_birth' && !mapped.date_of_birth) { missingSavedCol = 'Date of Birth'; break; }
            if (!MIRRORED_STD_CF_KEYS.has(rc) && !extraCustomData[rc]) { missingSavedCol = rc; break; }
          }
          if (missingSavedCol) {
            errors.push({ row: rowNum, field: missingSavedCol, reason: `Required column "${missingSavedCol}" is blank` });
            continue;
          }

          let missingCf: string | null = null;
          for (const rcf of reqCustomFields) {
            if (MIRRORED_STD_CF_KEYS.has(rcf.field_key)) continue;
            if (!extraCustomData[rcf.field_key]) {
              missingCf = rcf.label;
              break;
            }
          }
          if (missingCf) {
            errors.push({ row: rowNum, field: missingCf, reason: `Missing required custom field "${missingCf}"` });
            continue;
          }

          try {
            if (skipDuplicates) {
              const dupRes = await client.query(
                'SELECT id FROM people WHERE tenant_id=$1 AND institution_id=$2 AND unique_id=$3 LIMIT 1',
                [u.tenantId, institutionId, uidUpper]
              );
              if (dupRes.rowCount) {
                skippedCount++;
                continue;
              }
            }

            const up = await client.query<{ id: string; inserted: boolean }>(
              `INSERT INTO people (
                 tenant_id, institution_id, unique_id, person_type, full_name,
                 class_name, section, gender, date_of_birth, blood_group,
                 phone, guardian_name, guardian_phone, photo_url, custom_data, created_by
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
               ON CONFLICT (tenant_id, institution_id, unique_id)
               DO UPDATE SET
                 full_name = EXCLUDED.full_name,
                 person_type = EXCLUDED.person_type,
                 class_name = COALESCE(EXCLUDED.class_name, people.class_name),
                 section = COALESCE(EXCLUDED.section, people.section),
                 gender = COALESCE(EXCLUDED.gender, people.gender),
                 date_of_birth = COALESCE(EXCLUDED.date_of_birth, people.date_of_birth),
                 blood_group = COALESCE(EXCLUDED.blood_group, people.blood_group),
                 phone = COALESCE(EXCLUDED.phone, people.phone),
                 guardian_name = COALESCE(EXCLUDED.guardian_name, people.guardian_name),
                 guardian_phone = COALESCE(EXCLUDED.guardian_phone, people.guardian_phone),
                 photo_url = COALESCE(EXCLUDED.photo_url, people.photo_url),
                 custom_data = COALESCE(people.custom_data, '{}'::jsonb) || EXCLUDED.custom_data
               RETURNING id, (xmax = 0) AS inserted`,
              [
                u.tenantId,
                institutionId,
                uidUpper,
                mapped.person_type,
                mapped.full_name,
                mapped.class_name,
                mapped.section,
                mapped.gender,
                mapped.date_of_birth,
                mapped.blood_group,
                mapped.phone,
                mapped.guardian_name,
                mapped.guardian_phone,
                mapped.photo_url,
                JSON.stringify(extraCustomData),
                u.id
              ]
            );
            const row = up.rows[0];
            affectedPersonIds.push(row.id);
            if (row.inserted) createdCount++;
            else updatedCount++;

            const hasCard = await client.query(
              `SELECT 1 FROM id_cards WHERE tenant_id=$1 AND person_id=$2 AND card_kind='PERMANENT' AND status='ACTIVE' LIMIT 1`,
              [u.tenantId, row.id]
            );
            if (!hasCard.rowCount) {
              const verRes = await client.query<{ next_ver: number }>(
                `SELECT COALESCE(MAX(card_version), 0)::int + 1 AS next_ver FROM id_cards WHERE tenant_id=$1 AND person_id=$2`,
                [u.tenantId, row.id]
              );
              const qr = generateCardQrToken({
                uniqueId: uidUpper,
                cardVersion: verRes.rows[0].next_ver,
                cardKind: 'PERMANENT'
              });
              await client.query(
                `INSERT INTO id_cards (
                   tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
                   error_correction, token_hash, status, issue_reason, issued_by, issued_by_name
                 ) VALUES ($1,$2,$3,$4,'PERMANENT',$5,'H',$6,'ACTIVE','INITIAL',$7,$8)`,
                [u.tenantId, institutionId, row.id, uidUpper, qr.cardVersion, qr.tokenHash, u.id, u.name]
              );
              cardsIssuedCount++;
            }
          } catch (e: any) {
            errors.push({ row: rowNum, reason: e.message ?? 'Row import failed' });
          }
        }

        const jobRes = await client.query(
          `INSERT INTO card_import_jobs (
             tenant_id, institution_id, filename, total_rows, created_count, updated_count,
             cards_issued_count, error_count, errors, column_mapping, uploaded_by, uploaded_by_name
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12) RETURNING *`,
          [
            u.tenantId,
            institutionId,
            file.filename || 'import.xlsx',
            parsedRows.length,
            createdCount,
            updatedCount,
            cardsIssuedCount,
            errors.length,
            JSON.stringify(errors.slice(0, 100)),
            JSON.stringify({ personType: defaultPersonType, duplicateMode: skipDuplicates ? 'SKIP' : 'UPDATE', skipped_count: skippedCount }),
            u.id,
            u.name
          ]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'BULK_PEOPLE_IMPORTED',
          entityType: 'card_import_jobs',
          entityId: jobRes.rows[0].id,
          newValue: { total: parsedRows.length, createdCount, updatedCount, skippedCount, cardsIssuedCount, errorCount: errors.length },
          ipAddress: req.ip
        });

        return { ...jobRes.rows[0], skipped_count: skippedCount, affected_person_ids: affectedPersonIds };
      });

      return reply.code(201).send(result);
    }
  );

  app.get(
    '/api/v1/people/import-jobs',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { institutionId } = req.query as { institutionId?: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT * FROM card_import_jobs WHERE tenant_id=$1 ${institutionId ? 'AND institution_id=$2' : ''} ORDER BY created_at DESC LIMIT 20`,
          institutionId ? [u.tenantId, institutionId] : [u.tenantId]
        );
        return { items: res.rows };
      });
    }
  );

  // ==========================================
  // UNIFIED MULTI-CATEGORY CARD TEMPLATES (STUDENT, STAFF, QR_ID)
  // ==========================================
  app.get(
    '/api/v1/institutions/:id/card-templates',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const brandRes = await client.query(
          'SELECT primary_color, accent_color, logo_object_key FROM branding_configs WHERE tenant_id=$1 AND institution_id=$2 LIMIT 1',
          [u.tenantId, id]
        );
        const instRes = await client.query(
          'SELECT id, name, code, unit_type, address FROM institutions WHERE tenant_id=$1 AND id=$2',
          [u.tenantId, id]
        );
        const bp = brandRes.rows[0]?.primary_color ?? '#0F2747';
        const ba = brandRes.rows[0]?.accent_color ?? '#0D9488';

        const templates: Record<CardCategory, any> = {} as any;
        const sampleQrDataUrls: Record<CardCategory, string> = {} as any;
        for (const cat of CARD_CATEGORIES) {
          const t = await ensureCategoryTemplate(client, u.tenantId!, id, cat, bp, ba);
          templates[cat] = t;
          const ec: 'H' | 'Q' = cat === 'QR_ID' ? 'Q' : 'H';
          const qz = Math.max(4, Number(t.quiet_zone_modules || 4));
          const samplePayload = cat === 'QR_ID'
            ? 'CS1|v1|TMP-SAMPLE|PREVIEWPASS000001'
            : cat === 'STAFF'
              ? 'CS1|v1|EMP2026001|PREVIEWSTAFF00001'
              : 'CS1|v1|SRN2026001|PREVIEWSTUD000001';
          sampleQrDataUrls[cat] = await renderQrDataUrl(samplePayload, ec, qz, 260);
        }

        const countsRes = await client.query<{ person_type: string; cnt: number }>(
          'SELECT person_type, count(*)::int AS cnt FROM people WHERE tenant_id=$1 AND institution_id=$2 AND is_active=TRUE GROUP BY person_type',
          [u.tenantId, id]
        );
        const tempCntRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM id_cards WHERE tenant_id=$1 AND institution_id=$2 AND card_kind='TEMP_ONE_DAY'`,
          [u.tenantId, id]
        );
        const studentCount = countsRes.rows.find((r) => r.person_type === 'STUDENT')?.cnt ?? 0;
        const staffCount = countsRes.rows.find((r) => r.person_type === 'STAFF')?.cnt ?? 0;

        return {
          templates,
          sampleQrDataUrls,
          branding: brandRes.rows[0] ?? null,
          institution: instRes.rows[0] ?? null,
          counts: {
            STUDENT: studentCount,
            STAFF: staffCount,
            QR_ID: tempCntRes.rows[0]?.cnt ?? 0
          }
        };
      });
    }
  );

  // Backward-compatible single template GET (accepts ?category=STUDENT|STAFF|QR_ID)
  app.get(
    '/api/v1/institutions/:id/card-template',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const { category } = req.query as { category?: string };
      const cat = parseCategory(category);
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const brandRes = await client.query(
          'SELECT primary_color, accent_color, logo_object_key FROM branding_configs WHERE tenant_id=$1 AND institution_id=$2 LIMIT 1',
          [u.tenantId, id]
        );
        const instRes = await client.query(
          'SELECT id, name, code, unit_type, address FROM institutions WHERE tenant_id=$1 AND id=$2',
          [u.tenantId, id]
        );
        const template = await ensureCategoryTemplate(
          client,
          u.tenantId!,
          id,
          cat,
          brandRes.rows[0]?.primary_color ?? '#0F2747',
          brandRes.rows[0]?.accent_color ?? '#0D9488'
        );
        const peopleCnt = await client.query<{ cnt: number }>(
          'SELECT count(*)::int AS cnt FROM people WHERE tenant_id=$1 AND institution_id=$2 AND is_active=TRUE',
          [u.tenantId, id]
        );
        const sampleQrDataUrl = await renderQrDataUrl(
          `CS1|v1|${cat === 'QR_ID' ? 'TMP-SAMPLE' : 'SRN2026001'}|PREVIEWTOKEN00001`,
          cat === 'QR_ID' ? 'Q' : 'H',
          Math.max(4, Number(template.quiet_zone_modules || 4)),
          260
        );
        return {
          template,
          sampleQrDataUrl,
          branding: brandRes.rows[0] ?? null,
          institution: instRes.rows[0] ?? null,
          activePeopleCount: peopleCnt.rows[0].cnt,
          a4Preview: calculateA4Layout(
            peopleCnt.rows[0].cnt || 1,
            Number(template.width_mm),
            Number(template.height_mm),
            Boolean(template.include_back)
          )
        };
      });
    }
  );

  // Unified PUT for STUDENT, STAFF, or QR_ID card template + excel_config
  app.put(
    '/api/v1/institutions/:id/card-template',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req) => {
      const { id } = req.params as { id: string };
      const q = req.query as { category?: string };
      const body = cardTemplateUpdateSchema.parse(req.body);
      const category = parseCategory(q.category ?? body.card_category);
      const dims = resolveCardDimensions(body.card_size, body.orientation, body.width_mm, body.height_mm);
      const showFields = Array.from(new Set([...body.show_fields, 'qr']));
      const u = req.authUser!;

      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `INSERT INTO card_templates (
             tenant_id, institution_id, name, card_category, orientation, card_size, width_mm, height_mm,
             include_back, show_fields, back_fields, primary_color, accent_color,
             qr_size_mm, quiet_zone_modules, show_cut_lines, show_scissors_icon, print_note,
             design_config, excel_config, is_default, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21,$22)
           ON CONFLICT (tenant_id, institution_id, card_category)
           DO UPDATE SET
             name=EXCLUDED.name,
             orientation=EXCLUDED.orientation, card_size=EXCLUDED.card_size,
             width_mm=EXCLUDED.width_mm, height_mm=EXCLUDED.height_mm,
             include_back=EXCLUDED.include_back, show_fields=EXCLUDED.show_fields,
             back_fields=EXCLUDED.back_fields, primary_color=EXCLUDED.primary_color,
             accent_color=EXCLUDED.accent_color, qr_size_mm=EXCLUDED.qr_size_mm,
             quiet_zone_modules=EXCLUDED.quiet_zone_modules, show_cut_lines=EXCLUDED.show_cut_lines,
             show_scissors_icon=EXCLUDED.show_scissors_icon, print_note=EXCLUDED.print_note,
             design_config=EXCLUDED.design_config,
             excel_config=COALESCE(NULLIF(EXCLUDED.excel_config, '{}'::jsonb), card_templates.excel_config),
             updated_by=EXCLUDED.updated_by, updated_at=now()
           RETURNING *`,
          [
            u.tenantId,
            id,
            body.name,
            category,
            body.orientation,
            body.card_size,
            dims.widthMm,
            dims.heightMm,
            body.include_back,
            JSON.stringify(showFields),
            JSON.stringify(body.back_fields),
            body.primary_color,
            body.accent_color,
            Math.max(25, body.qr_size_mm),
            Math.max(4, body.quiet_zone_modules),
            body.show_cut_lines,
            body.show_scissors_icon,
            body.print_note,
            JSON.stringify(body.design_config ?? {}),
            JSON.stringify(body.excel_config ?? {}),
            category === 'STUDENT',
            u.id
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'CARD_TEMPLATE_SAVED',
          entityType: 'card_templates',
          entityId: res.rows[0].id,
          newValue: { card_category: category, name: body.name, orientation: body.orientation, width_mm: dims.widthMm, height_mm: dims.heightMm },
          ipAddress: req.ip
        });
        return { template: res.rows[0] };
      });
    }
  );

  // Upload card background image (Front or Back, magic-byte validated PNG/JPG/WebP/SVG max 2MB)
  app.post(
    '/api/v1/institutions/:id/card-background',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const q = req.query as { category?: string; side?: string };
      const category = parseCategory(q.category);
      const side: 'front' | 'back' = q.side === 'back' ? 'back' : 'front';
      const u = req.authUser!;

      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Upload a PNG, JPEG, WebP, or SVG image (max 2 MB).' });
      const rawBuf = await file.toBuffer();
      const validated = validateUploadByMagicBytes('logo', rawBuf);
      const { objectKey } = await storageProvider.saveObject(
        'cards',
        `bg-${side}${validated.extension}`,
        validated.buffer,
        validated.mimeType
      );

      await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const tpl = await ensureCategoryTemplate(client, u.tenantId!, id, category);
        const keyField = side === 'back' ? 'back_bg_image_key' : 'card_bg_image_key';
        const nextDc = { ...(tpl.design_config ?? {}), [keyField]: objectKey };
        await client.query(
          'UPDATE card_templates SET design_config=$1::jsonb, updated_by=$2, updated_at=now() WHERE id=$3 AND tenant_id=$4',
          [JSON.stringify(nextDc), u.id, tpl.id, u.tenantId]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'CARD_BACKGROUND_UPLOADED',
          entityType: 'card_templates',
          entityId: tpl.id,
          newValue: { category, side, objectKey },
          ipAddress: req.ip
        });
      });

      return reply.code(201).send({ objectKey, side, category });
    }
  );

  // ==========================================
  // ISSUE / REISSUE PERMANENT CARD (ATOMIC DEACTIVATION + LEVEL H)
  // ==========================================
  app.post(
    '/api/v1/cards/issue-permanent',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const body = issuePermanentCardSchema.parse(req.body);
      const u = req.authUser!;

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const pRes = await client.query('SELECT * FROM people WHERE id=$1 AND tenant_id=$2', [body.person_id, u.tenantId]);
        if (!pRes.rowCount) return null;
        const person = pRes.rows[0];

        const prev = await client.query(
          `UPDATE id_cards SET status='REPLACED', deactivated_at=now()
           WHERE tenant_id=$1 AND person_id=$2 AND card_kind='PERMANENT' AND status='ACTIVE'
           RETURNING id, card_version`,
          [u.tenantId, person.id]
        );
        const verRes = await client.query<{ next_ver: number }>(
          `SELECT COALESCE(MAX(card_version), 0)::int + 1 AS next_ver FROM id_cards WHERE tenant_id=$1 AND person_id=$2`,
          [u.tenantId, person.id]
        );
        const nextVer = verRes.rows[0].next_ver;
        const qr = generateCardQrToken({ uniqueId: person.unique_id, cardVersion: nextVer, cardKind: 'PERMANENT' });

        const ins = await client.query(
          `INSERT INTO id_cards (
             tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
             error_correction, token_hash, status, issue_reason, notes, issued_by, issued_by_name
           ) VALUES ($1,$2,$3,$4,'PERMANENT',$5,'H',$6,'ACTIVE',$7,$8,$9,$10)
           RETURNING id, unique_id, card_kind, card_version, error_correction, status, issue_reason, created_at`,
          [
            u.tenantId, person.institution_id, person.id, person.unique_id,
            nextVer, qr.tokenHash, body.reason, body.notes ?? null, u.id, u.name
          ]
        );

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: person.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'ID_CARD_ISSUED_PERMANENT',
          entityType: 'id_cards',
          entityId: ins.rows[0].id,
          oldValue: prev.rows[0] ?? null,
          newValue: { unique_id: person.unique_id, card_version: nextVer, reason: body.reason, error_correction: 'H' },
          ipAddress: req.ip
        });

        return {
          person,
          card: ins.rows[0],
          deactivatedPreviousCard: prev.rows[0] ?? null,
          qrPayload: qr.qrPayload,
          qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'H', 4, 300)
        };
      });

      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Person not found' });
      return reply.code(201).send(out);
    }
  );

  // ==========================================
  // TEMPORARY ONE-DAY QR PASSES, VISITOR DESK & EVENT BATCHES (LEVEL Q)
  // ==========================================
  app.get(
    '/api/v1/cards/temp-passes',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { institutionId, category, eventBatchId } = req.query as {
        institutionId?: string;
        category?: string;
        eventBatchId?: string;
      };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const conds = [`c.tenant_id = $1`, `c.card_kind = 'TEMP_ONE_DAY'`];
        const params: unknown[] = [u.tenantId];
        if (institutionId) {
          params.push(institutionId);
          conds.push(`c.institution_id = $${params.length}`);
        }
        if (category && ['TEMP_PERSON', 'VISITOR', 'EVENT_FAMILY'].includes(category)) {
          params.push(category);
          conds.push(`c.pass_category = $${params.length}`);
        }
        if (eventBatchId && z.string().uuid().safeParse(eventBatchId).success) {
          params.push(eventBatchId);
          conds.push(`c.event_batch_id = $${params.length}`);
        }
        const res = await client.query(
          `SELECT c.id, c.institution_id, c.person_id, c.unique_id, c.card_version, c.error_correction,
                  c.status, c.issue_reason, c.notes, c.expires_at, c.max_scans, c.is_given,
                  c.is_returned, c.returned_at, c.exit_scanned_at, c.exit_scan_gate,
                  c.issued_by_name, c.created_at, c.qr_payload_enc,
                  c.pass_category, c.return_required, c.reusable_badge,
                  c.visitor_name, c.visitor_phone, c.visitor_purpose, c.whom_to_meet,
                  c.event_batch_id, c.guests_allowed,
                  eb.event_name AS event_name,
                  p.full_name AS person_name, p.unique_id AS person_unique_id, p.person_type AS person_type,
                  p.class_name, p.section, p.phone AS person_phone, p.guardian_phone AS person_guardian_phone
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
           WHERE ${conds.join(' AND ')}
           ORDER BY
             CASE WHEN c.exit_scanned_at IS NOT NULL AND c.is_returned = FALSE AND c.return_required = TRUE THEN 0
                  WHEN c.status = 'AVAILABLE' THEN 1
                  ELSE 2 END,
             c.created_at DESC LIMIT 500`,
          params
        );
        const items: any[] = [];
        for (const r of res.rows) {
          const isExpired =
            r.status === 'EXPIRED' ||
            (r.status === 'ACTIVE' && r.expires_at ? new Date(r.expires_at).getTime() < Date.now() : false);
          let qrDataUrl: string | null = null;
          if (!r.is_returned && !isExpired && r.status === 'ACTIVE') {
            let plain = decryptTempQrPayload(r.qr_payload_enc);
            if (!plain) {
              const qr = generateCardQrToken({ uniqueId: r.unique_id, cardVersion: r.card_version, cardKind: 'TEMP_ONE_DAY' });
              plain = qr.qrPayload;
              await client.query(
                'UPDATE id_cards SET token_hash=$1, qr_payload_enc=$2 WHERE id=$3 AND tenant_id=$4',
                [qr.tokenHash, encryptTempQrPayload(plain), r.id, u.tenantId]
              );
            }
            qrDataUrl = await renderQrDataUrl(plain, 'Q', 4, 180);
          }
          const { qr_payload_enc: _hidden, ...safeRow } = r;
          items.push({ ...safeRow, qrDataUrl });
        }
        return { items };
      });
    }
  );

  // Download CSV register of temp / visitor / event passes
  app.get(
    '/api/v1/cards/temp-passes/export',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const { institutionId, category, eventBatchId } = req.query as {
        institutionId?: string;
        category?: string;
        eventBatchId?: string;
      };
      const u = req.authUser!;
      const rows = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const conds = [`c.tenant_id = $1`, `c.card_kind = 'TEMP_ONE_DAY'`];
        const params: unknown[] = [u.tenantId];
        if (institutionId) {
          params.push(institutionId);
          conds.push(`c.institution_id = $${params.length}`);
        }
        if (category && ['TEMP_PERSON', 'VISITOR', 'EVENT_FAMILY'].includes(category)) {
          params.push(category);
          conds.push(`c.pass_category = $${params.length}`);
        }
        if (eventBatchId && z.string().uuid().safeParse(eventBatchId).success) {
          params.push(eventBatchId);
          conds.push(`c.event_batch_id = $${params.length}`);
        }
        const res = await client.query(
          `SELECT c.unique_id, c.pass_category, c.status, c.reusable_badge, c.return_required,
                  c.issue_reason, c.max_scans, c.guests_allowed, c.card_version,
                  c.visitor_name, c.visitor_phone, c.visitor_purpose, c.whom_to_meet,
                  c.issued_by_name, c.created_at, c.expires_at, c.exit_scanned_at, c.returned_at, c.is_returned,
                  eb.event_name,
                  p.full_name AS person_name, p.unique_id AS person_unique_id, p.class_name, p.section, p.phone AS person_phone
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
           WHERE ${conds.join(' AND ')}
           ORDER BY c.created_at DESC LIMIT 2000`,
          params
        );
        return res.rows;
      });
      const header = [
        'Pass Code', 'Category', 'Status', 'Reusable Badge', 'Return Required',
        'Holder / Visitor Name', 'SRN / ID', 'Class / Dept', 'Phone',
        'Purpose / Event', 'Whom to Meet', 'Guests Allowed', 'Max Gate Scans',
        'Reason', 'Version', 'Issued By', 'Issued At', 'Expires At',
        'Exit Scanned At', 'Returned At'
      ].map(csvSafe).join(',');
      const lines = rows.map((r) => [
        r.unique_id,
        r.pass_category,
        r.is_returned ? 'RETURNED' : r.status,
        r.reusable_badge ? 'YES' : 'NO',
        r.return_required ? 'YES' : 'NO',
        r.person_name || r.visitor_name || '',
        r.person_unique_id || '',
        [r.class_name, r.section].filter(Boolean).join(' '),
        r.person_phone || r.visitor_phone || '',
        r.event_name || r.visitor_purpose || '',
        r.whom_to_meet || '',
        r.guests_allowed ?? 1,
        r.max_scans ?? 2,
        r.issue_reason || '',
        `v${r.card_version ?? 1}`,
        r.issued_by_name || '',
        r.created_at ? new Date(r.created_at).toISOString() : '',
        r.expires_at ? new Date(r.expires_at).toISOString() : '',
        r.exit_scanned_at ? new Date(r.exit_scanned_at).toISOString() : '',
        r.returned_at ? new Date(r.returned_at).toISOString() : ''
      ].map(csvSafe).join(','));
      const csv = [header, ...lines].join('\r\n');
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="temp-passes-${new Date().toISOString().slice(0, 10)}.csv"`);
      return reply.send(csv);
    }
  );

  // Download a single active temp/visitor/event pass QR as high-res PNG
  app.get(
    '/api/v1/cards/temp-passes/:id/qr.png',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const result = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT id, unique_id, card_version, status, is_returned, expires_at, qr_payload_enc
           FROM id_cards WHERE id=$1 AND tenant_id=$2 AND card_kind='TEMP_ONE_DAY' LIMIT 1`,
          [id, u.tenantId]
        );
        if (!res.rowCount) return { error: 'NOT_FOUND' as const };
        const tp = res.rows[0];
        const expired = tp.status === 'EXPIRED' || (tp.expires_at ? new Date(tp.expires_at).getTime() < Date.now() : false);
        if (tp.is_returned || expired || tp.status !== 'ACTIVE') {
          return { error: 'INACTIVE' as const };
        }
        let plain = decryptTempQrPayload(tp.qr_payload_enc);
        if (!plain) {
          const qr = generateCardQrToken({ uniqueId: tp.unique_id, cardVersion: tp.card_version, cardKind: 'TEMP_ONE_DAY' });
          plain = qr.qrPayload;
          await client.query(
            'UPDATE id_cards SET token_hash=$1, qr_payload_enc=$2 WHERE id=$3 AND tenant_id=$4',
            [qr.tokenHash, encryptTempQrPayload(plain), tp.id, u.tenantId]
          );
        }
        const buf = await QRCode.toBuffer(plain, {
          errorCorrectionLevel: 'Q',
          margin: 4,
          width: 480,
          color: { dark: '#000000', light: '#FFFFFF' }
        });
        return { uniqueId: tp.unique_id, buf };
      });
      if ('error' in result) {
        if (result.error === 'NOT_FOUND') return reply.code(404).send({ error: 'NOT_FOUND', message: 'Pass not found' });
        return reply.code(409).send({ error: 'PASS_INACTIVE', message: 'Only active passes can download a live QR PNG.' });
      }
      reply.header('Content-Type', 'image/png');
      reply.header('Content-Disposition', `attachment; filename="${result.uniqueId.replace(/[^A-Za-z0-9_-]/g, '_')}-qr.png"`);
      return reply.send(result.buf);
    }
  );

  // Visitor / Outsider Desk check-in (supports disposable paper OR session-based reusable plastic badge)
  app.post(
    '/api/v1/cards/visitors',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const body = z
        .object({
          institution_id: z.string().uuid(),
          visitor_name: z.string().trim().min(2, 'Visitor name is required').max(120),
          visitor_phone: z.string().trim().max(24).optional().nullable(),
          visitor_purpose: z.string().trim().max(120).optional().nullable(),
          whom_to_meet: z.string().trim().max(120).optional().nullable(),
          valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          valid_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
          timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
          max_scans: z.number().int().min(1).max(20).default(2),
          reusable_badge: z.boolean().default(false),
          return_required: z.boolean().optional(),
          badge_code: z.string().trim().max(32).optional().nullable(),
          existing_badge_id: z.string().uuid().optional().nullable()
        })
        .parse(req.body);
      const u = req.authUser!;

      const validDate = body.valid_date || new Date().toISOString().slice(0, 10);
      const expiresAtIso = buildPassExpiryIso(validDate, body.valid_time, body.timezone_offset_minutes);
      if (new Date(expiresAtIso).getTime() < Date.now()) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Selected expiry date & time is already in the past. Pick a future time.' });
      }
      const expiresAt = new Date(expiresAtIso);

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        if (body.existing_badge_id) {
          const existing = await client.query(
            `SELECT * FROM id_cards WHERE id=$1 AND tenant_id=$2 AND institution_id=$3 AND card_kind='TEMP_ONE_DAY' LIMIT 1`,
            [body.existing_badge_id, u.tenantId, body.institution_id]
          );
          if (!existing.rowCount) return { error: 'NOT_FOUND' as const };
          const row = existing.rows[0];
          if (!row.reusable_badge || row.status !== 'AVAILABLE') {
            return { error: 'BADGE_UNAVAILABLE' as const };
          }
          const nextVer = Number(row.card_version || 1) + 1;
          const qr = generateCardQrToken({ uniqueId: row.unique_id, cardVersion: nextVer, cardKind: 'TEMP_ONE_DAY' });
          const upd = await client.query(
            `UPDATE id_cards
             SET status='ACTIVE', pass_category='VISITOR', card_version=$1,
                 token_hash=$2, qr_payload_enc=$3,
                 person_id=NULL,
                 visitor_name=$4, visitor_phone=$5, visitor_purpose=$6, whom_to_meet=$7,
                 issue_reason=$8, valid_from=now(), expires_at=$9, max_scans=$10,
                 return_required=TRUE, is_given=TRUE, is_returned=FALSE,
                 returned_at=NULL, exit_scanned_at=NULL, exit_scan_gate=NULL,
                 issued_by=$11, issued_by_name=$12
             WHERE id=$13 AND tenant_id=$14
             RETURNING *`,
            [
              nextVer, qr.tokenHash, encryptTempQrPayload(qr.qrPayload),
              body.visitor_name, body.visitor_phone ?? null, body.visitor_purpose ?? 'Visitor', body.whom_to_meet ?? null,
              body.visitor_purpose || 'Visitor Pass', expiresAt.toISOString(), body.max_scans,
              u.id, u.name, row.id, u.tenantId
            ]
          );
          await writeAuditLog(client, {
            tenantId: u.tenantId,
            institutionId: body.institution_id,
            actorType: 'USER',
            actorId: u.id,
            actorLabel: u.name,
            action: 'VISITOR_BADGE_CHECKED_OUT',
            entityType: 'id_cards',
            entityId: row.id,
            newValue: {
              unique_id: row.unique_id,
              card_version: nextVer,
              visitor_name: body.visitor_name,
              visitor_purpose: body.visitor_purpose ?? null,
              whom_to_meet: body.whom_to_meet ?? null
            },
            ipAddress: req.ip
          });
          const { qr_payload_enc: _h, ...safeCard } = upd.rows[0];
          return {
            card: safeCard,
            qrPayload: qr.qrPayload,
            qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'Q', 4, 240)
          };
        }

        const cleanCode = body.badge_code ? body.badge_code.toUpperCase().replace(/[^A-Z0-9-]/g, '') : '';
        const passCode = cleanCode || (body.reusable_badge
          ? `V-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
          : `VIS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`);
        const returnReq = body.return_required ?? body.reusable_badge;
        const qr = generateCardQrToken({ uniqueId: passCode, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
        const ins = await client.query(
          `INSERT INTO id_cards (
             tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
             error_correction, token_hash, qr_payload_enc, status, issue_reason, expires_at,
             max_scans, is_given, is_returned, issued_by, issued_by_name,
             pass_category, return_required, reusable_badge,
             visitor_name, visitor_phone, visitor_purpose, whom_to_meet, guests_allowed
           ) VALUES ($1,$2,NULL,$3,'TEMP_ONE_DAY',1,'Q',$4,$5,'ACTIVE',$6,$7,$8,TRUE,FALSE,$9,$10,'VISITOR',$11,$12,$13,$14,$15,$16,1)
           RETURNING *`,
          [
            u.tenantId, body.institution_id, passCode,
            qr.tokenHash, encryptTempQrPayload(qr.qrPayload),
            body.visitor_purpose || 'Visitor Pass', expiresAt.toISOString(),
            body.max_scans, u.id, u.name,
            returnReq, body.reusable_badge,
            body.visitor_name, body.visitor_phone ?? null, body.visitor_purpose ?? 'Visitor', body.whom_to_meet ?? null
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: body.reusable_badge ? 'VISITOR_REUSABLE_BADGE_CREATED' : 'VISITOR_PASS_ISSUED',
          entityType: 'id_cards',
          entityId: ins.rows[0].id,
          newValue: { unique_id: passCode, visitor_name: body.visitor_name, reusable_badge: body.reusable_badge },
          ipAddress: req.ip
        });
        const { qr_payload_enc: _h, ...safeCard } = ins.rows[0];
        return {
          card: safeCard,
          qrPayload: qr.qrPayload,
          qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'Q', 4, 240)
        };
      });

      if ('error' in out) {
        if (out.error === 'NOT_FOUND') return reply.code(404).send({ error: 'NOT_FOUND', message: 'Badge not found' });
        return reply.code(409).send({ error: 'BADGE_UNAVAILABLE', message: 'This reusable badge is currently checked out. Mark it returned first.' });
      }
      emitTempPassUpdate(u.tenantId, body.institution_id, 'visitor_checked_in', { passId: out.card.id });
      return reply.code(201).send(out);
    }
  );

  // Event / Annual Day / Bulk Family Pass Batches
  app.get(
    '/api/v1/cards/event-batches',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { institutionId } = req.query as { institutionId?: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT eb.*,
                  COUNT(c.id)::int AS pass_count,
                  COUNT(c.id) FILTER (WHERE c.status = 'ACTIVE' AND c.is_returned = FALSE AND (c.expires_at IS NULL OR c.expires_at >= now()))::int AS active_count,
                  COUNT(c.id) FILTER (WHERE c.is_returned = TRUE)::int AS returned_count
           FROM event_pass_batches eb
           LEFT JOIN id_cards c ON c.event_batch_id = eb.id AND c.tenant_id = eb.tenant_id
           WHERE eb.tenant_id = $1 ${institutionId ? 'AND eb.institution_id = $2' : ''}
           GROUP BY eb.id
           ORDER BY eb.created_at DESC LIMIT 100`,
          institutionId ? [u.tenantId, institutionId] : [u.tenantId]
        );
        return { items: res.rows };
      });
    }
  );

  app.post(
    '/api/v1/cards/event-batches',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const body = z
        .object({
          institution_id: z.string().uuid(),
          event_name: z.string().trim().min(2, 'Event name is required').max(120),
          valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          valid_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
          timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
          guests_per_pass: z.number().int().min(1).max(50).default(2),
          max_gate_scans: z.number().int().min(1).max(20).default(2),
          return_required: z.boolean().default(false),
          source: z.enum(['ENROLLED_STUDENTS', 'GUEST_LIST', 'BLANK_BATCH']),
          class_name: z.string().trim().max(60).optional().nullable(),
          class_names: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
          count: z.number().int().min(1).max(500).optional(),
          guests: z
            .array(
              z.object({
                name: z.string().trim().min(1).max(120),
                phone: z.string().trim().max(24).optional().nullable(),
                purpose: z.string().trim().max(120).optional().nullable(),
                guests_allowed: z.number().int().min(1).max(50).optional()
              })
            )
            .max(500)
            .optional()
        })
        .parse(req.body);
      const u = req.authUser!;
      const expiresAtIso = buildPassExpiryIso(body.valid_date, body.valid_time, body.timezone_offset_minutes);
      if (new Date(expiresAtIso).getTime() < Date.now()) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: 'Selected event expiry date & time is already in the past.' });
      }
      const expiresAt = new Date(expiresAtIso);

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const batchRes = await client.query(
          `INSERT INTO event_pass_batches (
             tenant_id, institution_id, event_name, valid_from, valid_until,
             guests_per_pass, max_gate_scans, return_required, total_generated, created_by, created_by_name
           ) VALUES ($1,$2,$3,now(),$4,$5,$6,$7,0,$8,$9)
           RETURNING *`,
          [
            u.tenantId, body.institution_id, body.event_name, expiresAt.toISOString(),
            body.guests_per_pass, body.max_gate_scans, body.return_required, u.id, u.name
          ]
        );
        const batch = batchRes.rows[0];
        const prefix = `EVT-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        type PassTarget = {
          personId: string | null;
          code: string;
          visitorName: string;
          visitorPhone: string | null;
          visitorPurpose: string;
          guestsAllowed: number;
        };
        const targets: PassTarget[] = [];

        if (body.source === 'ENROLLED_STUDENTS') {
          const conds = [`tenant_id=$1`, `institution_id=$2`, `is_active=TRUE`, `person_type='STUDENT'`];
          const params: unknown[] = [u.tenantId, body.institution_id];
          const selectedClasses = (body.class_names ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean);
          if (selectedClasses.length > 0) {
            params.push(selectedClasses);
            conds.push(`UPPER(TRIM(COALESCE(class_name, ''))) = ANY($${params.length}::text[])`);
          } else if (body.class_name && body.class_name.trim()) {
            params.push(body.class_name.trim().toUpperCase());
            conds.push(`UPPER(TRIM(COALESCE(class_name, ''))) = $${params.length}`);
          }
          const pRes = await client.query(
            `SELECT id, full_name, unique_id, phone, guardian_phone FROM people WHERE ${conds.join(' AND ')} ORDER BY class_name ASC NULLS LAST, full_name ASC LIMIT 500`,
            params
          );
          for (const p of pRes.rows) {
            targets.push({
              personId: p.id,
              code: `${prefix}-${p.unique_id}`,
              visitorName: `${p.full_name} Family`,
              visitorPhone: p.guardian_phone || p.phone || null,
              visitorPurpose: body.event_name,
              guestsAllowed: body.guests_per_pass
            });
          }
        } else if (body.source === 'GUEST_LIST') {
          const list = body.guests ?? [];
          list.forEach((g, idx) => {
            targets.push({
              personId: null,
              code: `${prefix}-${String(idx + 1).padStart(3, '0')}`,
              visitorName: g.name,
              visitorPhone: g.phone ?? null,
              visitorPurpose: g.purpose || body.event_name,
              guestsAllowed: g.guests_allowed ?? body.guests_per_pass
            });
          });
        } else {
          const total = body.count ?? 10;
          for (let i = 1; i <= total; i++) {
            targets.push({
              personId: null,
              code: `${prefix}-${String(i).padStart(3, '0')}`,
              visitorName: `Walk-in Guest #${i}`,
              visitorPhone: null,
              visitorPurpose: body.event_name,
              guestsAllowed: body.guests_per_pass
            });
          }
        }

        if (targets.length === 0) {
          await client.query(`DELETE FROM event_pass_batches WHERE id=$1 AND tenant_id=$2`, [batch.id, u.tenantId]);
          return { empty: true as const };
        }

        const previewItems: any[] = [];
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          const qr = generateCardQrToken({ uniqueId: t.code, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
          const ins = await client.query(
            `INSERT INTO id_cards (
               tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
               error_correction, token_hash, qr_payload_enc, status, issue_reason, expires_at,
               max_scans, is_given, is_returned, issued_by, issued_by_name,
               pass_category, return_required, reusable_badge,
               visitor_name, visitor_phone, visitor_purpose, event_batch_id, guests_allowed
             ) VALUES ($1,$2,$3,$4,'TEMP_ONE_DAY',1,'Q',$5,$6,'ACTIVE',$7,$8,$9,TRUE,FALSE,$10,$11,'EVENT_FAMILY',$12,FALSE,$13,$14,$15,$16,$17)
             RETURNING id, unique_id, status, pass_category, visitor_name, visitor_phone, guests_allowed, expires_at, max_scans, return_required, created_at`,
            [
              u.tenantId, body.institution_id, t.personId, t.code,
              qr.tokenHash, encryptTempQrPayload(qr.qrPayload),
              body.event_name, expiresAt.toISOString(), body.max_gate_scans,
              u.id, u.name, body.return_required,
              t.visitorName, t.visitorPhone, t.visitorPurpose, batch.id, t.guestsAllowed
            ]
          );
          if (i < 30) {
            previewItems.push({
              card: ins.rows[0],
              qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'Q', 4, 180)
            });
          }
        }

        await client.query(`UPDATE event_pass_batches SET total_generated=$1 WHERE id=$2 AND tenant_id=$3`, [targets.length, batch.id, u.tenantId]);
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'EVENT_PASS_BATCH_CREATED',
          entityType: 'event_pass_batches',
          entityId: batch.id,
          newValue: { event_name: body.event_name, source: body.source, total_generated: targets.length },
          ipAddress: req.ip
        });
        return { batch: { ...batch, total_generated: targets.length }, generatedCount: targets.length, items: previewItems };
      });

      if ('empty' in out) {
        return reply.code(400).send({ error: 'NO_TARGETS', message: 'No students or guests matched this batch source.' });
      }
      emitTempPassUpdate(u.tenantId, body.institution_id, 'event_batch_created', { batchId: out.batch.id, count: out.generatedCount });
      return reply.code(201).send(out);
    }
  );

  app.delete(
    '/api/v1/cards/event-batches/:id',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const deleted = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const old = await client.query(
          `SELECT id, institution_id, event_name, total_generated FROM event_pass_batches WHERE id=$1 AND tenant_id=$2 LIMIT 1`,
          [id, u.tenantId]
        );
        if (!old.rowCount) return null;
        const row = old.rows[0];
        await client.query(`DELETE FROM id_cards WHERE event_batch_id=$1 AND tenant_id=$2 AND card_kind='TEMP_ONE_DAY'`, [id, u.tenantId]);
        await client.query(`DELETE FROM event_pass_batches WHERE id=$1 AND tenant_id=$2`, [id, u.tenantId]);
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: row.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'EVENT_PASS_BATCH_DELETED',
          entityType: 'event_pass_batches',
          entityId: id,
          oldValue: row,
          ipAddress: req.ip
        });
        return row;
      });
      if (!deleted) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Event batch not found' });
      emitTempPassUpdate(u.tenantId, deleted.institution_id, 'event_batch_deleted', { batchId: id });
      return reply.send({ ok: true, id });
    }
  );

  app.post(
    '/api/v1/cards/temp-passes',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const body = issueTempPassesSchema.parse(req.body);
      const u = req.authUser!;

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const sRes = await client.query<{ gate_pass_rules: { temp_pass_daily_rate_limit_per_guard?: number; temp_pass_max_batch_size?: number } }>(
          `SELECT gate_pass_rules FROM institution_settings WHERE tenant_id=$1 AND institution_id=$2 ORDER BY version DESC LIMIT 1`,
          [u.tenantId, body.institution_id]
        );
        const maxBatch = sRes.rows[0]?.gate_pass_rules?.temp_pass_max_batch_size ?? 10;
        const dailyLimit = sRes.rows[0]?.gate_pass_rules?.temp_pass_daily_rate_limit_per_guard ?? 20;

        if (body.count > maxBatch) {
          throw Object.assign(
            new Error(`Batch size exceeds configured limit (${maxBatch} max per request in Gate Pass Rules).`),
            { statusCode: 400 }
          );
        }

        const todayCnt = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM id_cards
           WHERE tenant_id=$1 AND issued_by=$2 AND card_kind='TEMP_ONE_DAY' AND created_at >= date_trunc('day', now())`,
          [u.tenantId, u.id]
        );
        if (todayCnt.rows[0].cnt + body.count > dailyLimit) {
          throw Object.assign(
            new Error(`Daily temp QR limit reached (${todayCnt.rows[0].cnt}/${dailyLimit} issued today).`),
            { statusCode: 429 }
          );
        }

        const validDate = body.valid_date || new Date().toISOString().slice(0, 10);
        const expiresAtIso = buildPassExpiryIso(validDate, body.valid_time, body.timezone_offset_minutes);
        if (new Date(expiresAtIso).getTime() < Date.now()) {
          throw Object.assign(
            new Error('Selected expiry date & time is already in the past. Pick a future time.'),
            { statusCode: 400 }
          );
        }
        const expiresAt = new Date(expiresAtIso);

        let linkedPerson: any = null;
        if (body.person_id) {
          const pRes = await client.query('SELECT id, full_name, unique_id, class_name, section FROM people WHERE id=$1 AND tenant_id=$2', [body.person_id, u.tenantId]);
          linkedPerson = pRes.rows[0] ?? null;
        }

        const generated: Array<{ card: any; qrPayload: string; qrDataUrl: string }> = [];
        for (let i = 0; i < body.count; i++) {
          const passCode = linkedPerson
            ? `${linkedPerson.unique_id}-T${crypto.randomBytes(2).toString('hex').toUpperCase()}`
            : `TMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          const qr = generateCardQrToken({ uniqueId: passCode, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
          const ins = await client.query(
            `INSERT INTO id_cards (
               tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
               error_correction, token_hash, qr_payload_enc, status, issue_reason, notes, expires_at,
               max_scans, is_given, is_returned, issued_by, issued_by_name,
               pass_category, return_required
             ) VALUES ($1,$2,$3,$4,'TEMP_ONE_DAY',1,'Q',$5,$6,'ACTIVE',$7,$8,$9,$10,$11,FALSE,$12,$13,'TEMP_PERSON',$14)
             RETURNING id, unique_id, card_kind, card_version, error_correction, status, issue_reason, expires_at, max_scans, is_given, is_returned, pass_category, return_required, issued_by_name, created_at`,
            [
              u.tenantId, body.institution_id, linkedPerson?.id ?? null, passCode,
              qr.tokenHash, encryptTempQrPayload(qr.qrPayload), body.reason, body.notes ?? null, expiresAt.toISOString(),
              body.max_scans, body.is_given, u.id, u.name, body.return_required
            ]
          );
          generated.push({
            card: { ...ins.rows[0], person_name: linkedPerson?.full_name ?? null, class_name: linkedPerson?.class_name ?? null, section: linkedPerson?.section ?? null },
            qrPayload: qr.qrPayload,
            qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'Q', 4, 240)
          });
        }

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'TEMP_QR_PASSES_ISSUED',
          entityType: 'id_cards',
          newValue: { count: body.count, reason: body.reason, validDate, person: linkedPerson?.unique_id ?? null },
          ipAddress: req.ip
        });

        return { items: generated, dailyUsed: todayCnt.rows[0].cnt + body.count, dailyLimit, maxBatch };
      });

      emitTempPassUpdate(u.tenantId, body.institution_id, 'temp_pass_issued', { count: out.items.length });
      return reply.code(201).send(out);
    }
  );

  app.patch(
    '/api/v1/cards/temp-passes/:id',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = z
        .object({
          is_returned: z.boolean().optional(),
          is_given: z.boolean().optional(),
          person_id: z.string().uuid().nullable().optional(),
          valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          valid_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
          timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
          max_scans: z.number().int().min(1).max(20).optional(),
          reason: z.string().trim().min(2).max(60).optional()
        })
        .parse(req.body);
      const u = req.authUser!;

      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const old = await client.query(
          `SELECT * FROM id_cards WHERE id=$1 AND tenant_id=$2 AND card_kind='TEMP_ONE_DAY'`,
          [id, u.tenantId]
        );
        if (!old.rowCount) return null;
        const row = old.rows[0];
        const wasExpired =
          row.status === 'EXPIRED' ||
          (row.expires_at ? new Date(row.expires_at).getTime() < Date.now() : false);
        const wasReturned = Boolean(row.is_returned);
        const isAssignChange = body.person_id !== undefined;

        // Accountability rule: while an assigned pass is STILL ACTIVE (not returned & not expired),
        // it cannot be reassigned to anyone (same or different person) or cleared to blank.
        if (isAssignChange && row.person_id !== null && !wasReturned && !wasExpired && body.is_returned !== true) {
          return {
            conflict:
              'Cannot reassign while this pass is still active and assigned. Mark it Returned first, or wait until its validity expires.'
          };
        }

        let nextReturned = body.is_returned ?? row.is_returned;
        let nextGiven = body.is_given ?? row.is_given;
        let nextPersonId = body.person_id !== undefined ? body.person_id : row.person_id;
        let nextStatus: string = nextReturned ? 'EXPIRED' : 'ACTIVE';
        let nextExpiresAt: Date | string | null = row.expires_at;
        let nextValidFrom: Date | string = row.valid_from;
        let nextCardVersion: number = row.card_version;
        let nextReason: string = body.reason ?? row.issue_reason;
        let nextMaxScans: number = body.max_scans ?? row.max_scans ?? 2;
        let nextIssuedBy = row.issued_by;
        let nextIssuedByName = row.issued_by_name;
        let nextTokenHash = row.token_hash;
        let nextEnc = row.qr_payload_enc;
        let returnedAtSql = nextReturned ? 'COALESCE(returned_at, now())' : 'NULL';
        let auditAction = 'TEMP_QR_RETURN_STATUS_UPDATED';

        // CASE A: Assigning/Reassigning to a person (including SAME person after return/expiry!)
        if (isAssignChange && body.person_id !== null) {
          const isReactivating = wasReturned || wasExpired;
          if (isReactivating) {
            const targetDate = body.valid_date || new Date().toISOString().slice(0, 10);
            const newExpiry = new Date(`${targetDate}T23:59:59.000Z`);
            if (newExpiry.getTime() < Date.now()) {
              return { badRequest: `Valid date "${targetDate}" is already in the past. Choose today or a future date.` };
            }
            nextReturned = false;
            nextGiven = true;
            nextStatus = 'ACTIVE';
            nextValidFrom = new Date();
            nextExpiresAt = newExpiry;
            nextCardVersion = Number(row.card_version || 1) + 1;
            nextIssuedBy = u.id;
            nextIssuedByName = u.name;
            returnedAtSql = 'NULL';
            // Rotate a brand-new EC-Q QR token so any old printed photo stops working!
            const qr = generateCardQrToken({
              uniqueId: row.unique_id,
              cardVersion: nextCardVersion,
              cardKind: 'TEMP_ONE_DAY'
            });
            nextTokenHash = qr.tokenHash;
            nextEnc = encryptTempQrPayload(qr.qrPayload);
            auditAction = row.person_id === body.person_id ? 'TEMP_QR_REISSUED_SAME_PERSON' : 'TEMP_QR_REASSIGNED_REACTIVATED';
          } else {
            // Blank active pass handed out for the first time
            nextGiven = true;
            if (body.valid_date) {
              const newExpiry = new Date(`${body.valid_date}T23:59:59.000Z`);
              if (newExpiry.getTime() < Date.now()) {
                return { badRequest: `Valid date "${body.valid_date}" is already in the past. Choose today or a future date.` };
              }
              nextExpiresAt = newExpiry;
            }
            if (!nextEnc) {
              const qr = generateCardQrToken({
                uniqueId: row.unique_id,
                cardVersion: nextCardVersion,
                cardKind: 'TEMP_ONE_DAY'
              });
              nextTokenHash = qr.tokenHash;
              nextEnc = encryptTempQrPayload(qr.qrPayload);
            }
            auditAction = 'TEMP_QR_ASSIGNED_TO_PERSON';
          }
        }
        // CASE B: Clearing an assigned returned/expired pass back to Blank / Visitor inventory
        else if (isAssignChange && body.person_id === null) {
          nextPersonId = null;
          nextReturned = false;
          nextStatus = 'EXPIRED';
          nextEnc = null;
          returnedAtSql = 'NULL';
          auditAction = 'TEMP_QR_CLEARED_TO_BLANK';
        }
        // CASE C: Simple Mark Returned / Undo Return toggle
        // When Marked Returned: clear assigned holder/visitor details and deactivate QR.
        // If this is a reusable plastic badge (reusable_badge = true), reset to status='AVAILABLE'
        // so the next visitor gets a fresh EC-Q QR token (old photos immediately fail!).
        // Previous holder is preserved permanently inside immutable audit_logs!
        let clearVisitorFields = false;
        if (isAssignChange === false) {
          if (nextReturned) {
            nextPersonId = null;
            nextEnc = null;
            clearVisitorFields = true;
            if (row.reusable_badge) {
              nextStatus = 'AVAILABLE';
              nextReturned = false;
              returnedAtSql = 'now()';
              auditAction = 'VISITOR_BADGE_RETURNED_TO_AVAILABLE';
            } else {
              nextStatus = 'EXPIRED';
              auditAction = 'TEMP_QR_MARKED_RETURNED_AND_DEACTIVATED';
            }
          } else {
            if (wasExpired && body.is_returned === false) {
              const targetDate = body.valid_date || new Date().toISOString().slice(0, 10);
              nextExpiresAt = new Date(buildPassExpiryIso(targetDate, body.valid_time, body.timezone_offset_minutes));
            }
            nextStatus = 'ACTIVE';
            if (!nextEnc) {
              const qr = generateCardQrToken({
                uniqueId: row.unique_id,
                cardVersion: nextCardVersion,
                cardKind: 'TEMP_ONE_DAY'
              });
              nextTokenHash = qr.tokenHash;
              nextEnc = encryptTempQrPayload(qr.qrPayload);
            }
          }
        }

        const res = await client.query(
          `UPDATE id_cards
           SET is_returned=$1, is_given=$2, person_id=$3, token_hash=$4, qr_payload_enc=$5,
               status=$6, expires_at=$7, valid_from=$8, card_version=$9,
               issue_reason=$10, max_scans=$11, issued_by=$12, issued_by_name=$13,
               returned_at = ${returnedAtSql}
               ${clearVisitorFields ? ', visitor_name=NULL, visitor_phone=NULL, visitor_purpose=NULL, whom_to_meet=NULL, exit_scanned_at=NULL, exit_scan_gate=NULL' : ''}
           WHERE id=$14 AND tenant_id=$15
           RETURNING *`,
          [
            nextReturned,
            nextGiven,
            nextPersonId,
            nextTokenHash,
            nextEnc,
            nextStatus,
            nextExpiresAt,
            nextValidFrom,
            nextCardVersion,
            nextReason,
            nextMaxScans,
            nextIssuedBy,
            nextIssuedByName,
            id,
            u.tenantId
          ]
        );
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: row.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: auditAction,
          entityType: 'id_cards',
          entityId: id,
          oldValue: {
            is_returned: row.is_returned,
            status: row.status,
            person_id: row.person_id,
            visitor_name: row.visitor_name,
            visitor_phone: row.visitor_phone,
            visitor_purpose: row.visitor_purpose,
            whom_to_meet: row.whom_to_meet,
            card_version: row.card_version,
            expires_at: row.expires_at
          },
          newValue: {
            is_returned: nextReturned,
            status: nextStatus,
            person_id: nextPersonId,
            card_version: nextCardVersion,
            expires_at: nextExpiresAt,
            issue_reason: nextReason,
            max_scans: nextMaxScans
          },
          ipAddress: req.ip
        });
        return { ...res.rows[0], qr_payload_enc: undefined };
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temporary pass not found' });
      if ('conflict' in updated && updated.conflict) {
        return reply.code(409).send({ error: 'REASSIGN_NOT_ALLOWED', message: updated.conflict });
      }
      if ('badRequest' in updated && updated.badRequest) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: updated.badRequest });
      }
      emitTempPassUpdate(u.tenantId, updated.institution_id, 'temp_pass_updated', { passId: id, status: updated.status });
      return reply.send(updated);
    }
  );

  // Record gate exit scan WITHOUT returning the temp pass (used by gate scanner / Module 3)
  app.post(
    '/api/v1/cards/temp-passes/:id/mark-exit-scanned',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = z.object({ gate: z.string().trim().max(80).optional() }).parse(req.body ?? {});
      const u = req.authUser!;
      const updated = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `UPDATE id_cards
           SET exit_scanned_at = COALESCE(exit_scanned_at, now()),
               exit_scan_gate = COALESCE($1, exit_scan_gate, 'Main Gate')
           WHERE id=$2 AND tenant_id=$3 AND card_kind='TEMP_ONE_DAY'
           RETURNING *`,
          [body.gate ?? null, id, u.tenantId]
        );
        if (!res.rowCount) return null;
        const row = res.rows[0];
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: row.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'TEMP_QR_EXIT_SCANNED_NOT_RETURNED',
          entityType: 'id_cards',
          entityId: id,
          newValue: { unique_id: row.unique_id, person_id: row.person_id, gate: row.exit_scan_gate, is_returned: row.is_returned },
          ipAddress: req.ip
        });
        return { ...row, qr_payload_enc: undefined };
      });
      if (!updated) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temporary pass not found' });
      emitTempPassUpdate(u.tenantId, updated.institution_id, 'temp_pass_exit_scanned', { passId: id });
      return reply.send(updated);
    }
  );

  // Undo / delete a mistakenly issued temporary 1-day pass (audit-logged)
  app.delete(
    '/api/v1/cards/temp-passes/:id',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const deleted = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const old = await client.query(
          `SELECT id, institution_id, unique_id, person_id, issue_reason, status
           FROM id_cards WHERE id=$1 AND tenant_id=$2 AND card_kind='TEMP_ONE_DAY' LIMIT 1`,
          [id, u.tenantId]
        );
        if (!old.rowCount) return null;
        const row = old.rows[0];
        await client.query(`DELETE FROM id_cards WHERE id=$1 AND tenant_id=$2 AND card_kind='TEMP_ONE_DAY'`, [id, u.tenantId]);
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: row.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'TEMP_QR_UNDONE_DELETED',
          entityType: 'id_cards',
          entityId: id,
          oldValue: { unique_id: row.unique_id, person_id: row.person_id, issue_reason: row.issue_reason, status: row.status },
          ipAddress: req.ip
        });
        return row;
      });
      if (!deleted) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temporary pass not found' });
      emitTempPassUpdate(u.tenantId, deleted.institution_id, 'temp_pass_deleted', { passId: id });
      return reply.send({ ok: true, id: deleted.id, unique_id: deleted.unique_id });
    }
  );

  // Preview / regenerate a single issued temp pass QR right before printing
  app.post(
    '/api/v1/cards/temp-passes/:id/preview-qr',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const u = req.authUser!;
      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT c.*, p.full_name AS person_name
           FROM id_cards c LEFT JOIN people p ON p.id = c.person_id
           WHERE c.id=$1 AND c.tenant_id=$2 AND c.card_kind='TEMP_ONE_DAY' LIMIT 1`,
          [id, u.tenantId]
        );
        if (!res.rowCount) return null;
        const tp = res.rows[0];
        let qrPayload = decryptTempQrPayload(tp.qr_payload_enc);
        if (!qrPayload) {
          const qr = generateCardQrToken({ uniqueId: tp.unique_id, cardVersion: tp.card_version, cardKind: 'TEMP_ONE_DAY' });
          qrPayload = qr.qrPayload;
          await client.query(
            'UPDATE id_cards SET token_hash=$1, qr_payload_enc=$2 WHERE id=$3 AND tenant_id=$4',
            [qr.tokenHash, encryptTempQrPayload(qrPayload), tp.id, u.tenantId]
          );
        }
        return {
          card: { ...tp, qr_payload_enc: undefined },
          qrPayload,
          qrDataUrl: await renderQrDataUrl(qrPayload, 'Q', 4, 240)
        };
      });
      if (!out) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Temporary pass not found' });
      return reply.send(out);
    }
  );

  // Bulk generate Level Q temp passes for many selected Students/Staff at once (or CSV/Excel list of IDs)
  app.post(
    '/api/v1/cards/temp-passes/bulk-for-people',
    { preHandler: [requirePermission('cards', 'temp_issue')] },
    async (req, reply) => {
      const body = z
        .object({
          institution_id: z.string().uuid(),
          person_ids: z.array(z.string().uuid()).min(1).max(200),
          reason: z.string().trim().min(2).max(60).default('Forgotten Card'),
          valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          valid_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
          timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
          max_scans: z.number().int().min(1).max(20).default(2)
        })
        .parse(req.body);
      const u = req.authUser!;

      const out = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const validDate = body.valid_date || new Date().toISOString().slice(0, 10);
        const expiresAtIso = buildPassExpiryIso(validDate, body.valid_time, body.timezone_offset_minutes);
        if (new Date(expiresAtIso).getTime() < Date.now()) {
          throw Object.assign(
            new Error('Selected expiry date & time is already in the past. Pick a future time.'),
            { statusCode: 400 }
          );
        }
        const expiresAt = new Date(expiresAtIso);
        const pRes = await client.query(
          'SELECT id, full_name, unique_id, class_name, section FROM people WHERE tenant_id=$1 AND institution_id=$2 AND id = ANY($3::uuid[])',
          [u.tenantId, body.institution_id, body.person_ids]
        );
        const items: Array<{ card: any; qrPayload: string; qrDataUrl: string }> = [];
        for (const p of pRes.rows) {
          const passCode = `${p.unique_id}-T${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          const qr = generateCardQrToken({ uniqueId: passCode, cardVersion: 1, cardKind: 'TEMP_ONE_DAY' });
          const ins = await client.query(
            `INSERT INTO id_cards (
               tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
               error_correction, token_hash, qr_payload_enc, status, issue_reason, expires_at,
               max_scans, is_given, is_returned, issued_by, issued_by_name
             ) VALUES ($1,$2,$3,$4,'TEMP_ONE_DAY',1,'Q',$5,$6,'ACTIVE',$7,$8,$9,TRUE,FALSE,$10,$11)
             RETURNING id, unique_id, card_kind, card_version, error_correction, status, issue_reason, expires_at, max_scans, is_given, is_returned, issued_by_name, created_at`,
            [u.tenantId, body.institution_id, p.id, passCode, qr.tokenHash, encryptTempQrPayload(qr.qrPayload), body.reason, expiresAt.toISOString(), body.max_scans, u.id, u.name]
          );
          items.push({
            card: { ...ins.rows[0], person_name: p.full_name, class_name: p.class_name, section: p.section },
            qrPayload: qr.qrPayload,
            qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'Q', 4, 220)
          });
        }
        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'TEMP_QR_BULK_ISSUED_FOR_PEOPLE',
          entityType: 'id_cards',
          newValue: { count: items.length, reason: body.reason, validDate },
          ipAddress: req.ip
        });
        return { items };
      });
      emitTempPassUpdate(u.tenantId, body.institution_id, 'temp_pass_bulk_issued', { count: out.items.length });
      return reply.code(201).send(out);
    }
  );

  // ==========================================
  // VERIFY QR PAYLOAD & OFFLINE HASH SYNC
  // ==========================================
  app.post(
    '/api/v1/cards/verify',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { payload } = z.object({ payload: z.string().min(1) }).parse(req.body);
      const u = req.authUser!;
      const parsed = parseCardQrPayload(payload);
      if (!parsed) {
        return { valid: false, reason: 'UNRECOGNIZED_QR_FORMAT' };
      }

      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT c.id, c.institution_id, c.unique_id, c.card_kind, c.card_version,
                  c.error_correction, c.token_hash, c.status, c.expires_at, c.is_returned,
                  p.id AS person_id, p.full_name, p.person_type, p.class_name, p.section, p.photo_url
           FROM id_cards c
           LEFT JOIN people p ON p.id = c.person_id
           WHERE c.tenant_id = $1 AND c.token_hash = $2
           LIMIT 1`,
          [u.tenantId, parsed.tokenHash]
        );
        if (!res.rowCount) return { valid: false, reason: 'CARD_NOT_FOUND_OR_FOREIGN_TENANT' };
        const card = res.rows[0];
        if (!verifyTokenHash(card.token_hash, parsed.tokenHash)) return { valid: false, reason: 'INVALID_TOKEN' };
        if (card.unique_id !== parsed.uniqueId || card.card_version !== parsed.cardVersion) return { valid: false, reason: 'CARD_METADATA_MISMATCH' };
        if (card.status !== 'ACTIVE') return { valid: false, reason: `CARD_${card.status}` };
        if (card.expires_at && new Date(card.expires_at) < new Date()) return { valid: false, reason: 'CARD_EXPIRED' };
        return {
          valid: true,
          card: {
            id: card.id,
            unique_id: card.unique_id,
            card_kind: card.card_kind,
            card_version: card.card_version,
            error_correction: card.error_correction
          },
          person: card.person_id
            ? {
                id: card.person_id,
                full_name: card.full_name,
                person_type: card.person_type,
                class_name: card.class_name,
                section: card.section,
                photo_url: card.photo_url
              }
            : null
        };
      });
    }
  );

  app.get(
    '/api/v1/cards/sync-hashes',
    { preHandler: [requirePermission('cards', 'read')] },
    async (req) => {
      const { institutionId } = req.query as { institutionId?: string };
      const u = req.authUser!;
      return withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const res = await client.query(
          `SELECT id, institution_id, person_id, unique_id, card_kind, card_version,
                  error_correction, token_hash, status, expires_at
           FROM id_cards
           WHERE tenant_id=$1 AND status='ACTIVE' ${institutionId ? 'AND institution_id=$2' : ''}`,
          institutionId ? [u.tenantId, institutionId] : [u.tenantId]
        );
        return { items: res.rows, syncedAt: new Date().toISOString() };
      });
    }
  );

  // ==========================================
  // UNIFIED PRINT-READY A4 SHEET GENERATOR (INDIVIDUAL, BULK, TEMP/QR, FRONT/BACK/BOTH)
  // ==========================================
  app.post(
    '/api/v1/cards/print-sheet',
    { preHandler: [requirePermission('cards', 'issue')] },
    async (req, reply) => {
      const body = z
        .object({
          institution_id: z.string().uuid(),
          category: z.enum(['STUDENT', 'STAFF', 'QR_ID']).optional(),
          person_ids: z.array(z.string().uuid()).optional(),
          temp_pass_ids: z.array(z.string().uuid()).optional(),
          event_batch_id: z.string().uuid().optional(),
          side: z.enum(['FRONT', 'BACK', 'BOTH']).optional(),
          print_mode: z.enum(['duplex_same_sheet', 'separate_sheets', 'side_by_side_same_page']).optional(),
          duplex_alignment: z.enum(['mirror_flip_long_edge', 'mirror_flip_short_edge', 'aligned_no_mirror']).optional(),
          extra_fields: z.array(z.object({ label: z.string().max(60), value: z.string().max(160) })).optional(),
          extra_note: z.string().max(240).optional()
        })
        .parse(req.body);
      const u = req.authUser!;

      const isTempMode = Boolean(body.temp_pass_ids?.length) || Boolean(body.event_batch_id) || body.category === 'QR_ID';

      const data = await withDbContext({ tenantId: u.tenantId, userId: u.id }, async (client) => {
        const instRes = await client.query('SELECT * FROM institutions WHERE id=$1 AND tenant_id=$2', [body.institution_id, u.tenantId]);
        if (!instRes.rowCount) return null;
        const brandRes = await client.query('SELECT * FROM branding_configs WHERE tenant_id=$1 AND institution_id=$2 LIMIT 1', [u.tenantId, body.institution_id]);
        const bp = brandRes.rows[0]?.primary_color ?? '#0F2747';
        const ba = brandRes.rows[0]?.accent_color ?? '#0D9488';

        const category: CardCategory = isTempMode ? 'QR_ID' : parseCategory(body.category ?? 'STUDENT');
        const tpl = await ensureCategoryTemplate(client, u.tenantId!, body.institution_id, category, bp, ba);
        const dc = tpl.design_config ?? {};
        const logoDataUrl = await resolveCardAssetDataUrl(brandRes.rows[0]?.logo_object_key);
        const frontBgDataUrl = await resolveCardAssetDataUrl(dc.card_bg_image_key);
        const backBgDataUrl = await resolveCardAssetDataUrl(dc.back_bg_image_key);
        const cfRes = await client.query<{ field_key: string; label: string }>(
          'SELECT field_key, label FROM custom_field_definitions WHERE tenant_id=$1',
          [u.tenantId]
        );
        const cfLabels = new Map(cfRes.rows.map((r) => [r.field_key, r.label]));

        const renderedCards: Array<{ isTemp: boolean; record: any; cardVersion: number; qrDataUrl: string }> = [];
        const qz = Math.max(4, Number(tpl.quiet_zone_modules || 4));

        if (isTempMode) {
          const tpRes = body.event_batch_id
            ? await client.query(
                `SELECT c.*, eb.event_name,
                        p.full_name AS person_name, p.unique_id AS person_unique_id,
                        p.person_type AS person_type, p.class_name, p.section,
                        p.phone AS person_phone, p.guardian_phone
                 FROM id_cards c
                 LEFT JOIN people p ON p.id = c.person_id
                 LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
                 WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.card_kind='TEMP_ONE_DAY'
                   AND c.event_batch_id=$3 AND c.status='ACTIVE'
                 ORDER BY c.unique_id ASC LIMIT 500`,
                [u.tenantId, body.institution_id, body.event_batch_id]
              )
            : body.temp_pass_ids?.length
            ? await client.query(
                `SELECT c.*, eb.event_name,
                        p.full_name AS person_name, p.unique_id AS person_unique_id,
                        p.person_type AS person_type, p.class_name, p.section,
                        p.phone AS person_phone, p.guardian_phone
                 FROM id_cards c
                 LEFT JOIN people p ON p.id = c.person_id
                 LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
                 WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.card_kind='TEMP_ONE_DAY' AND c.id = ANY($3::uuid[])
                 ORDER BY c.created_at DESC`,
                [u.tenantId, body.institution_id, body.temp_pass_ids]
              )
            : await client.query(
                `SELECT c.*, eb.event_name,
                        p.full_name AS person_name, p.unique_id AS person_unique_id,
                        p.person_type AS person_type, p.class_name, p.section,
                        p.phone AS person_phone, p.guardian_phone
                 FROM id_cards c
                 LEFT JOIN people p ON p.id = c.person_id
                 LEFT JOIN event_pass_batches eb ON eb.id = c.event_batch_id
                 WHERE c.tenant_id=$1 AND c.institution_id=$2 AND c.card_kind='TEMP_ONE_DAY'
                   AND c.status='ACTIVE' AND c.is_returned = FALSE
                   AND (c.expires_at IS NULL OR c.expires_at >= now())
                 ORDER BY c.created_at DESC LIMIT 200`,
                [u.tenantId, body.institution_id]
              );

          for (const tp of tpRes.rows) {
            let plain = decryptTempQrPayload(tp.qr_payload_enc);
            if (!plain) {
              const qr = generateCardQrToken({ uniqueId: tp.unique_id, cardVersion: tp.card_version, cardKind: 'TEMP_ONE_DAY' });
              plain = qr.qrPayload;
              await client.query(
                'UPDATE id_cards SET token_hash=$1, qr_payload_enc=$2 WHERE id=$3 AND tenant_id=$4',
                [qr.tokenHash, encryptTempQrPayload(plain), tp.id, u.tenantId]
              );
            }
            renderedCards.push({
              isTemp: true,
              record: tp,
              cardVersion: tp.card_version,
              qrDataUrl: await renderQrDataUrl(plain, 'Q', qz, 320)
            });
          }
        } else {
          const conds = ['tenant_id=$1', 'institution_id=$2', 'is_active=TRUE'];
          const params: unknown[] = [u.tenantId, body.institution_id];
          if (body.person_ids?.length) {
            params.push(body.person_ids);
            conds.push(`id = ANY($${params.length}::uuid[])`);
          } else if (body.category === 'STUDENT' || body.category === 'STAFF') {
            params.push(body.category);
            conds.push(`person_type = $${params.length}`);
          }
          const pQuery = await client.query(
            `SELECT * FROM people WHERE ${conds.join(' AND ')} ORDER BY class_name ASC NULLS LAST, full_name ASC LIMIT 600`,
            params
          );

          for (const p of pQuery.rows) {
            await client.query(
              `UPDATE id_cards SET status='REPLACED', deactivated_at=now() WHERE tenant_id=$1 AND person_id=$2 AND card_kind='PERMANENT' AND status='ACTIVE'`,
              [u.tenantId, p.id]
            );
            const vRes = await client.query<{ next_ver: number }>(
              `SELECT COALESCE(MAX(card_version), 0)::int + 1 AS next_ver FROM id_cards WHERE tenant_id=$1 AND person_id=$2`,
              [u.tenantId, p.id]
            );
            const ver = vRes.rows[0].next_ver;
            const qr = generateCardQrToken({ uniqueId: p.unique_id, cardVersion: ver, cardKind: 'PERMANENT' });
            await client.query(
              `INSERT INTO id_cards (
                 tenant_id, institution_id, person_id, unique_id, card_kind, card_version,
                 error_correction, token_hash, status, issue_reason, issued_by, issued_by_name
               ) VALUES ($1,$2,$3,$4,'PERMANENT',$5,'H',$6,'ACTIVE','INITIAL',$7,$8)`,
              [u.tenantId, body.institution_id, p.id, p.unique_id, ver, qr.tokenHash, u.id, u.name]
            );
            renderedCards.push({
              isTemp: false,
              record: p,
              cardVersion: ver,
              qrDataUrl: await renderQrDataUrl(qr.qrPayload, 'H', qz, 320)
            });
          }
        }

        await writeAuditLog(client, {
          tenantId: u.tenantId,
          institutionId: body.institution_id,
          actorType: 'USER',
          actorId: u.id,
          actorLabel: u.name,
          action: 'PRINT_SHEET_GENERATED',
          entityType: 'id_cards',
          newValue: { category, side: body.side ?? dc.print_side_default ?? 'BOTH', cardCount: renderedCards.length },
          ipAddress: req.ip
        });

        return { inst: instRes.rows[0], tpl, category, logoDataUrl, frontBgDataUrl, backBgDataUrl, cfLabels, renderedCards };
      });

      if (!data) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Institution not found' });

      const { inst, tpl, category, logoDataUrl, frontBgDataUrl, backBgDataUrl, cfLabels, renderedCards } = data;
      const wMm = Number(tpl.width_mm);
      const hMm = Number(tpl.height_mm);
      const qrMm = Math.max(25, Number(tpl.qr_size_mm || 26));
      const dc = tpl.design_config ?? {};
      const sideMode: 'FRONT' | 'BACK' | 'BOTH' =
        body.side ?? (dc.print_side_default === 'FRONT' || dc.print_side_default === 'BACK' ? dc.print_side_default : tpl.include_back ? 'BOTH' : 'FRONT');
      const printFront = sideMode === 'FRONT' || sideMode === 'BOTH';
      const printBack = sideMode === 'BACK' || sideMode === 'BOTH';
      const printMode: PrintMode =
        body.print_mode ?? (dc.print_mode === 'separate_sheets' || dc.print_mode === 'side_by_side_same_page' ? dc.print_mode : 'duplex_same_sheet');
      const duplexAlignment: DuplexAlignment =
        body.duplex_alignment ?? (dc.duplex_alignment === 'mirror_flip_short_edge' || dc.duplex_alignment === 'aligned_no_mirror' ? dc.duplex_alignment : 'mirror_flip_long_edge');
      const layout = calculateA4Layout(renderedCards.length, wMm, hMm, sideMode === 'BOTH', printMode);
      const sheetPages = buildPrintSheetPages(renderedCards, layout.cols, layout.rows, sideMode === 'BOTH', printMode, duplexAlignment);
      const printModeLabel =
        printMode === 'separate_sheets' ? 'Separate Sheets' : printMode === 'side_by_side_same_page' ? 'Side-by-Side' : 'Duplex Paired';

      const headerTitle = (dc.header_title && String(dc.header_title).trim()) || inst.name;
      const headerSub = dc.header_subtitle ?? CARD_CATEGORY_META[category].defaultSubtitle;
      const headerAlign = alignToCss(dc.header_align);
      const headerFlex = alignToFlex(dc.header_align);
      const headerHeightMm = Math.min(Math.round(hMm * 0.24 * 10) / 10, Math.max(8, Math.round((Number(dc.header_height_px || 54) / 3.78) * 10) / 10));
      const footerVisible = dc.footer_visible !== false;
      const footerText = dc.footer_text ?? 'OFFICIAL SMART QR ID · ZERO PII';
      const footerBg = (dc.footer_bg_color && /^#[0-9A-Fa-f]{6}$/.test(dc.footer_bg_color)) ? dc.footer_bg_color : tpl.accent_color;
      const footerTextCol = dc.footer_text_color || '#FFFFFF';
      const footerAlign = alignToCss(dc.footer_align);

      const cardBg = dc.card_bg_color || '#FFFFFF';
      const cardBgOpacity = Math.max(0.05, Math.min(1, Number(dc.card_bg_opacity ?? 0.35)));
      const backBg = dc.back_bg_color || '#FFFFFF';
      const backBgOpacity = Math.max(0.05, Math.min(1, Number(dc.back_bg_opacity ?? 0.35)));
      const headTextCol = dc.header_text_color || '#FFFFFF';
      const bodyTextCol = dc.body_text_color || '#0F172A';
      const showLogo = dc.show_logo !== false;
      const photoRadius = dc.photo_shape === 'CIRCLE' ? '50%' : dc.photo_shape === 'SQUARE' ? '0' : '2mm';
      const qrPos = dc.qr_position || 'RIGHT';
      const qrLabelText = dc.qr_label_text || '';
      const layoutStyle = dc.layout_style || 'MODERN_SPLIT';
      const isBottomQr = qrPos === 'BOTTOM';
      const bodyDir = isBottomQr ? 'column' : qrPos === 'LEFT' ? 'row-reverse' : 'row';
      const frontAlignCss = alignToCss(dc.front_align || (isBottomQr || layoutStyle === 'CENTERED_CREST' ? 'CENTER' : 'LEFT'));
      const academicYear = dc.academic_year || '';
      const frontExtraText = dc.front_extra_text || '';

      const frontSelected = new Set<string>(tpl.show_fields ?? ['photo', 'full_name', 'unique_id', 'qr']);
      const frontOrder: string[] = Array.isArray(dc.front_field_order) && dc.front_field_order.length
        ? Array.from(new Set([...dc.front_field_order, ...Array.from(frontSelected)]))
        : Array.from(frontSelected);
      const frontLabelMap = new Map<string, string>(
        [...CARD_FRONT_FIELD_OPTIONS, ...CARD_QR_FRONT_FIELD_OPTIONS].map((f) => [f.key, f.label])
      );
      cfLabels.forEach((lbl, k) => frontLabelMap.set(k, lbl));

      const backSelected = new Set<string>(tpl.back_fields ?? ['institution_address', 'emergency_phone', 'instructions']);
      const backOrder: string[] = Array.isArray(dc.back_field_order) && dc.back_field_order.length
        ? Array.from(new Set([...dc.back_field_order, ...Array.from(backSelected)]))
        : Array.from(backSelected);
      const backLabelMap = new Map<string, string>(CARD_BACK_FIELD_OPTIONS.map((f) => [f.key, f.label]));
      const backTitle = dc.back_title || 'Emergency & Return Info';
      const backHeaderTitle = dc.back_header_title || `${headerTitle} — ${backTitle}`;
      const backFooterText = dc.back_footer_text || footerText;
      const backShowLogo = Boolean(dc.back_show_logo);
      const backAlignCss = alignToCss(dc.back_align);
      const backIncludeQr = Boolean(dc.back_include_qr);
      const backQrPos = dc.back_qr_position || 'CENTER';
      const backExtraText = dc.back_extra_text || '';
      const campusAddress = dc.campus_address || '';
      const emergencyPhone = dc.emergency_phone || '';
      const backInstructions = dc.back_instructions || 'If found, please return this ID card to the campus office.';
      const extraFields = body.extra_fields ?? [];
      const extraNote = body.extra_note ?? '';
      const fieldStyles: Record<string, any> = dc.field_styles ?? {};
      const extraNoteStyle = dc.extra_note_style ?? {};
      const qrSide = dc.qr_side === 'BACK' ? 'BACK' : 'FRONT';
      const photoSide = dc.photo_side === 'BACK' ? 'BACK' : 'FRONT';
      const qrVpos = dc.qr_vpos === 'TOP' ? 'flex-start' : dc.qr_vpos === 'BOTTOM' ? 'flex-end' : 'center';

      const styleAttrFor = (key: string, defaultColor: string, defaultSize = '7pt', defaultBold = false) => {
        const fs = fieldStyles[key] ?? {};
        const col = fs.color && /^#[0-9A-Fa-f]{6}$/.test(fs.color) ? fs.color : defaultColor;
        const size = fs.fontSize ? `${fs.fontSize}pt` : defaultSize;
        const fw = fs.bold !== undefined ? (fs.bold ? '800' : '400') : (defaultBold ? '800' : '400');
        const fi = fs.italic ? 'italic' : 'normal';
        const ta = fs.align ? alignToCss(fs.align) : frontAlignCss;
        return `color:${htmlEsc(col)};font-size:${size};font-weight:${fw};font-style:${fi};text-align:${ta};`;
      };

      const renderFieldItemHtml = (key: string, item: { isTemp: boolean; record: any; cardVersion: number }) => {
        const r = item.record;
        const lbl = getFieldLabel(key, dc.front_field_labels ?? {}, frontLabelMap);
        if (item.isTemp) {
          if (key === 'pass_code' || key === 'unique_id') {
            const catTag = r.pass_category === 'VISITOR' ? (r.reusable_badge ? ' · REUSABLE BADGE' : ' · VISITOR') : r.pass_category === 'EVENT_FAMILY' ? ' · EVENT PASS' : '';
            return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.unique_id)}${htmlEsc(catTag)}</div>`;
          }
          if ((key === 'linked_person' || key === 'full_name') && (r.person_name || r.visitor_name)) {
            const displayName = r.person_name && r.pass_category !== 'EVENT_FAMILY' ? r.person_name : (r.visitor_name || r.person_name);
            const idBit = r.person_unique_id && r.pass_category !== 'EVENT_FAMILY' ? ` <span style="font-size:6.5pt;font-weight:700;opacity:0.75;">(${htmlEsc(r.person_unique_id)})</span>` : '';
            const extraEvent = r.event_name ? `<div class="p-meta" style="color:#0D9488;font-weight:700;">${htmlEsc(r.event_name)} · Admits ${htmlEsc(r.guests_allowed ?? 1)}</div>` : '';
            const extraVisitor = r.pass_category === 'VISITOR' && r.whom_to_meet ? `<div class="p-meta"><b>Meet:</b> ${htmlEsc(r.whom_to_meet)}</div>` : '';
            return `<div class="p-name" style="${styleAttrFor(key, bodyTextCol, '8.6pt', true)}">${htmlEsc(displayName)}${idBit}</div>${extraEvent}${extraVisitor}`;
          }
          if (key === 'class_section' && r.class_name) {
            return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(r.person_type === 'STAFF' ? 'Dept' : 'Class')}:</b> ${htmlEsc(r.class_name)} ${htmlEsc(r.section || '')}</div>`;
          }
          if ((key === 'phone' || key === 'guardian_phone') && (r.person_phone || r.guardian_phone || r.visitor_phone)) {
            return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>Phone:</b> ${htmlEsc(r.person_phone || r.guardian_phone || r.visitor_phone)}</div>`;
          }
          if (key === 'issue_reason') return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.visitor_purpose || r.issue_reason)}</div>`;
          if (key === 'valid_date') {
            const expStr = r.expires_at
              ? new Date(r.expires_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
              : '—';
            return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(expStr)}</div>`;
          }
          if (key === 'max_scans') return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.max_scans ?? 2)} gate scans</div>`;
          if (key === 'issued_by' && r.issued_by_name) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.issued_by_name)}</div>`;
          return '';
        }
        if (key === 'photo' && r.photo_url) return `<img class="photo" style="border-radius:${photoRadius};align-self:${alignToFlex(dc.photo_align)};" src="${htmlEsc(r.photo_url)}" alt=""/>`;
        if (key === 'full_name') return `<div class="p-name" style="${styleAttrFor(key, bodyTextCol, '8.6pt', true)}">${htmlEsc(r.full_name)}</div>`;
        if (key === 'person_type') return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.person_type)}</div>`;
        if (key === 'unique_id') return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.unique_id)} (v${item.cardVersion})</div>`;
        if (key === 'class_section' && r.class_name) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${r.person_type === 'STAFF' ? 'Dept' : 'Class'}:</b> ${htmlEsc(r.class_name)} ${htmlEsc(r.section || '')}</div>`;
        if (key === 'blood_group' && r.blood_group) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.blood_group)}</div>`;
        if (key === 'phone' && r.phone) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.phone)}</div>`;
        if (key === 'guardian_name' && r.guardian_name) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.guardian_name)}</div>`;
        if (key === 'guardian_phone' && (r.guardian_phone || r.phone)) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.guardian_phone || r.phone)}</div>`;
        if (key === 'valid_until' && academicYear) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(academicYear)}</div>`;
        if (r.custom_data && r.custom_data[key]) return `<div class="p-meta" style="${styleAttrFor(key, bodyTextCol)}"><b>${htmlEsc(lbl)}:</b> ${htmlEsc(r.custom_data[key])}</div>`;
        return '';
      };

      const renderFieldsForSide = (targetSide: 'FRONT' | 'BACK', item: { isTemp: boolean; record: any; cardVersion: number }) => {
        const lines: string[] = [];
        for (const key of frontOrder) {
          if (key === 'qr' || !frontSelected.has(key)) continue;
          const assignedSide = key === 'photo' ? photoSide : (fieldStyles[key]?.side === 'BACK' ? 'BACK' : 'FRONT');
          if (assignedSide !== targetSide) continue;
          const htmlLine = renderFieldItemHtml(key, item);
          if (htmlLine) lines.push(htmlLine);
        }
        if (targetSide === 'FRONT') {
          for (const ef of extraFields) {
            if (ef.value.trim()) lines.push(`<div class="p-meta"><b>${htmlEsc(ef.label)}:</b> ${htmlEsc(ef.value)}</div>`);
          }
          if (frontExtraText) {
            const nc = extraNoteStyle.color && /^#[0-9A-Fa-f]{6}$/.test(extraNoteStyle.color) ? extraNoteStyle.color : bodyTextCol;
            const ns = extraNoteStyle.fontSize ? `${extraNoteStyle.fontSize}pt` : '6.8pt';
            const nw = extraNoteStyle.bold ? '800' : '400';
            const ni = extraNoteStyle.italic !== false ? 'italic' : 'normal';
            lines.push(`<div class="p-meta" style="color:${htmlEsc(nc)};font-size:${ns};font-weight:${nw};font-style:${ni};">${htmlEsc(frontExtraText)}</div>`);
          }
        }
        return lines.join('');
      };

      const renderFrontCard = (item: { isTemp: boolean; record: any; cardVersion: number; qrDataUrl: string }) => {
        const bgLayer = frontBgDataUrl
          ? `<img class="bg-img" src="${frontBgDataUrl}" style="opacity:${cardBgOpacity};" alt=""/>`
          : '';
        const ecLabel = item.isTemp ? 'EC-Q' : 'EC-H';
        const caption = qrLabelText || `${item.record.unique_id} · ${ecLabel}`;
        const qrBlockHtml = qrSide === 'FRONT'
          ? `<div class="qr-box" style="align-self:${qrVpos};"><img src="${item.qrDataUrl}" style="width:${qrMm}mm;height:${qrMm}mm;background:#fff;display:block;" alt="QR"/><div class="qr-lbl">${htmlEsc(caption)}</div></div>`
          : '';
        const inner = `
          <div class="card-body" style="flex-direction:${bodyDir};text-align:${frontAlignCss};">
            <div class="info" style="text-align:${frontAlignCss};">${renderFieldsForSide('FRONT', item)}</div>
            ${qrBlockHtml}
          </div>`;

        const footHtml = footerVisible
          ? `<div class="card-foot" style="background:${htmlEsc(footerBg)};color:${htmlEsc(footerTextCol)};text-align:${footerAlign};">${htmlEsc(footerText)}</div>`
          : '';

        // ===== UNIFIED SYNCED CARD RENDERER (FIXED LAYOUT & CANVA SHARE ONE EXACT DESIGN FOR IDs & TEMP PASSES) =====
        if (dc.free_move_enabled !== false || (dc.field_positions && Object.keys(dc.field_positions).length > 0)) {
          const freeTextFields = frontOrder.filter((k) => k !== 'photo' && k !== 'qr' && frontSelected.has(k));
          const syncedDefaults = computeSyncedFieldPositions({
            layoutStyle,
            orientation: tpl.orientation,
            qrPosition: qrPos,
            qrVpos: dc.qr_vpos,
            photoAlign: dc.photo_align,
            hasPhoto: frontSelected.has('photo'),
            textFieldKeys: freeTextFields,
            hasExtraNote: Boolean(frontExtraText),
            hasQr: qrSide === 'FRONT'
          });
          const posMap: Record<string, { xPct?: number; yPct?: number; scale?: number }> = dc.field_positions ?? {};
          const getPosStyle = (k: string, defX: number, defY: number, defScale = 1) => {
            const p = posMap[k] ?? syncedDefaults[k] ?? {};
            const x = Number.isFinite(Number(p.xPct)) ? Number(p.xPct) : defX;
            const y = Number.isFinite(Number(p.yPct)) ? Number(p.yPct) : defY;
            const sc = Number.isFinite(Number(p.scale)) ? Number(p.scale) : defScale;
            return `position:absolute;left:${x}%;top:${y}%;transform:translate(-50%,-50%) scale(${sc});transform-origin:center center;z-index:10;white-space:nowrap;`;
          };

          const canvasEls: string[] = [];
          if (frontSelected.has('photo') && item.record.photo_url) {
            const pd = syncedDefaults.photo ?? { xPct: 16, yPct: 48, scale: 1 };
            canvasEls.push(
              `<div style="${getPosStyle('photo', pd.xPct, pd.yPct, pd.scale ?? 1)}"><img class="photo" style="border-radius:${photoRadius};display:block;" src="${htmlEsc(item.record.photo_url)}" alt=""/></div>`
            );
          }

          freeTextFields.forEach((key, idx) => {
            const htmlLine = renderFieldItemHtml(key, item);
            if (!htmlLine) return;
            const fd = syncedDefaults[key] ?? { xPct: 46, yPct: Math.min(82, 34 + idx * 11), scale: 1 };
            canvasEls.push(`<div style="${getPosStyle(key, fd.xPct, fd.yPct, fd.scale ?? 1)}">${htmlLine}</div>`);
          });

          if (frontExtraText) {
            const nc = extraNoteStyle.color && /^#[0-9A-Fa-f]{6}$/.test(extraNoteStyle.color) ? extraNoteStyle.color : bodyTextCol;
            const ns = extraNoteStyle.fontSize ? `${extraNoteStyle.fontSize}pt` : '6.8pt';
            const nw = extraNoteStyle.bold ? '800' : '400';
            const ni = extraNoteStyle.italic !== false ? 'italic' : 'normal';
            const ed = syncedDefaults.extra_note ?? { xPct: 46, yPct: 80, scale: 0.95 };
            canvasEls.push(`<div style="${getPosStyle('extra_note', ed.xPct, ed.yPct, ed.scale ?? 0.95)}color:${htmlEsc(nc)};font-size:${ns};font-weight:${nw};font-style:${ni};">${htmlEsc(frontExtraText)}</div>`);
          }

          if (qrSide === 'FRONT') {
            const qd = syncedDefaults.qr ?? { xPct: 82, yPct: 54, scale: 0.9 };
            canvasEls.push(
              `<div style="${getPosStyle('qr', qd.xPct, qd.yPct, qd.scale ?? 0.9)}"><div class="qr-box"><img src="${item.qrDataUrl}" style="width:${Math.min(qrMm, 26)}mm;height:${Math.min(qrMm, 26)}mm;background:#fff;display:block;" alt="QR"/><div class="qr-lbl">${htmlEsc(caption)}</div></div></div>`
            );
          }

          const isClassic = layoutStyle === 'CLASSIC_BANNER';
          const isCrest = layoutStyle === 'CENTERED_CREST';
          const stripeHtml = isClassic ? `<div style="position:absolute;top:0;bottom:0;left:0;width:4mm;background:${htmlEsc(tpl.primary_color)};z-index:3;"></div>` : '';
          const headLeft = isClassic ? '4mm' : '0';
          const headerHtml = isClassic
            ? `<div class="card-head" style="position:absolute;top:0;left:${headLeft};right:0;min-height:${headerHeightMm}mm;background:#F8FAFC;color:${htmlEsc(tpl.primary_color)};border-bottom:1.2mm solid ${htmlEsc(tpl.accent_color)};justify-content:${headerFlex};text-align:${headerAlign};z-index:4;">
                ${showLogo && logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="logo"/>` : ''}
                <div><div class="inst-name">${htmlEsc(headerTitle)}</div>${headerSub ? `<div class="inst-sub" style="color:${htmlEsc(tpl.accent_color)};">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}</div>
              </div>`
            : isCrest
              ? `<div class="card-head" style="position:absolute;top:0;left:0;right:0;min-height:${headerHeightMm}mm;background:${htmlEsc(tpl.primary_color)};color:${htmlEsc(headTextCol)};flex-direction:column;justify-content:center;text-align:center;border-bottom:1.2mm solid ${htmlEsc(tpl.accent_color)};z-index:4;">
                  ${showLogo && logoDataUrl ? `<img class="logo" style="border-radius:50%;" src="${logoDataUrl}" alt="logo"/>` : ''}
                  <div class="inst-name">${htmlEsc(headerTitle)}</div>
                  ${headerSub ? `<div class="inst-sub">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}
                </div>`
              : `<div class="card-head" style="position:absolute;top:0;left:0;right:0;min-height:${headerHeightMm}mm;background:${htmlEsc(tpl.primary_color)};color:${htmlEsc(headTextCol)};justify-content:${headerFlex};text-align:${headerAlign};z-index:4;">
                  ${showLogo && logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="logo"/>` : ''}
                  <div><div class="inst-name">${htmlEsc(headerTitle)}</div>${headerSub ? `<div class="inst-sub">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}</div>
                </div>`;

          return `
          <div class="cut-wrap">
            ${tpl.show_scissors_icon ? '<span class="scissor">✂</span>' : ''}
            <div class="id-card" style="width:${wMm}mm;height:${hMm}mm;background:${htmlEsc(cardBg)};color:${htmlEsc(bodyTextCol)};position:relative;overflow:hidden;">
              ${bgLayer}
              ${stripeHtml}
              ${headerHtml}
              ${canvasEls.join('')}
              ${footerVisible ? `<div class="card-foot" style="position:absolute;bottom:0;left:${headLeft};right:0;background:${htmlEsc(footerBg)};color:${htmlEsc(footerTextCol)};text-align:${footerAlign};z-index:4;">${htmlEsc(footerText)}</div>` : ''}
            </div>
          </div>`;
        }

        if (layoutStyle === 'CLASSIC_BANNER') {
          return `
          <div class="cut-wrap">
            ${tpl.show_scissors_icon ? '<span class="scissor">✂</span>' : ''}
            <div class="id-card" style="width:${wMm}mm;height:${hMm}mm;background:${htmlEsc(cardBg)};color:${htmlEsc(bodyTextCol)};flex-direction:row;">
              ${bgLayer}
              <div style="width:4mm;background:${htmlEsc(tpl.primary_color)};position:relative;z-index:2;"></div>
              <div class="fg-col">
                <div class="card-head" style="min-height:${headerHeightMm}mm;background:#F8FAFC;color:${htmlEsc(tpl.primary_color)};border-bottom:1.2mm solid ${htmlEsc(tpl.accent_color)};justify-content:${headerFlex};text-align:${headerAlign};">
                  ${showLogo && logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="logo"/>` : ''}
                  <div>
                    <div class="inst-name">${htmlEsc(headerTitle)}</div>
                    ${headerSub ? `<div class="inst-sub" style="color:${htmlEsc(tpl.accent_color)};">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}
                  </div>
                </div>
                ${inner}
                ${footHtml}
              </div>
            </div>
          </div>`;
        }

        if (layoutStyle === 'CENTERED_CREST') {
          return `
          <div class="cut-wrap">
            ${tpl.show_scissors_icon ? '<span class="scissor">✂</span>' : ''}
            <div class="id-card" style="width:${wMm}mm;height:${hMm}mm;background:${htmlEsc(cardBg)};color:${htmlEsc(bodyTextCol)};">
              ${bgLayer}
              <div class="fg-col">
                <div class="card-head" style="min-height:${headerHeightMm}mm;background:${htmlEsc(tpl.primary_color)};color:${htmlEsc(headTextCol)};flex-direction:column;justify-content:center;text-align:center;border-bottom:1.2mm solid ${htmlEsc(tpl.accent_color)};">
                  ${showLogo && logoDataUrl ? `<img class="logo" style="border-radius:50%;" src="${logoDataUrl}" alt="logo"/>` : ''}
                  <div class="inst-name">${htmlEsc(headerTitle)}</div>
                  ${headerSub ? `<div class="inst-sub">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}
                </div>
                ${inner}
                ${footHtml}
              </div>
            </div>
          </div>`;
        }

        return `
        <div class="cut-wrap">
          ${tpl.show_scissors_icon ? '<span class="scissor">✂</span>' : ''}
          <div class="id-card" style="width:${wMm}mm;height:${hMm}mm;background:${htmlEsc(cardBg)};color:${htmlEsc(bodyTextCol)};">
            ${bgLayer}
            <div class="fg-col">
              <div class="card-head" style="min-height:${headerHeightMm}mm;background:${htmlEsc(tpl.primary_color)};color:${htmlEsc(headTextCol)};justify-content:${headerFlex};text-align:${headerAlign};">
                ${showLogo && logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="logo"/>` : ''}
                <div>
                  <div class="inst-name">${htmlEsc(headerTitle)}</div>
                  ${headerSub ? `<div class="inst-sub">${htmlEsc(headerSub)}${academicYear ? ` · ${htmlEsc(academicYear)}` : ''}</div>` : ''}
                </div>
              </div>
              ${inner}
              ${footHtml}
            </div>
          </div>
        </div>`;
      };

      const renderBackCard = (item: { isTemp: boolean; record: any; cardVersion: number; qrDataUrl: string }) => {
        const bgLayer = backBgDataUrl
          ? `<img class="bg-img" src="${backBgDataUrl}" style="opacity:${backBgOpacity};" alt=""/>`
          : '';
        const bLines: string[] = [];
        const movedFromFront = renderFieldsForSide('BACK', item);
        if (movedFromFront) bLines.push(movedFromFront);
        for (const key of backOrder) {
          if (!backSelected.has(key)) continue;
          const lbl = getFieldLabel(key, dc.back_field_labels ?? {}, backLabelMap);
          if (key === 'institution_address' && campusAddress) bLines.push(`<p><b>${htmlEsc(lbl)}:</b> ${htmlEsc(campusAddress)}</p>`);
          else if (key === 'emergency_phone') bLines.push(`<p><b>${htmlEsc(lbl)}:</b> ${htmlEsc(emergencyPhone || item.record.guardian_phone || 'Contact Campus Office')}</p>`);
          else if (key === 'instructions') bLines.push(`<p>${htmlEsc(backInstructions)}</p>`);
          else if (key === 'print_note') bLines.push(`<p class="print-note">${htmlEsc(extraNote || tpl.print_note)}</p>`);
        }
        if (backExtraText) bLines.push(`<p><i>${htmlEsc(backExtraText)}</i></p>`);
        if (extraNote && !backSelected.has('print_note')) bLines.push(`<p class="print-note">${htmlEsc(extraNote)}</p>`);

        const backQrDir = backQrPos === 'LEFT' ? 'row-reverse' : backQrPos === 'RIGHT' ? 'row' : 'column';
        const backQrHtml = (backIncludeQr || qrSide === 'BACK')
          ? `<div class="qr-box"><img src="${item.qrDataUrl}" style="width:${Math.min(qrMm, 26)}mm;height:${Math.min(qrMm, 26)}mm;background:#fff;display:block;" alt="QR"/></div>`
          : '';

        return `
        <div class="cut-wrap">
          ${tpl.show_scissors_icon ? '<span class="scissor">✂</span>' : ''}
          <div class="id-card" style="width:${wMm}mm;height:${hMm}mm;background:${htmlEsc(backBg)};color:${htmlEsc(bodyTextCol)};">
            ${bgLayer}
            <div class="fg-col">
              <div class="card-head" style="background:${htmlEsc(tpl.primary_color)};color:${htmlEsc(headTextCol)};justify-content:${headerFlex};text-align:${headerAlign};">
                ${backShowLogo && logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="logo"/>` : ''}
                <span class="inst-name">${htmlEsc(backHeaderTitle)}</span>
              </div>
              <div class="back-body" style="display:flex;flex-direction:${backQrDir};align-items:center;gap:2mm;text-align:${backAlignCss};">
                <div style="flex:1;width:100%;">${bLines.join('')}</div>
                ${backQrHtml}
              </div>
              ${footerVisible ? `<div class="card-foot" style="background:${htmlEsc(footerBg)};color:${htmlEsc(footerTextCol)};text-align:${footerAlign};">${htmlEsc(backFooterText)}</div>` : ''}
            </div>
          </div>
        </div>`;
      };

      const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8"/>
<title>${htmlEsc(inst.name)} — ${htmlEsc(CARD_CATEGORY_META[category].label)} Print (${renderedCards.length} cards)</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; color: #0F172A; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar { background: #0F2747; color: #fff; padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .toolbar button { background: #0D9488; color: #fff; border: 0; padding: 10px 18px; border-radius: 8px; font-weight: 800; cursor: pointer; font-size: 14px; }
  .sheet-info { font-size: 13px; }
  .grid { display: flex; flex-wrap: wrap; gap: 4mm; padding: 4mm 0; justify-content: flex-start; align-items: flex-start; }
  .cut-wrap { position: relative; padding: 1mm; border: ${tpl.show_cut_lines ? '1px dashed #64748B' : 'none'}; page-break-inside: avoid; break-inside: avoid; }
  .scissor { position: absolute; top: -8px; left: 4px; font-size: 11px; color: #334155; background: #fff; padding: 0 2px; z-index: 6; }
  .id-card { position: relative; border: 0.3mm solid #CBD5E1; border-radius: 3.18mm; overflow: hidden; display: flex; flex-direction: column; }
  .bg-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; pointer-events: none; }
  .fg-col { position: relative; z-index: 2; flex: 1; height: 100%; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
  .card-head { color: #fff; padding: 1.2mm 2.5mm; display: flex; align-items: center; gap: 1.8mm; flex-shrink: 0; }
  .logo { width: 6.5mm; height: 6.5mm; border-radius: 1mm; background: #fff; object-fit: contain; flex-shrink: 0; }
  .inst-name { font-size: 8.2pt; font-weight: 800; line-height: 1.08; }
  .inst-sub { font-size: 5.6pt; font-weight: 700; opacity: 0.92; letter-spacing: 0.35px; margin-top: 0.3mm; }
  .card-body { flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: space-between; padding: 1.5mm 2.4mm; gap: 2mm; }
  .info { flex: 1; font-size: 6.9pt; line-height: 1.24; min-width: 0; overflow: hidden; }
  .photo { width: 12mm; height: 14mm; object-fit: cover; border: 1px solid #CBD5E1; margin-bottom: 1mm; }
  .p-name { font-size: 8.2pt; font-weight: 900; line-height: 1.15; }
  .p-meta { font-size: 6.5pt; color: #334155; line-height: 1.22; }
  .qr-box { position: relative; z-index: 5; text-align: center; background: #fff; padding: 0.8mm; border-radius: 1mm; border: 0.4pt solid #000; flex-shrink: 0; max-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .qr-lbl { font-size: 5pt; font-weight: 800; color: #000; margin-top: 0.3mm; line-height: 1.05; white-space: nowrap; }
  .card-foot { color: #fff; font-size: 5.5pt; font-weight: 800; padding: 0.9mm 2.4mm; letter-spacing: 0.35px; flex-shrink: 0; }
  .back-body { flex: 1; min-height: 0; overflow: hidden; padding: 2.2mm 2.5mm; font-size: 6.8pt; line-height: 1.3; }
  .back-body p { margin: 0 0 1.2mm 0; }
  .print-note { font-size: 6.2pt; color: #64748B; margin-top: 1.5mm; }
  .pair-slot { display: flex; flex-direction: row; gap: 2mm; align-items: flex-start; page-break-inside: avoid; break-inside: avoid; }
  .sheet-page { display: grid; grid-template-columns: repeat(${layout.cols}, max-content); gap: 4mm; padding: 2mm 0; page-break-after: always; break-after: page; }
  .sheet-page:last-of-type { page-break-after: auto; break-after: auto; }
  .empty-slot { width: ${wMm + 2}mm; height: ${hMm + 2}mm; visibility: hidden; }
  .page-tag { font-size: 9px; color: #64748B; margin: 2mm 0 1mm; font-weight: 700; }
  @media print { .toolbar, .page-tag { display: none; } }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="sheet-info">
      <b>${htmlEsc(inst.name)}</b> · ${htmlEsc(CARD_CATEGORY_META[category].label)} · ${renderedCards.length} card(s) · ${layout.perSheet} cards/A4 (${layout.cols}×${layout.rows}) ·
      <b>${layout.totalSheets} A4 sheet(s)</b> (${printModeLabel} · ${sideMode}) ${extraNote || tpl.print_note ? '· ' + htmlEsc(extraNote || tpl.print_note) : ''}
    </div>
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>
  ${renderedCards.length === 0 ? '<p style="padding:20px;font-weight:700;color:#DC2626;">No cards matched your selection to print.</p>' : ''}
  ${renderedCards.length > 0
    ? sheetPages
        .map((pg) => {
          const cells = pg.slots
            .map((item) => {
              if (!item) return `<div class="empty-slot"></div>`;
              if (pg.side === 'PAIR') return `<div class="pair-slot">${renderFrontCard(item)}${renderBackCard(item)}</div>`;
              return pg.side === 'BACK' ? renderBackCard(item) : renderFrontCard(item);
            })
            .join('');
          return `<div class="page-tag">Page ${pg.pageNumber} of ${sheetPages.length} — ${pg.side} (${printModeLabel}${pg.side === 'BACK' ? ` · ${duplexAlignment}` : ''})</div><div class="sheet-page">${cells}</div>`;
        })
        .join('')
    : ''}
</body>
</html>`;

      reply.header('Content-Type', 'text/html; charset=utf-8');
      return reply.send(html);
    }
  );
}
