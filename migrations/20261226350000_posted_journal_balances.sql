-- Migration: A posted journal balances, checked by the database
-- Version: 20261226350000
-- Created: 2026-12-26
--
-- Invariant J1: debits equal credits in the functional currency. The API and the
-- subledger posters check it before posting, but nothing in the database did, so
-- any other path could post an unbalanced journal.
--
-- Constraint triggers, deferred to the end of the transaction (subledger posters
-- insert a POSTED header first and its lines after), check every journal touched
-- in the transaction that is POSTED or REVERSED when it commits:
--   journal_header: inserted, or its status changed;
--   journal_line: inserted, updated or deleted (the journal of the old and the new row).
-- A draft is not checked: drafts may be saved unbalanced and are checked when posted.
-- Each journal is checked once per transaction (remembered in the transaction-local
-- setting impact.journals_balanced), since all deferred checks run on the final rows
-- at commit. Nothing in the application runs SET CONSTRAINTS ... IMMEDIATE, which
-- would check early.
--
-- Raises SQLSTATE JBL01, which the API answers with 409.

-- UP migration
CREATE FUNCTION check_posted_journal_balances(journal UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  debits NUMERIC;
  credits NUMERIC;
  number TEXT;
  checked TEXT := COALESCE(current_setting('impact.journals_balanced', true), '');
BEGIN
  -- Deferred checks all run at commit, on the final rows: one check per journal and
  -- transaction is enough (a journal of many lines would otherwise be summed once per line).
  IF journal IS NULL OR position(journal::text IN checked) > 0 THEN
    RETURN;
  END IF;
  SELECT h.journal_number INTO number FROM journal_header h WHERE h.id = journal AND h.status IN ('POSTED', 'REVERSED');
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT COALESCE(SUM(debit_func), 0), COALESCE(SUM(credit_func), 0) INTO debits, credits
    FROM journal_line WHERE journal_id = journal;
  IF debits <> credits THEN
    RAISE EXCEPTION 'Journal % does not balance: debits % and credits % in the functional currency',
      COALESCE(number, journal::text), debits, credits
      USING ERRCODE = 'JBL01';
  END IF;
  PERFORM set_config('impact.journals_balanced', checked || journal::text || ',', true);
END $$;

CREATE FUNCTION check_posted_journal_balances_trigger() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_header' THEN
    PERFORM check_posted_journal_balances(NEW.id);
  ELSE
    IF TG_OP <> 'DELETE' THEN
      PERFORM check_posted_journal_balances(NEW.journal_id);
    END IF;
    IF TG_OP <> 'INSERT' AND (TG_OP = 'DELETE' OR OLD.journal_id IS DISTINCT FROM NEW.journal_id) THEN
      PERFORM check_posted_journal_balances(OLD.journal_id);
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER posted_journal_balances AFTER INSERT OR UPDATE OF status ON journal_header
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status IN ('POSTED', 'REVERSED'))
  EXECUTE FUNCTION check_posted_journal_balances_trigger();

CREATE CONSTRAINT TRIGGER posted_journal_balances AFTER INSERT OR UPDATE OR DELETE ON journal_line
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_posted_journal_balances_trigger();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS posted_journal_balances ON journal_line;
DROP TRIGGER IF EXISTS posted_journal_balances ON journal_header;
DROP FUNCTION IF EXISTS check_posted_journal_balances_trigger();
DROP FUNCTION IF EXISTS check_posted_journal_balances(UUID);
