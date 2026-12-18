-- Migration: Receipts and payments name their cash or bank account
-- Version: 20261219100000
-- Created: 2026-12-19
--
-- A receipt or payment recorded which ledger account its journal hit, but not
-- which cash or bank account it went through, and two cash accounts can share
-- a ledger account. Each now names it. Existing ones are filled in where their
-- journal hits the ledger account of exactly one cash account of the company
-- in their currency; any other stays empty rather than guessed.

ALTER TABLE ar_receipt ADD COLUMN cash_account_id UUID REFERENCES cash_account(id);
ALTER TABLE ap_payment ADD COLUMN cash_account_id UUID REFERENCES cash_account(id);
CREATE INDEX idx_ar_receipt_cash_account ON ar_receipt (cash_account_id);
CREATE INDEX idx_ap_payment_cash_account ON ap_payment (cash_account_id);

UPDATE ar_receipt d SET cash_account_id = (
  SELECT MIN(c.id::text)::uuid FROM cash_account c
   WHERE c.legal_entity_id = d.legal_entity_id AND c.currency = d.currency
     AND c.gl_account_id IN (SELECT l.account_id FROM journal_line l WHERE l.journal_id = d.journal_id)
  HAVING COUNT(*) = 1)
WHERE d.cash_account_id IS NULL AND d.journal_id IS NOT NULL;

UPDATE ap_payment d SET cash_account_id = (
  SELECT MIN(c.id::text)::uuid FROM cash_account c
   WHERE c.legal_entity_id = d.legal_entity_id AND c.currency = d.currency
     AND c.gl_account_id IN (SELECT l.account_id FROM journal_line l WHERE l.journal_id = d.journal_id)
  HAVING COUNT(*) = 1)
WHERE d.cash_account_id IS NULL AND d.journal_id IS NOT NULL;

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_ap_payment_cash_account;
DROP INDEX IF EXISTS idx_ar_receipt_cash_account;
ALTER TABLE ap_payment DROP COLUMN IF EXISTS cash_account_id;
ALTER TABLE ar_receipt DROP COLUMN IF EXISTS cash_account_id;
