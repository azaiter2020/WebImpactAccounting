-- Migration: Record invoice, receipt and payment events in the outbox
-- Version: 20261216130000
-- Created: 2026-12-16
--
-- Webhooks could only send journal_posted. These triggers write, in the same
-- transaction as the change:
--   customer_invoice_posted / supplier_invoice_posted  when an invoice becomes POSTED
--   customer_invoice_paid   / supplier_invoice_paid    when an invoice becomes PAID
--   customer_receipt_recorded / supplier_payment_recorded when a receipt or payment is recorded POSTED
-- Amounts are decimal strings, so no precision is lost in JSON.

-- UP migration
CREATE FUNCTION document_invoice_outbox() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  side text := CASE TG_TABLE_NAME WHEN 'ar_invoice' THEN 'customer' ELSE 'supplier' END;
  party uuid := CASE TG_TABLE_NAME WHEN 'ar_invoice' THEN (to_jsonb(NEW)->>'customer_id')::uuid
                                    ELSE (to_jsonb(NEW)->>'supplier_id')::uuid END;
BEGIN
  INSERT INTO outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
  VALUES (
    NEW.tenant_id, TG_TABLE_NAME, NEW.id,
    side || '_invoice_' || lower(NEW.status),
    jsonb_build_object(
      'invoiceId', NEW.id, 'invoiceNumber', NEW.invoice_number, 'legalEntityId', NEW.legal_entity_id,
      side || 'Id', party, 'invoiceDate', NEW.invoice_date, 'dueDate', NEW.due_date, 'currency', NEW.currency,
      'totalAmount', NEW.total_amount::text, 'paidAmount', NEW.paid_amount::text, 'journalId', NEW.journal_id
    )
  );
  RETURN NULL;
END $$;

CREATE FUNCTION document_payment_outbox() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ar boolean := TG_TABLE_NAME = 'ar_receipt';
  doc jsonb := to_jsonb(NEW);
BEGIN
  INSERT INTO outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
  VALUES (
    NEW.tenant_id, TG_TABLE_NAME, NEW.id,
    CASE WHEN ar THEN 'customer_receipt_recorded' ELSE 'supplier_payment_recorded' END,
    CASE WHEN ar THEN jsonb_build_object(
      'receiptId', NEW.id, 'receiptNumber', doc->>'receipt_number', 'customerId', doc->>'customer_id', 'receiptDate', doc->>'receipt_date')
    ELSE jsonb_build_object(
      'paymentId', NEW.id, 'paymentNumber', doc->>'payment_number', 'supplierId', doc->>'supplier_id', 'paymentDate', doc->>'payment_date')
    END || jsonb_build_object(
      'legalEntityId', NEW.legal_entity_id, 'currency', NEW.currency, 'amount', NEW.amount::text,
      'paymentMethod', NEW.payment_method, 'reference', NEW.reference
    )
  );
  RETURN NULL;
END $$;

CREATE TRIGGER ar_invoice_outbox AFTER UPDATE OF status ON ar_invoice
  FOR EACH ROW WHEN (NEW.status IN ('POSTED', 'PAID') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION document_invoice_outbox();
CREATE TRIGGER ap_invoice_outbox AFTER UPDATE OF status ON ap_invoice
  FOR EACH ROW WHEN (NEW.status IN ('POSTED', 'PAID') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION document_invoice_outbox();
CREATE TRIGGER ar_receipt_outbox AFTER INSERT ON ar_receipt
  FOR EACH ROW WHEN (NEW.status = 'POSTED')
  EXECUTE FUNCTION document_payment_outbox();
CREATE TRIGGER ap_payment_outbox AFTER INSERT ON ap_payment
  FOR EACH ROW WHEN (NEW.status = 'POSTED')
  EXECUTE FUNCTION document_payment_outbox();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS ap_payment_outbox ON ap_payment;
DROP TRIGGER IF EXISTS ar_receipt_outbox ON ar_receipt;
DROP TRIGGER IF EXISTS ap_invoice_outbox ON ap_invoice;
DROP TRIGGER IF EXISTS ar_invoice_outbox ON ar_invoice;
DROP FUNCTION IF EXISTS document_payment_outbox();
DROP FUNCTION IF EXISTS document_invoice_outbox();
