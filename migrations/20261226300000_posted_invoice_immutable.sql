-- Migration: A posted invoice's figures cannot change
-- Version: 20261226300000
-- Created: 2026-12-26
--
-- Companion to 20261226290000 (posted journals). A customer or supplier invoice
-- is posted when it gets its journal (journal_id set). From then on its ledger
-- entry cannot change, so the invoice behind it must not either: otherwise the
-- receivables and payables ledgers drift from their control accounts. The API
-- edits and deletes only drafts; these triggers hold for every other path.
--
-- While journal_id is set:
--   ar_invoice / ap_invoice: UPDATE may change only paid_amount and status (as
--     receipts, payments, credit notes and bounced cheques settle it),
--     updated_at, and the e-mail record (email_message_id, emailed_to,
--     emailed_at, emailed_by, email_language). Every other column is fixed,
--     including columns added later. DELETE is refused while the company still
--     exists (a company or tenant being deleted takes its invoices with it).
--   ar_invoice_line / ap_invoice_line: UPDATE may change only the description and
--     the link to the sales order line it bills; DELETE is refused while the
--     invoice exists (deleting an invoice row takes its lines with it).
--
-- Raises SQLSTATE JIM02, which the API answers with 409.

-- UP migration
CREATE FUNCTION refuse_posted_invoice_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable CONSTANT TEXT[] := ARRAY['paid_amount', 'status', 'updated_at',
    'email_message_id', 'emailed_to', 'emailed_at', 'emailed_by', 'email_language'];
BEGIN
  IF OLD.journal_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM legal_entity WHERE id = OLD.legal_entity_id) THEN
      RETURN OLD;
    END IF;
  ELSIF (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invoice % is posted: it cannot be changed or deleted; issue a credit note instead', OLD.invoice_number
    USING ERRCODE = 'JIM02';
END $$;

CREATE FUNCTION refuse_posted_invoice_line_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable CONSTANT TEXT[] := ARRAY['description', 'sales_order_line_id'];
  posted_number TEXT;
BEGIN
  EXECUTE format('SELECT invoice_number FROM %I WHERE id = $1 AND journal_id IS NOT NULL',
    CASE TG_TABLE_NAME WHEN 'ar_invoice_line' THEN 'ar_invoice' ELSE 'ap_invoice' END)
    INTO posted_number USING OLD.invoice_id;
  IF posted_number IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invoice % is posted: it cannot be changed or deleted; issue a credit note instead', posted_number
    USING ERRCODE = 'JIM02';
END $$;

CREATE TRIGGER posted_invoice_immutable BEFORE UPDATE OR DELETE ON ar_invoice
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_invoice_change();
CREATE TRIGGER posted_invoice_immutable BEFORE UPDATE OR DELETE ON ap_invoice
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_invoice_change();
CREATE TRIGGER posted_invoice_line_immutable BEFORE UPDATE OR DELETE ON ar_invoice_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_invoice_line_change();
CREATE TRIGGER posted_invoice_line_immutable BEFORE UPDATE OR DELETE ON ap_invoice_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_invoice_line_change();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_invoice_line_immutable ON ap_invoice_line;
DROP TRIGGER IF EXISTS posted_invoice_line_immutable ON ar_invoice_line;
DROP TRIGGER IF EXISTS posted_invoice_immutable ON ap_invoice;
DROP TRIGGER IF EXISTS posted_invoice_immutable ON ar_invoice;
DROP FUNCTION IF EXISTS refuse_posted_invoice_line_change();
DROP FUNCTION IF EXISTS refuse_posted_invoice_change();
