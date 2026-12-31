-- 019_temp_pass_encrypted_qr.sql
-- Stores AES-256-GCM encrypted QR payload for ACTIVE TEMP_ONE_DAY passes ONLY
-- so Admins can see live scannable QR thumbnails immediately in the Issued Temporary Passes list
-- and print the EXACT same QR (matching screen 1:1) without storing plaintext tokens.
-- Cleared automatically when a temp pass is marked RETURNED.
-- Permanent cards (EC-H) remain strictly SHA-256 hash-only.

ALTER TABLE id_cards
  ADD COLUMN IF NOT EXISTS qr_payload_enc TEXT NULL;

ALTER TABLE id_cards DROP CONSTRAINT IF EXISTS chk_temp_only_encrypted_qr;
ALTER TABLE id_cards ADD CONSTRAINT chk_temp_only_encrypted_qr
  CHECK (card_kind = 'TEMP_ONE_DAY' OR qr_payload_enc IS NULL);
