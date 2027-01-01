-- 039: Allow standalone invoice checkouts in payment_transactions (nullable subscription_id) & clean routing_note dashes

ALTER TABLE payment_transactions
  ALTER COLUMN subscription_id DROP NOT NULL;

UPDATE payment_gateway_configs
SET routing_note = '0% Platform & Gateway Fee - Direct UPI QR/ID payment (Org pays exact bill amount).'
WHERE provider = 'UPI';

UPDATE payment_gateway_configs
SET routing_note = '0% Platform & Gateway Fee - Direct NEFT / RTGS bank transfer (Org pays exact bill amount).'
WHERE provider = 'BANK_TRANSFER';
