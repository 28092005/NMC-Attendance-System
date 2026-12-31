-- 032: Wallet immutable ledger, student admissions config, custom field form placement,
--      scheduled gate pass exit, and custom institution unit type.

-- 1. Custom fields: admin-configurable "Appears In" form placement & visibility toggle
ALTER TABLE custom_field_definitions
  ADD COLUMN IF NOT EXISTS appears_in JSONB NOT NULL DEFAULT '["ADD_STUDENT","ADMISSION_FORM","ID_CARD","EXCEL"]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. Institutions: custom unit type label when unit_type = 'OTHER'
ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS custom_unit_type TEXT;

-- 3. People: roll number, auto-assigned class teacher, admission date/status
ALTER TABLE people
  ADD COLUMN IF NOT EXISTS roll_no TEXT,
  ADD COLUMN IF NOT EXISTS assigned_teacher_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS admission_date DATE,
  ADD COLUMN IF NOT EXISTS admission_status TEXT NOT NULL DEFAULT 'ACTIVE';

-- 4. Gate passes: Principal-scheduled pickup date & time (blocks exit before this time)
ALTER TABLE gate_pass_requests
  ADD COLUMN IF NOT EXISTS scheduled_exit_at TIMESTAMPTZ;

-- 5. Wallets: explicit status column aligned with active/frozen/pin_reset_required
ALTER TABLE wallets
  ADD COLUMN IF NOT EXISTS holder_type TEXT NOT NULL DEFAULT 'STUDENT',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'wallets_status_check'
  ) THEN
    ALTER TABLE wallets
      ADD CONSTRAINT wallets_status_check
      CHECK (status IN ('active', 'frozen', 'pin_reset_required'));
  END IF;
END $$;

-- Sync existing wallet statuses
UPDATE wallets
SET status = CASE
  WHEN is_active = FALSE THEN 'frozen'
  WHEN pin_reset_required = TRUE THEN 'pin_reset_required'
  ELSE 'active'
END;

-- 6. Immutable, append-only wallet_ledger with unique idempotency_key
CREATE TABLE IF NOT EXISTS wallet_ledger (
  tx_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  unit_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  holder_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('debit', 'credit', 'refund', 'reversal')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  balance_after_paise BIGINT NOT NULL CHECK (balance_after_paise >= 0),
  source TEXT NOT NULL CHECK (source IN ('mess', 'canteen', 'gate_pass', 'admin_topup', 'parent_topup', 'api', 'shop')),
  meal_slot TEXT CHECK (meal_slot IS NULL OR meal_slot IN ('breakfast', 'lunch', 'snacks', 'dinner')),
  scanner_device_id UUID,
  actor_id UUID,
  actor_name TEXT,
  reverses_tx_id UUID REFERENCES wallet_ledger(tx_id),
  reference_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_ledger_idempotency
  ON wallet_ledger (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_lookup
  ON wallet_ledger (tenant_id, unit_id, holder_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_meal_slot
  ON wallet_ledger (tenant_id, unit_id, holder_id, meal_slot, ((created_at AT TIME ZONE 'Asia/Kolkata')::date))
  WHERE tx_type = 'debit' AND source = 'mess' AND meal_slot IS NOT NULL;

-- Append-only guard trigger on wallet_ledger
CREATE OR REPLACE FUNCTION app.block_wallet_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'wallet_ledger is append-only; use reversal entries instead of modifying or deleting rows';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_ledger_immutable ON wallet_ledger;
CREATE TRIGGER trg_wallet_ledger_immutable
  BEFORE UPDATE OR DELETE ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION app.block_wallet_ledger_mutation();

ALTER TABLE wallet_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON wallet_ledger;
CREATE POLICY tenant_isolation ON wallet_ledger
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- 7. Admission form & Excel format configuration per institution unit
CREATE TABLE IF NOT EXISTS admission_form_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  columns JSONB NOT NULL DEFAULT '["unique_id","roll_no","full_name","class_name","section","date_of_birth","gender","blood_group","guardian_name","guardian_phone","phone"]'::jsonb,
  required_columns JSONB NOT NULL DEFAULT '["unique_id","full_name","class_name","section"]'::jsonb,
  field_labels JSONB NOT NULL DEFAULT '{}'::jsonb,
  include_sample_row BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id)
);

ALTER TABLE admission_form_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_form_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON admission_form_configs;
CREATE POLICY tenant_isolation ON admission_form_configs
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON custom_field_definitions, institutions, people, gate_pass_requests, wallets, wallet_transactions, admission_form_configs TO app_runtime;
GRANT SELECT, INSERT ON wallet_ledger TO app_runtime;
GRANT ALL PRIVILEGES ON custom_field_definitions, institutions, people, gate_pass_requests, wallets, wallet_transactions, wallet_ledger, admission_form_configs TO app_migrator;
