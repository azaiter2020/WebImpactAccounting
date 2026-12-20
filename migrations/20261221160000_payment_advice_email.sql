-- Migration: Payment advice emails to suppliers
-- Version: 20261221160000
-- Created: 2026-12-21
--
-- UP migration
-- UP
-- A supplier payment may be followed by a payment advice emailed to the
-- supplier's address (what was paid, for which invoices, to which account),
-- once (again only if that email failed or was cancelled). The email goes
-- through the email_message outbox as kind 'payment_advice', under the person
-- who sent it.

ALTER TABLE ap_payment
  ADD COLUMN advice_email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN advice_emailed_to VARCHAR(254),
  ADD COLUMN advice_emailed_at TIMESTAMPTZ,
  ADD COLUMN advice_emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN advice_language CHAR(2) CONSTRAINT ap_payment_advice_language CHECK (advice_language IN ('en', 'ar')),
  ADD CONSTRAINT ap_payment_advice_emailed CHECK ((advice_emailed_at IS NULL) = (advice_emailed_to IS NULL) AND (advice_emailed_at IS NULL) = (advice_emailed_by IS NULL));

-- DOWN migration
-- DOWN
ALTER TABLE ap_payment
  DROP CONSTRAINT IF EXISTS ap_payment_advice_emailed,
  DROP COLUMN IF EXISTS advice_language,
  DROP COLUMN IF EXISTS advice_emailed_by,
  DROP COLUMN IF EXISTS advice_emailed_at,
  DROP COLUMN IF EXISTS advice_emailed_to,
  DROP COLUMN IF EXISTS advice_email_message_id;
