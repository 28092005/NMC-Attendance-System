-- 003_audit_immutability.sql: Make audit_logs strictly append-only at the database layer.
-- Also enforce immutability of historical institution_settings rows (new saves insert new versions).

CREATE OR REPLACE FUNCTION app.prevent_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % operation is forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_no_update ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_update
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.prevent_audit_mutation();

-- Revoke UPDATE/DELETE from runtime role directly as defense in depth
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM app_runtime;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.prevent_settings_version_overwrite() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'institution_settings rows are immutable history versions; insert a new version instead';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inst_settings_immutable ON institution_settings;
CREATE TRIGGER trg_inst_settings_immutable
  BEFORE UPDATE ON institution_settings
  FOR EACH ROW EXECUTE FUNCTION app.prevent_settings_version_overwrite();
