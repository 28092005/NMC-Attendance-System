-- Migration 042: Per-Bus Driver/Device GPS binding, Dual-channel Parent Wallet PIN Reset tokens, & Unit Admin scoping

ALTER TABLE bus_routes
  ADD COLUMN IF NOT EXISTS driver_user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS gps_device_id text NULL,
  ADD COLUMN IF NOT EXISTS gps_ingest_key text NULL,
  ADD COLUMN IF NOT EXISTS gps_device_session_id text NULL;

UPDATE bus_routes
SET gps_ingest_key = 'bgps_' || replace(gen_random_uuid()::text, '-', '')
WHERE gps_ingest_key IS NULL;

ALTER TABLE bus_gps_pings
  ADD COLUMN IF NOT EXISTS gps_device_id text NULL;

ALTER TABLE wallets
  ADD COLUMN IF NOT EXISTS pin_reset_completed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS pin_reset_completed_via text NULL;

CREATE TABLE IF NOT EXISTS wallet_pin_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  wallet_id uuid NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  requested_by uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  requested_by_name text NULL,
  parent_email text NULL,
  used_at timestamptz NULL,
  completed_via text NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_pin_reset_tokens_person
  ON wallet_pin_reset_tokens (tenant_id, person_id, created_at DESC);

ALTER TABLE wallet_pin_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_pin_reset_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wallet_pin_reset_tokens_tenant_iso ON wallet_pin_reset_tokens;
CREATE POLICY wallet_pin_reset_tokens_tenant_iso ON wallet_pin_reset_tokens
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR current_setting('app.is_super_admin', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.is_super_admin', true) = 'true'
    OR current_setting('app.is_super_admin', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE wallet_pin_reset_tokens TO app_runtime;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS unit_admin_institution_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];

-- Backfill any user having a single institution_id as default unit scope if UNIT_ADMIN is assigned later
-- Seed UNIT_ADMIN role & permissions across all existing tenants cleanly
INSERT INTO roles (
  tenant_id, institution_id, code, name, description, default_screen,
  is_active, is_template_seed, allowed_platforms, allowed_screens, allowed_menus
)
SELECT
  t.id,
  NULL,
  'UNIT_ADMIN',
  'Unit Admin',
  'Full Admin capabilities (edit/manage everything) scoped strictly to assigned unit(s) only.',
  'admin.dashboard',
  TRUE,
  TRUE,
  ARRAY['WEB', 'MOBILE']::text[],
  '["admin.dashboard","principal.home","teacher.home","admin.settings.timings_rules","admin.branding","admin.roles","admin.users","admin.admissions","admin.routing","admin.custom_fields","admin.audit","scanner.main","cards.designer","passes.manage","attendance.roll","leave.manage","wallet.manage","transport.home","reports.hub"]'::jsonb,
  '[]'::jsonb
FROM tenants t
WHERE NOT EXISTS (
  SELECT 1 FROM roles r WHERE r.tenant_id = t.id AND upper(r.code) = 'UNIT_ADMIN'
);

INSERT INTO role_permissions (tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
FROM roles r
CROSS JOIN permissions p
WHERE upper(r.code) = 'UNIT_ADMIN'
  AND NOT (p.module = 'institutions' AND p.action IN ('create', 'delete'))
  AND NOT (p.module = 'billing' AND p.action = 'upgrade')
ON CONFLICT DO NOTHING;
