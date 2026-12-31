-- 034: Add-on compatibility limits, payment gateway configs, access-code gating,
-- free trial plan tier, and carry-forward selection metadata on enquiries/demos.

-- 1. Extend addon_services with billing unit, capacity/suitability hints & doc ingestion metadata
ALTER TABLE addon_services
  ADD COLUMN IF NOT EXISTS billing_unit TEXT NOT NULL DEFAULT 'PER_ORG',
  ADD COLUMN IF NOT EXISTS max_students_recommended INT,
  ADD COLUMN IF NOT EXISTS max_devices_recommended INT,
  ADD COLUMN IF NOT EXISTS max_units_recommended INT,
  ADD COLUMN IF NOT EXISTS recommended_plan_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS source_doc_url TEXT,
  ADD COLUMN IF NOT EXISTS source_doc_summary TEXT,
  ADD COLUMN IF NOT EXISTS allow_on_trial BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE addon_services
SET billing_unit = 'PER_ORG',
    max_students_recommended = COALESCE(max_students_recommended, 3000),
    max_devices_recommended = COALESCE(max_devices_recommended, 20),
    max_units_recommended = COALESCE(max_units_recommended, 6),
    recommended_plan_codes = CASE WHEN recommended_plan_codes = '[]'::jsonb THEN '["CAMPUS_PRO","ENTERPRISE"]'::jsonb ELSE recommended_plan_codes END,
    source_doc_summary = COALESCE(source_doc_summary, 'Recommended for multi-unit & high-volume campuses (Campus Pro / Enterprise). Paid separately on trial.')
WHERE code = 'WHATSAPP';

UPDATE addon_services
SET billing_unit = 'PER_ORG',
    max_students_recommended = COALESCE(max_students_recommended, 15000),
    max_devices_recommended = COALESCE(max_devices_recommended, 100),
    max_units_recommended = COALESCE(max_units_recommended, 12),
    recommended_plan_codes = CASE WHEN recommended_plan_codes = '[]'::jsonb THEN '["STARTER","CAMPUS_PRO","ENTERPRISE"]'::jsonb ELSE recommended_plan_codes END,
    source_doc_summary = COALESCE(source_doc_summary, 'Reliable SMS gateway for attendance & late alerts across all campus sizes.')
WHERE code = 'SMS';

UPDATE addon_services
SET billing_unit = 'PER_DEVICE',
    max_students_recommended = COALESCE(max_students_recommended, 10000),
    max_devices_recommended = COALESCE(max_devices_recommended, 50),
    max_units_recommended = COALESCE(max_units_recommended, 10),
    recommended_plan_codes = CASE WHEN recommended_plan_codes = '[]'::jsonb THEN '["CAMPUS_PRO","ENTERPRISE"]'::jsonb ELSE recommended_plan_codes END,
    source_doc_summary = COALESCE(source_doc_summary, 'Per-bus live GPS tracking & boarding alerts. Best suited for transport-enabled campuses.')
WHERE code = 'GPS';

-- 2. Seed Free Trial plan tier (₹0, zero external services default) if not present
INSERT INTO plans (
  code, name, price_paise, currency, validity_days, grace_period_days,
  max_students, max_staff, max_devices, max_institutions,
  description, billing_cycle, is_active, is_public, highlight_label
) VALUES (
  'FREE_TRIAL',
  'Free Trial',
  0,
  'INR',
  14,
  0,
  100,
  15,
  2,
  1,
  'Evaluate core One Smart ID QR attendance, roll calls & ID designer with zero external service charges. Requires Super Admin approval & access code.',
  'CUSTOM',
  TRUE,
  TRUE,
  'ZERO EXTERNAL COST'
) ON CONFLICT (code) DO NOTHING;

-- Mirror starter features onto FREE_TRIAL if empty
INSERT INTO plan_features (plan_id, feature_id, is_included)
SELECT ft.id, pf.feature_id, pf.is_included
FROM plans ft
CROSS JOIN plans sp
JOIN plan_features pf ON pf.plan_id = sp.id
WHERE ft.code = 'FREE_TRIAL'
  AND sp.code = 'STARTER'
  AND NOT EXISTS (SELECT 1 FROM plan_features existing WHERE existing.plan_id = ft.id)
ON CONFLICT (plan_id, feature_id) DO NOTHING;

-- 3. Access-code gating & selected add-ons on tenants
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS require_access_code BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS access_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS access_code_hint TEXT,
  ADD COLUMN IF NOT EXISTS access_code_issued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS access_code_unlocked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS selected_addons JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 4. Carry-forward plan + add-on selection metadata on enquiries & demo_requests
ALTER TABLE enquiries
  ADD COLUMN IF NOT EXISTS selected_addons JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS base_price_paise BIGINT,
  ADD COLUMN IF NOT EXISTS addons_total_paise BIGINT,
  ADD COLUMN IF NOT EXISTS final_total_paise BIGINT,
  ADD COLUMN IF NOT EXISTS onboarding_mode TEXT DEFAULT 'TRIAL';

ALTER TABLE demo_requests
  ADD COLUMN IF NOT EXISTS selected_addons JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS base_price_paise BIGINT,
  ADD COLUMN IF NOT EXISTS addons_total_paise BIGINT,
  ADD COLUMN IF NOT EXISTS final_total_paise BIGINT,
  ADD COLUMN IF NOT EXISTS onboarding_mode TEXT DEFAULT 'TRIAL';

-- 5. Super Admin Payment Gateway Configuration
CREATE TABLE IF NOT EXISTS payment_gateway_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL DEFAULT 'TEST' CHECK (mode IN ('TEST', 'LIVE')),
  public_key TEXT,
  secret_key_enc TEXT,
  secret_hint TEXT,
  webhook_url TEXT,
  webhook_status TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
  routing_note TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO payment_gateway_configs (provider, display_name, is_active, mode, webhook_status, routing_note, sort_order) VALUES
  ('RAZORPAY', 'Razorpay (Cards / UPI / NetBanking)', TRUE, 'TEST', 'TEST_READY', 'Primary gateway for Indian paid plans & add-ons.', 1),
  ('STRIPE', 'Stripe (International Cards)', FALSE, 'TEST', 'NOT_CONFIGURED', 'Extensible slot for international campus trusts.', 2),
  ('UPI', 'Direct UPI QR / Mandate', FALSE, 'TEST', 'MANUAL_VERIFY', 'Manual UTR verification with Super Admin mark-paid.', 3),
  ('BANK_TRANSFER', 'NEFT / RTGS Bank Transfer', TRUE, 'LIVE', 'MANUAL_VERIFY', 'Standard invoice & receipt reconciliation for trusts.', 4)
ON CONFLICT (provider) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campus_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON payment_gateway_configs TO campus_app;
  END IF;
END $$;
