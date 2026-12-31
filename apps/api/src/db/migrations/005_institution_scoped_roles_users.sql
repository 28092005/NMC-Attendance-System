-- 005_institution_scoped_roles_users.sql
-- Scope roles and user accounts per institution/unit (School vs PU College vs Hostel/Mess)
-- while keeping tenant root ADMIN accounts (is_tenant_admin = TRUE, institution_id IS NULL) visible across all units.

ALTER TABLE roles
  ADD COLUMN IF NOT EXISTS institution_id UUID NULL REFERENCES institutions(id) ON DELETE CASCADE;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS institution_id UUID NULL REFERENCES institutions(id) ON DELETE CASCADE;

-- Replace tenant-wide unique code on roles with per-institution unique code
ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_tenant_id_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_roles_tenant_inst_code
  ON roles (tenant_id, COALESCE(institution_id, '00000000-0000-0000-0000-000000000000'::uuid), code);

CREATE INDEX IF NOT EXISTS idx_roles_inst_lookup ON roles (tenant_id, institution_id);
CREATE INDEX IF NOT EXISTS idx_users_inst_lookup ON users (tenant_id, institution_id);

-- Backfill existing unscoped roles & non-admin users onto the tenant's first institution
-- so High School and PU College immediately behave as separate units.
DO $$
DECLARE
  t RECORD;
  first_inst UUID;
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  FOR t IN SELECT id FROM tenants LOOP
    SELECT id INTO first_inst
    FROM institutions
    WHERE tenant_id = t.id
    ORDER BY created_at ASC
    LIMIT 1;

    IF first_inst IS NOT NULL THEN
      UPDATE roles SET institution_id = first_inst
      WHERE tenant_id = t.id AND institution_id IS NULL;

      UPDATE users SET institution_id = first_inst
      WHERE tenant_id = t.id AND institution_id IS NULL AND is_tenant_admin = FALSE;

      UPDATE user_roles SET institution_id = first_inst
      WHERE tenant_id = t.id AND institution_id IS NULL;
    END IF;
  END LOOP;
END
$$;
