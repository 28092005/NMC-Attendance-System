-- 024_module3_scanner_and_sync.sql
-- Module 3: Live QR Scanner, Attendance Rollups, Offline Sync Batches,
-- Registered Kiosk Devices, and Real-Time Alerts.
-- All tables strictly tenant-scoped with FORCE ROW LEVEL SECURITY.

CREATE TABLE IF NOT EXISTS scan_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  device_code TEXT NOT NULL,
  device_name TEXT NOT NULL,
  default_mode TEXT NOT NULL DEFAULT 'GATE_ENTRY'
    CHECK (default_mode IN ('GATE_ENTRY', 'GATE_EXIT', 'MESS', 'CANTEEN', 'BUS')),
  gate_name TEXT NOT NULL DEFAULT 'Main Gate',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'REVOKED')),
  last_sync_at TIMESTAMPTZ NULL,
  last_settings_version INT NULL,
  offline_queue_count INT NOT NULL DEFAULT 0,
  created_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, device_code)
);

CREATE TRIGGER trg_scan_devices_touch BEFORE UPDATE ON scan_devices
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS sync_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  device_id UUID NULL REFERENCES scan_devices(id) ON DELETE SET NULL,
  device_code TEXT NULL,
  total_events INT NOT NULL DEFAULT 0,
  accepted_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  exception_count INT NOT NULL DEFAULT 0,
  uploaded_by UUID NULL,
  uploaded_by_name TEXT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scan_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  client_event_id UUID NOT NULL,
  person_id UUID NULL REFERENCES people(id) ON DELETE SET NULL,
  id_card_id UUID NULL REFERENCES id_cards(id) ON DELETE SET NULL,
  device_id UUID NULL REFERENCES scan_devices(id) ON DELETE SET NULL,
  sync_batch_id UUID NULL REFERENCES sync_batches(id) ON DELETE SET NULL,
  unique_id TEXT NULL,
  card_kind TEXT NULL,
  pass_category TEXT NULL,
  scan_mode TEXT NOT NULL
    CHECK (scan_mode IN ('GATE_ENTRY', 'GATE_EXIT', 'MESS', 'CANTEEN', 'BUS')),
  gate_name TEXT NOT NULL DEFAULT 'Main Gate',
  outcome TEXT NOT NULL CHECK (outcome IN (
    'VALID_ON_TIME',
    'VALID_LATE',
    'VALID_EXIT',
    'VALID_SERVICE',
    'ALLOWED_OVERRIDE',
    'BLOCKED_INVALID_QR',
    'BLOCKED_EXPIRED',
    'BLOCKED_REVOKED',
    'BLOCKED_UNAVAILABLE',
    'BLOCKED_HOLIDAY',
    'BLOCKED_NON_WORKING_DAY',
    'BLOCKED_DUPLICATE',
    'BLOCKED_MAX_SCANS',
    'BLOCKED_GATE_CLOSED',
    'BLOCKED_REPEAT_ABUSE'
  )),
  is_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  display_color TEXT NOT NULL DEFAULT '#DC2626',
  reason_message TEXT NOT NULL,
  override_reason TEXT NULL,
  scan_date DATE NOT NULL,
  is_offline_sync BOOLEAN NOT NULL DEFAULT FALSE,
  device_scanned_at TIMESTAMPTZ NOT NULL,
  server_received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  clock_skew_seconds INT NOT NULL DEFAULT 0,
  sync_exception_flag BOOLEAN NOT NULL DEFAULT FALSE,
  sync_exception_reason TEXT NULL,
  resolved_at TIMESTAMPTZ NULL,
  resolved_by UUID NULL,
  resolved_by_name TEXT NULL,
  resolution_note TEXT NULL,
  scanned_by UUID NULL,
  scanned_by_name TEXT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, client_event_id)
);

CREATE INDEX IF NOT EXISTS idx_scan_events_tenant_inst_date
  ON scan_events (tenant_id, institution_id, scan_date DESC, device_scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_scan_events_card_mode
  ON scan_events (tenant_id, id_card_id, scan_mode, device_scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_scan_events_exceptions
  ON scan_events (tenant_id, institution_id, sync_exception_flag)
  WHERE sync_exception_flag = TRUE AND resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS attendance_daily (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  first_entry_at TIMESTAMPTZ NULL,
  first_entry_status TEXT NULL CHECK (first_entry_status IS NULL OR first_entry_status IN ('ON_TIME', 'LATE', 'OVERRIDE')),
  last_exit_at TIMESTAMPTZ NULL,
  entry_count INT NOT NULL DEFAULT 0,
  exit_count INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT', 'LATE', 'EXITED', 'ABSENT')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, person_id, attendance_date)
);

CREATE INDEX IF NOT EXISTS idx_attendance_daily_lookup
  ON attendance_daily (tenant_id, institution_id, attendance_date DESC);

CREATE TRIGGER trg_attendance_daily_touch BEFORE UPDATE ON attendance_daily
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS app_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'WARN' CHECK (severity IN ('INFO', 'WARN', 'CRITICAL')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_type TEXT NULL,
  entity_id UUID NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_alerts_tenant_inst
  ON app_alerts (tenant_id, institution_id, is_read, created_at DESC);

-- Enable & FORCE PostgreSQL Row-Level Security on ALL Module 3 tables
DO $$
DECLARE
  tbl TEXT;
  m3_tables TEXT[] := ARRAY['scan_devices', 'sync_batches', 'scan_events', 'attendance_daily', 'app_alerts'];
BEGIN
  FOREACH tbl IN ARRAY m3_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app.is_super_admin() OR tenant_id = app.current_tenant_id()) WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());',
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime;', tbl);
  END LOOP;
END
$$;
