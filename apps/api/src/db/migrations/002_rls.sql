-- 002_rls.sql: Enforce PostgreSQL Row-Level Security on EVERY tenant-scoped table

DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'subscriptions',
    'payment_transactions',
    'institutions',
    'users',
    'password_reset_tokens',
    'roles',
    'role_permissions',
    'user_roles',
    'branding_configs',
    'institution_settings',
    'holiday_calendar',
    'approval_routes',
    'alert_routes',
    'custom_field_definitions',
    'devices',
    'user_consents',
    'audit_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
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

-- Special case: tenants table itself restricts visibility to current tenant or Super Admin
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_self_isolation ON tenants;
CREATE POLICY tenants_self_isolation ON tenants
  USING (app.is_super_admin() OR id = app.current_tenant_id())
  WITH CHECK (app.is_super_admin() OR id = app.current_tenant_id());

-- Special case: refresh_tokens allows either current tenant or Super Admin
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refresh_tokens_isolation ON refresh_tokens;
CREATE POLICY refresh_tokens_isolation ON refresh_tokens
  USING (app.is_super_admin() OR tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());

-- Grant runtime permissions explicitly if role already exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT USAGE ON SCHEMA app TO app_runtime;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO app_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
  END IF;
END
$$;
