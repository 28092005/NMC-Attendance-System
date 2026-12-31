-- 004_platform_field_rules.sql: Super Admin configurable compulsory (*) fields for org onboarding & self-signup

CREATE TABLE IF NOT EXISTS platform_field_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  form_scope TEXT NOT NULL CHECK (form_scope IN ('TENANT_ONBOARD', 'PUBLIC_SIGNUP')),
  field_key TEXT NOT NULL,
  label TEXT NOT NULL,
  is_required BOOLEAN NOT NULL DEFAULT TRUE,
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  updated_by UUID NULL REFERENCES platform_users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (form_scope, field_key)
);

-- Seed default compulsory/optional field rules for both onboarding and public self-signup
INSERT INTO platform_field_rules (form_scope, field_key, label, is_required, is_visible, sort_order)
VALUES
  ('PUBLIC_SIGNUP', 'slug', 'Workspace Slug', TRUE, TRUE, 1),
  ('PUBLIC_SIGNUP', 'display_name', 'Campus Display Name', TRUE, TRUE, 2),
  ('PUBLIC_SIGNUP', 'legal_name', 'Legal Organization Name', TRUE, TRUE, 3),
  ('PUBLIC_SIGNUP', 'primary_contact_email', 'Organization Contact Email', TRUE, TRUE, 4),
  ('PUBLIC_SIGNUP', 'primary_contact_phone', 'Organization Contact Phone', TRUE, TRUE, 5),
  ('PUBLIC_SIGNUP', 'dpdp_dpo_email', 'DPDP Data Protection Officer Email', FALSE, TRUE, 6),
  ('PUBLIC_SIGNUP', 'institution_name', 'First Institution / Unit Name', TRUE, TRUE, 7),
  ('PUBLIC_SIGNUP', 'institution_code', 'First Institution Code', TRUE, TRUE, 8),
  ('PUBLIC_SIGNUP', 'admin_full_name', 'Admin Full Name', TRUE, TRUE, 9),
  ('PUBLIC_SIGNUP', 'admin_email', 'Admin Email', TRUE, TRUE, 10),
  ('PUBLIC_SIGNUP', 'admin_username', 'Admin Username', TRUE, TRUE, 11),
  ('TENANT_ONBOARD', 'slug', 'Workspace Slug', TRUE, TRUE, 1),
  ('TENANT_ONBOARD', 'display_name', 'Campus Display Name', TRUE, TRUE, 2),
  ('TENANT_ONBOARD', 'legal_name', 'Legal Organization Name', TRUE, TRUE, 3),
  ('TENANT_ONBOARD', 'primary_contact_email', 'Contact Email', TRUE, TRUE, 4),
  ('TENANT_ONBOARD', 'primary_contact_phone', 'Contact Phone', TRUE, TRUE, 5),
  ('TENANT_ONBOARD', 'dpdp_dpo_email', 'DPDP DPO Email', FALSE, TRUE, 6),
  ('TENANT_ONBOARD', 'institution_name', 'First Institution Name', TRUE, TRUE, 7),
  ('TENANT_ONBOARD', 'institution_code', 'Institution Code', TRUE, TRUE, 8),
  ('TENANT_ONBOARD', 'admin_full_name', 'Admin Full Name', TRUE, TRUE, 9),
  ('TENANT_ONBOARD', 'admin_email', 'Admin Email', TRUE, TRUE, 10),
  ('TENANT_ONBOARD', 'admin_username', 'Admin Username', TRUE, TRUE, 11)
ON CONFLICT (form_scope, field_key) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON platform_field_rules TO app_runtime;
  END IF;
END
$$;
