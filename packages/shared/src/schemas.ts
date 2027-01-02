import { z } from 'zod';
import { ALERT_TYPES, isReservedSlug, SLUG_REGEX, UNIT_TYPES, WORKFLOW_TYPES } from './constants.js';

export const hhmmSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'Time must be in HH:MM 24-hour format');

export const hexColorSchema = z
  .string()
  .regex(/^#([0-9A-Fa-f]{6})$/, 'Color must be a 6-digit hex code like #0F2747');

export const timeToMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export const workingDaySchema = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);

export const schoolTimingsSchema = z
  .object({
    entry_start: hhmmSchema,
    on_time_cutoff: hhmmSchema,
    entry_end: hhmmSchema,
    gate_close: hhmmSchema,
    class_roll_time: hhmmSchema,
    school_end_exit_start: hhmmSchema,
    teacher_edit_window_minutes: z.number().int().min(0).max(240),
    working_days: z.array(workingDaySchema).min(1, 'Select at least one working day'),
    half_day_enabled: z.boolean(),
    half_day_end_time: hhmmSchema,
    half_day_weekdays: z.array(workingDaySchema).optional().default([]),
    block_scans_on_holidays: z.boolean(),
    suppress_parent_notifications_on_holidays: z.boolean(),
    entry_end_behavior: z.enum([
      'AFTER_ENTRY_END_LATE_OVERRIDE_ONLY',
      'BLOCK_IMMEDIATELY_AT_ENTRY_END',
      'ALLOW_LATE_UNTIL_GATE_CLOSE'
    ]),
    gate_close_behavior: z.enum([
      'PHYSICAL_LOCK_SPECIAL_PASS_REQUIRED',
      'ALLOW_GUARD_OVERRIDE_WITH_REASON'
    ])
  })
  .superRefine((val, ctx) => {
    const t = {
      entryStart: timeToMinutes(val.entry_start),
      onTimeCutoff: timeToMinutes(val.on_time_cutoff),
      entryEnd: timeToMinutes(val.entry_end),
      gateClose: timeToMinutes(val.gate_close),
      classRoll: timeToMinutes(val.class_roll_time),
      schoolEnd: timeToMinutes(val.school_end_exit_start),
      halfDayEnd: timeToMinutes(val.half_day_end_time)
    };

    if (!(t.entryStart < t.onTimeCutoff)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['on_time_cutoff'],
        message: 'On-time cutoff must be after entry start'
      });
    }
    if (!(t.onTimeCutoff <= t.entryEnd)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['entry_end'],
        message: 'Entry end must be on or after on-time cutoff'
      });
    }
    if (!(t.entryEnd <= t.gateClose)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['gate_close'],
        message: 'Gate close must be on or after entry end'
      });
    }
    if (!(t.gateClose <= t.classRoll)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['class_roll_time'],
        message: 'Class roll time must be on or after gate close'
      });
    }
    if (!(t.classRoll < t.schoolEnd)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['school_end_exit_start'],
        message: 'School end / exit start must be after class roll time'
      });
    }
    if (val.half_day_enabled && !(t.halfDayEnd > t.classRoll && t.halfDayEnd < t.schoolEnd)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['half_day_end_time'],
        message: 'Half-day end time must be between class roll and school end'
      });
    }
  });

export const gatePassRulesSchema = z.object({
  planned_half_day_advance_days: z.number().int().min(0).max(365),
  parent_leave_advance_days: z.number().int().min(0).max(365).default(2),
  sick_emergency_no_advance_enabled: z.boolean(),
  sick_emergency_requires_approval: z.boolean(),
  exit_during_school_hours_requires_pass: z.boolean(),
  single_use_pass: z.boolean(),
  approver_mode: z.enum(['ANY_ONE', 'ALL']),
  approver_scope_label: z.enum(['PRINCIPAL_ONLY', 'VICE_PRINCIPAL_ONLY', 'BOTH_OR_EITHER']),
  temp_pass_daily_rate_limit_per_guard: z.number().int().min(1).max(500),
  temp_pass_max_batch_size: z.number().int().min(1).max(100)
});

export const facultyRulesSchema = z.object({
  leave_advance_days: z.number().int().min(0).max(30),
  half_day_leave_advance_days: z.number().int().min(0).max(15),
  substitution_details_mandatory: z.boolean(),
  weekly_absence_alert_threshold_days: z.number().int().min(1).max(7),
  weekly_late_alert_threshold_count: z.number().int().min(1).max(20),
  late_fine_amount_inr: z.number().min(0).max(100000).nullable(),
  substitute_access_expires_at: hhmmSchema,
  substitute_temp_password_enabled: z.boolean().default(true),
  substitute_password_scope: z
    .enum(['ASSIGNED_CLASS_ONLY', 'ASSIGNED_CLASS_EDIT_VIEW_OTHERS'])
    .default('ASSIGNED_CLASS_ONLY'),
  substitute_password_length: z.union([z.literal(6), z.literal(8)]).default(6),
  substitute_password_validity_mode: z
    .enum(['END_OF_DAY', 'FIXED_DURATION'])
    .default('END_OF_DAY'),
  substitute_password_validity_minutes: z.number().int().min(15).max(1440).default(120)
});

export const attendanceRulesSchema = z.object({
  info_banner_text: z.string().min(1).max(300),
  entered_missing_in_class_alert: z.boolean(),
  class_roll_grace_wait_minutes: z.number().int().min(0).max(120),
  auto_submit_after_grace: z.boolean(),
  one_entry_per_day: z.boolean(),
  require_special_pass_for_reentry: z.boolean(),
  require_campus_geofence_or_network: z.boolean(),
  block_teachers_on_leave: z.boolean()
});

const mealWindowSchema = z
  .object({
    start: hhmmSchema,
    end: hhmmSchema
  })
  .superRefine((w, ctx) => {
    if (!(timeToMinutes(w.start) < timeToMinutes(w.end))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end'],
        message: 'Meal window end must be after start'
      });
    }
  });

export const mwalletMessRulesSchema = z.object({
  breakfast_window: mealWindowSchema,
  lunch_window: mealWindowSchema,
  dinner_window: mealWindowSchema,
  one_meal_per_slot: z.boolean(),
  low_balance_alert_threshold_inr: z.number().min(0).max(100000),
  auto_deduct_per_meal_inr: z.object({
    breakfast: z.number().min(0).max(5000).nullable(),
    lunch: z.number().min(0).max(5000).nullable(),
    dinner: z.number().min(0).max(5000).nullable()
  }),
  wallet_pin_enabled: z.boolean(),
  wallet_pin_length: z.union([z.literal(4), z.literal(6)]),
  wallet_pin_max_attempts: z.number().int().min(3).max(10)
});

export const transportRulesSchema = z.object({
  enabled_in_v1: z.boolean(),
  pickup_scan_mandatory: z.boolean(),
  drop_scan_mandatory: z.boolean(),
  delay_alert_after_minutes: z.number().int().min(1).max(180),
  notify_parents: z.boolean(),
  gps_tracking_enabled: z.boolean()
});

export const securityRulesSchema = z.object({
  audit_log_enabled: z.boolean(),
  repeat_scan_window_seconds: z.number().int().min(10).max(3600),
  repeat_scan_max_count: z.number().int().min(1).max(20),
  kiosk_pin_length: z.union([z.literal(4), z.literal(6)]),
  allow_admin_remote_kiosk_unlock: z.boolean(),
  access_token_ttl_minutes: z.number().int().min(5).max(120),
  refresh_token_ttl_days: z.number().int().min(1).max(90),
  max_failed_login_attempts: z.number().int().min(3).max(20),
  lockout_minutes: z.number().int().min(1).max(1440),
  offline_clock_skew_warn_seconds: z.number().int().min(15).max(3600),
  dpdp_retention_days: z.number().int().min(30).max(3650).nullable()
});

export const institutionSettingsPayloadSchema = z.object({
  school_timings: schoolTimingsSchema,
  gate_pass_rules: gatePassRulesSchema,
  faculty_rules: facultyRulesSchema,
  attendance_rules: attendanceRulesSchema,
  mwallet_mess_rules: mwalletMessRulesSchema,
  transport_rules: transportRulesSchema,
  security_rules: securityRulesSchema,
  change_summary: z.string().max(300).optional()
});

export type InstitutionSettingsPayload = z.infer<typeof institutionSettingsPayloadSchema>;

export const DEFAULT_INSTITUTION_SETTINGS: InstitutionSettingsPayload = {
  school_timings: {
    entry_start: '07:30',
    on_time_cutoff: '08:00',
    entry_end: '08:30',
    gate_close: '08:45',
    class_roll_time: '09:10',
    school_end_exit_start: '16:00',
    teacher_edit_window_minutes: 30,
    working_days: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    half_day_enabled: true,
    half_day_end_time: '12:30',
    half_day_weekdays: [],
    block_scans_on_holidays: true,
    suppress_parent_notifications_on_holidays: true,
    entry_end_behavior: 'AFTER_ENTRY_END_LATE_OVERRIDE_ONLY',
    gate_close_behavior: 'PHYSICAL_LOCK_SPECIAL_PASS_REQUIRED'
  },
  gate_pass_rules: {
    planned_half_day_advance_days: 2,
    parent_leave_advance_days: 2,
    sick_emergency_no_advance_enabled: true,
    sick_emergency_requires_approval: true,
    exit_during_school_hours_requires_pass: true,
    single_use_pass: true,
    approver_mode: 'ANY_ONE',
    approver_scope_label: 'BOTH_OR_EITHER',
    temp_pass_daily_rate_limit_per_guard: 20,
    temp_pass_max_batch_size: 10
  },
  faculty_rules: {
    leave_advance_days: 2,
    half_day_leave_advance_days: 1,
    substitution_details_mandatory: true,
    weekly_absence_alert_threshold_days: 3,
    weekly_late_alert_threshold_count: 3,
    late_fine_amount_inr: null,
    substitute_access_expires_at: '23:59',
    substitute_temp_password_enabled: true,
    substitute_password_scope: 'ASSIGNED_CLASS_ONLY',
    substitute_password_length: 6,
    substitute_password_validity_mode: 'END_OF_DAY',
    substitute_password_validity_minutes: 120
  },
  attendance_rules: {
    info_banner_text: 'Gate entry is not final attendance; final attendance is the class roll.',
    entered_missing_in_class_alert: true,
    class_roll_grace_wait_minutes: 10,
    auto_submit_after_grace: true,
    one_entry_per_day: true,
    require_special_pass_for_reentry: true,
    require_campus_geofence_or_network: true,
    block_teachers_on_leave: true
  },
  mwallet_mess_rules: {
    breakfast_window: { start: '07:00', end: '09:00' },
    lunch_window: { start: '12:30', end: '14:30' },
    dinner_window: { start: '19:00', end: '21:00' },
    one_meal_per_slot: true,
    low_balance_alert_threshold_inr: 100,
    auto_deduct_per_meal_inr: { breakfast: null, lunch: null, dinner: null },
    wallet_pin_enabled: true,
    wallet_pin_length: 4,
    wallet_pin_max_attempts: 5
  },
  transport_rules: {
    enabled_in_v1: false,
    pickup_scan_mandatory: true,
    drop_scan_mandatory: true,
    delay_alert_after_minutes: 15,
    notify_parents: true,
    gps_tracking_enabled: false
  },
  security_rules: {
    audit_log_enabled: true,
    repeat_scan_window_seconds: 300,
    repeat_scan_max_count: 3,
    kiosk_pin_length: 4,
    allow_admin_remote_kiosk_unlock: true,
    access_token_ttl_minutes: 15,
    refresh_token_ttl_days: 14,
    max_failed_login_attempts: 5,
    lockout_minutes: 15,
    offline_clock_skew_warn_seconds: 120,
    dpdp_retention_days: null
  }
};

export const loginSchema = z.object({
  identifier: z.string().min(1, 'Email or username is required'),
  password: z.string().min(1, 'Password is required'),
  tenantSlug: z.string().optional(),
  accessCode: z.string().trim().max(40).optional(),
  loginAsSuperAdmin: z.boolean().optional(),
  platform: z.enum(['MOBILE', 'WEB']).default('WEB')
});

export const forgotPasswordSchema = z.object({
  identifier: z.string().trim().min(1, 'Email or username is required'),
  tenantSlug: z.string().trim().optional()
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16),
  newPassword: z.string().min(8, 'Password must be at least 8 characters')
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'Password must be at least 8 characters')
});

export const adminResetPasswordSchema = z.object({
  mode: z.enum(['GENERATE_TOKEN', 'SET_TEMP_PASSWORD']),
  temporaryPassword: z.string().min(8).optional(),
  sendVia: z.enum(['EMAIL', 'SMS', 'MANUAL_DISPLAY']).default('MANUAL_DISPLAY')
});

export const pinSetSchema = z.object({
  pin: z.string().regex(/^\d{4}$|^\d{6}$/, 'PIN must be 4 or 6 digits')
});

export const pinVerifySchema = z.object({
  pin: z.string().regex(/^\d{4}$|^\d{6}$/, 'PIN must be 4 or 6 digits')
});

export const createPlanSchema = z.object({
  code: z.string().min(2).max(50).regex(/^[A-Z0-9_]+$/),
  name: z.string().min(2).max(120),
  price_paise: z.number().int().min(0),
  currency: z.string().default('INR'),
  validity_days: z.number().int().min(1).max(3650),
  grace_period_days: z.number().int().min(0).max(90).default(7),
  warning_days_before_expiry: z.array(z.number().int().min(1).max(90)).default([30, 14, 7, 1]),
  max_students: z.number().int().min(1),
  max_staff: z.number().int().min(1),
  max_devices: z.number().int().min(1),
  max_institutions: z.number().int().min(1),
  enabled_modules: z.array(z.string()).default([
    'settings',
    'branding',
    'roles',
    'cards',
    'scanner',
    'passes',
    'attendance',
    'reports'
  ]),
  is_active: z.boolean().default(true)
});

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Workspace slug must be at least 2 characters')
  .max(60, 'Workspace slug must be 60 characters or fewer')
  .regex(SLUG_REGEX, 'Slug must be lowercase kebab-case (e.g. nmc-campus)')
  .refine((s) => !isReservedSlug(s), { message: 'This workspace slug is reserved by the platform' });

export const addonPacksSchema = z.object({
  sms: z.boolean().default(false),
  whatsapp: z.boolean().default(false),
  email_smtp: z.boolean().default(true),
  parent_push: z.boolean().default(true),
  offline_kiosk: z.boolean().default(true)
});

export const productSkuSchema = z.enum(['ATTENDANCE_ONLY', 'HOSTEL_MESS_ONLY', 'FULL_CAMPUS']);

export const subscriptionConfigSchema = z.object({
  status: z.enum(['TRIAL', 'PENDING', 'ACTIVE', 'GRACE', 'EXPIRED', 'CANCELLED']).default('TRIAL'),
  billing_cycle: z.enum(['MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM']).default('MONTHLY'),
  coupon_code: z.string().trim().max(60).optional().nullable(),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reminder_days: z.array(z.number().int().min(1).max(365)).default([60, 45, 30, 21, 14]),
  reminder_daily_from_13: z.boolean().default(true)
});

export const onboardUnitSchema = z.object({
  name: z.string().min(2).max(150),
  code: z.string().max(40).optional().default(''),
  unit_type: z.enum(UNIT_TYPES).default('SCHOOL')
});

export const onboardTenantSchema = z.object({
  slug: workspaceSlugSchema,
  legal_name: z.string().max(200).optional().default(''),
  display_name: z.string().min(2).max(120),
  short_name: z.string().max(40).optional().default(''),
  tagline: z.string().max(180).optional().default(''),
  primary_contact_email: z.string().email().or(z.literal('')).optional().default(''),
  primary_contact_phone: z
    .string()
    .max(20)
    .optional()
    .default('')
    .refine((v) => !v || v.trim() === '' || /^\+?91[\s-]?\d{10}$/.test(v.trim()) || /^\d{10}$/.test(v.replace(/\D/g, '')), {
      message: 'Phone number must be exactly 10 digits (excluding +91).'
    }),
  plan_id: z.string().uuid(),
  institution_name: z.string().min(2).max(150),
  institution_code: z.string().max(40).optional().default(''),
  institution_unit_type: z.enum(UNIT_TYPES).default('SCHOOL'),
  units: z.array(onboardUnitSchema).min(1).max(100).optional(),
  admin_full_name: z.string().min(2).max(120),
  admin_email: z.string().email().or(z.literal('')).optional().default(''),
  admin_username: z.string().min(3).max(60),
  admin_password: z.string().min(8, 'Password must be at least 8 characters').optional(),
  auth_delivery_mode: z.enum(['INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED']).optional().default('INHERIT_PLATFORM'),
  require_first_login_pw_change: z.boolean().optional().default(true),
  custom_fields: z.record(z.any()).optional().default({}),
  subscription: subscriptionConfigSchema.optional(),
  product_sku: productSkuSchema.optional().default('FULL_CAMPUS'),
  addon_packs: addonPacksSchema.optional(),
  selected_addon_codes: z.array(z.string().trim().max(40)).optional().default([]),
  enabled_modules: z
    .object({
      web_app: z.boolean().default(true),
      phone_app: z.boolean().default(true),
      dashboards: z.array(z.string()).default(['dash_admin', 'dash_attendance', 'dash_reports']),
      pages: z.array(z.string()).optional()
    })
    .optional()
});

export const createPlatformOwnerSchema = z.object({
  email: z.string().email(),
  full_name: z.string().min(2).max(120),
  password: z.string().min(8, 'Password must be at least 8 characters')
});

export const platformOwnerChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'Password must be at least 8 characters')
});

export const platformOwnerUpdateProfileSchema = z.object({
  full_name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  phone: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .refine(
      (v) => !v || v === '' || /^\+?91[\s-]?\d{10}$/.test(v) || /^\d{10}$/.test(v.replace(/\D/g, '')),
      { message: 'Phone number must be exactly 10 digits (excluding +91).' }
    )
});

export const updateTenantDetailsSchema = z.object({
  slug: workspaceSlugSchema.optional(),
  confirmSlugChange: z.boolean().optional(),
  legal_name: z.string().min(2).max(200).optional(),
  display_name: z.string().min(2).max(120).optional(),
  short_name: z.string().max(40).nullable().optional(),
  tagline: z.string().max(180).nullable().optional(),
  primary_contact_email: z.string().email().optional(),
  primary_contact_phone: z
    .string()
    .min(10)
    .max(20)
    .refine((v) => /^\+?91[\s-]?\d{10}$/.test(v.trim()) || /^\d{10}$/.test(v.replace(/\D/g, '')), {
      message: 'Phone number must be exactly 10 digits (excluding +91).'
    })
    .optional(),
  auth_delivery_mode: z.enum(['INHERIT_PLATFORM', 'SMTP', 'WHATSAPP', 'SMS', 'ADMIN_ASSISTED']).optional(),
  require_first_login_pw_change: z.boolean().optional(),
  custom_fields: z.record(z.any()).optional(),
  primary_admin: z
    .object({
      full_name: z.string().min(2).max(120).optional(),
      email: z.string().email().optional(),
      username: z.string().min(3).max(60).optional()
    })
    .optional(),
  status: z.enum(['ONBOARDING', 'TRIAL', 'ACTIVE', 'HOLD', 'OVERDUE', 'EXPIRED', 'SUSPENDED', 'GRACE']).optional(),
  hold_reason: z.string().max(300).nullable().optional()
});

export const updateTenantSubscriptionSchema = z.object({
  plan_id: z.string().uuid(),
  extend_days: z.number().int().min(0).max(3650).optional(),
  status: z.enum(['PENDING', 'ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED', 'CANCELLED']).default('ACTIVE'),
  billing_cycle: z.enum(['MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM']).optional(),
  coupon_code: z.string().trim().max(60).optional().nullable(),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reminder_days: z.array(z.number().int().min(1).max(365)).optional(),
  reminder_daily_from_13: z.boolean().optional(),
  product_sku: productSkuSchema.optional(),
  addon_packs: addonPacksSchema.optional(),
  selected_addon_codes: z.array(z.string().trim().max(40)).optional(),
  enabled_modules: z
    .object({
      web_app: z.boolean().default(true),
      phone_app: z.boolean().default(true),
      dashboards: z.array(z.string()).default(['dash_admin', 'dash_attendance', 'dash_reports']),
      pages: z.array(z.string()).optional()
    })
    .optional()
});

export const platformFieldRuleUpdateSchema = z.object({
  id: z.string().uuid().optional(),
  form_scope: z.string().default('UNIFIED'),
  field_key: z.string().min(2).max(60),
  label: z.string().min(1).max(120).optional(),
  is_required: z.boolean(),
  is_visible: z.boolean()
});

export const createInstitutionSchema = z.object({
  code: z.string().min(2).max(40),
  name: z.string().min(2).max(150),
  unit_type: z.enum(UNIT_TYPES),
  custom_unit_type: z.string().trim().max(80).nullable().optional(),
  address: z.record(z.any()).optional(),
  geo_lat: z.number().min(-90).max(90).nullable().optional(),
  geo_lng: z.number().min(-180).max(180).nullable().optional(),
  geo_radius_m: z.number().int().min(10).max(10000).nullable().optional(),
  campus_ip_cidrs: z.array(z.string()).optional()
});

export const brandingUpdateSchema = z.object({
  primary_color: hexColorSchema,
  accent_color: hexColorSchema,
  surface_color: hexColorSchema,
  text_color: hexColorSchema,
  layout_mode: z.enum(['CARD', 'COMPACT']).optional().default('CARD'),
  show_logo_in_header: z.boolean().optional().default(true),
  show_name_in_header: z.boolean().optional().default(true),
  background_opacity: z.number().min(0.05).max(1).optional(),
  card_header_style: z.record(z.any()).optional()
});

export const TEACHER_SCOPES = ['ALL_CLASSES', 'CLASS_TEACHER', 'NON_CLASS_VIEW_ALL'] as const;
export type TeacherScope = (typeof TEACHER_SCOPES)[number];

/** Canonical comparison key for class/section labels (e.g. "X-A", "x a", "XA" -> "XA"). */
export function normalizeClassKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[\s\-_]+/g, '')
    .trim();
}

/** Validate Indian mobile number: optional +91 prefix separated, exact 10 digits. */
export function extractIndianPhoneDigits(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export function isValidIndianPhone10(raw: string | null | undefined): boolean {
  const d = extractIndianPhoneDigits(raw);
  return /^\d{10}$/.test(d);
}

export function formatIndianPhone(raw: string | null | undefined): string | null {
  const d = extractIndianPhoneDigits(raw);
  if (!d) return null;
  return `+91-${d}`;
}

export const createRoleSchema = z.object({
  institution_id: z.string().uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .min(2, 'Role code must be at least 2 characters')
    .max(60)
    .regex(/^[A-Z0-9_]+$/, 'Role code may only use letters, numbers, and underscores (e.g. SECURITY_GUARD)'),
  name: z.string().trim().min(2, 'Display name must be at least 2 characters').max(100),
  description: z.string().max(300).optional(),
  default_screen: z.string().max(80).nullable().optional(),
  is_active: z.boolean().optional().default(true),
  allowed_platforms: z.array(z.enum(['MOBILE', 'WEB'])).min(1, 'Select at least one platform (WEB or MOBILE)'),
  allowed_screens: z.array(z.string()),
  allowed_menus: z.array(z.string()),
  permission_keys: z.array(z.string()).default([])
});

export const createUserSchema = z
  .object({
    email: z.string().email().optional().nullable(),
    phone: z
      .string()
      .optional()
      .nullable()
      .refine((v) => !v || v.trim() === '' || isValidIndianPhone10(v), {
        message: 'Phone number must be exactly 10 digits (excluding +91 country code).'
      }),
    username: z.string().min(3).max(60),
    full_name: z.string().min(2).max(120).optional(),
    first_name: z.string().trim().min(1).max(60).optional(),
    middle_name: z.string().trim().max(60).optional().nullable(),
    last_name: z.string().trim().min(1).max(60).optional(),
    password: z.string().min(8),
    is_tenant_admin: z.boolean().default(false),
    role_ids: z.array(z.string().uuid()).default([]),
    institution_id: z.string().uuid().optional().nullable(),
    unit_admin_institution_ids: z.array(z.string().uuid()).optional().default([]),
    linked_person_id: z.string().uuid().optional().nullable(),
    teacher_scope: z.enum(TEACHER_SCOPES).default('ALL_CLASSES'),
    assigned_classes: z.array(z.string().trim().min(1).max(60)).default([]),
    view_classes: z.array(z.string().trim().min(1).max(60)).default([])
  })
  .refine(
    (d) => Boolean((d.full_name && d.full_name.trim().length >= 2) || (d.first_name && d.last_name)),
    { message: 'Provide either full_name or first_name + last_name', path: ['full_name'] }
  );

export const updateUserSchema = z.object({
  full_name: z.string().min(2).max(120).optional(),
  first_name: z.string().trim().min(1).max(60).optional(),
  middle_name: z.string().trim().max(60).optional().nullable(),
  last_name: z.string().trim().min(1).max(60).optional(),
  email: z.string().email().optional().nullable(),
  phone: z
    .string()
    .optional()
    .nullable()
    .refine((v) => !v || v.trim() === '' || isValidIndianPhone10(v), {
      message: 'Phone number must be exactly 10 digits (excluding +91 country code).'
    }),
  is_active: z.boolean().optional(),
  role_ids: z.array(z.string().uuid()).optional(),
  institution_id: z.string().uuid().nullable().optional(),
  unit_admin_institution_ids: z.array(z.string().uuid()).optional(),
  linked_person_id: z.string().uuid().nullable().optional(),
  teacher_scope: z.enum(TEACHER_SCOPES).optional(),
  assigned_classes: z.array(z.string().trim().min(1).max(60)).optional(),
  view_classes: z.array(z.string().trim().min(1).max(60)).optional()
});

export const approvalRouteItemSchema = z.object({
  workflow_type: z.enum(WORKFLOW_TYPES),
  step_order: z.number().int().min(1).max(10).default(1),
  approver_mode: z.enum(['ANY_ONE', 'ALL']).default('ANY_ONE'),
  approver_user_id: z.string().uuid().nullable().optional(),
  approver_role_id: z.string().uuid().nullable().optional(),
  backup_user_id: z.string().uuid().nullable().optional(),
  backup_role_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean().default(true)
});

export const alertRouteItemSchema = z.object({
  alert_type: z.enum(ALERT_TYPES),
  recipient_user_id: z.string().uuid().nullable().optional(),
  recipient_role_id: z.string().uuid().nullable().optional(),
  backup_user_id: z.string().uuid().nullable().optional(),
  channels: z.array(z.enum(['PUSH', 'IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'])).min(1),
  is_active: z.boolean().default(true)
});

export const holidayItemSchema = z.object({
  holiday_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(2).max(150),
  holiday_type: z
    .string()
    .trim()
    .min(2, 'Event type must be at least 2 characters')
    .max(50, 'Event type max 50 characters')
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')),
  half_day_end_time: hhmmSchema.nullable().optional(),
  disable_scanning: z.boolean().default(true),
  disable_parent_notifications: z.boolean().default(true)
});

export const customFieldSchema = z.object({
  institution_id: z.string().uuid().nullable().optional(),
  target_entity: z.enum(['STUDENT', 'STAFF', 'GUARDIAN']),
  field_key: z.string().min(2).max(60).regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1).max(120),
  data_type: z.enum(['TEXT', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'BOOLEAN', 'PHONE', 'EMAIL', 'FILE']),
  options: z.array(z.string()).optional().nullable(),
  is_required: z.boolean().default(false),
  is_sensitive_pii: z.boolean().default(false),
  include_in_export: z.boolean().default(true),
  is_visible: z.boolean().default(true),
  appears_in: z.array(z.string()).optional(),
  sort_order: z.number().int().min(0).default(0)
});

export type GateEntryStatus = 'VALID' | 'LATE' | 'EXTENDED_LATE' | 'BLOCKED' | 'HOLIDAY_CLOSED';

/**
 * Pure rule engine boundary evaluator shared between server and offline scanner.
 * Zero hardcoded times — reads strictly from the passed InstitutionSettingsPayload.
 */
export function evaluateGateEntryTime(
  settings: InstitutionSettingsPayload,
  hhmm: string,
  options?: { isHoliday?: boolean; hasSpecialPass?: boolean }
): { status: GateEntryStatus; reason: string } {
  const { school_timings: t } = settings;
  if (options?.isHoliday && t.block_scans_on_holidays) {
    return { status: 'HOLIDAY_CLOSED', reason: 'Scanning disabled on configured holiday / no-class day' };
  }

  const nowMin = timeToMinutes(hhmm);
  const start = timeToMinutes(t.entry_start);
  const cutoff = timeToMinutes(t.on_time_cutoff);
  const entryEnd = timeToMinutes(t.entry_end);
  const gateClose = timeToMinutes(t.gate_close);

  if (nowMin < start) {
    return { status: 'BLOCKED', reason: `Gate entry starts at ${t.entry_start}` };
  }
  if (nowMin <= cutoff) {
    return { status: 'VALID', reason: 'On-time entry' };
  }
  if (nowMin <= entryEnd) {
    return { status: 'LATE', reason: `Entered after on-time cutoff (${t.on_time_cutoff})` };
  }
  if (nowMin <= gateClose) {
    if (t.entry_end_behavior === 'BLOCK_IMMEDIATELY_AT_ENTRY_END' && !options?.hasSpecialPass) {
      return { status: 'BLOCKED', reason: `Entry window ended at ${t.entry_end}` };
    }
    return {
      status: t.entry_end_behavior === 'ALLOW_LATE_UNTIL_GATE_CLOSE' ? 'LATE' : 'EXTENDED_LATE',
      reason: `Entered between entry end (${t.entry_end}) and gate close (${t.gate_close})`
    };
  }
  if (options?.hasSpecialPass) {
    return { status: 'EXTENDED_LATE', reason: 'Allowed after gate close with special pass' };
  }
  return { status: 'BLOCKED', reason: `Gate closed at ${t.gate_close}` };
}

// ==========================================
// MODULE 2: PEOPLE, ID CARD TEMPLATES & QR SCHEMAS
// ==========================================
export const STAFF_CATEGORIES = ['TEACHING', 'NON_TEACHING'] as const;
export type StaffCategory = (typeof STAFF_CATEGORIES)[number];

const personBaseSchema = z.object({
  institution_id: z.string().uuid(),
  unique_id: z
    .string()
    .trim()
    .min(1, 'Unique ID / SRN is required')
    .max(50)
    .regex(/^[A-Za-z0-9_ -]+$/, 'Unique ID may only contain letters, numbers, hyphens, underscores, or spaces'),
  person_type: z.enum(['STUDENT', 'STAFF']).default('STUDENT'),
  staff_category: z.enum(STAFF_CATEGORIES).optional().default('TEACHING'),
  full_name: z.string().trim().min(2, 'Full name is required').max(150).optional(),
  first_name: z.string().trim().min(1).max(60).optional(),
  middle_name: z.string().trim().max(60).optional().nullable(),
  last_name: z.string().trim().min(1).max(60).optional(),
  class_name: z.string().trim().max(60).optional().nullable(),
  section: z.string().trim().max(20).optional().nullable(),
  designation: z.string().trim().max(80).optional().nullable(),
  subject_name: z.string().trim().max(150).optional().nullable(),
  education_details: z.string().trim().max(300).optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal('')),
  address: z.string().trim().max(300).optional().nullable(),
  joining_date: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})$/, 'Joining date must be DD-MM-YYYY or YYYY-MM-DD')
    .optional()
    .nullable(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
  date_of_birth: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})$/, 'Date of birth must be DD-MM-YYYY or YYYY-MM-DD')
    .optional()
    .nullable(),
  blood_group: z.string().trim().max(10).optional().nullable(),
  phone: z.string().trim().max(24).optional().nullable(),
  guardian_name: z.string().trim().max(120).optional().nullable(),
  guardian_first_name: z.string().trim().max(60).optional().nullable(),
  guardian_middle_name: z.string().trim().max(60).optional().nullable(),
  guardian_last_name: z.string().trim().max(60).optional().nullable(),
  guardian_phone: z.string().trim().max(24).optional().nullable(),
  photo_url: z.string().trim().max(500).optional().nullable(),
  custom_data: z.record(z.any()).optional().default({})
});

export const personCreateSchema = personBaseSchema.refine(
  (d) => Boolean((d.full_name && d.full_name.trim().length >= 2) || (d.first_name && d.last_name)),
  { message: 'First Name and Last Name (or Full Name) are required', path: ['full_name'] }
);

export const personUpdateSchema = personBaseSchema.omit({ institution_id: true }).partial();

export const cardFieldStyleSchema = z.object({
  side: z.enum(['FRONT', 'BACK']).optional(),
  vpos: z.enum(['TOP', 'MIDDLE', 'BOTTOM']).optional(),
  align: z.enum(['LEFT', 'CENTER', 'RIGHT']).optional(),
  fontSize: z.number().min(6).max(24).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  color: z.string().max(20).optional()
});

export const cardExtraNoteStyleSchema = z.object({
  fontSize: z.number().min(6).max(20).default(8),
  bold: z.boolean().default(false),
  italic: z.boolean().default(true),
  color: z.string().max(20).default('')
});

export const cardDesignConfigSchema = z.object({
  layout_style: z.enum(['MODERN_SPLIT', 'CENTERED_CREST', 'CLASSIC_BANNER']).default('MODERN_SPLIT'),
  header_title: z.string().max(120).default(''),
  header_subtitle: z.string().max(120).default('IDENTITY CARD'),
  header_align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('LEFT'),
  header_height_px: z.number().min(36, 'Header height must be at least 36 px').max(120, 'Header height max 120 px').default(54),
  footer_text: z.string().max(120).default('OFFICIAL SMART QR ID · ZERO PII'),
  footer_align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('CENTER'),
  footer_visible: z.boolean().default(true),
  footer_bg_color: z.string().max(20).default(''),
  footer_text_color: hexColorSchema.default('#FFFFFF'),
  card_bg_color: hexColorSchema.default('#FFFFFF'),
  card_bg_image_key: z.string().max(300).nullable().optional().default(null),
  card_bg_opacity: z.number().min(0.1, 'Opacity must be at least 10%').max(1, 'Opacity max 100%').default(0.35),
  back_bg_color: hexColorSchema.default('#FFFFFF'),
  back_bg_image_key: z.string().max(300).nullable().optional().default(null),
  back_bg_opacity: z.number().min(0.1, 'Opacity must be at least 10%').max(1, 'Opacity max 100%').default(0.35),
  header_text_color: hexColorSchema.default('#FFFFFF'),
  body_text_color: hexColorSchema.default('#0F172A'),
  show_logo: z.boolean().default(true),
  photo_shape: z.enum(['SQUARE', 'ROUNDED', 'CIRCLE']).default('ROUNDED'),
  photo_side: z.enum(['FRONT', 'BACK']).default('FRONT'),
  photo_align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('LEFT'),
  photo_vpos: z.enum(['TOP', 'MIDDLE', 'BOTTOM']).default('TOP'),
  qr_position: z.enum(['RIGHT', 'LEFT', 'BOTTOM']).default('RIGHT'),
  qr_side: z.enum(['FRONT', 'BACK']).default('FRONT'),
  qr_vpos: z.enum(['TOP', 'MIDDLE', 'BOTTOM']).default('MIDDLE'),
  qr_label_text: z.string().max(60).default(''),
  front_align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('LEFT'),
  front_field_order: z.array(z.string()).default([]),
  front_field_labels: z.record(z.string()).default({}),
  front_extra_text: z.string().max(200).default(''),
  extra_note_style: cardExtraNoteStyleSchema.default({ fontSize: 8, bold: false, italic: true, color: '' }),
  field_styles: z.record(cardFieldStyleSchema).default({}),
  academic_year: z.string().max(30).default('2026-27'),
  back_title: z.string().max(120).default('Emergency & Return Info'),
  back_header_title: z.string().max(120).default(''),
  back_footer_text: z.string().max(120).default(''),
  back_show_logo: z.boolean().default(false),
  back_align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('LEFT'),
  back_field_order: z.array(z.string()).default([]),
  back_field_labels: z.record(z.string()).default({}),
  back_include_qr: z.boolean().default(false),
  back_qr_position: z.enum(['LEFT', 'RIGHT', 'BOTTOM', 'CENTER']).default('CENTER'),
  back_extra_text: z.string().max(260).default(''),
  campus_address: z.string().max(260).default(''),
  emergency_phone: z.string().max(40).default(''),
  back_instructions: z.string().max(400).default('If found, please return this ID card to the campus office. Do not fold or scratch the QR code.'),
  print_side_default: z.enum(['FRONT', 'BACK', 'BOTH']).default('BOTH'),
  print_mode: z.enum(['duplex_same_sheet', 'separate_sheets', 'side_by_side_same_page']).default('duplex_same_sheet'),
  duplex_alignment: z.enum(['mirror_flip_long_edge', 'mirror_flip_short_edge', 'aligned_no_mirror']).default('mirror_flip_long_edge'),
  include_cut_guides: z.boolean().optional(),
  free_move_enabled: z.boolean().default(false),
  field_positions: z
    .record(
      z.object({
        xPct: z.number().min(0).max(100),
        yPct: z.number().min(0).max(100),
        scale: z.number().min(0.4).max(2).optional()
      })
    )
    .default({})
});

export const srnSpaceModeSchema = z.enum(['REMOVE', 'KEEP_SINGLE', 'DISALLOW']);
export type SrnSpaceMode = z.infer<typeof srnSpaceModeSchema>;

export const textCaseModeSchema = z.enum(['TITLE', 'UPPER', 'LOWER', 'AS_TYPED']);
export type TextCaseMode = z.infer<typeof textCaseModeSchema>;

export const srnFormatRuleSchema = z.object({
  enabled: z.boolean().default(false),
  example: z.string().max(50).default(''),
  pattern: z.string().max(60).default(''),
  space_mode: srnSpaceModeSchema.default('REMOVE'),
  auto_prefix_enabled: z.boolean().default(false),
  prefix: z.string().max(30).default(''),
  pad_digits: z.number().int().min(1).max(10).nullable().default(3)
});
export type SrnFormatRule = z.infer<typeof srnFormatRuleSchema>;

export const normalizationRulesSchema = z.object({
  id_case: z.enum(['UPPER', 'LOWER', 'AS_TYPED']).default('UPPER'),
  name_case: textCaseModeSchema.default('TITLE'),
  class_case: z.enum(['UPPER', 'TITLE', 'AS_TYPED']).default('UPPER'),
  custom_case: textCaseModeSchema.default('TITLE'),
  trim_and_collapse_spaces: z.boolean().default(true),
  strip_phone_symbols: z.boolean().default(true)
});
export type NormalizationRules = z.infer<typeof normalizationRulesSchema>;

export const DEFAULT_SRN_FORMAT: SrnFormatRule = {
  enabled: false,
  example: '',
  pattern: '',
  space_mode: 'REMOVE',
  auto_prefix_enabled: false,
  prefix: '',
  pad_digits: 3
};

export const DEFAULT_NORMALIZATION_RULES: NormalizationRules = {
  id_case: 'UPPER',
  name_case: 'TITLE',
  class_case: 'UPPER',
  custom_case: 'TITLE',
  trim_and_collapse_spaces: true,
  strip_phone_symbols: true
};

export const fieldSpaceModeSchema = z.enum(['COLLAPSE', 'REMOVE', 'KEEP', 'DISALLOW']);
export type FieldSpaceMode = z.infer<typeof fieldSpaceModeSchema>;

export const fieldFormatRuleSchema = z.object({
  text_case: textCaseModeSchema.optional(),
  space_mode: fieldSpaceModeSchema.optional(),
  strip_non_digits_phone: z.boolean().optional(),
  pattern_enabled: z.boolean().optional(),
  example: z.string().max(60).optional(),
  pattern: z.string().max(60).optional(),
  auto_prefix_enabled: z.boolean().optional(),
  prefix: z.string().max(30).optional(),
  pad_digits: z.number().int().min(1).max(10).nullable().optional()
});
export type FieldFormatRule = z.infer<typeof fieldFormatRuleSchema>;

export const cardExcelConfigSchema = z.object({
  columns: z.array(z.string().min(1)).default([]),
  required_columns: z.array(z.string().min(1)).default(['unique_id', 'full_name']),
  include_sample_row: z.boolean().default(true),
  field_rules: z.record(fieldFormatRuleSchema).optional().default({}),
  issue_reasons: z.array(z.string().trim().min(2).max(60)).optional(),
  class_list: z.array(z.string().trim().min(1).max(40)).optional(),
  srn_format: srnFormatRuleSchema.optional().default(DEFAULT_SRN_FORMAT),
  normalization: normalizationRulesSchema.optional().default(DEFAULT_NORMALIZATION_RULES)
});
export type CardExcelConfigInput = z.infer<typeof cardExcelConfigSchema>;

export interface EffectiveFieldRule {
  text_case: TextCaseMode;
  space_mode: FieldSpaceMode;
  strip_non_digits_phone: boolean;
  pattern_enabled: boolean;
  example: string;
  pattern: string;
  auto_prefix_enabled: boolean;
  prefix: string;
  pad_digits: number | null;
}

export function getEffectiveFieldRule(
  columnKey: string,
  excelCfg?: {
    field_rules?: Record<string, Partial<FieldFormatRule>>;
    srn_format?: Partial<SrnFormatRule>;
    normalization?: Partial<NormalizationRules>;
  } | null
): EffectiveFieldRule {
  const saved = excelCfg?.field_rules?.[columnKey] ?? {};
  const legacyFmt = excelCfg?.srn_format;
  const legacyNorm = { ...DEFAULT_NORMALIZATION_RULES, ...(excelCfg?.normalization ?? {}) };

  const isId = columnKey === 'unique_id';
  const isName = columnKey === 'full_name' || columnKey === 'guardian_name';
  const isCode = columnKey === 'class_name' || columnKey === 'section' || columnKey === 'blood_group' || columnKey === 'gender' || columnKey === 'person_type';
  const isPhone = columnKey === 'phone' || columnKey === 'guardian_phone';
  const isUrl = columnKey === 'photo_url';

  const defaultCase: TextCaseMode = isUrl
    ? 'AS_TYPED'
    : isId
      ? legacyNorm.id_case
      : isName
        ? legacyNorm.name_case
        : isCode
          ? legacyNorm.class_case
          : isPhone
            ? 'AS_TYPED'
            : legacyNorm.custom_case;

  const defaultSpace: FieldSpaceMode = isUrl
    ? 'REMOVE'
    : isId
      ? (legacyFmt?.space_mode === 'DISALLOW' ? 'DISALLOW' : legacyFmt?.space_mode === 'KEEP_SINGLE' ? 'COLLAPSE' : 'REMOVE')
      : legacyNorm.trim_and_collapse_spaces
        ? 'COLLAPSE'
        : 'KEEP';

  return {
    text_case: saved.text_case ?? defaultCase,
    space_mode: saved.space_mode ?? defaultSpace,
    strip_non_digits_phone: saved.strip_non_digits_phone ?? (isPhone ? legacyNorm.strip_phone_symbols : false),
    pattern_enabled: saved.pattern_enabled ?? (isId ? Boolean(legacyFmt?.enabled) : false),
    example: saved.example ?? (isId ? (legacyFmt?.example ?? '') : ''),
    pattern: saved.pattern ?? (isId ? (legacyFmt?.pattern ?? '') : ''),
    auto_prefix_enabled: saved.auto_prefix_enabled ?? (isId ? Boolean(legacyFmt?.auto_prefix_enabled) : false),
    prefix: saved.prefix ?? (isId ? (legacyFmt?.prefix ?? '') : ''),
    pad_digits: saved.pad_digits !== undefined ? saved.pad_digits : (isId ? (legacyFmt?.pad_digits ?? 3) : 3)
  };
}

/** Human-readable 1-line summary badge for any Excel column's rule. */
export function summarizeFieldRule(columnKey: string, rule: EffectiveFieldRule): string {
  if (columnKey === 'photo_url') return 'URL preserved';
  if (columnKey === 'date_of_birth') return 'Auto YYYY-MM-DD';
  const parts: string[] = [];
  if (rule.strip_non_digits_phone) {
    parts.push('Digits & +');
  } else {
    if (rule.text_case === 'UPPER') parts.push('UPPER');
    else if (rule.text_case === 'TITLE') parts.push('Title Case');
    else if (rule.text_case === 'LOWER') parts.push('lower');
    if (rule.space_mode === 'REMOVE') parts.push('No spaces');
    else if (rule.space_mode === 'DISALLOW') parts.push('Reject spaces');
    else if (rule.space_mode === 'COLLAPSE') parts.push('Clean spaces');
  }
  if (rule.pattern_enabled && (rule.example || rule.pattern)) {
    parts.push(`Format: ${rule.example || rule.pattern}`);
  }
  if (rule.auto_prefix_enabled && rule.prefix) {
    parts.push(`Prefix: ${rule.prefix}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'As typed';
}

/** Normalizes and validates ANY column value (ID, name, class, phone, or custom column) using field_rules. */
export function applyFieldRule(
  columnKey: string,
  rawInput: string | null | undefined,
  excelCfg?: {
    field_rules?: Record<string, Partial<FieldFormatRule>>;
    srn_format?: Partial<SrnFormatRule>;
    normalization?: Partial<NormalizationRules>;
  } | null,
  fieldLabel?: string
): NormalizedSrnResult {
  const raw = String(rawInput ?? '').trim();
  if (!raw) {
    return { raw: '', value: '', valid: true, transformed: false, notes: [] };
  }

  const rule = getEffectiveFieldRule(columnKey, excelCfg);
  const label = fieldLabel ?? columnKey;
  const notes: string[] = [];
  let value = raw;

  if (columnKey === 'photo_url') {
    return { raw, value: raw, valid: true, transformed: value !== String(rawInput ?? ''), notes };
  }

  if (rule.strip_non_digits_phone) {
    const cleaned = normalizePhoneValue(value, true);
    if (cleaned !== value) notes.push('Cleaned phone symbols');
    value = cleaned;
  } else {
    if (/\s/.test(value)) {
      if (rule.space_mode === 'DISALLOW') {
        return {
          raw,
          value,
          valid: false,
          reason: `Spaces are not allowed in ${label} ("${raw}")`,
          transformed: false,
          notes
        };
      }
      if (rule.space_mode === 'REMOVE') {
        value = value.replace(/\s+/g, '');
        notes.push('Removed spaces');
      } else if (rule.space_mode === 'COLLAPSE') {
        const collapsed = value.replace(/\s+/g, ' ');
        if (collapsed !== value) notes.push('Cleaned extra spaces');
        value = collapsed;
      }
    }

    if (columnKey === 'blood_group') {
      const bg = value.replace(/\s+/g, '').toUpperCase().replace(/VE$/, '');
      if (bg !== value) notes.push('Standardized blood group');
      value = bg;
    } else {
      // Optional short-code prefix expansion (e.g. "70" -> "02FE23BCS070" or "4" -> "ROUTE-04")
      if (rule.pattern_enabled && rule.auto_prefix_enabled && rule.prefix.trim() && /^\d+$/.test(value)) {
        let cleanPrefix = rule.prefix.trim();
        if (rule.space_mode === 'REMOVE') cleanPrefix = cleanPrefix.replace(/\s+/g, '');
        if (rule.text_case === 'UPPER') cleanPrefix = cleanPrefix.toUpperCase();
        else if (rule.text_case === 'LOWER') cleanPrefix = cleanPrefix.toLowerCase();
        const padLen = rule.pad_digits ?? 0;
        const digits = padLen > 0 ? value.padStart(padLen, '0') : value;
        value = `${cleanPrefix}${digits}`;
        notes.push(`Added prefix ${cleanPrefix}${padLen > 0 ? ` (${padLen} digits)` : ''}`);
      }

      const cased = normalizeTextValue(value, rule.text_case, false);
      if (cased !== value) {
        notes.push(
          rule.text_case === 'UPPER'
            ? 'UPPERCASE'
            : rule.text_case === 'LOWER'
              ? 'lowercase'
              : 'Title Case'
        );
        value = cased;
      }
    }
  }

  // Base safety check for unique_id (must stay QR-safe)
  if (columnKey === 'unique_id') {
    const baseRe = rule.space_mode === 'REMOVE' || rule.space_mode === 'DISALLOW'
      ? /^[A-Za-z0-9_-]{2,50}$/
      : /^[A-Za-z0-9_ -]{2,50}$/;
    if (!baseRe.test(value)) {
      return {
        raw,
        value,
        valid: false,
        reason: `Invalid ${label} "${value}". Use 2–50 letters, numbers, - or _${rule.space_mode === 'COLLAPSE' || rule.space_mode === 'KEEP' ? ' (spaces ok)' : ''}.`,
        transformed: value !== raw,
        notes
      };
    }
  }

  // Optional pattern check for ANY field
  if (rule.pattern_enabled && rule.pattern.trim()) {
    const re = compileSrnMask(rule.pattern);
    if (!re.test(value)) {
      const exHint = rule.example.trim() ? ` like "${rule.example.trim()}"` : '';
      return {
        raw,
        value,
        valid: false,
        reason: `${label} "${value}" must match format${exHint}`,
        transformed: value !== raw,
        notes
      };
    }
  }

  return { raw, value, valid: true, transformed: value !== raw, notes };
}

/** Converts an example like "02FE23BCS127" -> "##AA##AAA###" (digits -> #, letters -> A, literal separators kept). */
export function deriveSrnPatternFromExample(example: string, spaceMode: SrnSpaceMode = 'REMOVE'): string {
  const cleaned = spaceMode === 'REMOVE' ? example.replace(/\s+/g, '') : example.trim().replace(/\s+/g, ' ');
  return cleaned
    .replace(/[0-9]/g, '#')
    .replace(/[A-Za-z]/g, 'A');
}

/** Extracts trailing digits count and prefix from an example like "02FE23BCS127" -> { prefix: "02FE23BCS", digits: 3 }. */
export function extractPrefixAndDigits(example: string, spaceMode: SrnSpaceMode = 'REMOVE'): { prefix: string; digits: number } | null {
  const cleaned = spaceMode === 'REMOVE' ? example.replace(/\s+/g, '') : example.trim().replace(/\s+/g, ' ');
  const m = /^(.*?)(\d+)$/.exec(cleaned);
  if (!m || !m[1]) return null;
  return { prefix: m[1].toUpperCase(), digits: m[2].length };
}

/** Safely compiles a human-friendly SRN mask (#=digit, A=letter, *=alphanumeric, other=literal) into a RegExp. */
export function compileSrnMask(pattern: string): RegExp {
  const trimmed = pattern.trim();
  let expr = '^';
  for (const ch of trimmed) {
    if (ch === '#') expr += '[0-9]';
    else if (ch === 'A') expr += '[A-Za-z]';
    else if (ch === '*') expr += '[A-Za-z0-9]';
    else expr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  expr += '$';
  return new RegExp(expr, 'i');
}

/** Applies smart casing & whitespace cleanup to any text cell. */
export function normalizeTextValue(
  raw: string | null | undefined,
  mode: TextCaseMode = 'TITLE',
  collapseSpaces = true
): string {
  if (!raw) return '';
  let s = String(raw).trim();
  if (collapseSpaces) s = s.replace(/\s+/g, ' ');
  if (!s) return '';
  if (mode === 'UPPER') return s.toUpperCase();
  if (mode === 'LOWER') return s.toLowerCase();
  if (mode === 'AS_TYPED') return s;
  // TITLE case: respects spaces, hyphens, apostrophes, dots (e.g. "aARAv shARMA" -> "Aarav Sharma", "o'connor" -> "O'Connor")
  return s
    .toLowerCase()
    .replace(/(^|[\s\-'./(])([a-z])/g, (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

/** Normalizes phone numbers by trimming and optionally keeping only digits and leading '+'. */
export function normalizePhoneValue(raw: string | null | undefined, stripSymbols = true): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!stripSymbols) return trimmed;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D+/g, '');
  return digits ? (hasPlus ? `+${digits}` : digits) : trimmed;
}

export interface NormalizedSrnResult {
  raw: string;
  value: string;
  valid: boolean;
  reason?: string;
  transformed: boolean;
  notes: string[];
}

/** Normalizes & validates an SRN / Unique ID against Admin's excel_config rules. */
export function normalizeAndValidateSrn(
  rawInput: string | null | undefined,
  excelCfg?: { srn_format?: Partial<SrnFormatRule>; normalization?: Partial<NormalizationRules> } | null
): NormalizedSrnResult {
  const raw = String(rawInput ?? '').trim();
  if (!raw) {
    return { raw: '', value: '', valid: false, reason: 'Missing required ID / SRN', transformed: false, notes: [] };
  }

  const fmt: SrnFormatRule = { ...DEFAULT_SRN_FORMAT, ...(excelCfg?.srn_format ?? {}) };
  const norm: NormalizationRules = { ...DEFAULT_NORMALIZATION_RULES, ...(excelCfg?.normalization ?? {}) };
  const notes: string[] = [];

  let value = raw;

  // 1. Space handling
  if (/\s/.test(value)) {
    if (fmt.space_mode === 'DISALLOW') {
      return {
        raw,
        value,
        valid: false,
        reason: `Spaces are not allowed in SRN / ID ("${raw}")`,
        transformed: false,
        notes
      };
    }
    if (fmt.space_mode === 'REMOVE') {
      value = value.replace(/\s+/g, '');
      notes.push('Removed spaces');
    } else {
      const collapsed = value.replace(/\s+/g, ' ');
      if (collapsed !== value) notes.push('Collapsed extra spaces');
      value = collapsed;
    }
  }

  // 2. Short roll number auto-prefix (e.g. "70" or "070" -> "02FE23BCS070")
  if (fmt.enabled && fmt.auto_prefix_enabled && fmt.prefix.trim() && /^\d+$/.test(value)) {
    let cleanPrefix = fmt.prefix.trim();
    if (fmt.space_mode === 'REMOVE') cleanPrefix = cleanPrefix.replace(/\s+/g, '');
    else cleanPrefix = cleanPrefix.replace(/\s+/g, ' ');
    if (norm.id_case === 'UPPER') cleanPrefix = cleanPrefix.toUpperCase();
    else if (norm.id_case === 'LOWER') cleanPrefix = cleanPrefix.toLowerCase();

    const padLen = fmt.pad_digits ?? 0;
    const paddedDigits = padLen > 0 ? value.padStart(padLen, '0') : value;
    value = `${cleanPrefix}${paddedDigits}`;
    notes.push(`Added prefix ${cleanPrefix}${padLen > 0 ? ` (padded to ${padLen} digits)` : ''}`);
  }

  // 3. Casing
  if (norm.id_case === 'UPPER' && value !== value.toUpperCase()) {
    value = value.toUpperCase();
    notes.push('Converted to UPPERCASE');
  } else if (norm.id_case === 'LOWER' && value !== value.toLowerCase()) {
    value = value.toLowerCase();
    notes.push('Converted to lowercase');
  }

  // 4. Base character & length validation
  const baseRe = fmt.space_mode === 'KEEP_SINGLE' ? /^[A-Za-z0-9_ -]{2,50}$/ : /^[A-Za-z0-9_-]{2,50}$/;
  if (!baseRe.test(value)) {
    return {
      raw,
      value,
      valid: false,
      reason:
        fmt.space_mode === 'KEEP_SINGLE'
          ? `Invalid ID "${value}". Use 2–50 letters, numbers, -, _, or single spaces.`
          : `Invalid ID "${value}". Use 2–50 letters, numbers, - or _ only.`,
      transformed: value !== raw,
      notes
    };
  }

  // 5. Custom SRN Pattern Mask check (when enabled)
  if (fmt.enabled && fmt.pattern.trim()) {
    const maskRe = compileSrnMask(fmt.pattern);
    if (!maskRe.test(value)) {
      const exHint = fmt.example.trim() ? ` like "${fmt.example.trim()}"` : '';
      return {
        raw,
        value,
        valid: false,
        reason: `ID "${value}" does not match required format${exHint} (pattern: ${fmt.pattern.trim()})`,
        transformed: value !== raw,
        notes
      };
    }
  }

  return { raw, value, valid: true, transformed: value !== raw, notes };
}

/** Normalizes all standard & custom person fields using Admin's excel_config normalization rules. */
export function normalizePersonTextFields<
  T extends {
    full_name?: string | null;
    class_name?: string | null;
    section?: string | null;
    blood_group?: string | null;
    phone?: string | null;
    guardian_name?: string | null;
    guardian_phone?: string | null;
    photo_url?: string | null;
  }
>(fields: T, excelCfg?: { normalization?: Partial<NormalizationRules> } | null): T {
  const norm: NormalizationRules = { ...DEFAULT_NORMALIZATION_RULES, ...(excelCfg?.normalization ?? {}) };
  const c = norm.trim_and_collapse_spaces;
  const out = { ...fields };

  if (typeof out.full_name === 'string') {
    out.full_name = normalizeTextValue(out.full_name, norm.name_case, c) as T['full_name'];
  }
  if (typeof out.guardian_name === 'string') {
    out.guardian_name = (normalizeTextValue(out.guardian_name, norm.name_case, c) || null) as T['guardian_name'];
  }
  if (typeof out.class_name === 'string') {
    out.class_name = (normalizeTextValue(out.class_name, norm.class_case, c) || null) as T['class_name'];
  }
  if (typeof out.section === 'string') {
    out.section = (normalizeTextValue(out.section, norm.class_case, c) || null) as T['section'];
  }
  if (typeof out.blood_group === 'string') {
    // Strip internal spaces inside blood group like "o +ve" -> "O+"
    const bg = out.blood_group.trim().replace(/\s+/g, '').toUpperCase().replace(/VE$/, '');
    out.blood_group = (bg || null) as T['blood_group'];
  }
  if (typeof out.phone === 'string') {
    out.phone = (normalizePhoneValue(out.phone, norm.strip_phone_symbols) || null) as T['phone'];
  }
  if (typeof out.guardian_phone === 'string') {
    out.guardian_phone = (normalizePhoneValue(out.guardian_phone, norm.strip_phone_symbols) || null) as T['guardian_phone'];
  }
  if (typeof out.photo_url === 'string') {
    // Never alter URL casing!
    out.photo_url = (out.photo_url.trim() || null) as T['photo_url'];
  }
  return out;
}

export const cardTemplateUpdateSchema = z.object({
  name: z.string().trim().min(2).max(100).default('Default ID Card'),
  card_category: z.enum(['STUDENT', 'STAFF', 'QR_ID']).default('STUDENT'),
  orientation: z.enum(['HORIZONTAL', 'VERTICAL']).default('HORIZONTAL'),
  card_size: z.enum(['CR80', 'A7', 'CUSTOM']).default('CR80'),
  width_mm: z.number().min(40).max(210).default(85.6),
  height_mm: z.number().min(40).max(297).default(54),
  include_back: z.boolean().default(true),
  show_fields: z.array(z.string()).min(1),
  back_fields: z.array(z.string()).default(['institution_address', 'emergency_phone', 'instructions']),
  primary_color: hexColorSchema.default('#0F2747'),
  accent_color: hexColorSchema.default('#0D9488'),
  qr_size_mm: z.number().min(25, 'QR code must be at least 25 mm (2.5 cm × 2.5 cm)').max(60).default(26),
  quiet_zone_modules: z.number().min(4, 'Quiet zone must be at least 4 modules').max(10).default(4),
  show_cut_lines: z.boolean().default(true),
  show_scissors_icon: z.boolean().default(true),
  print_note: z.string().max(300).default('Matte lamination recommended to reduce scanner glare. Keep white border intact.'),
  design_config: cardDesignConfigSchema.optional(),
  excel_config: cardExcelConfigSchema.optional()
});

export const issuePermanentCardSchema = z.object({
  person_id: z.string().uuid(),
  reason: z.string().trim().min(2, 'Select or enter a reason').max(60).default('First-Time Issue'),
  notes: z.string().max(250).optional()
});

export const issueTempPassesSchema = z.object({
  institution_id: z.string().uuid(),
  count: z.number().int().min(1).max(100),
  person_id: z.string().uuid().optional().nullable(),
  reason: z.string().trim().min(2, 'Select or enter a reason').max(60).default('Forgotten Card'),
  valid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  valid_time: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).optional(),
  timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
  max_scans: z.number().int().min(1).max(20).default(2),
  is_given: z.boolean().default(true),
  return_required: z.boolean().default(true),
  notes: z.string().max(250).optional()
});

/** Builds an exact UTC Date from a wall-clock YYYY-MM-DD, optional HH:MM (24h), and JS getTimezoneOffset(). */
export function buildPassExpiryIso(
  validDate: string,
  validTimeHHMM?: string | null,
  tzOffsetMinutes?: number | null
): string {
  const [y, m, d] = validDate.split('-').map(Number);
  const [hh, mm] = validTimeHHMM && /^([01]\d|2[0-3]):([0-5]\d)$/.test(validTimeHHMM)
    ? validTimeHHMM.split(':').map(Number)
    : [23, 59];
  const offsetMin = typeof tzOffsetMinutes === 'number' && Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0;
  const utcMs = Date.UTC(y, m - 1, d, hh, mm, 59) + offsetMin * 60_000;
  return new Date(utcMs).toISOString();
}
