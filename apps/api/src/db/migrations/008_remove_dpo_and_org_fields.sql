-- 008_remove_dpo_and_org_fields.sql
-- 1) Remove DPDP DPO email column and field rule everywhere.
-- 2) Extend tenants (Organizations) with branding/status/lifecycle columns & search/filter indexes.

ALTER TABLE tenants DROP COLUMN IF EXISTS dpdp_dpo_email;
DELETE FROM platform_field_rules WHERE field_key = 'dpdp_dpo_email';

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS short_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS tagline TEXT NULL,
  ADD COLUMN IF NOT EXISTS hold_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS held_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS custom_domain TEXT NULL,
  ADD COLUMN IF NOT EXISTS custom_domain_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS onboarded_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS enabled_modules JSONB NOT NULL DEFAULT '{"web_app":true,"phone_app":true,"dashboards":["admin","attendance","reports"]}'::jsonb;

-- Expand allowed organization statuses for full lifecycle (ONBOARDING, TRIAL, ACTIVE, HOLD, OVERDUE, EXPIRED, SUSPENDED)
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_status_check;
ALTER TABLE tenants ADD CONSTRAINT tenants_status_check
  CHECK (status IN ('ONBOARDING', 'TRIAL', 'ACTIVE', 'HOLD', 'OVERDUE', 'EXPIRED', 'SUSPENDED', 'GRACE'));

-- Search & filter indexes for fast server-side Super Admin Organizations table
CREATE INDEX IF NOT EXISTS idx_tenants_status_created ON tenants (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenants_search_name ON tenants (lower(display_name), lower(slug));
CREATE INDEX IF NOT EXISTS idx_tenants_contact_email ON tenants (lower(primary_contact_email));
