export interface PermissionDefinition {
  module: string;
  action: string;
  description: string;
}

export const PERMISSION_CATALOG: PermissionDefinition[] = [
  // Institutions & Branding
  { module: 'institutions', action: 'read', description: 'View institutions/units' },
  { module: 'institutions', action: 'create', description: 'Create new institutions/units' },
  { module: 'institutions', action: 'update', description: 'Update institution details and geofence' },
  { module: 'branding', action: 'read', description: 'View institution branding' },
  { module: 'branding', action: 'update', description: 'Update institution logo and theme colours' },

  // Student & Staff Admissions
  { module: 'admissions', action: 'read', description: 'View admitted students and roster' },
  { module: 'admissions', action: 'create', description: 'Admit students/staff and bulk import roster' },
  { module: 'admissions', action: 'edit', description: 'Edit admission details and form/Excel setup' },
  { module: 'admissions', action: 'delete', description: 'Remove or deactivate admitted records' },

  // Settings, Timings & Event Calendar
  { module: 'settings', action: 'read', description: 'View timings, rules, and holiday calendar' },
  { module: 'settings', action: 'update', description: 'Update timings, rules, and holiday calendar' },
  { module: 'settings', action: 'history', description: 'View version history of rules' },
  { module: 'events', action: 'read', description: 'View campus event and holiday calendar' },
  { module: 'events', action: 'manage', description: 'Create, edit, auto-fill, and delete calendar events' },

  // Roles, Users & Routing
  { module: 'roles', action: 'read', description: 'View roles and permission matrices' },
  { module: 'roles', action: 'manage', description: 'Create, edit, delete roles and permissions' },
  { module: 'users', action: 'read', description: 'View users and profiles' },
  { module: 'users', action: 'manage', description: 'Create, edit, deactivate users and assign roles' },
  { module: 'users', action: 'reset_password', description: 'Initiate password resets for users' },
  { module: 'routing', action: 'read', description: 'View approval and alert routing rules' },
  { module: 'routing', action: 'manage', description: 'Configure approval, alert, and backup routing' },

  // Custom fields & DPDP consents
  { module: 'custom_fields', action: 'read', description: 'View custom student/staff field schema' },
  { module: 'custom_fields', action: 'manage', description: 'Configure student/staff personal-detail fields' },
  { module: 'consents', action: 'read', description: 'View DPDP consent records' },
  { module: 'consents', action: 'manage', description: 'Record or withdraw consent entries' },

  // Billing & Plans
  { module: 'billing', action: 'read', description: 'View current plan, usage, and expiry' },
  { module: 'billing', action: 'upgrade', description: 'Initiate plan purchase or upgrade' },

  // Audit & Devices
  { module: 'audit', action: 'read', description: 'View append-only tenant audit logs' },
  { module: 'devices', action: 'read', description: 'View registered devices and settings age' },
  { module: 'devices', action: 'manage', description: 'Register, revoke, wipe devices and unlock kiosk' },

  // Module 2+ placeholders (registered in catalog now so role builder can assign them cleanly)
  { module: 'cards', action: 'read', description: 'View ID cards and QR metadata' },
  { module: 'cards', action: 'design', description: 'Design and customize ID card & QR templates' },
  { module: 'cards', action: 'issue', description: 'Issue, reissue, or export ID cards' },
  { module: 'cards', action: 'temp_issue', description: 'Issue temporary one-day QR passes' },
  { module: 'cards', action: 'delete', description: 'Delete or deactivate ID cards and templates' },
  { module: 'scanner', action: 'gate_entry', description: 'Use scanner in Gate Entry mode' },
  { module: 'scanner', action: 'gate_exit', description: 'Use scanner in Gate Exit mode' },
  { module: 'scanner', action: 'mess', description: 'Use scanner in Mess mode' },
  { module: 'scanner', action: 'canteen', description: 'Use scanner in Canteen mode' },
  { module: 'scanner', action: 'bus', description: 'Use scanner in Bus mode' },
  { module: 'scanner', action: 'exceptions_review', description: 'Review offline sync conflicts & clock skew' },
  { module: 'transport', action: 'read', description: 'View bus routes, live GPS map, and boarding logs' },
  { module: 'transport', action: 'operate', description: 'Broadcast assigned bus GPS, mark delays & scan boardings' },
  { module: 'transport', action: 'manage', description: 'Create bus routes and bind Bus Drivers & GPS hardware' },
  { module: 'wallet', action: 'oversight', description: 'Configure student canteen daily limits & force PIN resets' },
  { module: 'mess', action: 'manage', description: 'Configure flexible mess meal plans & slot caps' },
  { module: 'passes', action: 'read', description: 'View gate pass requests and approval status' },
  { module: 'passes', action: 'request', description: 'Request gate pass or half-day pass' },
  { module: 'passes', action: 'approve_class', description: 'Approve class-level gate pass' },
  { module: 'passes', action: 'approve_final', description: 'Approve final gate pass exit' },
  { module: 'passes', action: 'forgotten_issue', description: 'Handle forgotten/lost/damaged card lookup' },
  { module: 'passes', action: 'delete', description: 'Delete or cancel gate pass records' },
  { module: 'attendance', action: 'mark', description: 'Mark and confirm class attendance roll' },
  { module: 'attendance', action: 'unlock', description: 'Approve edits to locked class rolls' },
  { module: 'attendance', action: 'read', description: 'View attendance records and summaries' },
  { module: 'attendance', action: 'delete', description: 'Delete or reset draft attendance rolls' },
  { module: 'leave', action: 'read', description: 'View staff leave and substitute coverage list' },
  { module: 'leave', action: 'request', description: 'Apply for staff leave or half-day' },
  { module: 'leave', action: 'approve', description: 'Approve staff leave requests' },
  { module: 'leave', action: 'substitute_assign', description: 'Assign substitute teacher access' },
  { module: 'leave', action: 'delete', description: 'Delete staff leave records' },
  { module: 'availability', action: 'toggle', description: 'Mark self unavailable for backup routing' },
  { module: 'notices', action: 'read', description: 'View notices and college issues' },
  { module: 'notices', action: 'send', description: 'Send notices to parents/staff' },
  { module: 'reports', action: 'read', description: 'View weekly, monthly, yearly reports' },
  { module: 'reports', action: 'export', description: 'Export reports as PDF, Excel, or CSV' },
  { module: 'exports', action: 'sats_kseab', description: 'Generate configurable SATS/KSEAB export' },
  { module: 'govt_portal', action: 'manage', description: 'Configure UDISE / SATS / KSEAB government portal settings' }
];

export const permKey = (module: string, action: string): string => `${module}.${action}`;

export const ALL_SCREENS = [
  { key: 'admin.dashboard', label: 'Admin Dashboard', platform: 'BOTH' },
  { key: 'staff.list', label: 'Staff List (Teaching & Non-Teaching)', platform: 'BOTH' },
  { key: 'leave.manage', label: 'Leave & Substitution', platform: 'BOTH' },
  { key: 'attendance.roll', label: 'Attendance & Student Leave', platform: 'BOTH' },
  { key: 'admin.institutions', label: 'Institutions / Units', platform: 'WEB' },
  { key: 'admin.settings.timings_rules', label: 'Timings & Rules', platform: 'BOTH' },
  { key: 'admin.settings.events', label: 'Event Calendar', platform: 'BOTH' },
  { key: 'admin.settings.payment', label: 'Payment & Email Setup', platform: 'WEB' },
  { key: 'admin.branding', label: 'Branding & Preview', platform: 'WEB' },
  { key: 'admin.roles', label: 'Role Builder', platform: 'WEB' },
  { key: 'admin.users', label: 'Users & Password Resets', platform: 'WEB' },
  { key: 'admin.admissions', label: 'Student Admissions & Roster', platform: 'BOTH' },
  { key: 'admin.routing', label: 'Approval & Alert Routing', platform: 'WEB' },
  { key: 'admin.custom_fields', label: 'Custom Student/Staff Fields', platform: 'WEB' },
  { key: 'admin.plans', label: 'Plans & Billing', platform: 'WEB' },
  { key: 'admin.audit', label: 'Audit Logs', platform: 'WEB' },
  { key: 'scanner.main', label: 'QR Scanner / Guard Kiosk', platform: 'BOTH' },
  { key: 'cards.designer', label: 'ID Cards & QR Designer', platform: 'BOTH' },
  { key: 'wallet.manage', label: 'm-Wallet, Mess & Canteen', platform: 'BOTH' },
  { key: 'transport.home', label: 'Bus & Transport', platform: 'BOTH' },
  { key: 'reports.hub', label: 'Notices & Reports', platform: 'BOTH' },
  { key: 'parent.home', label: 'Parent & Student Portal', platform: 'BOTH' }
] as const;

export const UNIT_TYPES = [
  'SCHOOL',
  'PU_COLLEGE',
  'HOSTEL_DAY',
  'HOSTEL_RESIDENTIAL',
  'CANTEEN',
  'MESS',
  'OTHER'
] as const;

export const ALERT_TYPES = [
  'REPEAT_SCAN_ABUSE',
  'ENTERED_MISSING_IN_CLASS',
  'FACULTY_WEEKLY_ABSENCE',
  'FACULTY_WEEKLY_LATE',
  'LOW_WALLET_BALANCE',
  'FORGOTTEN_CARD',
  'TEMP_PASS_ISSUED',
  'GATE_PASS_REQUESTED',
  'BUS_DELAY',
  'PLAN_EXPIRY_WARNING',
  'SYNC_CONFLICT_EXCEPTION'
] as const;

export const WORKFLOW_TYPES = [
  'GATE_PASS_CLASS',
  'GATE_PASS_FINAL',
  'GATE_PASS_EMERGENCY',
  'STAFF_LEAVE',
  'HALF_DAY_LEAVE',
  'ATTENDANCE_UNLOCK',
  'TEMP_CARD_ISSUE'
] as const;

export const FIXED_SCAN_COLORS = {
  valid: '#16A34A',
  late: '#EA580C',
  blocked: '#DC2626',
  damaged: '#16A34A',
  repeatAbuse: '#991B1B'
} as const;

export const RESERVED_SLUGS = [
  'super',
  'admin',
  'login',
  'logout',
  'signup',
  'register',
  'forgot-password',
  'reset-password',
  'api',
  'ws',
  'assets',
  'static',
  'public',
  'health',
  'docs',
  'favicon',
  'robots',
  'sitemap',
  'w',
  'app',
  'dashboard',
  'settings',
  'plans',
  'billing',
  'support',
  'status',
  'terms',
  'privacy'
] as const;

const RESERVED_SET = new Set<string>(RESERVED_SLUGS);

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SET.has(slug.trim().toLowerCase());
}

export function generateSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function validateWorkspaceSlug(slug: string): { valid: boolean; message?: string } {
  const clean = slug.trim().toLowerCase();
  if (clean.length < 2) return { valid: false, message: 'Workspace slug must be at least 2 characters.' };
  if (clean.length > 60) return { valid: false, message: 'Workspace slug must be 60 characters or fewer.' };
  if (!SLUG_REGEX.test(clean)) {
    return {
      valid: false,
      message: 'Workspace slug must be lowercase kebab-case (letters, numbers, single hyphens, e.g. nmc-campus).'
    };
  }
  if (isReservedSlug(clean)) {
    return { valid: false, message: `"${clean}" is a reserved route name. Please choose another workspace slug.` };
  }
  return { valid: true };
}

// ==========================================
// SUBSCRIPTION, PRODUCT SKU, ADD-ONS & MODULES
// ==========================================
export const SUBSCRIPTION_STATUS_OPTIONS = [
  { value: 'TRIAL', label: 'Trial' },
  { value: 'PENDING', label: 'Awaiting Client Payment (Lock Login Until Paid)' },
  { value: 'ACTIVE', label: 'Active (Live)' },
  { value: 'GRACE', label: 'Grace Period' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'CANCELLED', label: 'Cancelled' }
] as const;

export const BILLING_CYCLE_OPTIONS = [
  { value: 'MONTHLY', label: 'Monthly', defaultDays: 30 },
  { value: 'QUARTERLY', label: 'Quarterly', defaultDays: 90 },
  { value: 'YEARLY', label: 'Yearly', defaultDays: 365 },
  { value: 'CUSTOM', label: 'Custom', defaultDays: 365 }
] as const;

export const SUBSCRIPTION_REMINDER_OPTIONS = [
  { days: 60, label: '2 months before · 60 days before the end date' },
  { days: 45, label: '45 days before · 45 days before the end date' },
  { days: 30, label: '1 month before · 30 days before the end date' },
  { days: 21, label: '3 weeks before · 21 days before the end date' },
  { days: 14, label: '2 weeks before · 14 days before the end date' }
] as const;

export const DEFAULT_REMINDER_DAYS = [60, 45, 30, 21, 14] as const;

export type ProductSku = 'ATTENDANCE_ONLY' | 'HOSTEL_MESS_ONLY' | 'FULL_CAMPUS';

export const ORG_MODULE_PAGES = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'timings_rules', label: 'Timings & Rules' },
  { key: 'institutions', label: 'Institutions / Units' },
  { key: 'branding', label: 'Branding & Preview' },
  { key: 'roles', label: 'Role Builder' },
  { key: 'users', label: 'Users & Resets' },
  { key: 'routing', label: 'Approval & Alerts' },
  { key: 'custom_fields', label: 'Custom Fields & DPDP' },
  { key: 'plans', label: 'Plans & Billing' },
  { key: 'payment_settings', label: 'Payment & Email Setup' },
  { key: 'audit', label: 'Audit Logs' },
  { key: 'scanner', label: 'QR Scanner' },
  { key: 'attendance', label: 'Class Attendance' },
  { key: 'passes', label: 'Gate & Temp Passes' },
  { key: 'mess_canteen', label: 'Hostel, Mess & Canteen' },
  { key: 'transport', label: 'Bus & Transport' },
  { key: 'reports', label: 'Notices & Reports' }
] as const;

export const PRODUCT_SKU_OPTIONS: Array<{
  key: ProductSku;
  label: string;
  description: string;
  coreProfile: string;
  lockedModules: string[];
}> = [
  {
    key: 'ATTENDANCE_ONLY',
    label: 'Attendance Only',
    description:
      'Schools & PU Colleges: Gate QR entry/exit scans, student admissions, classroom roll calls, gate passes, leaves, custom fields & notices (Hostel/Mess & m-Wallet stay off).',
    coreProfile: 'Academic Campus (Gate Scans + Admissions + Class Roll + Gate Passes + Reports)',
    lockedModules: [
      'dashboard',
      'timings_rules',
      'institutions',
      'branding',
      'roles',
      'users',
      'payment_settings',
      'scanner',
      'attendance',
      'passes',
      'reports'
    ]
  },
  {
    key: 'HOSTEL_MESS_ONLY',
    label: 'Hostel, Mess & m-Wallet Only',
    description:
      'Residential hostels, PGs, dining halls & canteens: Curfew check-in/out, meal plans, Student ID QR + PIN m-Wallet POS, parent gateway top-ups & vendor settlements.',
    coreProfile: 'Residential & Dining (Hostel Curfew + Meal Plans + m-Wallet POS + Parent Top-Ups)',
    lockedModules: [
      'dashboard',
      'institutions',
      'branding',
      'roles',
      'users',
      'payment_settings',
      'scanner',
      'mess_canteen',
      'reports'
    ]
  },
  {
    key: 'FULL_CAMPUS',
    label: 'Full Campus Suite (Attendance + Hostel/Mess/Wallet + Bus & Transport GPS)',
    description:
      'Complete campus suite: Gate & Classroom Attendance, Student Admissions, ID Card Designer, Gate Passes, m-Wallet POS, Bus & Transport Live GPS & Boarding Scans, Dynamic Role Builder, Approval Routing, Plans & Audit Logs.',
    coreProfile: 'Full Campus (Attendance + Admissions + Hostel/Mess/m-Wallet + Bus & Transport GPS + Reports)',
    lockedModules: [
      'dashboard',
      'timings_rules',
      'institutions',
      'branding',
      'roles',
      'users',
      'payment_settings',
      'scanner',
      'attendance',
      'passes',
      'mess_canteen',
      'transport',
      'reports',
      'routing',
      'custom_fields',
      'plans',
      'audit'
    ]
  }
];

export const ADDON_PACK_OPTIONS = [
  {
    key: 'sms',
    label: 'Enable SMS',
    description: 'OTP codes, entry/exit & delay alerts via SMS gateway.'
  },
  {
    key: 'whatsapp',
    label: 'Enable WhatsApp',
    description: 'Parent alerts, gate pass approvals & reminders on WhatsApp.'
  },
  {
    key: 'email_smtp',
    label: 'Built-In Email / SMTP (₹0 Included Default)',
    description: 'Free default across all plans: outbound login credentials, First-Login Codes, password resets, wallet receipts & reports via org or platform SMTP.'
  },
  {
    key: 'parent_push',
    label: 'Parent Live Push',
    description: 'Instant mobile app push notifications on every scan event.'
  },
  {
    key: 'offline_kiosk',
    label: 'Offline Kiosk Sync',
    description: 'Resilient local scan queue for low-connectivity campus gates.'
  }
] as const;

export type AddonPackKey = (typeof ADDON_PACK_OPTIONS)[number]['key'];

export const DEFAULT_ADDON_PACKS: Record<AddonPackKey, boolean> = {
  sms: false,
  whatsapp: false,
  email_smtp: true,
  parent_push: true,
  offline_kiosk: true
};

export function resolveLockedModules(sku: ProductSku): string[] {
  return PRODUCT_SKU_OPTIONS.find((s) => s.key === sku)?.lockedModules ?? PRODUCT_SKU_OPTIONS[2].lockedModules;
}

export function enforceSkuModules(sku: ProductSku, selectedPages: string[]): string[] {
  const locked = resolveLockedModules(sku);
  const validKeys = new Set<string>(ORG_MODULE_PAGES.map((m) => m.key));
  const merged = new Set<string>(locked);
  for (const k of selectedPages) {
    if (validKeys.has(k)) merged.add(k);
  }
  return ORG_MODULE_PAGES.map((m) => m.key).filter((k) => merged.has(k));
}

// ==========================================
// MODULE 2: ID CARDS, QR & A4 SHEET CALCULATOR
// ==========================================
export const CARD_CATEGORIES = ['STUDENT', 'STAFF', 'QR_ID'] as const;
export type CardCategory = (typeof CARD_CATEGORIES)[number];

export const CARD_CATEGORY_META: Record<CardCategory, { label: string; shortLabel: string; ec: 'H' | 'Q'; defaultSubtitle: string }> = {
  STUDENT: { label: 'Student ID Card', shortLabel: 'Student', ec: 'H', defaultSubtitle: 'STUDENT IDENTITY CARD' },
  STAFF: { label: 'Staff / Faculty ID Card', shortLabel: 'Staff', ec: 'H', defaultSubtitle: 'STAFF / FACULTY ID CARD' },
  QR_ID: { label: 'QR / Temp Pass Card', shortLabel: 'QR ID / Temp', ec: 'Q', defaultSubtitle: 'TEMPORARY QR PASS' }
};

export const CARD_FRONT_FIELD_OPTIONS = [
  { key: 'photo', label: 'Student / Staff Photo' },
  { key: 'full_name', label: 'Full Name' },
  { key: 'unique_id', label: 'Unique ID / SRN' },
  { key: 'person_type', label: 'Role Type (Student/Staff)' },
  { key: 'class_section', label: 'Class & Section' },
  { key: 'blood_group', label: 'Blood Group' },
  { key: 'phone', label: 'Phone / Mobile' },
  { key: 'guardian_name', label: 'Parent / Guardian Name' },
  { key: 'guardian_phone', label: 'Parent / Emergency Phone' },
  { key: 'valid_until', label: 'Valid Until / Academic Year' },
  { key: 'qr', label: 'Signed QR Code (Locked On)' }
] as const;

export const CARD_QR_FRONT_FIELD_OPTIONS = [
  { key: 'pass_code', label: 'Pass Code / ID' },
  { key: 'linked_person', label: 'Linked Person Name' },
  { key: 'class_section', label: 'Class / Dept' },
  { key: 'issue_reason', label: 'Issue Reason' },
  { key: 'valid_date', label: 'Valid / Expiry Date' },
  { key: 'max_scans', label: 'Max Gate Entry/Exit Scans' },
  { key: 'issued_by', label: 'Issued By' },
  { key: 'qr', label: 'Signed QR Code (Locked On)' }
] as const;

export const CARD_BACK_FIELD_OPTIONS = [
  { key: 'institution_address', label: 'Campus Address' },
  { key: 'emergency_phone', label: 'Campus Emergency Contact' },
  { key: 'instructions', label: 'Card Usage & Loss Instructions' },
  { key: 'print_note', label: 'Matte Lamination Print Note' }
] as const;

export const EXPORT_COLUMN_OPTIONS = [
  { key: 'unique_id', label: 'Unique ID / SRN' },
  { key: 'person_type', label: 'Student / Staff' },
  { key: 'full_name', label: 'Full Name' },
  { key: 'class_name', label: 'Class / Grade' },
  { key: 'section', label: 'Section' },
  { key: 'gender', label: 'Gender' },
  { key: 'date_of_birth', label: 'Date of Birth' },
  { key: 'blood_group', label: 'Blood Group' },
  { key: 'phone', label: 'Phone' },
  { key: 'guardian_name', label: 'Parent / Guardian Name' },
  { key: 'guardian_phone', label: 'Parent / Guardian Phone' },
  { key: 'photo_url', label: 'Photo / Drive Link' },
  { key: 'card_status', label: 'QR Card Status' },
  { key: 'card_version', label: 'Card Version' }
] as const;

export const CARD_ISSUE_REASONS = ['First-Time Issue', 'Lost Card', 'Forgotten Card', 'Damaged Card'] as const;
export const DEFAULT_TEMP_PASS_REASONS = ['Forgotten Card', 'Lost Card', 'Damaged Card', 'Visitor / Guest Pass'] as const;

export function formatIssueReasonLabel(raw?: string | null): string {
  const s = String(raw ?? '').trim();
  switch (s.toUpperCase()) {
    case 'INITIAL': return 'First-Time Issue';
    case 'LOST': return 'Lost Card';
    case 'FORGOTTEN': return 'Forgotten Card';
    case 'DAMAGED': return 'Damaged Card';
    case 'TEMP_PASS': return 'Visitor / Guest Pass';
    default: return s || 'First-Time Issue';
  }
}

export const CARD_SIZE_PRESETS = {
  CR80: { label: 'CR80 Standard (85.6 × 54 mm)', width: 85.6, height: 54 },
  A7: { label: 'A7 Large Badge (105 × 74 mm)', width: 105, height: 74 }
} as const;

export function resolveCardDimensions(
  cardSize: 'CR80' | 'A7' | 'CUSTOM',
  orientation: 'HORIZONTAL' | 'VERTICAL',
  customWidthMm?: number,
  customHeightMm?: number
): { widthMm: number; heightMm: number } {
  let w = cardSize === 'A7' ? 105 : cardSize === 'CUSTOM' ? (customWidthMm ?? 85.6) : 85.6;
  let h = cardSize === 'A7' ? 74 : cardSize === 'CUSTOM' ? (customHeightMm ?? 54) : 54;
  if (orientation === 'VERTICAL' && w > h) return { widthMm: h, heightMm: w };
  if (orientation === 'HORIZONTAL' && h > w) return { widthMm: h, heightMm: w };
  return { widthMm: w, heightMm: h };
}

export const PRINT_MODES = [
  'duplex_same_sheet',
  'separate_sheets',
  'side_by_side_same_page'
] as const;
export type PrintMode = (typeof PRINT_MODES)[number];

export const DUPLEX_ALIGNMENTS = [
  'mirror_flip_long_edge',
  'mirror_flip_short_edge',
  'aligned_no_mirror'
] as const;
export type DuplexAlignment = (typeof DUPLEX_ALIGNMENTS)[number];

export const PRINT_MODE_OPTIONS: Array<{ value: PrintMode; label: string; short: string }> = [
  { value: 'duplex_same_sheet', label: 'Front & Back on Same Sheet (Duplex / Paired)', short: 'Duplex Paired' },
  { value: 'separate_sheets', label: 'Fronts on Sheet 1, Backs on Separate Sheet (Batch)', short: 'Separate Sheets' },
  { value: 'side_by_side_same_page', label: 'Front & Back Side-by-Side on One Card Slot', short: 'Side-by-Side' }
];

export const DUPLEX_ALIGNMENT_OPTIONS: Array<{ value: DuplexAlignment; label: string; desc: string }> = [
  { value: 'mirror_flip_long_edge', label: 'Mirror Flip (Long Edge)', desc: 'Standard duplex flip; mirrors back-page columns left-to-right' },
  { value: 'mirror_flip_short_edge', label: 'Mirror Flip (Short Edge)', desc: 'Flip top-to-bottom; mirrors back-page rows' },
  { value: 'aligned_no_mirror', label: 'Aligned (No Mirror)', desc: 'For manual cut-and-paste or single-sided printers' }
];

export const CUSTOM_FIELD_FORMS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'ADD_STUDENT', label: 'Add Student Form', desc: 'Manual student creation' },
  { key: 'ADMISSION_FORM', label: 'Student Admission Form', desc: 'New admission & import page' },
  { key: 'ID_CARD', label: 'ID Card Designer', desc: 'Front/back card fields & Canva canvas' },
  { key: 'EXCEL', label: 'Excel Import & Export', desc: 'Bulk templates & downloads' },
  { key: 'STAFF_FORM', label: 'Staff / Faculty Form', desc: 'Staff directory & logins' },
  { key: 'LEAVE_FORM', label: 'Leave Request Form', desc: 'Teacher/staff leave applications' },
  { key: 'GATE_PASS_FORM', label: 'Gate Pass Form', desc: 'Early exit / half-day requests' },
  { key: 'PARENT_PORTAL', label: 'Parent / Student Portal', desc: 'Read-only profile details' }
];

/**
 * Pure A4 sheet layout calculator (A4 = 210 x 297 mm, 10mm page margin, 4mm cut gap).
 * Supports all 3 print modes:
 * - duplex_same_sheet: alternating paired sheets (F1, B1, F2, B2...)
 * - separate_sheets: all Front sheets first, then all Back sheets (with optional mirroring)
 * - side_by_side_same_page: Front & Back placed together in a single slot on the same sheet
 */
export function calculateA4Layout(
  cardCount: number,
  widthMm: number,
  heightMm: number,
  includeBack: boolean,
  printMode: PrintMode = 'duplex_same_sheet'
): {
  cols: number;
  rows: number;
  perSheet: number;
  frontSheets: number;
  backSheets: number;
  totalSheets: number;
  printMode: PrintMode;
  slotWidthMm: number;
  slotHeightMm: number;
} {
  const usableW = 190;
  const usableH = 277;
  const gap = 4;
  const safeW = Math.max(10, Number(widthMm) || 85.6);
  const safeH = Math.max(10, Number(heightMm) || 54);

  const isSideBySide = includeBack && printMode === 'side_by_side_same_page';
  // For side-by-side lamination pouches, pair Front & Back horizontally if it fits nicely on A4, else vertically
  const pairHorizW = safeW * 2 + 2;
  const pairHorizH = safeH;
  const useHorizPair = isSideBySide && pairHorizW <= usableW;
  const slotWidthMm = isSideBySide ? (useHorizPair ? pairHorizW : safeW) : safeW;
  const slotHeightMm = isSideBySide ? (useHorizPair ? pairHorizH : safeH * 2 + 2) : safeH;

  const cols = Math.max(1, Math.floor((usableW + gap) / (slotWidthMm + gap)));
  const rows = Math.max(1, Math.floor((usableH + gap) / (slotHeightMm + gap)));
  const perSheet = cols * rows;

  const count = Math.max(0, Math.floor(Number(cardCount) || 0));
  if (count === 0) {
    return {
      cols,
      rows,
      perSheet,
      frontSheets: 0,
      backSheets: 0,
      totalSheets: 0,
      printMode,
      slotWidthMm,
      slotHeightMm
    };
  }

  const sheetPairs = Math.ceil(count / perSheet);
  if (isSideBySide) {
    return {
      cols,
      rows,
      perSheet,
      frontSheets: sheetPairs,
      backSheets: 0,
      totalSheets: sheetPairs,
      printMode,
      slotWidthMm,
      slotHeightMm
    };
  }

  const backSheets = includeBack ? sheetPairs : 0;
  return {
    cols,
    rows,
    perSheet,
    frontSheets: sheetPairs,
    backSheets,
    totalSheets: sheetPairs + backSheets,
    printMode,
    slotWidthMm,
    slotHeightMm
  };
}

export interface PrintSheetPage<T> {
  pageNumber: number;
  side: 'FRONT' | 'BACK' | 'PAIR';
  pairIndex: number;
  slots: Array<T | null>;
}

/**
 * Pure page-ordering & duplex mirroring helper.
 * Used identically by backend print-sheet HTML generator and Vitest unit tests.
 */
export function buildPrintSheetPages<T>(
  cards: T[],
  cols: number,
  rows: number,
  includeBack: boolean,
  printMode: PrintMode = 'duplex_same_sheet',
  duplexAlignment: DuplexAlignment = 'mirror_flip_long_edge'
): PrintSheetPage<T>[] {
  const safeCols = Math.max(1, cols);
  const safeRows = Math.max(1, rows);
  const perSheet = safeCols * safeRows;
  if (!cards.length) return [];

  const chunkCount = Math.ceil(cards.length / perSheet);
  const makeChunkSlots = (chunkIdx: number): Array<T | null> => {
    const start = chunkIdx * perSheet;
    const out: Array<T | null> = [];
    for (let i = 0; i < perSheet; i++) {
      out.push(start + i < cards.length ? cards[start + i] : null);
    }
    return out;
  };

  const mirrorSlots = (slots: Array<T | null>): Array<T | null> => {
    if (duplexAlignment === 'aligned_no_mirror') return slots;
    if (duplexAlignment === 'mirror_flip_long_edge') {
      // Flip each row horizontally (left <-> right) so duplex long-edge flip aligns front/back
      const out: Array<T | null> = [];
      for (let r = 0; r < safeRows; r++) {
        const row = slots.slice(r * safeCols, (r + 1) * safeCols);
        out.push(...row.reverse());
      }
      return out;
    }
    // mirror_flip_short_edge: flip rows top <-> bottom
    const rowsArr: Array<Array<T | null>> = [];
    for (let r = 0; r < safeRows; r++) {
      rowsArr.push(slots.slice(r * safeCols, (r + 1) * safeCols));
    }
    return rowsArr.reverse().flat();
  };

  const pages: PrintSheetPage<T>[] = [];
  if (includeBack && printMode === 'side_by_side_same_page') {
    for (let c = 0; c < chunkCount; c++) {
      pages.push({ pageNumber: pages.length + 1, side: 'PAIR', pairIndex: c, slots: makeChunkSlots(c) });
    }
    return pages;
  }

  if (!includeBack) {
    for (let c = 0; c < chunkCount; c++) {
      pages.push({ pageNumber: pages.length + 1, side: 'FRONT', pairIndex: c, slots: makeChunkSlots(c) });
    }
    return pages;
  }

  if (printMode === 'separate_sheets') {
    for (let c = 0; c < chunkCount; c++) {
      pages.push({ pageNumber: pages.length + 1, side: 'FRONT', pairIndex: c, slots: makeChunkSlots(c) });
    }
    for (let c = 0; c < chunkCount; c++) {
      pages.push({ pageNumber: pages.length + 1, side: 'BACK', pairIndex: c, slots: mirrorSlots(makeChunkSlots(c)) });
    }
    return pages;
  }

  // duplex_same_sheet (default): alternating F1, B1, F2, B2...
  for (let c = 0; c < chunkCount; c++) {
    const frontSlots = makeChunkSlots(c);
    pages.push({ pageNumber: pages.length + 1, side: 'FRONT', pairIndex: c, slots: frontSlots });
    pages.push({ pageNumber: pages.length + 1, side: 'BACK', pairIndex: c, slots: mirrorSlots(frontSlots) });
  }
  return pages;
}

export interface SyncedFieldPosition {
  xPct: number;
  yPct: number;
  scale?: number;
}

/**
 * Computes exact default Canva-canvas coordinates (%) synchronized with the selected
 * Layout Style, Orientation, QR Position, Photo Alignment, and active front fields.
 * Used identically by both the Live Designer Preview and the Print HTML renderer
 * (Permanent Student/Staff ID Cards AND Temp / QR Passes).
 */
export function computeSyncedFieldPositions(opts: {
  layoutStyle?: 'MODERN_SPLIT' | 'CENTERED_CREST' | 'CLASSIC_BANNER' | string;
  orientation?: 'HORIZONTAL' | 'VERTICAL' | string;
  qrPosition?: 'LEFT' | 'RIGHT' | 'BOTTOM' | string;
  qrVpos?: 'TOP' | 'MIDDLE' | 'BOTTOM' | string;
  photoAlign?: 'LEFT' | 'CENTER' | 'RIGHT' | string;
  hasPhoto: boolean;
  textFieldKeys: string[];
  hasExtraNote?: boolean;
  hasQr?: boolean;
}): Record<string, SyncedFieldPosition> {
  const layout = opts.layoutStyle || 'MODERN_SPLIT';
  const isVertical = opts.orientation === 'VERTICAL';
  const qrPos = opts.qrPosition || (isVertical ? 'BOTTOM' : 'RIGHT');
  const qrVpos = opts.qrVpos || 'MIDDLE';
  const photoAlign = opts.photoAlign || 'LEFT';
  const out: Record<string, SyncedFieldPosition> = {};

  const leftEdge = layout === 'CLASSIC_BANNER' ? 14 : 8;
  const rightEdge = 92;
  const textCount = opts.textFieldKeys.length + (opts.hasExtraNote ? 1 : 0);

  if (isVertical) {
    // Portrait / Vertical card (zero-overlap guaranteed for 1..10 fields!)
    const centerX = layout === 'CLASSIC_BANNER' ? 54 : 50;
    const headerBottomPct = layout === 'CENTERED_CREST' ? 21 : 17;
    const footerTopPct = 92;
    const qrReservePct = opts.hasQr ? 26 : 0; // Bottom QR height reserved strictly below text

    let textStartY = headerBottomPct + 4;
    if (opts.hasPhoto) {
      const photoY = headerBottomPct + 11;
      const px = photoAlign === 'LEFT' ? leftEdge + 13 : photoAlign === 'RIGHT' ? rightEdge - 13 : centerX;
      out.photo = { xPct: px, yPct: Math.round(photoY * 10) / 10, scale: 0.82 };
      textStartY = photoY + 13;
    }

    const textEndY = footerTopPct - qrReservePct - 2;
    const availH = Math.max(12, textEndY - textStartY);
    const totalLines = Math.max(1, textCount);
    const step = totalLines === 1 ? 0 : Math.min(6.2, availH / totalLines);
    const textScale = totalLines >= 6 ? 0.8 : totalLines >= 4 ? 0.88 : 0.94;

    opts.textFieldKeys.forEach((key, idx) => {
      out[key] = {
        xPct: centerX,
        yPct: Math.round((textStartY + (idx + 0.5) * (totalLines === 1 ? availH : step)) * 10) / 10,
        scale: textScale
      };
    });

    if (opts.hasExtraNote) {
      out.extra_note = {
        xPct: centerX,
        yPct: Math.round(Math.min(textEndY, textStartY + (opts.textFieldKeys.length + 0.5) * (step || 6)) * 10) / 10,
        scale: 0.82
      };
    }

    if (opts.hasQr) {
      const qrY = footerTopPct - 13.5; // Always cleanly below text, above footer!
      const qx = qrPos === 'LEFT' ? Math.max(26, leftEdge + 16) : qrPos === 'RIGHT' ? Math.min(74, rightEdge - 16) : centerX;
      out.qr = { xPct: qx, yPct: Math.round(qrY * 10) / 10, scale: 0.78 };
    }
    return out;
  }

  // Landscape / Horizontal card (CR80 / A7 standard — zero-overlap!)
  const qrY = qrVpos === 'TOP' ? 40 : qrVpos === 'BOTTOM' ? 68 : 54;
  let textCenterX = layout === 'CLASSIC_BANNER' ? 50 : 47;
  let photoX = leftEdge + 8;
  let qrX = rightEdge - 11;

  if (qrPos === 'LEFT') {
    qrX = leftEdge + 11;
    photoX = opts.hasPhoto ? 36 : leftEdge + 10;
    textCenterX = opts.hasPhoto ? 67 : 59;
  } else if (qrPos === 'BOTTOM') {
    qrX = layout === 'CLASSIC_BANNER' ? 53 : 50;
    photoX = photoAlign === 'RIGHT' ? 78 : photoAlign === 'CENTER' ? 50 : leftEdge + 10;
    textCenterX = photoAlign === 'CENTER' ? 50 : 54;
  } else {
    // QR on RIGHT (default)
    qrX = rightEdge - 12;
    if (opts.hasPhoto) {
      if (photoAlign === 'RIGHT') {
        photoX = 63;
        textCenterX = 33;
      } else if (photoAlign === 'CENTER') {
        photoX = 43;
        textCenterX = 43;
      } else {
        photoX = leftEdge + 8;
        textCenterX = 48;
      }
    } else {
      textCenterX = layout === 'CLASSIC_BANNER' ? 45 : 40;
    }
  }

  if (opts.hasPhoto) {
    out.photo = { xPct: photoX, yPct: qrPos === 'BOTTOM' ? 39 : 50, scale: 0.94 };
  }

  const startY = layout === 'CENTERED_CREST' ? 34 : 29;
  const maxTextY = qrPos === 'BOTTOM' ? 58 : 83;
  const totalLines = Math.max(1, textCount);
  const step = Math.min(9.8, (maxTextY - startY) / totalLines);
  const textScale = totalLines >= 6 ? 0.78 : totalLines >= 4 ? 0.86 : 0.94;

  opts.textFieldKeys.forEach((key, idx) => {
    out[key] = {
      xPct: textCenterX,
      yPct: Math.round((startY + (idx + 0.5) * step) * 10) / 10,
      scale: textScale
    };
  });

  if (opts.hasExtraNote) {
    out.extra_note = {
      xPct: textCenterX,
      yPct: Math.round(Math.min(maxTextY + 1, startY + (opts.textFieldKeys.length + 0.5) * step) * 10) / 10,
      scale: 0.84
    };
  }

  if (opts.hasQr) {
    out.qr = {
      xPct: qrX,
      yPct: qrPos === 'BOTTOM' ? 76 : qrY,
      scale: qrPos === 'BOTTOM' ? 0.66 : 0.85
    };
  }

  return out;
}

export function composeFullName(
  first?: string | null,
  middle?: string | null,
  last?: string | null
): string {
  return [first, middle, last]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

export function splitFullNameParts(
  fullName?: string | null,
  mode: 'three' | 'two' = 'three'
): { first: string; middle: string; last: string } {
  const tokens = String(fullName ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return { first: '', middle: '', last: '' };
  if (tokens.length === 1) return { first: tokens[0], middle: '', last: '' };
  if (mode === 'two' || tokens.length === 2) {
    return { first: tokens[0], middle: '', last: tokens.slice(1).join(' ') };
  }
  return {
    first: tokens[0],
    middle: tokens.slice(1, -1).join(' '),
    last: tokens[tokens.length - 1]
  };
}

export function normalizeDobToIso(raw?: string | null): { iso: string | null; error?: string } {
  const clean = String(raw ?? '').trim();
  if (!clean) return { iso: null };
  let year = 0;
  let month = 0;
  let day = 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    [year, month, day] = clean.split('-').map(Number);
  } else if (/^\d{2}-\d{2}-\d{4}$/.test(clean)) {
    [day, month, year] = clean.split('-').map(Number);
  } else {
    return { iso: null, error: 'Date of Birth must use DD-MM-YYYY format.' };
  }
  if (year < 1920 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { iso: null, error: 'Enter a valid calendar Date of Birth (DD-MM-YYYY).' };
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return { iso: null, error: 'Invalid calendar day for that month/year.' };
  }
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const todayIso = new Date().toISOString().slice(0, 10);
  if (iso > todayIso) {
    return { iso: null, error: 'Date of Birth cannot be in the future.' };
  }
  return { iso };
}

export function formatDobDdMmYyyy(raw?: string | Date | null): string {
  if (!raw) return '';
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return '';
    return `${String(raw.getDate()).padStart(2, '0')}-${String(raw.getMonth() + 1).padStart(2, '0')}-${raw.getFullYear()}`;
  }
  const clean = String(raw).trim();
  if (/^\d{2}-\d{2}-\d{4}$/.test(clean)) return clean;
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;
  return clean;
}

export const GENDER_OPTIONS = [
  { value: 'MALE', label: 'Male' },
  { value: 'FEMALE', label: 'Female' },
  { value: 'OTHER', label: 'Other' }
] as const;

export const BLOOD_GROUP_OPTIONS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export function normalizeBloodGroup(raw?: string | null): string | null {
  const clean = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!clean) return null;
  return (BLOOD_GROUP_OPTIONS as readonly string[]).includes(clean) ? clean : clean;
}

export const DEACTIVATION_REASON_OPTIONS = [
  { value: 'RESIGNED_OR_LEFT', label: 'Resigned / Left Organization' },
  { value: 'TRANSFERRED_OR_GRADUATED', label: 'Transferred / Graduated' },
  { value: 'LONG_TERM_LEAVE', label: 'Long-Term Medical / Leave' },
  { value: 'CONTRACT_ENDED', label: 'Contract / Term Ended' },
  { value: 'DISCIPLINARY_HOLD', label: 'Policy / Disciplinary Hold' },
  { value: 'DUPLICATE_CORRECTION', label: 'Duplicate / Entry Correction' },
  { value: 'OTHER', label: 'Other' }
] as const;

export const DEFAULT_DESIGNATION_SEEDS: ReadonlyArray<{ name: string; staff_category: 'TEACHING' | 'NON_TEACHING' | 'ALL'; sort_order: number }> = [
  { name: 'Principal', staff_category: 'TEACHING', sort_order: 1 },
  { name: 'Vice Principal', staff_category: 'TEACHING', sort_order: 2 },
  { name: 'Head of Department', staff_category: 'TEACHING', sort_order: 3 },
  { name: 'Senior Lecturer', staff_category: 'TEACHING', sort_order: 4 },
  { name: 'Class Teacher', staff_category: 'TEACHING', sort_order: 5 },
  { name: 'Assistant Teacher', staff_category: 'TEACHING', sort_order: 6 },
  { name: 'Subject Teacher', staff_category: 'TEACHING', sort_order: 7 },
  { name: 'Physical Education Instructor', staff_category: 'TEACHING', sort_order: 8 },
  { name: 'Lab Assistant', staff_category: 'NON_TEACHING', sort_order: 9 },
  { name: 'Librarian', staff_category: 'NON_TEACHING', sort_order: 10 },
  { name: 'Accountant', staff_category: 'NON_TEACHING', sort_order: 11 },
  { name: 'Office Administrator', staff_category: 'NON_TEACHING', sort_order: 12 },
  { name: 'Bus Driver', staff_category: 'NON_TEACHING', sort_order: 13 },
  { name: 'Security Guard', staff_category: 'NON_TEACHING', sort_order: 14 },
  { name: 'Mess Supervisor', staff_category: 'NON_TEACHING', sort_order: 15 }
];
