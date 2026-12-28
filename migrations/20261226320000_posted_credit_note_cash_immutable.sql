-- Migration: A posted credit note or cash transaction cannot change
-- Version: 20261226320000
-- Created: 2026-12-26
--
-- Last of the posted-document guards (journals 20261226290000, invoices
-- 20261226300000, receipts and payments 20261226310000). Once these rows have
-- their journal (journal_id set) nothing in them changes in the application:
--   ar_credit_note / ap_credit_note: only updated_at may change. DELETE is
--     refused while the company and its tenant still exist. Their lines may change only
--     their description, and are not deleted while the credit note exists.
--     (What a credit note settles is kept in its allocation rows.)
--   cash_transaction (bank and cash entries, transfers, deposits, bounces,
--     refunds, advances, expense claim payments): nothing may change. DELETE is
--     not guarded: tenant clean-up deletes these rows directly, and the records
--     that point at one keep it through their foreign keys.
-- Columns added later are fixed too unless listed in the trigger arguments.
--
-- Deleting a tenant cascades to these tables through tenant_id while the
-- company row may still exist, so "being deleted with its owner" means the
-- tenant or the company is already gone. The invoice guard of 20261226300000
-- checked the company only; it is redefined here the same way.
--
-- Raises SQLSTATE JIM04 ("<Document> <number> is posted: it cannot be
-- changed"), which the API answers with 409.

-- UP migration

-- Whether a row's tenant and company both still exist (false while either is being
-- deleted). Security definer: row-level security must not hide the tenant from the check.
CREATE FUNCTION owner_still_exists(row_tenant UUID, row_entity UUID) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM tenant WHERE id = row_tenant)
     AND EXISTS (SELECT 1 FROM legal_entity WHERE id = row_entity)
$$;

CREATE OR REPLACE FUNCTION refuse_posted_invoice_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  movable CONSTANT TEXT[] := ARRAY['paid_amount', 'status', 'updated_at',
    'email_message_id', 'emailed_to', 'emailed_at', 'emailed_by', 'email_language'];
BEGIN
  IF OLD.journal_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT owner_still_exists(OLD.tenant_id, OLD.legal_entity_id) THEN
      RETURN OLD;
    END IF;
  ELSIF (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invoice % is posted: it cannot be changed or deleted; issue a credit note instead', OLD.invoice_number
    USING ERRCODE = 'JIM02';
END $fn$;

-- TG_ARGV: [0] document name for the message, [1] the number column,
-- [2] 'guard-delete' or 'no-delete-guard', [3..] columns that may change.
CREATE FUNCTION refuse_posted_document_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable TEXT[] := COALESCE(TG_ARGV[3:], ARRAY[]::TEXT[]);
BEGIN
  IF OLD.journal_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF TG_ARGV[2] <> 'guard-delete' OR NOT owner_still_exists(OLD.tenant_id, OLD.legal_entity_id) THEN
      RETURN OLD;
    END IF;
  ELSIF (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% % is posted: it cannot be changed', TG_ARGV[0], to_jsonb(OLD) ->> TG_ARGV[1]
    USING ERRCODE = 'JIM04';
END $$;

-- TG_ARGV: [0] document name, [1] parent table, [2] the line's column naming the
-- parent, [3] the parent's number column, [4..] line columns that may change.
CREATE FUNCTION refuse_posted_document_line_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable TEXT[] := COALESCE(TG_ARGV[4:], ARRAY[]::TEXT[]);
  posted_number TEXT;
BEGIN
  EXECUTE format('SELECT %I::text FROM %I WHERE id = $1 AND journal_id IS NOT NULL', TG_ARGV[3], TG_ARGV[1])
    INTO posted_number USING (to_jsonb(OLD) ->> TG_ARGV[2])::uuid;
  IF posted_number IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - movable) = (to_jsonb(OLD) - movable) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% % is posted: it cannot be changed', TG_ARGV[0], posted_number
    USING ERRCODE = 'JIM04';
END $$;

CREATE TRIGGER posted_document_immutable BEFORE UPDATE OR DELETE ON ar_credit_note
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Credit note', 'credit_number', 'guard-delete', 'updated_at');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE OR DELETE ON ap_credit_note
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Credit note', 'credit_number', 'guard-delete', 'updated_at');
CREATE TRIGGER posted_document_line_immutable BEFORE UPDATE OR DELETE ON ar_credit_note_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_line_change('Credit note', 'ar_credit_note', 'credit_note_id', 'credit_number', 'description');
CREATE TRIGGER posted_document_line_immutable BEFORE UPDATE OR DELETE ON ap_credit_note_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_line_change('Credit note', 'ap_credit_note', 'credit_note_id', 'credit_number', 'description');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON cash_transaction
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Cash transaction', 'transaction_number', 'no-delete-guard');

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_document_immutable ON cash_transaction;
DROP TRIGGER IF EXISTS posted_document_line_immutable ON ap_credit_note_line;
DROP TRIGGER IF EXISTS posted_document_line_immutable ON ar_credit_note_line;
DROP TRIGGER IF EXISTS posted_document_immutable ON ap_credit_note;
DROP TRIGGER IF EXISTS posted_document_immutable ON ar_credit_note;
DROP FUNCTION IF EXISTS refuse_posted_document_line_change();
DROP FUNCTION IF EXISTS refuse_posted_document_change();
CREATE OR REPLACE FUNCTION refuse_posted_invoice_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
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
END $fn$;
DROP FUNCTION IF EXISTS owner_still_exists(UUID, UUID);
