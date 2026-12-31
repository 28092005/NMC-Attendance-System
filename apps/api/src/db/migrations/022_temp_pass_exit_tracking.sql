-- Track gate exit scans on temporary passes so UI clearly alerts
-- when a person scanned EXIT at the gate without returning the temp pass.
ALTER TABLE id_cards
  ADD COLUMN IF NOT EXISTS exit_scanned_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS exit_scan_gate TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_id_cards_temp_exit_unreturned
  ON id_cards (tenant_id, institution_id, exit_scanned_at)
  WHERE card_kind = 'TEMP_ONE_DAY' AND is_returned = FALSE AND exit_scanned_at IS NOT NULL;
