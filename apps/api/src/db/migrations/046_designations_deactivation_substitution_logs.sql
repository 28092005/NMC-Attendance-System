-- 046: Admin-configurable Designations, Account Deactivation audit fields, and Substitution Matrix assignments

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS deactivation_reason TEXT,
  ADD COLUMN IF NOT EXISTS deactivation_notes TEXT,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_by UUID;

ALTER TABLE people
  ADD COLUMN IF NOT EXISTS deactivation_reason TEXT,
  ADD COLUMN IF NOT EXISTS deactivation_notes TEXT,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_by UUID;

ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS deactivation_reason TEXT,
  ADD COLUMN IF NOT EXISTS deactivation_notes TEXT,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_by UUID;

CREATE TABLE IF NOT EXISTS staff_designations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  staff_category TEXT NOT NULL DEFAULT 'ALL',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_designations_unique_name
  ON staff_designations (tenant_id, institution_id, lower(name));

CREATE INDEX IF NOT EXISTS idx_staff_designations_lookup
  ON staff_designations (tenant_id, institution_id, is_active, sort_order);

CREATE TABLE IF NOT EXISTS substitution_matrix_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  leave_request_id UUID NULL REFERENCES staff_leave_requests(id) ON DELETE SET NULL,
  absent_teacher_user_id UUID NULL,
  absent_teacher_name TEXT,
  home_class_section TEXT,
  substitute_user_id UUID NOT NULL,
  substitute_name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  division TEXT NOT NULL DEFAULT '',
  class_section TEXT NOT NULL,
  assignment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  expires_time TEXT NOT NULL DEFAULT '17:00',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  conflict_note TEXT,
  assigned_by UUID,
  assigned_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_matrix_unique_slot
  ON substitution_matrix_assignments (tenant_id, institution_id, assignment_date, lower(class_section), substitute_user_id)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_sub_matrix_sub_user_date
  ON substitution_matrix_assignments (tenant_id, institution_id, substitute_user_id, assignment_date, is_active);

-- Enforce strict tenant-level Row-Level Security & grant app_runtime permissions
ALTER TABLE staff_designations ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_designations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_designations_tenant_iso ON staff_designations;
CREATE POLICY staff_designations_tenant_iso ON staff_designations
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

ALTER TABLE substitution_matrix_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE substitution_matrix_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS substitution_matrix_assignments_tenant_iso ON substitution_matrix_assignments;
CREATE POLICY substitution_matrix_assignments_tenant_iso ON substitution_matrix_assignments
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE staff_designations, substitution_matrix_assignments TO app_runtime;
  END IF;
END $$;
