-- 001_init.sql: Module 1 Core Multi-Tenant Schema (PostgreSQL 16)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;

-- Session context helpers for Row-Level Security
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app.is_super_admin() RETURNS boolean AS $$
  SELECT COALESCE(NULLIF(current_setting('app.is_super_admin', true), ''), 'false')::boolean;
$$ LANGUAGE sql STABLE;

-- Updated-at trigger helper
CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ==========================================
-- PLATFORM TABLES (SUPER_ADMIN managed)
-- ==========================================
CREATE TABLE IF NOT EXISTS plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  price_paise BIGINT NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  validity_days INT NOT NULL CHECK (validity_days > 0),
  grace_period_days INT NOT NULL DEFAULT 7 CHECK (grace_period_days >= 0),
  warning_days_before_expiry INT[] NOT NULL DEFAULT ARRAY[30, 14, 7, 1],
  max_students INT NOT NULL CHECK (max_students > 0),
  max_staff INT NOT NULL CHECK (max_staff > 0),
  max_devices INT NOT NULL CHECK (max_devices > 0),
  max_institutions INT NOT NULL CHECK (max_institutions > 0),
  enabled_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_plans_touch BEFORE UPDATE ON plans
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  legal_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'TRIAL', 'GRACE', 'EXPIRED', 'SUSPENDED')),
  primary_contact_email TEXT NOT NULL,
  primary_contact_phone TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  locale TEXT NOT NULL DEFAULT 'en-IN',
  dpdp_dpo_email TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_tenants_touch BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS platform_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  is_super_admin BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_platform_users_touch BEFORE UPDATE ON platform_users
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT NOT NULL,
  UNIQUE (module, action)
);

-- ==========================================
-- TENANT-SCOPED TABLES (all have tenant_id NOT NULL + RLS)
-- ==========================================
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'GRACE', 'EXPIRED', 'CANCELLED', 'SUPERSEDED')),
  starts_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  grace_ends_at TIMESTAMPTZ NOT NULL,
  limits_snapshot JSONB NOT NULL,
  modules_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_status ON subscriptions(tenant_id, status);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES subscriptions(id),
  provider TEXT NOT NULL,
  provider_order_id TEXT NOT NULL,
  provider_payment_id TEXT NULL UNIQUE,
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL CHECK (status IN ('CREATED', 'PENDING', 'PAID', 'FAILED', 'REFUNDED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  raw_webhook JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payment_transactions(tenant_id);

CREATE TABLE IF NOT EXISTS institutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_type TEXT NOT NULL CHECK (unit_type IN ('SCHOOL', 'PU_COLLEGE', 'HOSTEL_DAY', 'HOSTEL_RESIDENTIAL', 'CANTEEN', 'MESS', 'OTHER')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  address JSONB NOT NULL DEFAULT '{}'::jsonb,
  geo_lat NUMERIC(10, 7) NULL,
  geo_lng NUMERIC(10, 7) NULL,
  geo_radius_m INT NULL,
  campus_ip_cidrs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_institutions_tenant ON institutions(tenant_id);

CREATE TRIGGER trg_institutions_touch BEFORE UPDATE ON institutions
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NULL,
  phone TEXT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  pin_hash TEXT NULL,
  full_name TEXT NOT NULL,
  user_category TEXT NOT NULL DEFAULT 'STAFF' CHECK (user_category IN ('STAFF', 'STUDENT', 'PARENT', 'ADMIN')),
  is_tenant_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ NULL,
  pin_failed_attempts INT NOT NULL DEFAULT 0,
  pin_locked_until TIMESTAMPTZ NULL,
  is_unavailable BOOLEAN NOT NULL DEFAULT FALSE,
  unavailable_until TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, username)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_email ON users(tenant_id, lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_tenant_cat ON users(tenant_id, user_category, is_active);

CREATE TRIGGER trg_users_touch BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  platform_user_id UUID NULL REFERENCES platform_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_id UUID NULL,
  platform TEXT NOT NULL DEFAULT 'WEB' CHECK (platform IN ('MOBILE', 'WEB')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  replaced_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((user_id IS NOT NULL AND tenant_id IS NOT NULL AND platform_user_id IS NULL)
      OR (platform_user_id IS NOT NULL AND user_id IS NULL AND tenant_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(tenant_id, user_id);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  otp_hash TEXT NULL,
  initiated_by TEXT NOT NULL CHECK (initiated_by IN ('SELF', 'ADMIN')),
  initiated_by_user_id UUID NULL,
  channel TEXT NOT NULL DEFAULT 'MANUAL_DISPLAY',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pw_reset_tenant_user ON password_reset_tokens(tenant_id, user_id);

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_system_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_template_seed BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_platforms TEXT[] NOT NULL DEFAULT ARRAY['WEB', 'MOBILE']::TEXT[]
    CHECK (allowed_platforms <@ ARRAY['WEB', 'MOBILE']::TEXT[]),
  allowed_screens JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_menus JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_roles_tenant ON roles(tenant_id);

CREATE TRIGGER trg_roles_touch BEFORE UPDATE ON roles
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS role_permissions (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  scope JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (role_id, permission_id)
);
CREATE INDEX IF NOT EXISTS idx_role_perms_tenant ON role_permissions(tenant_id);

CREATE TABLE IF NOT EXISTS user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  institution_id UUID NULL REFERENCES institutions(id) ON DELETE CASCADE,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until TIMESTAMPTZ NULL,
  granted_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_roles_tenant_user ON user_roles(tenant_id, user_id);

CREATE TABLE IF NOT EXISTS branding_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  logo_object_key TEXT NULL,
  favicon_object_key TEXT NULL,
  primary_color TEXT NOT NULL DEFAULT '#0F2747',
  accent_color TEXT NOT NULL DEFAULT '#0D9488',
  surface_color TEXT NOT NULL DEFAULT '#F8FAFC',
  text_color TEXT NOT NULL DEFAULT '#0F172A',
  card_header_style JSONB NOT NULL DEFAULT '{}'::jsonb,
  fixed_scan_colors JSONB NOT NULL DEFAULT '{"valid":"#16A34A","late":"#EA580C","blocked":"#DC2626","damaged":"#16A34A","repeatAbuse":"#991B1B"}'::jsonb,
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id)
);

CREATE TABLE IF NOT EXISTS institution_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  version INT NOT NULL CHECK (version > 0),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  school_timings JSONB NOT NULL,
  gate_pass_rules JSONB NOT NULL,
  faculty_rules JSONB NOT NULL,
  attendance_rules JSONB NOT NULL,
  mwallet_mess_rules JSONB NOT NULL,
  transport_rules JSONB NOT NULL,
  security_rules JSONB NOT NULL,
  change_summary TEXT NULL,
  updated_by UUID NULL REFERENCES users(id),
  updated_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, version)
);
CREATE INDEX IF NOT EXISTS idx_inst_settings_lookup ON institution_settings(tenant_id, institution_id, version DESC);

CREATE TABLE IF NOT EXISTS holiday_calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  holiday_date DATE NOT NULL,
  name TEXT NOT NULL,
  holiday_type TEXT NOT NULL CHECK (holiday_type IN ('PUBLIC', 'INSTITUTION', 'VACATION', 'HALF_DAY', 'EXAM_NO_CLASS')),
  is_auto_filled BOOLEAN NOT NULL DEFAULT FALSE,
  half_day_end_time TIME NULL,
  disable_scanning BOOLEAN NOT NULL DEFAULT TRUE,
  disable_parent_notifications BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, holiday_date)
);
CREATE INDEX IF NOT EXISTS idx_holidays_lookup ON holiday_calendar(tenant_id, institution_id, holiday_date);

CREATE TABLE IF NOT EXISTS approval_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  workflow_type TEXT NOT NULL CHECK (workflow_type IN ('GATE_PASS_CLASS', 'GATE_PASS_FINAL', 'GATE_PASS_EMERGENCY', 'STAFF_LEAVE', 'HALF_DAY_LEAVE', 'ATTENDANCE_UNLOCK', 'TEMP_CARD_ISSUE')),
  step_order INT NOT NULL DEFAULT 1,
  approver_mode TEXT NOT NULL DEFAULT 'ANY_ONE' CHECK (approver_mode IN ('ANY_ONE', 'ALL')),
  approver_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  approver_role_id UUID NULL REFERENCES roles(id) ON DELETE SET NULL,
  backup_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  backup_role_id UUID NULL REFERENCES roles(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_approval_routes_inst ON approval_routes(tenant_id, institution_id, workflow_type);

CREATE TABLE IF NOT EXISTS alert_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL,
  recipient_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  recipient_role_id UUID NULL REFERENCES roles(id) ON DELETE SET NULL,
  backup_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  channels TEXT[] NOT NULL DEFAULT ARRAY['IN_APP', 'PUSH']::TEXT[],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_alert_routes_inst ON alert_routes(tenant_id, institution_id, alert_type);

CREATE TABLE IF NOT EXISTS custom_field_definitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NULL REFERENCES institutions(id) ON DELETE CASCADE,
  target_entity TEXT NOT NULL CHECK (target_entity IN ('STUDENT', 'STAFF', 'GUARDIAN')),
  field_key TEXT NOT NULL,
  label TEXT NOT NULL,
  data_type TEXT NOT NULL CHECK (data_type IN ('TEXT', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'BOOLEAN', 'PHONE', 'EMAIL', 'FILE')),
  options JSONB NULL,
  is_required BOOLEAN NOT NULL DEFAULT FALSE,
  is_sensitive_pii BOOLEAN NOT NULL DEFAULT FALSE,
  include_in_export BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_fields_uniq
  ON custom_field_definitions(tenant_id, COALESCE(institution_id, '00000000-0000-0000-0000-000000000000'::uuid), target_entity, field_key);

CREATE TABLE IF NOT EXISTS devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('MOBILE', 'WEB')),
  device_fingerprint_hash TEXT NOT NULL,
  kiosk_pin_hash TEXT NULL,
  kiosk_locked BOOLEAN NOT NULL DEFAULT FALSE,
  last_settings_version INT NULL,
  last_settings_synced_at TIMESTAMPTZ NULL,
  last_seen_at TIMESTAMPTZ NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_fingerprint_hash)
);
CREATE INDEX IF NOT EXISTS idx_devices_tenant ON devices(tenant_id, institution_id, is_active);

CREATE TABLE IF NOT EXISTS user_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subject_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guardian_name TEXT NULL,
  guardian_relation TEXT NULL,
  consent_type TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at TIMESTAMPTZ NULL,
  evidence_object_key TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_consents_tenant_user ON user_consents(tenant_id, subject_user_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  tenant_id UUID NULL REFERENCES tenants(id) ON DELETE SET NULL,
  institution_id UUID NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('SUPER_ADMIN', 'USER', 'SYSTEM')),
  actor_id UUID NULL,
  actor_label TEXT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NULL,
  old_value JSONB NULL,
  new_value JSONB NULL,
  ip_address INET NULL,
  user_agent TEXT NULL,
  device_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_time ON audit_logs(tenant_id, created_at DESC);
