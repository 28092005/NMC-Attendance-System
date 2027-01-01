-- 041: Platform Owner phone/email management, organization-linked Discount Coupons,
--      rich Device/IP audit context, and safe Super Admin demo-tenant purge support.

-- 1. Platform Owner: add phone column
ALTER TABLE platform_users
  ADD COLUMN IF NOT EXISTS phone TEXT;

-- 2. Promo / Discount Coupons: link to specific organizations & explicit Super Admin discount enablement
ALTER TABLE promo_coupons
  ADD COLUMN IF NOT EXISTS assigned_tenant_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_discount_enabled BOOLEAN NOT NULL DEFAULT TRUE;

-- 3. Global Audit Logs: store parsed human-friendly device/OS/browser summary alongside ip_address & user_agent
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS device_summary TEXT;

-- 4. Allow Super Admin explicit tenant purge only when current_setting('app.allow_tenant_purge', true) = 'on'
CREATE OR REPLACE FUNCTION app.prevent_audit_mutation() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_tenant_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only: % operation is forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON platform_users, promo_coupons TO app_runtime;
  END IF;
END $$;
