-- 009_plans_entitlements_billing.sql
-- Normalized plans, features, plan_features, per-organization overrides, invoices, and manual payments.

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY'
    CHECK (billing_cycle IN ('MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM')),
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS highlight_label TEXT NULL;

CREATE TABLE IF NOT EXISTS features (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'core' CHECK (category IN ('core', 'module', 'dashboard', 'addon')),
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_features (
  plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  feature_id UUID NOT NULL REFERENCES features(id) ON DELETE CASCADE,
  is_included BOOLEAN NOT NULL DEFAULT TRUE,
  limit_value INT NULL,
  PRIMARY KEY (plan_id, feature_id)
);

-- Per-organization feature overrides (tenant_id + FORCE RLS)
CREATE TABLE IF NOT EXISTS org_feature_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  feature_id UUID NOT NULL REFERENCES features(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL,
  limit_value INT NULL,
  reason TEXT NULL,
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, feature_id)
);

-- Billing invoices / charge requests (Razorpay-ready)
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id UUID NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
  invoice_number TEXT NOT NULL UNIQUE,
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('DRAFT', 'ISSUED', 'PAID', 'OVERDUE', 'CANCELLED')),
  due_date DATE NOT NULL,
  notes TEXT NULL,
  provider_order_id TEXT NULL,
  created_by UUID NULL,
  paid_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status ON invoices (tenant_id, status, due_date);

-- Manual payment proofs (reference no., date, proof file key)
CREATE TABLE IF NOT EXISTS manual_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id UUID NULL REFERENCES invoices(id) ON DELETE SET NULL,
  subscription_id UUID NULL REFERENCES subscriptions(id) ON DELETE SET NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  reference_number TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'BANK_TRANSFER'
    CHECK (payment_method IN ('BANK_TRANSFER', 'UPI', 'CHEQUE', 'CASH', 'CARD', 'RAZORPAY')),
  paid_on DATE NOT NULL,
  proof_object_key TEXT NULL,
  notes TEXT NULL,
  recorded_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_manual_payments_tenant ON manual_payments (tenant_id, paid_on DESC);

-- Enable & FORCE PostgreSQL Row-Level Security on every new tenant table
DO $$
DECLARE
  tbl TEXT;
  new_tenant_tables TEXT[] := ARRAY['org_feature_overrides', 'invoices', 'manual_payments'];
BEGIN
  FOREACH tbl IN ARRAY new_tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app.is_super_admin() OR tenant_id = app.current_tenant_id()) WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());',
      tbl
    );
  END LOOP;
END
$$;

-- Seed canonical feature catalog
INSERT INTO features (key, name, description, category, sort_order) VALUES
  ('web_app', 'Web Portal', 'Browser-based admin, reporting & settings portal', 'module', 1),
  ('phone_app', 'Mobile App', 'iOS & Android app for scanning, guards & teachers', 'module', 2),
  ('dash_admin', 'Admin Dashboard', 'Organization overview, usage & live status', 'dashboard', 3),
  ('dash_attendance', 'Attendance Analytics', 'Daily, weekly & class-wise attendance insights', 'dashboard', 4),
  ('dash_reports', 'Reports & Exports', 'PDF, Excel, CSV and statutory exports', 'dashboard', 5),
  ('core_qr_cards', 'Signed QR ID Cards', 'Tamper-evident Level H/Q QR ID card designer', 'core', 6),
  ('core_offline_scan', 'Offline-First Scanning', 'Idempotent local outbox surviving power loss', 'core', 7),
  ('core_gate_pass', 'Gate Pass Workflows', 'Multi-step class & final gate pass approvals', 'core', 8),
  ('core_parent_alerts', 'Parent Notifications', 'Push/SMS/WhatsApp entry, exit & delay alerts', 'core', 9),
  ('addon_mwallet_mess', 'm-Wallet & Mess', 'Meal windows, one-meal rules & payment PIN', 'addon', 10),
  ('addon_transport', 'Bus & Transport', 'Pickup/drop scans & GPS delay tracking hooks', 'addon', 11),
  ('addon_custom_branding', 'Custom Portal Branding', 'Org logo, favicon, theme colours & layout', 'addon', 12)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, category = EXCLUDED.category;

-- Map default plan_features for existing plans
INSERT INTO plan_features (plan_id, feature_id, is_included)
SELECT p.id, f.id,
  CASE
    WHEN p.code = 'STARTER' AND f.key IN ('addon_mwallet_mess', 'addon_transport') THEN FALSE
    WHEN p.code = 'CAMPUS_PRO' AND f.key IN ('addon_transport') THEN FALSE
    ELSE TRUE
  END
FROM plans p
CROSS JOIN features f
ON CONFLICT (plan_id, feature_id) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON features, plan_features, org_feature_overrides, invoices, manual_payments TO app_runtime;
  END IF;
END
$$;
