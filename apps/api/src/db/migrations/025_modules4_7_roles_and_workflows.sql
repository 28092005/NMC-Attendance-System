-- 025_modules4_7_roles_and_workflows.sql
-- Modules 4–7: Role Default Landing Screens, Linked Parent/Student Person ID,
-- Class Attendance Rolls + Daily Access Codes + Unlock Requests,
-- Gate Pass Request/Approval Workflow, Staff Leave & Substitution,
-- Campus Notices, m-Wallet & Mess/Canteen Ledger, Bus Routes & Boarding Logs.
-- Every new tenant table strictly uses ENABLE + FORCE ROW LEVEL SECURITY.

-- 1. Role default landing screen & user->person link (for Parent / Student portal)
ALTER TABLE roles
  ADD COLUMN IF NOT EXISTS default_screen TEXT NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS linked_person_id UUID NULL REFERENCES people(id) ON DELETE SET NULL;

-- Backfill sensible default landing screens on seeded role templates (only when unset)
UPDATE roles SET default_screen = 'principal.home' WHERE code IN ('PRINCIPAL', 'VICE_PRINCIPAL') AND default_screen IS NULL;
UPDATE roles SET default_screen = 'teacher.home'   WHERE code = 'TEACHER' AND default_screen IS NULL;
UPDATE roles SET default_screen = 'scanner.main'   WHERE code = 'GUARD' AND default_screen IS NULL;
UPDATE roles SET default_screen = 'wallet.manage'  WHERE code = 'MESS_STAFF' AND default_screen IS NULL;
UPDATE roles SET default_screen = 'reports.hub'    WHERE code = 'CLERK' AND default_screen IS NULL;
UPDATE roles SET default_screen = 'parent.home'    WHERE code IN ('PARENT', 'STUDENT') AND default_screen IS NULL;

-- Ensure seeded roles include their corresponding workspace screen keys
UPDATE roles
SET allowed_screens = (
  SELECT jsonb_agg(DISTINCT elem)
  FROM jsonb_array_elements_text(
    COALESCE(allowed_screens, '[]'::jsonb) ||
    CASE code
      WHEN 'PRINCIPAL'      THEN '["principal.home","attendance.roll","passes.manage","leave.manage","wallet.manage","transport.home","reports.hub","admin.audit"]'::jsonb
      WHEN 'VICE_PRINCIPAL' THEN '["principal.home","attendance.roll","passes.manage","leave.manage","transport.home","reports.hub"]'::jsonb
      WHEN 'TEACHER'        THEN '["teacher.home","attendance.roll","passes.manage","leave.manage","reports.hub"]'::jsonb
      WHEN 'GUARD'          THEN '["scanner.main","passes.manage"]'::jsonb
      WHEN 'MESS_STAFF'     THEN '["wallet.manage","scanner.main"]'::jsonb
      WHEN 'CLERK'          THEN '["reports.hub","admin.dashboard"]'::jsonb
      WHEN 'PARENT'         THEN '["parent.home","passes.manage","reports.hub"]'::jsonb
      WHEN 'STUDENT'        THEN '["parent.home","passes.manage","reports.hub"]'::jsonb
      ELSE '[]'::jsonb
    END
  ) AS elem
)
WHERE is_template_seed = TRUE
  AND code IN ('PRINCIPAL','VICE_PRINCIPAL','TEACHER','GUARD','MESS_STAFF','CLERK','PARENT','STUDENT');

-- 2. Module 4: Class Attendance Rolls
CREATE TABLE IF NOT EXISTS class_rolls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  class_section TEXT NOT NULL,
  roll_date DATE NOT NULL,
  period_label TEXT NOT NULL DEFAULT 'MORNING',
  teacher_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  teacher_name TEXT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'LOCKED')),
  present_count INT NOT NULL DEFAULT 0,
  late_count INT NOT NULL DEFAULT 0,
  absent_count INT NOT NULL DEFAULT 0,
  leave_count INT NOT NULL DEFAULT 0,
  notes TEXT NULL,
  submitted_at TIMESTAMPTZ NULL,
  locked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, class_section, roll_date, period_label)
);
CREATE INDEX IF NOT EXISTS idx_class_rolls_lookup
  ON class_rolls (tenant_id, institution_id, roll_date DESC, class_section);
CREATE TRIGGER trg_class_rolls_touch BEFORE UPDATE ON class_rolls
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS class_roll_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  roll_id UUID NOT NULL REFERENCES class_rolls(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT', 'LATE', 'ABSENT', 'ON_LEAVE')),
  gate_scan_status TEXT NULL,
  remark TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (roll_id, person_id)
);
CREATE TRIGGER trg_class_roll_entries_touch BEFORE UPDATE ON class_roll_entries
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS class_access_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  class_section TEXT NOT NULL,
  valid_date DATE NOT NULL,
  code_hash TEXT NOT NULL,
  code_last4 TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NULL,
  used_count INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_class_access_codes_lookup
  ON class_access_codes (tenant_id, institution_id, class_section, valid_date DESC);

CREATE TABLE IF NOT EXISTS class_unlock_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  roll_id UUID NOT NULL REFERENCES class_rolls(id) ON DELETE CASCADE,
  requested_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  requested_by_name TEXT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by_name TEXT NULL,
  review_note TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Module 5: Gate Pass Requests & Approvals
CREATE TABLE IF NOT EXISTS gate_pass_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  requested_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  requested_by_name TEXT NULL,
  pass_type TEXT NOT NULL DEFAULT 'EARLY_EXIT'
    CHECK (pass_type IN ('HALF_DAY', 'EARLY_EXIT', 'MEDICAL', 'EMERGENCY', 'OFFICIAL')),
  reason TEXT NOT NULL,
  requested_exit_at TIMESTAMPTZ NOT NULL,
  expected_return_at TIMESTAMPTZ NULL,
  guardian_contact TEXT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_CLASS'
    CHECK (status IN ('PENDING_CLASS', 'PENDING_FINAL', 'APPROVED', 'REJECTED', 'CHECKED_OUT', 'CANCELLED')),
  class_approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  class_approved_by_name TEXT NULL,
  class_approved_at TIMESTAMPTZ NULL,
  final_approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  final_approved_by_name TEXT NULL,
  final_approved_at TIMESTAMPTZ NULL,
  decision_note TEXT NULL,
  checked_out_at TIMESTAMPTZ NULL,
  checked_out_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gate_pass_requests_lookup
  ON gate_pass_requests (tenant_id, institution_id, status, created_at DESC);
CREATE TRIGGER trg_gate_pass_requests_touch BEFORE UPDATE ON gate_pass_requests
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- 4. Module 5: Staff Leave & Substitution
CREATE TABLE IF NOT EXISTS staff_leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  applicant_name TEXT NOT NULL,
  leave_type TEXT NOT NULL DEFAULT 'FULL_DAY'
    CHECK (leave_type IN ('FULL_DAY', 'HALF_DAY', 'SICK', 'CASUAL', 'EMERGENCY')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  advance_notice_ok BOOLEAN NOT NULL DEFAULT TRUE,
  substitute_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  substitute_name TEXT NULL,
  substitute_note TEXT NULL,
  substitute_expires_at TIMESTAMPTZ NULL,
  reviewed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by_name TEXT NULL,
  review_note TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_staff_leave_lookup
  ON staff_leave_requests (tenant_id, institution_id, status, start_date DESC);
CREATE TRIGGER trg_staff_leave_touch BEFORE UPDATE ON staff_leave_requests
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- 5. Module 5/7: Campus Notices
CREATE TABLE IF NOT EXISTS campus_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'ALL' CHECK (audience IN ('ALL', 'PARENTS', 'STAFF', 'STUDENTS')),
  priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL', 'IMPORTANT', 'URGENT')),
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_campus_notices_lookup
  ON campus_notices (tenant_id, institution_id, created_at DESC);

-- 6. Module 6: m-Wallet & Mess / Canteen Ledger
CREATE TABLE IF NOT EXISTS wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  daily_limit_paise BIGINT NOT NULL DEFAULT 50000 CHECK (daily_limit_paise >= 0),
  low_balance_alert_paise BIGINT NOT NULL DEFAULT 5000 CHECK (low_balance_alert_paise >= 0),
  pin_hash TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, person_id)
);
CREATE TRIGGER trg_wallets_touch BEFORE UPDATE ON wallets
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  txn_type TEXT NOT NULL CHECK (txn_type IN ('TOP_UP', 'MESS_CHARGE', 'CANTEEN_CHARGE', 'REFUND', 'ADJUSTMENT')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  balance_after_paise BIGINT NOT NULL CHECK (balance_after_paise >= 0),
  meal_slot TEXT NULL CHECK (meal_slot IS NULL OR meal_slot IN ('BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER')),
  txn_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reference_note TEXT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wallet_txns_lookup
  ON wallet_transactions (tenant_id, institution_id, txn_date DESC, created_at DESC);

-- 7. Module 6: Bus & Transport
CREATE TABLE IF NOT EXISTS bus_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  route_code TEXT NOT NULL,
  route_name TEXT NOT NULL,
  vehicle_number TEXT NOT NULL DEFAULT '',
  driver_name TEXT NOT NULL DEFAULT '',
  driver_phone TEXT NOT NULL DEFAULT '',
  stops JSONB NOT NULL DEFAULT '[]'::jsonb,
  departure_time TEXT NOT NULL DEFAULT '07:30',
  arrival_time TEXT NOT NULL DEFAULT '08:20',
  status TEXT NOT NULL DEFAULT 'ON_TIME' CHECK (status IN ('ON_TIME', 'DELAYED', 'COMPLETED', 'INACTIVE')),
  delay_minutes INT NOT NULL DEFAULT 0,
  delay_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, route_code)
);
CREATE TRIGGER trg_bus_routes_touch BEFORE UPDATE ON bus_routes
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS bus_boarding_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  route_id UUID NOT NULL REFERENCES bus_routes(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  log_date DATE NOT NULL DEFAULT CURRENT_DATE,
  direction TEXT NOT NULL CHECK (direction IN ('PICKUP', 'DROP')),
  stop_name TEXT NOT NULL DEFAULT '',
  recorded_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  recorded_by_name TEXT NULL,
  boarded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bus_boarding_lookup
  ON bus_boarding_logs (tenant_id, institution_id, log_date DESC, boarded_at DESC);

-- Enable & FORCE PostgreSQL Row-Level Security on ALL new tables
DO $$
DECLARE
  tbl TEXT;
  new_tables TEXT[] := ARRAY[
    'class_rolls',
    'class_roll_entries',
    'class_access_codes',
    'class_unlock_requests',
    'gate_pass_requests',
    'staff_leave_requests',
    'campus_notices',
    'wallets',
    'wallet_transactions',
    'bus_routes',
    'bus_boarding_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app.is_super_admin() OR tenant_id = app.current_tenant_id()) WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());',
      tbl
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime;', tbl);
    END IF;
  END LOOP;
END
$$;
