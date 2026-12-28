-- Migration: The remaining posted records cannot change
-- Version: 20261226340000
-- Created: 2026-12-26
--
-- The records below are written once and then get their journal; nothing in the
-- application changes them afterwards. With the generic trigger function of
-- 20261226320000, an UPDATE of any of them is refused once journal_id is set,
-- by any path:
--   amortization_posting, asset_impairment, credit_loss_run, fx_revaluation_run,
--   landed_cost, payroll_remittance, project_cost, goods_receipt,
--   elimination_entry, and the settlement allocations (ar_receipt_allocation,
--   ap_payment_allocation, ar_credit_note_allocation, ap_credit_note_allocation).
-- Setting journal_id the first time is not affected. DELETE is not guarded here:
-- these rows go with their parent records and their tenant.
-- (expense_claim and fixed_asset keep changing after posting — payment, depreciation,
-- disposal — and are left to their own checks.)
--
-- Raises SQLSTATE JIM04 ("<Record> <number, date or id> is posted: it cannot be
-- changed"), which the API answers with 409. These records have no edit screens,
-- so the message has no translated code.

-- UP migration
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON amortization_posting
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Amortization posting', 'posting_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON asset_impairment
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Impairment', 'impairment_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON credit_loss_run
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Credit loss run', 'as_of_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON fx_revaluation_run
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('FX revaluation', 'revaluation_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON landed_cost
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Landed cost', 'landed_cost_number', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON payroll_remittance
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Payroll remittance', 'payment_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON project_cost
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Project cost', 'cost_date', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON goods_receipt
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Goods receipt', 'receipt_number', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON elimination_entry
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Elimination entry', 'id', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON ar_receipt_allocation
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Allocation', 'id', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON ap_payment_allocation
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Allocation', 'id', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON ar_credit_note_allocation
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Allocation', 'id', 'no-delete-guard');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON ap_credit_note_allocation
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Allocation', 'id', 'no-delete-guard');

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_document_immutable ON ap_credit_note_allocation;
DROP TRIGGER IF EXISTS posted_document_immutable ON ar_credit_note_allocation;
DROP TRIGGER IF EXISTS posted_document_immutable ON ap_payment_allocation;
DROP TRIGGER IF EXISTS posted_document_immutable ON ar_receipt_allocation;
DROP TRIGGER IF EXISTS posted_document_immutable ON elimination_entry;
DROP TRIGGER IF EXISTS posted_document_immutable ON goods_receipt;
DROP TRIGGER IF EXISTS posted_document_immutable ON project_cost;
DROP TRIGGER IF EXISTS posted_document_immutable ON payroll_remittance;
DROP TRIGGER IF EXISTS posted_document_immutable ON landed_cost;
DROP TRIGGER IF EXISTS posted_document_immutable ON fx_revaluation_run;
DROP TRIGGER IF EXISTS posted_document_immutable ON credit_loss_run;
DROP TRIGGER IF EXISTS posted_document_immutable ON asset_impairment;
DROP TRIGGER IF EXISTS posted_document_immutable ON amortization_posting;
