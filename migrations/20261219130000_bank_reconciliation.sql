-- Migration: Bank statements matched to receipts, payments and transfers
-- Version: 20261219130000
-- Created: 2026-12-19
--
-- bank_statement and bank_statement_line existed but nothing wrote them, and a
-- line could only point at a cash_transaction. A statement line is now matched
-- to the receipt, payment or transfer it shows, each of them at most once per
-- account, so what the bank shows and what the books hold can be compared.

ALTER TABLE bank_statement
  ADD COLUMN created_by UUID,
  ADD COLUMN idempotency_key VARCHAR(255),
  ADD CONSTRAINT bank_statement_format CHECK (import_format IN ('MANUAL', 'CSV')),
  ADD CONSTRAINT bank_statement_idempotency UNIQUE (legal_entity_id, idempotency_key);

-- The table has never held a row, so the account column can be required at once.
ALTER TABLE bank_statement_line
  ADD COLUMN cash_account_id UUID NOT NULL REFERENCES cash_account(id),
  ADD COLUMN matched_receipt_id UUID REFERENCES ar_receipt(id),
  ADD COLUMN matched_payment_id UUID REFERENCES ap_payment(id),
  ADD COLUMN matched_by UUID,
  ADD COLUMN matched_at TIMESTAMPTZ,
  ADD CONSTRAINT bank_statement_line_amount CHECK (amount <> 0),
  ADD CONSTRAINT bank_statement_line_status CHECK (status IN ('UNMATCHED', 'MATCHED')),
  ADD CONSTRAINT bank_statement_line_one_match CHECK (
    (status = 'MATCHED') = (num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id) = 1)
    AND num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id) <= 1
  );

CREATE INDEX idx_bank_statement_account_date ON bank_statement (cash_account_id, statement_date);
CREATE INDEX idx_bank_statement_line_account ON bank_statement_line (cash_account_id);
CREATE UNIQUE INDEX bank_statement_line_receipt_once ON bank_statement_line (matched_receipt_id) WHERE matched_receipt_id IS NOT NULL;
CREATE UNIQUE INDEX bank_statement_line_payment_once ON bank_statement_line (matched_payment_id) WHERE matched_payment_id IS NOT NULL;
-- A transfer shows on both accounts' statements: once on each.
CREATE UNIQUE INDEX bank_statement_line_transfer_once ON bank_statement_line (cash_account_id, matched_cash_transaction_id)
  WHERE matched_cash_transaction_id IS NOT NULL;

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS bank_statement_line_transfer_once;
DROP INDEX IF EXISTS bank_statement_line_payment_once;
DROP INDEX IF EXISTS bank_statement_line_receipt_once;
DROP INDEX IF EXISTS idx_bank_statement_line_account;
DROP INDEX IF EXISTS idx_bank_statement_account_date;
ALTER TABLE bank_statement_line
  DROP CONSTRAINT bank_statement_line_one_match,
  DROP CONSTRAINT bank_statement_line_status,
  DROP CONSTRAINT bank_statement_line_amount,
  DROP COLUMN matched_at,
  DROP COLUMN matched_by,
  DROP COLUMN matched_payment_id,
  DROP COLUMN matched_receipt_id,
  DROP COLUMN cash_account_id;
ALTER TABLE bank_statement
  DROP CONSTRAINT bank_statement_idempotency,
  DROP CONSTRAINT bank_statement_format,
  DROP COLUMN idempotency_key,
  DROP COLUMN created_by;
