-- UP
-- A customer's cheque taken into a "cheques on hand" account and later paid into the bank: the
-- transfer that carried it there. One transfer can carry several cheques (one deposit slip). A
-- cheque that bounces after it was deposited comes back out of the bank account it went into.
ALTER TABLE ar_receipt ADD COLUMN deposit_transaction_id UUID REFERENCES cash_transaction(id);
ALTER TABLE ar_receipt ADD CONSTRAINT ar_receipt_deposit CHECK (deposit_transaction_id IS NULL OR cheque_number IS NOT NULL);
CREATE INDEX idx_ar_receipt_deposit ON ar_receipt (deposit_transaction_id) WHERE deposit_transaction_id IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS idx_ar_receipt_deposit;
ALTER TABLE ar_receipt DROP CONSTRAINT IF EXISTS ar_receipt_deposit;
ALTER TABLE ar_receipt DROP COLUMN IF EXISTS deposit_transaction_id;
