-- Migration: Nothing is posted to an account that cannot take it
-- Version: 20261214210000
-- Created: 2026-12-14
--
-- An account takes postings only while it is active, not blocked for posting,
-- within its active dates on the journal's accounting date, and (when it is
-- restricted to one currency) in that currency. Manual journals checked this
-- in the API when created or edited, but nothing else did: invoices, receipts,
-- payments, stock movements, assets, depreciation, payroll, FX revaluation and
-- reversals posted to blocked or inactive accounts, and a draft created while
-- its account was open was still posted after the account was blocked.
--
-- Checked when a journal becomes POSTED (all its lines) and when a line is
-- added to a journal that is already POSTED (the document posters write the
-- header first). The year-end close is exempt: it must clear the balance of an
-- account blocked during the year.
--
-- Raises SQLSTATE JAP01, which the API answers with 409.

-- UP migration
CREATE FUNCTION journal_line_account_problem(line_account UUID, line_currency TEXT, line_no INT, on_date DATE) RETURNS TEXT
LANGUAGE plpgsql STABLE AS $$
DECLARE
  a RECORD;
BEGIN
  SELECT code, is_active, blocked_for_posting, active_from, active_to, currency_restriction INTO a FROM account WHERE id = line_account;
  IF NOT FOUND THEN
    RETURN NULL; -- the company trigger (JLC01) answers for unknown accounts
  ELSIF NOT a.is_active THEN
    RETURN format('Journal line %s: account %s is inactive', line_no, a.code);
  ELSIF a.blocked_for_posting THEN
    RETURN format('Journal line %s: account %s is blocked for posting', line_no, a.code);
  ELSIF on_date < a.active_from OR (a.active_to IS NOT NULL AND on_date > a.active_to) THEN
    RETURN format('Journal line %s: account %s is open for posting from %s%s, not on %s', line_no, a.code, a.active_from,
                  CASE WHEN a.active_to IS NULL THEN '' ELSE ' to ' || a.active_to END, on_date);
  ELSIF a.currency_restriction IS NOT NULL AND btrim(a.currency_restriction) <> btrim(line_currency) THEN
    RETURN format('Journal line %s: account %s takes only %s, not %s', line_no, a.code, btrim(a.currency_restriction), btrim(line_currency));
  END IF;
  RETURN NULL;
END;
$$;

-- A journal becoming POSTED: every line.
CREATE FUNCTION check_journal_accounts_postable() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  problem TEXT;
BEGIN
  IF NEW.status <> 'POSTED' OR NEW.source = 'YEAR_END_CLOSE' OR (TG_OP = 'UPDATE' AND OLD.status = 'POSTED') THEN
    RETURN NEW;
  END IF;
  SELECT journal_line_account_problem(l.account_id, l.currency, l.line_number, NEW.accounting_date) INTO problem
  FROM journal_line l
  WHERE l.journal_id = NEW.id AND journal_line_account_problem(l.account_id, l.currency, l.line_number, NEW.accounting_date) IS NOT NULL
  ORDER BY l.line_number LIMIT 1;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'JAP01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_accounts_postable
  BEFORE UPDATE OF status ON journal_header
  FOR EACH ROW EXECUTE FUNCTION check_journal_accounts_postable();

-- A line written into a journal that is already POSTED.
CREATE FUNCTION check_posted_line_account() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  h RECORD;
  problem TEXT;
BEGIN
  SELECT status, source, accounting_date INTO h FROM journal_header WHERE id = NEW.journal_id;
  IF h.status IS DISTINCT FROM 'POSTED' OR h.source = 'YEAR_END_CLOSE' THEN
    RETURN NEW;
  END IF;
  problem := journal_line_account_problem(NEW.account_id, NEW.currency, NEW.line_number, h.accounting_date);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'JAP01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_posted_line_account
  BEFORE INSERT OR UPDATE OF account_id, currency ON journal_line
  FOR EACH ROW EXECUTE FUNCTION check_posted_line_account();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS check_posted_line_account ON journal_line;
DROP FUNCTION IF EXISTS check_posted_line_account();
DROP TRIGGER IF EXISTS check_journal_accounts_postable ON journal_header;
DROP FUNCTION IF EXISTS check_journal_accounts_postable();
DROP FUNCTION IF EXISTS journal_line_account_problem(UUID, TEXT, INT, DATE);
