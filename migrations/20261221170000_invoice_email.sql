-- Migration: Customer invoices emailed to the customer
-- Version: 20261221170000
-- Created: 2026-12-21
--
-- UP migration
-- UP
-- A posted customer invoice may be emailed to the customer's address, in
-- English or Arabic, through the email_message outbox as kind
-- 'customer_invoice', under the person who sent it. The invoice keeps the
-- latest email: to whom, when, by whom and in which language. It may be sent
-- again once the earlier email has gone (or failed, or was cancelled).

ALTER TABLE ar_invoice
  ADD COLUMN email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN emailed_to VARCHAR(254),
  ADD COLUMN emailed_at TIMESTAMPTZ,
  ADD COLUMN emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN email_language CHAR(2) CONSTRAINT ar_invoice_email_language CHECK (email_language IN ('en', 'ar')),
  ADD CONSTRAINT ar_invoice_emailed CHECK ((emailed_at IS NULL) = (emailed_to IS NULL) AND (emailed_at IS NULL) = (emailed_by IS NULL));

-- DOWN migration
-- DOWN
ALTER TABLE ar_invoice
  DROP CONSTRAINT IF EXISTS ar_invoice_emailed,
  DROP COLUMN IF EXISTS email_language,
  DROP COLUMN IF EXISTS emailed_by,
  DROP COLUMN IF EXISTS emailed_at,
  DROP COLUMN IF EXISTS emailed_to,
  DROP COLUMN IF EXISTS email_message_id;
