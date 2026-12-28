-- UP
-- Bad debts written off (IFRS 9.5.4.4): a customer invoice that will not be
-- collected is written off as a customer credit note marked write_off, with one
-- line to the allowance for credit losses (or, with no allowance, to an expense
-- account) and no tax. It is drafted by someone who may set the allowance
-- (ar.allowance.manage) and posted by someone else, like any credit note:
-- Dr allowance (or expense), Cr receivable, journal source AR_WRITE_OFF. It is
-- never more than the invoice has open, so nothing is left on the account.
ALTER TABLE ar_credit_note ADD COLUMN write_off BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE ar_credit_note ADD CONSTRAINT ar_credit_note_write_off_no_tax CHECK (NOT write_off OR tax_amount = 0);

-- DOWN
ALTER TABLE ar_credit_note DROP CONSTRAINT IF EXISTS ar_credit_note_write_off_no_tax;
ALTER TABLE ar_credit_note DROP COLUMN IF EXISTS write_off;
