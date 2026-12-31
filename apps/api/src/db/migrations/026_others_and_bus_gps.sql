-- 026_others_and_bus_gps.sql
-- 1. Add 'OTHER' option + custom label support to Gate Pass & Staff Leave requests
ALTER TABLE gate_pass_requests
  DROP CONSTRAINT IF EXISTS gate_pass_requests_pass_type_check;
ALTER TABLE gate_pass_requests
  ADD CONSTRAINT gate_pass_requests_pass_type_check
  CHECK (pass_type IN ('HALF_DAY', 'EARLY_EXIT', 'MEDICAL', 'EMERGENCY', 'OFFICIAL', 'OTHER'));
ALTER TABLE gate_pass_requests
  ADD COLUMN IF NOT EXISTS other_reason TEXT NULL;

ALTER TABLE staff_leave_requests
  DROP CONSTRAINT IF EXISTS staff_leave_requests_leave_type_check;
ALTER TABLE staff_leave_requests
  ADD CONSTRAINT staff_leave_requests_leave_type_check
  CHECK (leave_type IN ('FULL_DAY', 'HALF_DAY', 'SICK', 'CASUAL', 'EMERGENCY', 'OTHER'));
ALTER TABLE staff_leave_requests
  ADD COLUMN IF NOT EXISTS other_reason TEXT NULL;

-- 2. Custom classes created directly via '+ Add Class' in Teacher / Attendance screen
CREATE TABLE IF NOT EXISTS custom_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  class_section TEXT NOT NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, class_section)
);

-- 3. Live GPS tracking columns on bus_routes + breadcrumb pings table
ALTER TABLE bus_routes
  ADD COLUMN IF NOT EXISTS last_lat DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_lng DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_speed_kmph DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS last_heading DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS gps_updated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS gps_sharing_active BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS bus_gps_pings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  route_id UUID NOT NULL REFERENCES bus_routes(id) ON DELETE CASCADE,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  speed_kmph DOUBLE PRECISION NULL,
  heading DOUBLE PRECISION NULL,
  accuracy_m DOUBLE PRECISION NULL,
  recorded_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bus_gps_pings_route_time
  ON bus_gps_pings (tenant_id, route_id, recorded_at DESC);

-- Enable & FORCE PostgreSQL Row-Level Security on new tables
DO $$
DECLARE
  tbl TEXT;
  new_tables TEXT[] := ARRAY['custom_classes', 'bus_gps_pings'];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app.is_super_admin() OR tenant_id = app.current_tenant_id()) WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());',
      tbl
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime;', tbl);
    END IF;
  END LOOP;
END
$$;
