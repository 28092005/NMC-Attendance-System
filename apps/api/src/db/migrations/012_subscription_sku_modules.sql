-- 012_subscription_sku_modules.sql
-- Adds Subscription billing cycle, coupon, reminder schedule, Product SKU, and Add-on packs
-- so both Onboarding (/super/onboard) and Super Admin Org Config (/super/tenants/:slug) persist them.

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY'
    CHECK (billing_cycle IN ('MONTHLY', 'QUARTERLY', 'YEARLY', 'CUSTOM')),
  ADD COLUMN IF NOT EXISTS coupon_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS reminder_days INT[] NOT NULL DEFAULT ARRAY[60, 45, 30, 21, 14],
  ADD COLUMN IF NOT EXISTS reminder_daily_from_13 BOOLEAN NOT NULL DEFAULT TRUE;

-- Allow TRIAL subscriptions cleanly alongside ACTIVE/GRACE/EXPIRED/etc.
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_status_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('PENDING', 'TRIAL', 'ACTIVE', 'GRACE', 'EXPIRED', 'CANCELLED', 'SUPERSEDED'));

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS product_sku TEXT NOT NULL DEFAULT 'FULL_CAMPUS'
    CHECK (product_sku IN ('ATTENDANCE_ONLY', 'HOSTEL_MESS_ONLY', 'FULL_CAMPUS')),
  ADD COLUMN IF NOT EXISTS addon_packs JSONB NOT NULL DEFAULT '{"sms":false,"whatsapp":false,"email_smtp":true,"parent_push":true,"offline_kiosk":true}'::jsonb;
