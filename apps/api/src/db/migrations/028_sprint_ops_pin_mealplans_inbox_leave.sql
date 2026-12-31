-- 028: Scan cooldown blocks, PIN reset privacy, Flexible Mess Meal Plans, Universal Inbox reads, Dynamic Leave custom_fields, Dashboard Selected Roles, Parent Bus Route scoping

-- 1. Repeat-scan deduplication attempts & temporary gate cooldown blocks
CREATE TABLE IF NOT EXISTS qr_scan_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  id_card_id UUID NULL REFERENCES id_cards(id) ON DELETE CASCADE,
  person_id UUID NULL REFERENCES people(id) ON DELETE SET NULL,
  person_label TEXT NOT NULL DEFAULT '',
  gate_name TEXT NOT NULL DEFAULT 'Main Gate',
  scan_mode TEXT NOT NULL DEFAULT 'GATE_ENTRY',
  scan_count INT NOT NULL DEFAULT 1,
  block_until TIMESTAMPTZ NULL,
  report_status TEXT NOT NULL DEFAULT 'NONE', -- NONE | REPORTED_TO_PRINCIPAL | RESOLVED
  unblocked_at TIMESTAMPTZ NULL,
  unblocked_by UUID NULL,
  unblocked_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qr_scan_blocks_lookup
  ON qr_scan_blocks (tenant_id, institution_id, id_card_id, gate_name, scan_mode);

-- 2. Wallet PIN privacy & reset flags
ALTER TABLE wallets
  ADD COLUMN IF NOT EXISTS pin_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pin_set_by_role TEXT NULL,
  ADD COLUMN IF NOT EXISTS pin_updated_at TIMESTAMPTZ NULL;

-- 3. Flexible Mess Meal Plans (replaces hardcoded 1-meal-per-slot cap)
CREATE TABLE IF NOT EXISTS mess_meal_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Standard Meal Plan',
  meals_per_day INT NOT NULL DEFAULT 3 CHECK (meals_per_day >= 0 AND meals_per_day <= 20),
  breakfast_limit INT NOT NULL DEFAULT 1 CHECK (breakfast_limit >= 0 AND breakfast_limit <= 10),
  lunch_limit INT NOT NULL DEFAULT 1 CHECK (lunch_limit >= 0 AND lunch_limit <= 10),
  snacks_limit INT NOT NULL DEFAULT 2 CHECK (snacks_limit >= 0 AND snacks_limit <= 10),
  dinner_limit INT NOT NULL DEFAULT 1 CHECK (dinner_limit >= 0 AND dinner_limit <= 10),
  monthly_limit INT NOT NULL DEFAULT 0 CHECK (monthly_limit >= 0), -- 0 = unlimited
  allow_overage_to_wallet BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, name)
);

-- 4. Universal Broadcast Notification Inbox per-user read tracking
CREATE TABLE IF NOT EXISTS notice_reads (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  notice_id UUID NOT NULL REFERENCES campus_notices(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (notice_id, user_id)
);

-- 5. Dynamic admin-configured custom_fields on staff_leave_requests
ALTER TABLE staff_leave_requests
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 6. Principal-selected Roles / Active Views on Main Dashboard (per institution)
ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS dashboard_selected_roles JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 7. Explicit assigned bus route on people (strictly scopes Parent view to their child's route)
ALTER TABLE people
  ADD COLUMN IF NOT EXISTS bus_route_id UUID NULL REFERENCES bus_routes(id) ON DELETE SET NULL;

-- Runtime grants
GRANT SELECT, INSERT, UPDATE, DELETE ON qr_scan_blocks TO app_runtime;
GRANT ALL PRIVILEGES ON qr_scan_blocks TO app_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON mess_meal_plans TO app_runtime;
GRANT ALL PRIVILEGES ON mess_meal_plans TO app_migrator;

GRANT SELECT, INSERT, UPDATE, DELETE ON notice_reads TO app_runtime;
GRANT ALL PRIVILEGES ON notice_reads TO app_migrator;
