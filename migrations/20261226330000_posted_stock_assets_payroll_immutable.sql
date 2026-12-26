-- Migration: Posted stock movements, depreciation runs and payroll runs cannot change
-- Version: 20261226330000
-- Created: 2026-12-26
--
-- Extends the posted-document guards (20261226290000..20261226320000) with the
-- generic trigger functions of 20261226320000 to the remaining records whose
-- figures a posted journal carries. Once journal_id is set:
--   inventory_movement: only returned_after_invoice_id may change (a return
--     after the supplier invoice is linked to that invoice). Deleted only with
--     its tenant or company.
--   depreciation_run: nothing may change; its lines (depreciation_line) neither.
--     Not delete-guarded: tenant clean-up deletes runs directly, taking their
--     lines with them.
--   payroll_run: only what paying it records may change (paid_date,
--     payroll_cash_account_id, payment_journal_id, status, updated_at); its
--     lines (payroll_line) not at all. Not delete-guarded, as depreciation runs.
--
-- Raises SQLSTATE JIM04 ("<Record> <number> is posted: it cannot be changed"),
-- which the API answers with 409.

-- UP migration
CREATE TRIGGER posted_document_immutable BEFORE UPDATE OR DELETE ON inventory_movement
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Stock movement', 'movement_number', 'guard-delete', 'returned_after_invoice_id');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON depreciation_run
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Depreciation run', 'run_date', 'no-delete-guard');
CREATE TRIGGER posted_document_line_immutable BEFORE UPDATE OR DELETE ON depreciation_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_line_change('Depreciation run', 'depreciation_run', 'run_id', 'run_date');
CREATE TRIGGER posted_document_immutable BEFORE UPDATE ON payroll_run
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_change('Payroll run', 'run_number', 'no-delete-guard',
    'paid_date', 'payroll_cash_account_id', 'payment_journal_id', 'status', 'updated_at');
CREATE TRIGGER posted_document_line_immutable BEFORE UPDATE OR DELETE ON payroll_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_document_line_change('Payroll run', 'payroll_run', 'run_id', 'run_number');

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_document_line_immutable ON payroll_line;
DROP TRIGGER IF EXISTS posted_document_immutable ON payroll_run;
DROP TRIGGER IF EXISTS posted_document_line_immutable ON depreciation_line;
DROP TRIGGER IF EXISTS posted_document_immutable ON depreciation_run;
DROP TRIGGER IF EXISTS posted_document_immutable ON inventory_movement;
