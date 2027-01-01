-- 038: Gateway Fee Configuration & Shareable Public Invoice Payment Links

ALTER TABLE payment_gateway_configs
  ADD COLUMN IF NOT EXISTS platform_fee_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gateway_fee_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gateway_fixed_paise INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pass_fee_to_payer BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE payment_gateway_configs
SET gateway_fee_percent = 2.00, platform_fee_percent = 0.00, gateway_fixed_paise = 0, pass_fee_to_payer = TRUE,
    routing_note = 'Cards / UPI / NetBanking (~2% gateway fee; auto grossed-up so platform receives 100% net bill).'
WHERE provider = 'RAZORPAY' AND gateway_fee_percent = 0;

UPDATE payment_gateway_configs
SET gateway_fee_percent = 2.90, platform_fee_percent = 0.00, gateway_fixed_paise = 0, pass_fee_to_payer = TRUE,
    routing_note = 'International Cards (~2.9% gateway fee; auto grossed-up so platform receives 100% net bill).'
WHERE provider = 'STRIPE' AND gateway_fee_percent = 0;

UPDATE payment_gateway_configs
SET gateway_fee_percent = 0.00, platform_fee_percent = 0.00, gateway_fixed_paise = 0, pass_fee_to_payer = FALSE,
    is_active = TRUE,
    routing_note = '0% Platform & Gateway Fee — Direct UPI QR/ID payment (Org pays exact bill amount).'
WHERE provider = 'UPI';

UPDATE payment_gateway_configs
SET gateway_fee_percent = 0.00, platform_fee_percent = 0.00, gateway_fixed_paise = 0, pass_fee_to_payer = FALSE,
    is_active = TRUE,
    routing_note = '0% Platform & Gateway Fee — Direct NEFT / RTGS bank transfer (Org pays exact bill amount).'
WHERE provider = 'BANK_TRANSFER';

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS payment_link_token TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS net_amount_paise BIGINT,
  ADD COLUMN IF NOT EXISTS fee_amount_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paid_gateway TEXT,
  ADD COLUMN IF NOT EXISTS paid_reference TEXT;

UPDATE invoices SET net_amount_paise = amount_paise WHERE net_amount_paise IS NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_payment_link_token ON invoices (payment_link_token) WHERE payment_link_token IS NOT NULL;
