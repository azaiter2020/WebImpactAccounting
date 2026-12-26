-- Migration: Approved expense claims, completed production orders, capitalised assets and recurring-journal log rows cannot change
-- Version: 20261226360000
-- Created: 2026-12-26
--
-- Continues the posted-document guards (20261226290000 to 20261226340000) on
-- the last records that carry a posted journal:
--   expense_claim: once approved (journal_id set) only what paying it changes
--     may change: status, payment_transaction_id, advance_applied, paid_date,
--     settlement_journal_id and version. DELETE is not guarded: tenant clean-up
--     deletes these rows directly. Its lines may not change or be deleted while
--     the claim is approved, except through deleting the claim.
--   production_order: once completed (completion_journal_id set) only
--     updated_at may change, and it is not deleted while its company exists.
--   fixed_asset: once capitalised (journal_id set) its number, company,
--     category, cost, dates, residual value and units are fixed. Depreciation,
--     impairment and disposal still update their own columns, and the name,
--     description, location and custodian stay editable. It is not deleted
--     while its company exists.
--   recurring_journal_occurrence: a log row that made a journal is not changed.
-- consolidation_run is left out: a run never gets a journal yet (register G-28).
--
-- Raises SQLSTATE JIM04 ("<Document> <number> is posted: it cannot be
-- changed"), which the API answers with 409.

-- UP migration

-- Production orders name their journal completion_journal_id, so the generic
-- refuse_posted_document_change() (which reads journal_id) does not fit.
CREATE FUNCTION refuse_completed_production_order_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.completion_journal_id IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT owner_still_exists(OLD.tenant_id, OLD.legal_entity_id) THEN
      RETURN OLD;
    END IF;
  ELSIF (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Production order % is posted: it cannot be changed', OLD.order_number
    USING ERRCODE = 'JIM04';
END $$;

CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON expense_claim
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Expense claim', 'claim_number', 'no-delete-guard',
    'status', 'payment_transaction_id', 'advance_applied', 'paid_date', 'settlement_journal_id', 'version');
CREATE TRIGGER posted_document_line_immutable BEFORE UPDATE OR DELETE ON expense_claim_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_line_change('Expense claim', 'expense_claim', 'claim_id', 'claim_number');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE OR DELETE ON production_order
  FOR EACH ROW EXECUTE FUNCTION refuse_completed_production_order_change();
CREATE TRIGGER posted_document_immutable BEFORE UPDATE OR DELETE ON fixed_asset
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Fixed asset', 'asset_number', 'guard-delete',
    'name', 'description', 'location_id', 'custodian_id', 'status', 'updated_at',
    'accumulated_depreciation', 'current_book_value', 'accumulated_impairment',
    'rebase_accumulated', 'rebase_months', 'rebase_units',
    'disposal_date', 'disposal_proceeds', 'disposal_proceeds_account_id', 'disposal_gain_loss',
    'disposal_accumulated_depreciation', 'disposal_accumulated_impairment', 'disposal_journal_id');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON recurring_journal_occurrence
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Recurring journal occurrence', 'occurrence_date', 'no-delete-guard');

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_document_immutable ON recurring_journal_occurrence;
DROP TRIGGER IF EXISTS posted_document_immutable ON fixed_asset;
DROP TRIGGER IF EXISTS posted_document_immutable ON production_order;
DROP TRIGGER IF EXISTS posted_document_line_immutable ON expense_claim_line;
DROP TRIGGER IF EXISTS posted_document_immutable ON expense_claim;
DROP FUNCTION IF EXISTS refuse_completed_production_order_change();
