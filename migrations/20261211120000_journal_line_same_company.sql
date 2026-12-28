-- Migration: A journal line uses only its own company's records
-- Version: 20261211120000
-- Created: 2026-12-11
--
-- A journal belongs to one legal entity, and so must everything its lines
-- name: the account (through its chart) and, when given, the customer,
-- supplier, employee, asset, project, cost center, department, profit center,
-- branch and tax code. The API checks this where data comes in; this trigger
-- is the backstop for every path that writes journal lines (manual journals,
-- invoices, receipts, payments, depreciation, FX revaluation, inventory).
--
-- Foreign keys alone did not ensure it: half of these columns have none, and
-- a foreign key check ignores row-level security, so a line could name
-- another company's record, or even another tenant's. Here the lookups run
-- as the caller, so under the app role another tenant's rows are invisible
-- and are refused too.
--
-- Raises SQLSTATE JLC01, which the API answers with 400.

-- UP migration
CREATE FUNCTION check_journal_line_company() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entity UUID;
  wrong TEXT;
BEGIN
  SELECT legal_entity_id INTO entity FROM journal_header WHERE id = NEW.journal_id;

  IF NOT EXISTS (
    SELECT 1 FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
    WHERE a.id = NEW.account_id AND c.legal_entity_id = entity
  ) THEN
    wrong := 'account';
  ELSIF NEW.customer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customer WHERE id = NEW.customer_id AND legal_entity_id = entity) THEN
    wrong := 'customer';
  ELSIF NEW.supplier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM supplier WHERE id = NEW.supplier_id AND legal_entity_id = entity) THEN
    wrong := 'supplier';
  ELSIF NEW.employee_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payroll_employee WHERE id = NEW.employee_id AND legal_entity_id = entity) THEN
    wrong := 'employee';
  ELSIF NEW.asset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM fixed_asset WHERE id = NEW.asset_id AND legal_entity_id = entity) THEN
    wrong := 'asset';
  ELSIF NEW.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project WHERE id = NEW.project_id AND legal_entity_id = entity) THEN
    wrong := 'project';
  ELSIF NEW.cost_center_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cost_center WHERE id = NEW.cost_center_id AND legal_entity_id = entity) THEN
    wrong := 'cost center';
  ELSIF NEW.department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM department WHERE id = NEW.department_id AND legal_entity_id = entity) THEN
    wrong := 'department';
  ELSIF NEW.profit_center_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM profit_center WHERE id = NEW.profit_center_id AND legal_entity_id = entity) THEN
    wrong := 'profit center';
  ELSIF NEW.branch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM branch WHERE id = NEW.branch_id AND legal_entity_id = entity) THEN
    wrong := 'branch';
  ELSIF NEW.tax_code_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tax_code WHERE id = NEW.tax_code_id AND legal_entity_id = entity) THEN
    wrong := 'tax code';
  END IF;

  IF wrong IS NOT NULL THEN
    RAISE EXCEPTION 'Journal line %: the % is not one of this company''s', NEW.line_number, wrong
      USING ERRCODE = 'JLC01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_line_company
  BEFORE INSERT OR UPDATE OF journal_id, account_id, customer_id, supplier_id, employee_id, asset_id, project_id,
    cost_center_id, department_id, profit_center_id, branch_id, tax_code_id
  ON journal_line
  FOR EACH ROW EXECUTE FUNCTION check_journal_line_company();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS check_journal_line_company ON journal_line;
DROP FUNCTION IF EXISTS check_journal_line_company();
