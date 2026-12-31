-- 030: Targeted bell notifications, real-time m-Wallet shop charges & status, Principal-only approvals

-- 1. Allow targeted per-user notifications in campus_notices (NULL = broadcast to audience)
ALTER TABLE campus_notices
  ADD COLUMN IF NOT EXISTS recipient_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS notification_kind TEXT NOT NULL DEFAULT 'BROADCAST';

CREATE INDEX IF NOT EXISTS idx_campus_notices_recipient
  ON campus_notices(tenant_id, recipient_user_id, created_at DESC);

-- 2. Extend wallet_transactions for Campus Shops (Book Stall / Other Shop) and explicit status tracking
ALTER TABLE wallet_transactions
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'SUCCESS',
  ADD COLUMN IF NOT EXISTS shop_label TEXT;

ALTER TABLE wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_txn_type_check;

ALTER TABLE wallet_transactions
  ADD CONSTRAINT wallet_transactions_txn_type_check
  CHECK (txn_type = ANY (ARRAY['TOP_UP'::text, 'MESS_CHARGE'::text, 'CANTEEN_CHARGE'::text, 'SHOP_CHARGE'::text, 'REFUND'::text, 'ADJUSTMENT'::text]));

ALTER TABLE wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_status_check;

ALTER TABLE wallet_transactions
  ADD CONSTRAINT wallet_transactions_status_check
  CHECK (status = ANY (ARRAY['SUCCESS'::text, 'FAILED'::text, 'REFUNDED'::text]));

-- 3. Move any remaining legacy PENDING_CLASS gate passes directly to Principal queue (PENDING_FINAL)
UPDATE gate_pass_requests SET status = 'PENDING_FINAL' WHERE status = 'PENDING_CLASS';

-- 4. Retain privileges for app_runtime and app_migrator
GRANT SELECT, INSERT, UPDATE, DELETE ON campus_notices, notice_reads, wallet_transactions, wallets, gate_pass_requests TO app_runtime;
GRANT ALL PRIVILEGES ON campus_notices, notice_reads, wallet_transactions, wallets, gate_pass_requests TO app_migrator;
