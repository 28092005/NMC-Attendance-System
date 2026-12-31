-- Module 2 Enhancement: Visitor Desk, Event/Annual Day Family Passes,
-- Session-Based Reusable Badges, and Real-Time Return/Exit Tracking.

ALTER TABLE id_cards
  ADD COLUMN IF NOT EXISTS pass_category TEXT NOT NULL DEFAULT 'TEMP_PERSON',
  ADD COLUMN IF NOT EXISTS return_required BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS reusable_badge BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS visitor_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS visitor_phone TEXT NULL,
  ADD COLUMN IF NOT EXISTS visitor_purpose TEXT NULL,
  ADD COLUMN IF NOT EXISTS whom_to_meet TEXT NULL,
  ADD COLUMN IF NOT EXISTS event_batch_id UUID NULL,
  ADD COLUMN IF NOT EXISTS guests_allowed INT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'id_cards_pass_category_check'
  ) THEN
    ALTER TABLE id_cards
      ADD CONSTRAINT id_cards_pass_category_check
      CHECK (pass_category IN ('TEMP_PERSON', 'VISITOR', 'EVENT_FAMILY'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'id_cards_guests_allowed_check'
  ) THEN
    ALTER TABLE id_cards
      ADD CONSTRAINT id_cards_guests_allowed_check
      CHECK (guests_allowed >= 1 AND guests_allowed <= 50);
  END IF;
END $$;

ALTER TABLE id_cards DROP CONSTRAINT IF EXISTS id_cards_status_check;
ALTER TABLE id_cards
  ADD CONSTRAINT id_cards_status_check
  CHECK (status IN ('ACTIVE', 'REPLACED', 'REVOKED', 'EXPIRED', 'AVAILABLE'));

CREATE TABLE IF NOT EXISTS event_pass_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  event_name TEXT NOT NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until TIMESTAMPTZ NOT NULL,
  guests_per_pass INT NOT NULL DEFAULT 1 CHECK (guests_per_pass >= 1 AND guests_per_pass <= 50),
  max_gate_scans INT NOT NULL DEFAULT 2 CHECK (max_gate_scans >= 1 AND max_gate_scans <= 20),
  return_required BOOLEAN NOT NULL DEFAULT FALSE,
  total_generated INT NOT NULL DEFAULT 0,
  created_by UUID NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_event_pass_batches_tenant_inst
  ON event_pass_batches (tenant_id, institution_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_id_cards_temp_category_status
  ON id_cards (tenant_id, institution_id, pass_category, status)
  WHERE card_kind = 'TEMP_ONE_DAY';

ALTER TABLE event_pass_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_pass_batches FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS event_pass_batches_tenant_iso ON event_pass_batches;
CREATE POLICY event_pass_batches_tenant_iso ON event_pass_batches
  USING (app.is_super_admin() OR tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_super_admin() OR tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON event_pass_batches TO app_runtime;
