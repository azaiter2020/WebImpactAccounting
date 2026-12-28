-- Migration: A posted journal's figures cannot change
-- Version: 20261226290000
-- Created: 2026-12-26
--
-- Invariant J3 (docs/phase-0 accounting engine spec): a posted journal is
-- immutable; it is undone only by a reversal journal. The status lifecycle
-- trigger (20261207150000) already stops a posted journal going back to
-- draft, and the API edits only drafts and rejected journals. But nothing in
-- the database stopped a direct UPDATE or DELETE of a posted journal's lines,
-- or a change of its date, period, currency or rate, by any path.
--
-- These triggers hold for every path. They protect what the figures and
-- reports are made of:
--   journal_line: the line itself (no DELETE), and on UPDATE its journal,
--     number, account, amounts, currency, rate, tax, party and dimensions.
--     The line description may still be corrected.
--   journal_header: tenant, company, number, accounting date, period,
--     currencies, rate, the journal it reverses, who created and who posted it.
--     Status (to REVERSED), the reversal fields, descriptions, attachments and
--     the auto-reversal note may still change.
-- Both apply while the journal is POSTED or REVERSED. A line removed because
-- its journal row is being deleted (ON DELETE CASCADE) is not refused: the
-- journal is already gone when the line is deleted.
--
-- Raises SQLSTATE JIM01, which the API answers with 409.

-- UP migration
CREATE FUNCTION refuse_posted_journal_line_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  journal_status TEXT;
BEGIN
  SELECT status INTO journal_status FROM journal_header WHERE id = OLD.journal_id;
  IF journal_status IS NULL OR journal_status NOT IN ('POSTED', 'REVERSED') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.journal_id, NEW.line_number, NEW.account_id,
      NEW.debit_txn, NEW.credit_txn, NEW.debit_func, NEW.credit_func, NEW.currency, NEW.exchange_rate,
      NEW.customer_id, NEW.supplier_id, NEW.employee_id, NEW.asset_id, NEW.project_id,
      NEW.cost_center_id, NEW.department_id, NEW.profit_center_id, NEW.branch_id,
      NEW.tax_code_id, NEW.tax_amount_func, NEW.tax_classification)
    IS NOT DISTINCT FROM (OLD.journal_id, OLD.line_number, OLD.account_id,
      OLD.debit_txn, OLD.credit_txn, OLD.debit_func, OLD.credit_func, OLD.currency, OLD.exchange_rate,
      OLD.customer_id, OLD.supplier_id, OLD.employee_id, OLD.asset_id, OLD.project_id,
      OLD.cost_center_id, OLD.department_id, OLD.profit_center_id, OLD.branch_id,
      OLD.tax_code_id, OLD.tax_amount_func, OLD.tax_classification) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Journal % is %: its lines cannot be changed; reverse it instead', OLD.journal_id, journal_status
    USING ERRCODE = 'JIM01';
END $$;

CREATE TRIGGER posted_journal_line_immutable BEFORE UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_journal_line_change();

CREATE FUNCTION refuse_posted_journal_header_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status NOT IN ('POSTED', 'REVERSED') THEN
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.legal_entity_id, NEW.journal_number, NEW.accounting_date, NEW.period_id,
      NEW.transaction_currency, NEW.functional_currency, NEW.exchange_rate,
      NEW.reverses_journal_id, NEW.created_by, NEW.posted_by)
    IS NOT DISTINCT FROM (OLD.tenant_id, OLD.legal_entity_id, OLD.journal_number, OLD.accounting_date, OLD.period_id,
      OLD.transaction_currency, OLD.functional_currency, OLD.exchange_rate,
      OLD.reverses_journal_id, OLD.created_by, OLD.posted_by) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Journal % is %: its date, period, currency, rate and company cannot be changed; reverse it instead', OLD.id, OLD.status
    USING ERRCODE = 'JIM01';
END $$;

CREATE TRIGGER posted_journal_header_immutable BEFORE UPDATE ON journal_header
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_journal_header_change();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_journal_header_immutable ON journal_header;
DROP FUNCTION IF EXISTS refuse_posted_journal_header_change();
DROP TRIGGER IF EXISTS posted_journal_line_immutable ON journal_line;
DROP FUNCTION IF EXISTS refuse_posted_journal_line_change();
