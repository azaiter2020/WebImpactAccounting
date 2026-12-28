-- Migration: A posted receipt or payment's figures cannot change
-- Version: 20261226310000
-- Created: 2026-12-26
--
-- Companion to 20261226290000 (journals) and 20261226300000 (invoices). Once a
-- customer receipt or supplier payment has its journal (journal_id set), an
-- UPDATE may change only what settling, bouncing, depositing and e-mailing it
-- change:
--   unapplied_amount, status, bounced_on, bounce_reason, bounce_transaction_id,
--   deposit_transaction_id (receipts), the e-mail record (email_message_id,
--   emailed_to, emailed_at, emailed_by, email_language) and the payment advice
--   record (advice_email_message_id, advice_emailed_to, advice_emailed_at,
--   advice_emailed_by, advice_language).
-- Every other column is fixed, including columns added later.
--
-- DELETE is not guarded here: a receipt or payment that settled an invoice is
-- already kept by its allocations' foreign keys, and tenant clean-up deletes
-- these rows directly.
--
-- Raises SQLSTATE JIM03, which the API answers with 409.

-- UP migration
CREATE FUNCTION refuse_posted_settlement_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable CONSTANT TEXT[] := ARRAY['unapplied_amount', 'status', 'bounced_on', 'bounce_reason', 'bounce_transaction_id',
    'deposit_transaction_id', 'email_message_id', 'emailed_to', 'emailed_at', 'emailed_by', 'email_language',
    'advice_email_message_id', 'advice_emailed_to', 'advice_emailed_at', 'advice_emailed_by', 'advice_language'];
BEGIN
  IF OLD.journal_id IS NULL OR (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% % is posted: it cannot be changed',
    CASE TG_TABLE_NAME WHEN 'ar_receipt' THEN 'Receipt' ELSE 'Payment' END,
    CASE TG_TABLE_NAME WHEN 'ar_receipt' THEN to_jsonb(OLD) ->> 'receipt_number' ELSE to_jsonb(OLD) ->> 'payment_number' END
    USING ERRCODE = 'JIM03';
END $$;

CREATE TRIGGER posted_settlement_immutable BEFORE UPDATE ON ar_receipt
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_settlement_change();
CREATE TRIGGER posted_settlement_immutable BEFORE UPDATE ON ap_payment
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_settlement_change();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_settlement_immutable ON ap_payment;
DROP TRIGGER IF EXISTS posted_settlement_immutable ON ar_receipt;
DROP FUNCTION IF EXISTS refuse_posted_settlement_change();
