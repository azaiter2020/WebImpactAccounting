-- Migration: Payment reminders sent by email
-- Version: 20261221150000
-- Created: 2026-12-21
--
-- UP migration
-- UP
-- A recorded payment reminder may be emailed to the customer's address, once
-- (again only if that email failed or was cancelled). The email goes through the
-- email_message outbox as kind 'payment_reminder', under the person who sent it.

ALTER TABLE ar_payment_reminder
  ADD COLUMN email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN emailed_to VARCHAR(254),
  ADD COLUMN emailed_at TIMESTAMPTZ,
  ADD COLUMN emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN email_language CHAR(2) CONSTRAINT ar_payment_reminder_email_language CHECK (email_language IN ('en', 'ar')),
  ADD CONSTRAINT ar_payment_reminder_emailed CHECK ((emailed_at IS NULL) = (emailed_to IS NULL) AND (emailed_at IS NULL) = (emailed_by IS NULL));

-- DOWN migration
-- DOWN
ALTER TABLE ar_payment_reminder
  DROP CONSTRAINT IF EXISTS ar_payment_reminder_emailed,
  DROP COLUMN IF EXISTS email_language,
  DROP COLUMN IF EXISTS emailed_by,
  DROP COLUMN IF EXISTS emailed_at,
  DROP COLUMN IF EXISTS emailed_to,
  DROP COLUMN IF EXISTS email_message_id;
