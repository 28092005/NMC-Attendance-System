-- 015_module2_people_cards_qr.sql
-- Module 2: People Directory (Students & Staff), Per-Institution ID Card Templates,
-- Signed Zero-PII QR ID Cards (Level H permanent, Level Q temp), One Active Card Per Person constraint,
-- and Bulk Import Job History. All tables strictly tenant-scoped with FORCE ROW LEVEL SECURITY.

CREATE TABLE IF NOT EXISTS people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  unique_id TEXT NOT NULL, -- SRN / Roll / Staff Employee ID
  person_type TEXT NOT NULL DEFAULT 'STUDENT' CHECK (person_type IN ('STUDENT', 'STAFF')),
  full_name TEXT NOT NULL,
  class_name TEXT NULL,
  section TEXT NULL,
  gender TEXT NULL CHECK (gender IS NULL OR gender IN ('MALE', 'FEMALE', 'OTHER')),
  date_of_birth DATE NULL,
  blood_group TEXT NULL,
  phone TEXT NULL,
  guardian_name TEXT NULL,
  guardian_phone TEXT NULL,
  photo_url TEXT NULL, -- uploaded asset key or external/Drive link
  custom_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, unique_id)
);
CREATE INDEX IF NOT EXISTS idx_people_tenant_inst_search ON people (tenant_id, institution_id, lower(full_name));
CREATE INDEX IF NOT EXISTS idx_people_unique_id ON people (tenant_id, lower(unique_id));

CREATE TRIGGER trg_people_touch BEFORE UPDATE ON people
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS card_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Default ID Card',
  orientation TEXT NOT NULL DEFAULT 'HORIZONTAL' CHECK (orientation IN ('HORIZONTAL', 'VERTICAL')),
  card_size TEXT NOT NULL DEFAULT 'CR80' CHECK (card_size IN ('CR80', 'A7', 'CUSTOM')),
  width_mm NUMERIC(6,2) NOT NULL DEFAULT 85.60 CHECK (width_mm >= 40 AND width_mm <= 210),
  height_mm NUMERIC(6,2) NOT NULL DEFAULT 54.00 CHECK (height_mm >= 40 AND height_mm <= 297),
  include_back BOOLEAN NOT NULL DEFAULT TRUE,
  show_fields JSONB NOT NULL DEFAULT '["photo","full_name","unique_id","class_section","blood_group","guardian_phone","qr"]'::jsonb,
  back_fields JSONB NOT NULL DEFAULT '["institution_address","emergency_phone","instructions"]'::jsonb,
  primary_color TEXT NOT NULL DEFAULT '#0F2747',
  accent_color TEXT NOT NULL DEFAULT '#0D9488',
  qr_size_mm NUMERIC(5,2) NOT NULL DEFAULT 26.00 CHECK (qr_size_mm >= 25.00), -- min 2.5cm x 2.5cm
  quiet_zone_modules INT NOT NULL DEFAULT 4 CHECK (quiet_zone_modules >= 4),
  show_cut_lines BOOLEAN NOT NULL DEFAULT TRUE,
  show_scissors_icon BOOLEAN NOT NULL DEFAULT TRUE,
  print_note TEXT NOT NULL DEFAULT 'Matte lamination recommended to reduce scanner glare. Keep white border intact.',
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, name)
);

CREATE TRIGGER trg_card_templates_touch BEFORE UPDATE ON card_templates
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS id_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  person_id UUID NULL REFERENCES people(id) ON DELETE CASCADE,
  unique_id TEXT NOT NULL, -- SRN/Staff ID or temp pass code (stored inside QR payload)
  card_kind TEXT NOT NULL DEFAULT 'PERMANENT' CHECK (card_kind IN ('PERMANENT', 'TEMP_ONE_DAY')),
  card_version INT NOT NULL DEFAULT 1 CHECK (card_version >= 1),
  error_correction TEXT NOT NULL CHECK (error_correction IN ('H', 'Q')), -- NEVER L or M!
  token_hash TEXT NOT NULL UNIQUE, -- SHA-256 hex ONLY; raw random token never stored in DB!
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REPLACED', 'REVOKED', 'EXPIRED')),
  issue_reason TEXT NOT NULL DEFAULT 'INITIAL' CHECK (issue_reason IN ('INITIAL', 'LOST', 'FORGOTTEN', 'DAMAGED', 'TEMP_PASS')),
  notes TEXT NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NULL,
  max_scans INT NULL,
  is_given BOOLEAN NOT NULL DEFAULT TRUE,
  is_returned BOOLEAN NOT NULL DEFAULT FALSE,
  returned_at TIMESTAMPTZ NULL,
  issued_by UUID NULL,
  issued_by_name TEXT NULL,
  deactivated_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_id_cards_tenant_inst_status ON id_cards (tenant_id, institution_id, status, card_kind);
CREATE INDEX IF NOT EXISTS idx_id_cards_person ON id_cards (tenant_id, person_id, card_version DESC);
CREATE INDEX IF NOT EXISTS idx_id_cards_issued_day ON id_cards (tenant_id, issued_by, created_at DESC);

-- CRITICAL DB CONSTRAINT: Strictly ONE active permanent ID card per person!
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_permanent_card_per_person
  ON id_cards (tenant_id, person_id)
  WHERE status = 'ACTIVE' AND card_kind = 'PERMANENT' AND person_id IS NOT NULL;

-- Enforce permanent = H and temp = Q at the database layer
ALTER TABLE id_cards DROP CONSTRAINT IF EXISTS chk_card_ec_by_kind;
ALTER TABLE id_cards ADD CONSTRAINT chk_card_ec_by_kind
  CHECK ((card_kind = 'PERMANENT' AND error_correction = 'H') OR (card_kind = 'TEMP_ONE_DAY' AND error_correction = 'Q'));

CREATE TRIGGER trg_id_cards_touch BEFORE UPDATE ON id_cards
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE IF NOT EXISTS card_import_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  total_rows INT NOT NULL DEFAULT 0,
  created_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  cards_issued_count INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  column_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  uploaded_by UUID NULL,
  uploaded_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable & FORCE PostgreSQL Row-Level Security on ALL Module 2 tables
DO $$
DECLARE
  tbl TEXT;
  m2_tables TEXT[] := ARRAY['people', 'card_templates', 'id_cards', 'card_import_jobs'];
BEGIN
  FOREACH tbl IN ARRAY m2_tables LOOP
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

-- Seed default card templates for existing institutions (aligned with their branding colours)
INSERT INTO card_templates (tenant_id, institution_id, name, primary_color, accent_color)
SELECT i.tenant_id, i.id, 'Default ID Card',
       COALESCE(b.primary_color, '#0F2747'),
       COALESCE(b.accent_color, '#0D9488')
FROM institutions i
LEFT JOIN branding_configs b ON b.institution_id = i.id
ON CONFLICT (tenant_id, institution_id, name) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON people, card_templates, id_cards, card_import_jobs TO app_runtime;
  END IF;
END
$$;
