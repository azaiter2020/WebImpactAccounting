-- UP
-- Salaries paid, payroll deductions and contributions paid over, and assets bought or sold through the bank have no
-- receipt, payment or cash_transaction: only the journal their record points to. A bank statement line can now be
-- matched to that journal (apps/api/src/modules/ar-ap-cash/cash-journals.ts says which journals count).
-- Nothing already stored changes, and payments made before this can be matched too.
ALTER TABLE bank_statement_line
  ADD COLUMN matched_journal_id UUID REFERENCES journal_header(id),
  DROP CONSTRAINT bank_statement_line_one_match,
  ADD CONSTRAINT bank_statement_line_one_match CHECK (
    (status = 'MATCHED') = (num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id, matched_journal_id) = 1)
    AND num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id, matched_journal_id) <= 1
  );
CREATE UNIQUE INDEX bank_statement_line_journal_once ON bank_statement_line (matched_journal_id) WHERE matched_journal_id IS NOT NULL;

-- DOWN
-- Lines matched to a journal go back to unmatched.
UPDATE bank_statement_line SET matched_journal_id = NULL, status = 'UNMATCHED', matched_by = NULL, matched_at = NULL
  WHERE matched_journal_id IS NOT NULL;
DROP INDEX IF EXISTS bank_statement_line_journal_once;
ALTER TABLE bank_statement_line
  DROP CONSTRAINT bank_statement_line_one_match,
  DROP COLUMN matched_journal_id,
  ADD CONSTRAINT bank_statement_line_one_match CHECK (
    (status = 'MATCHED') = (num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id) = 1)
    AND num_nonnulls(matched_receipt_id, matched_payment_id, matched_cash_transaction_id) <= 1
  );
