-- 040: Dual Payment Settings (Super Admin & Tenant Admin), Tenant SMTP (Free Default),
--      M-Wallet Hardening (3-strike PIN lock, immutable transactions, verified topup orders),
--      Promo Coupon Discount vs Trial Extension, and Checkout Upgrade Metadata.

-- 1. Promo coupons: distinguish Discount Coupons vs Trial Day Extensions
ALTER TABLE promo_coupons
  ADD COLUMN IF NOT EXISTS coupon_kind TEXT NOT NULL DEFAULT 'TRIAL_EXTENSION',
  ADD COLUMN IF NOT EXISTS discount_percent INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_paise BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'promo_coupons_kind_check') THEN
    ALTER TABLE promo_coupons
      ADD CONSTRAINT promo_coupons_kind_check
      CHECK (coupon_kind IN ('DISCOUNT', 'TRIAL_EXTENSION'));
  END IF;
END $$;

-- 2. Invoices: persist upgrade/renew/add-on checkout metadata so payment confirmation activates exact selection
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS checkout_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 3. Super Admin Payment Gateway Configs: webhook secret encryption + Cashfree + tenant fallback toggle
ALTER TABLE payment_gateway_configs
  ADD COLUMN IF NOT EXISTS webhook_secret_enc TEXT,
  ADD COLUMN IF NOT EXISTS webhook_secret_hint TEXT,
  ADD COLUMN IF NOT EXISTS allow_tenant_fallback BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO payment_gateway_configs (provider, display_name, is_active, mode, webhook_status, routing_note, sort_order, allow_tenant_fallback)
VALUES (
  'CASHFREE',
  'Cashfree Payments (UPI / Cards / NetBanking)',
  FALSE,
  'TEST',
  'NOT_CONFIGURED',
  'Platform & institution Cashfree PG collection.',
  2,
  FALSE
) ON CONFLICT (provider) DO NOTHING;

UPDATE payment_gateway_configs SET sort_order = 3 WHERE provider = 'STRIPE';
UPDATE payment_gateway_configs SET sort_order = 4 WHERE provider = 'UPI';
UPDATE payment_gateway_configs SET sort_order = 5 WHERE provider = 'BANK_TRANSFER';

-- 4. Tenant-Level Payment Gateway Settings (Strictly isolated per tenant via FORCE RLS)
CREATE TABLE IF NOT EXISTS tenant_payment_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'RAZORPAY' CHECK (provider IN ('RAZORPAY', 'CASHFREE')),
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL DEFAULT 'TEST' CHECK (mode IN ('TEST', 'LIVE')),
  merchant_key_id TEXT,
  merchant_key_secret_enc TEXT,
  merchant_key_secret_hint TEXT,
  webhook_secret_enc TEXT,
  webhook_secret_hint TEXT,
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED', 'VERIFIED', 'FAILED')),
  last_verified_at TIMESTAMPTZ,
  last_error TEXT,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenant_payment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_payment_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON tenant_payment_settings;
CREATE POLICY tenant_isolation ON tenant_payment_settings
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- 5. Tenant-Level Built-In SMTP Settings (₹0 Free/Default for every institution)
CREATE TABLE IF NOT EXISTS tenant_smtp_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  use_platform_default BOOLEAN NOT NULL DEFAULT TRUE,
  host TEXT,
  port INT NOT NULL DEFAULT 587,
  encryption TEXT NOT NULL DEFAULT 'TLS' CHECK (encryption IN ('TLS', 'SSL', 'NONE')),
  username TEXT,
  secret_enc TEXT,
  secret_hint TEXT,
  from_name TEXT,
  from_email TEXT,
  reply_to TEXT,
  last_tested_at TIMESTAMPTZ,
  last_test_status TEXT CHECK (last_test_status IS NULL OR last_test_status IN ('PASSED', 'FAILED')),
  last_test_error TEXT,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenant_smtp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_smtp_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON tenant_smtp_settings;
CREATE POLICY tenant_isolation ON tenant_smtp_settings
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

-- 6. M-Wallet Security Hardening: 3-strike PIN lockout + immutable wallet_transactions + verified top-up orders
ALTER TABLE wallets
  ADD COLUMN IF NOT EXISTS failed_pin_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION app.block_wallet_txn_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'wallet_transactions is append-only; use REFUND or reversal entries instead of mutating history';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_transactions_immutable ON wallet_transactions;
CREATE TRIGGER trg_wallet_transactions_immutable
  BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION app.block_wallet_txn_mutation();

CREATE TABLE IF NOT EXISTS wallet_topup_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  initiated_by UUID,
  provider TEXT NOT NULL CHECK (provider IN ('RAZORPAY', 'CASHFREE')),
  gateway_mode TEXT NOT NULL CHECK (gateway_mode IN ('TEST', 'LIVE')),
  used_platform_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  provider_order_id TEXT NOT NULL UNIQUE,
  provider_payment_id TEXT,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'FAILED')),
  verified_via TEXT CHECK (verified_via IS NULL OR verified_via IN ('CLIENT_VERIFY', 'WEBHOOK')),
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_topup_orders_lookup
  ON wallet_topup_orders (tenant_id, person_id, created_at DESC);

ALTER TABLE wallet_topup_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_topup_orders FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON wallet_topup_orders;
CREATE POLICY tenant_isolation ON wallet_topup_orders
  USING (app.is_super_admin() OR (tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_super_admin() OR (tenant_id = app.current_tenant_id()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_payment_settings, tenant_smtp_settings, wallet_topup_orders TO app_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_payment_settings, tenant_smtp_settings, wallet_topup_orders TO app_migrator;
  END IF;
END $$;
