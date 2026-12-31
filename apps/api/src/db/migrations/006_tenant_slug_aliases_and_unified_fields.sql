-- 006_tenant_slug_aliases_and_unified_fields.sql
-- 1) Add tenant_slug_aliases table so renamed slugs redirect old bookmarks cleanly instead of 404.
-- 2) Unify platform_field_rules into a single shared list (UNIFIED) used by both /signup and manual onboarding.

CREATE TABLE IF NOT EXISTS tenant_slug_aliases (
  old_slug TEXT PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_slug_aliases_tenant ON tenant_slug_aliases(tenant_id);

-- Enforce slug format at DB level as well (kebab-case lowercase)
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS chk_tenants_slug_kebab;
ALTER TABLE tenants ADD CONSTRAINT chk_tenants_slug_kebab
  CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');

-- Relax CHECK constraint on platform_field_rules.form_scope to allow 'UNIFIED'
ALTER TABLE platform_field_rules DROP CONSTRAINT IF EXISTS platform_field_rules_form_scope_check;
ALTER TABLE platform_field_rules ADD CONSTRAINT platform_field_rules_form_scope_check
  CHECK (form_scope IN ('UNIFIED', 'TENANT_ONBOARD', 'PUBLIC_SIGNUP'));

-- Deduplicate existing PUBLIC_SIGNUP + TENANT_ONBOARD rows into a single UNIFIED set
DELETE FROM platform_field_rules WHERE form_scope = 'TENANT_ONBOARD';
UPDATE platform_field_rules SET form_scope = 'UNIFIED' WHERE form_scope = 'PUBLIC_SIGNUP';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_slug_aliases TO app_runtime;
  END IF;
END
$$;
