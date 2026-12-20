-- Migration: Supplier bank details
-- Version: 20261221140000
-- Created: 2026-12-21
--
-- UP migration
-- UP
-- Where a supplier is paid: bank, account holder, IBAN or local account number,
-- SWIFT/BIC. Changing a supplier's bank details is the classic way to divert a
-- payment, so whoever last changed them (and when) is kept, and that person may
-- not release a payment run that pays the supplier (checked by the API).
-- A released run keeps, on each line, the bank details it was released with.

ALTER TABLE supplier
  ADD COLUMN bank_name VARCHAR(255),
  ADD COLUMN bank_account_name VARCHAR(255),
  ADD COLUMN bank_account_number VARCHAR(50),
  ADD COLUMN iban VARCHAR(34),
  ADD COLUMN swift_bic VARCHAR(11),
  ADD COLUMN bank_details_changed_by UUID REFERENCES "user"(id),
  ADD COLUMN bank_details_changed_at TIMESTAMPTZ,
  ADD CONSTRAINT supplier_iban_format CHECK (iban IS NULL OR iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  ADD CONSTRAINT supplier_swift_format CHECK (swift_bic IS NULL OR swift_bic ~ '^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$');

ALTER TABLE ap_payment_run_line ADD COLUMN bank_details JSONB;

-- DOWN migration
-- DOWN
ALTER TABLE ap_payment_run_line DROP COLUMN IF EXISTS bank_details;
ALTER TABLE supplier
  DROP CONSTRAINT IF EXISTS supplier_swift_format,
  DROP CONSTRAINT IF EXISTS supplier_iban_format,
  DROP COLUMN IF EXISTS bank_details_changed_at,
  DROP COLUMN IF EXISTS bank_details_changed_by,
  DROP COLUMN IF EXISTS swift_bic,
  DROP COLUMN IF EXISTS iban,
  DROP COLUMN IF EXISTS bank_account_number,
  DROP COLUMN IF EXISTS bank_account_name,
  DROP COLUMN IF EXISTS bank_name;
