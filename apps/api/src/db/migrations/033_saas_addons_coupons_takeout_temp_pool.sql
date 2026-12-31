-- 033: Dynamic Paid Add-On Services, Plan Change Analytics, Trial & Promo Coupons,
--      SATS/KSEAB Sync Logs, and Pooled Reusable Temporary ID System.

-- 1. Paid Add-On Services (dynamic pricing controlled by Super Admin — zero hardcoded prices)
CREATE TABLE IF NOT EXISTS addon_services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_paise BIGINT NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (billing_cycle IN ('MONTHLY', 'YEARLY', 'ONE_TIME')),
  is_heavy BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO addon_services (code, name, description, price_paise, billing_cycle, is_heavy, is_active, sort_order)
VALUES
  ('WHATSAPP', 'WhatsApp Integration', 'Instant attendance, late & gate pass alerts directly to parents on WhatsApp.', 49900, 'MONTHLY', TRUE, TRUE, 1),
  ('SMS', 'SMS Integration', 'Backup SMS gateway for areas with limited mobile data.', 29900, 'MONTHLY', FALSE, TRUE, 2),
  ('GPS', 'Live Bus GPS Tracking', 'Real-time map tracking, stop alerts & parent route notifications.', 39900, 'MONTHLY', FALSE, TRUE, 3)
ON CONFLICT (code) DO NOTHING;

-- 2. Plan Upgrade / Downgrade / Trial Decline Analytics
CREATE TABLE IF NOT EXISTS plan_change_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tenant_name TEXT,
  change_type TEXT NOT NULL CHECK (change_type IN ('upgrade', 'downgrade', 'trial_expired_decline', 'renewal')),
  from_plan_id UUID,
  from_plan_name TEXT,
  to_plan_id UUID,
  to_plan_name TEXT,
  mrr_delta_paise BIGINT NOT NULL DEFAULT 0,
  reason_note TEXT,
  actor_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_plan_change_events_created ON plan_change_events (created_at DESC);

-- 3. Platform Trial Settings (replaces static Trial plan)
CREATE TABLE IF NOT EXISTS trial_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_trial_days INT NOT NULL DEFAULT 14 CHECK (default_trial_days >= 1 AND default_trial_days <= 365),
  post_trial_eligible_plan_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO trial_settings (id, default_trial_days, post_trial_eligible_plan_ids)
VALUES (1, 14, '[]'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- 4. Dynamic Promo / Trial Coupon Codes
CREATE TABLE IF NOT EXISTS promo_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  validity_days INT NOT NULL DEFAULT 14 CHECK (validity_days >= 1 AND validity_days <= 365),
  max_redemptions INT NOT NULL DEFAULT 100 CHECK (max_redemptions >= 1),
  redeemed_count INT NOT NULL DEFAULT 0 CHECK (redeemed_count >= 0),
  expires_at TIMESTAMPTZ,
  plan_id UUID REFERENCES plans(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL REFERENCES promo_coupons(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  coupon_code TEXT NOT NULL,
  valid_until TIMESTAMPTZ NOT NULL,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (coupon_id, tenant_id)
);

-- 5. Real-Time SATS / KSEAB Integration Sync Logs
CREATE TABLE IF NOT EXISTS govt_portal_sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  portal_type TEXT NOT NULL CHECK (portal_type IN ('SATS', 'KSEAB', 'BOTH')),
  sync_mode TEXT NOT NULL DEFAULT 'MANUAL',
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'TEST_OK')),
  records_synced INT NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_govt_sync_logs_inst ON govt_portal_sync_logs (tenant_id, institution_id, created_at DESC);

ALTER TABLE govt_portal_sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE govt_portal_sync_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON govt_portal_sync_logs;
CREATE POLICY tenant_isolation ON govt_portal_sync_logs
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- 6. Pooled Reusable Temporary IDs (configurable hardcopy batch pool + Scan-to-Allocate)
CREATE TABLE IF NOT EXISTS temp_id_pool (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  pool_code TEXT NOT NULL,
  qr_payload_enc TEXT,
  token_hash TEXT,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'ASSIGNED', 'RETURNED', 'EXPIRED', 'DISABLED')),
  assigned_person_id UUID REFERENCES people(id) ON DELETE SET NULL,
  assigned_srn TEXT,
  assigned_name TEXT,
  allocated_at TIMESTAMPTZ,
  allocated_by UUID,
  allocated_by_name TEXT,
  gate_name TEXT,
  expires_at TIMESTAMPTZ,
  returned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, pool_code)
);

CREATE INDEX IF NOT EXISTS idx_temp_id_pool_lookup ON temp_id_pool (tenant_id, institution_id, status, pool_code);

ALTER TABLE temp_id_pool ENABLE ROW LEVEL SECURITY;
ALTER TABLE temp_id_pool FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON temp_id_pool;
CREATE POLICY tenant_isolation ON temp_id_pool
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

CREATE TABLE IF NOT EXISTS temp_id_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  pool_id UUID REFERENCES temp_id_pool(id) ON DELETE SET NULL,
  pool_code TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('CREATED', 'ALLOCATED', 'CHECK_IN', 'RETURNED', 'EXPIRED', 'DISABLED', 'REENABLED')),
  student_srn TEXT,
  student_name TEXT,
  gate_name TEXT,
  actor_name TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_temp_id_audit_inst ON temp_id_audit_logs (tenant_id, institution_id, created_at DESC);

ALTER TABLE temp_id_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE temp_id_audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON temp_id_audit_logs;
CREATE POLICY tenant_isolation ON temp_id_audit_logs
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON addon_services, plan_change_events, trial_settings, promo_coupons, coupon_redemptions, govt_portal_sync_logs, temp_id_pool, temp_id_audit_logs TO app_runtime;
GRANT ALL PRIVILEGES ON addon_services, plan_change_events, trial_settings, promo_coupons, coupon_redemptions, govt_portal_sync_logs, temp_id_pool, temp_id_audit_logs TO app_migrator;
