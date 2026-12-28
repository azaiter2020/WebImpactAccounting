-- UP
-- A receipt or payment by cheque: the cheque's number, its bank and the date it is drawn for (a
-- post-dated cheque's later date). Recorded beside the document; the posting is unchanged (the
-- cheque goes through the cash or bank account chosen, which may be a "cheques on hand" account
-- moved to the bank by a transfer when deposited).
ALTER TABLE ar_receipt ADD COLUMN cheque_number VARCHAR(50), ADD COLUMN cheque_bank VARCHAR(100), ADD COLUMN cheque_due_date DATE;
ALTER TABLE ap_payment ADD COLUMN cheque_number VARCHAR(50), ADD COLUMN cheque_bank VARCHAR(100), ADD COLUMN cheque_due_date DATE;
ALTER TABLE ar_receipt ADD CONSTRAINT ar_receipt_cheque_number CHECK (cheque_number IS NOT NULL OR (cheque_bank IS NULL AND cheque_due_date IS NULL));
ALTER TABLE ap_payment ADD CONSTRAINT ap_payment_cheque_number CHECK (cheque_number IS NOT NULL OR (cheque_bank IS NULL AND cheque_due_date IS NULL));
CREATE INDEX idx_ar_receipt_cheques ON ar_receipt (legal_entity_id, COALESCE(cheque_due_date, receipt_date)) WHERE cheque_number IS NOT NULL;
CREATE INDEX idx_ap_payment_cheques ON ap_payment (legal_entity_id, COALESCE(cheque_due_date, payment_date)) WHERE cheque_number IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS idx_ap_payment_cheques;
DROP INDEX IF EXISTS idx_ar_receipt_cheques;
ALTER TABLE ap_payment DROP CONSTRAINT IF EXISTS ap_payment_cheque_number;
ALTER TABLE ar_receipt DROP CONSTRAINT IF EXISTS ar_receipt_cheque_number;
ALTER TABLE ap_payment DROP COLUMN IF EXISTS cheque_due_date, DROP COLUMN IF EXISTS cheque_bank, DROP COLUMN IF EXISTS cheque_number;
ALTER TABLE ar_receipt DROP COLUMN IF EXISTS cheque_due_date, DROP COLUMN IF EXISTS cheque_bank, DROP COLUMN IF EXISTS cheque_number;
