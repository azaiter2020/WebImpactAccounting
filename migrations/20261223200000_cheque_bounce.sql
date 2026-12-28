-- UP
-- A customer's cheque that came back unpaid. The bounce is a cash movement of type BOUNCE: money out
-- of the account the receipt went into, on the day it bounced, back onto the customer's account. Its
-- journal reverses the receipt's; the invoices the receipt paid are open again from that day. Any bank
-- charge is an ordinary bank entry; nothing is charged to the customer here.
ALTER TABLE cash_transaction DROP CONSTRAINT cash_transaction_type;
ALTER TABLE cash_transaction ADD CONSTRAINT cash_transaction_type
  CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE'));
ALTER TABLE cash_transaction ADD CONSTRAINT cash_transaction_bounce CHECK (transaction_type <> 'BOUNCE' OR (
  direction = 'OUT' AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL));

ALTER TABLE ar_receipt ADD COLUMN bounced_on DATE, ADD COLUMN bounce_reason VARCHAR(500),
  ADD COLUMN bounce_transaction_id UUID REFERENCES cash_transaction(id);
ALTER TABLE ar_receipt ADD CONSTRAINT ar_receipt_bounce CHECK (
  (bounced_on IS NULL) = (bounce_transaction_id IS NULL) AND (bounced_on IS NULL OR (bounced_on >= receipt_date AND cheque_number IS NOT NULL)));
CREATE UNIQUE INDEX idx_ar_receipt_bounce ON ar_receipt (bounce_transaction_id) WHERE bounce_transaction_id IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS idx_ar_receipt_bounce;
ALTER TABLE ar_receipt DROP CONSTRAINT IF EXISTS ar_receipt_bounce;
ALTER TABLE ar_receipt DROP COLUMN IF EXISTS bounce_transaction_id, DROP COLUMN IF EXISTS bounce_reason, DROP COLUMN IF EXISTS bounced_on;
DELETE FROM cash_transaction WHERE transaction_type = 'BOUNCE';
ALTER TABLE cash_transaction DROP CONSTRAINT IF EXISTS cash_transaction_bounce;
ALTER TABLE cash_transaction DROP CONSTRAINT IF EXISTS cash_transaction_type;
ALTER TABLE cash_transaction ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND'));
