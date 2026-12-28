-- UP
-- A cheque the company issued that will not be paid (lost, spoiled, stale or returned): cancelled.
-- Like a customer's bounced cheque, a BOUNCE cash movement, here money back into the account the
-- payment went out of; its journal reverses the payment's and the supplier invoices it paid open again.
ALTER TABLE cash_transaction DROP CONSTRAINT cash_transaction_bounce;
ALTER TABLE cash_transaction ADD CONSTRAINT cash_transaction_bounce CHECK (transaction_type <> 'BOUNCE' OR (
  direction IN ('IN', 'OUT') AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL));

ALTER TABLE ap_payment ADD COLUMN bounced_on DATE, ADD COLUMN bounce_reason VARCHAR(500),
  ADD COLUMN bounce_transaction_id UUID REFERENCES cash_transaction(id);
ALTER TABLE ap_payment ADD CONSTRAINT ap_payment_bounce CHECK (
  (bounced_on IS NULL) = (bounce_transaction_id IS NULL) AND (bounced_on IS NULL OR (bounced_on >= payment_date AND cheque_number IS NOT NULL)));
CREATE UNIQUE INDEX idx_ap_payment_bounce ON ap_payment (bounce_transaction_id) WHERE bounce_transaction_id IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS idx_ap_payment_bounce;
ALTER TABLE ap_payment DROP CONSTRAINT IF EXISTS ap_payment_bounce;
ALTER TABLE ap_payment DROP COLUMN IF EXISTS bounce_transaction_id, DROP COLUMN IF EXISTS bounce_reason, DROP COLUMN IF EXISTS bounced_on;
DELETE FROM cash_transaction WHERE transaction_type = 'BOUNCE' AND direction = 'IN';
ALTER TABLE cash_transaction DROP CONSTRAINT IF EXISTS cash_transaction_bounce;
ALTER TABLE cash_transaction ADD CONSTRAINT cash_transaction_bounce CHECK (transaction_type <> 'BOUNCE' OR (
  direction = 'OUT' AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL));
