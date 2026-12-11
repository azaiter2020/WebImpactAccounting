-- Migration: Nothing is posted to a closed period
-- Version: 20261212090000
-- Created: 2026-12-12
--
-- A journal is posted only to a period that is OPEN or SOFT_CLOSE. Manual
-- journals, depreciation and FX revaluation checked this in the API, but the
-- invoice, receipt and payment poster, the asset poster and the inventory
-- poster took whatever period covered the date: a customer invoice dated in a
-- CLOSED or LOCKED month was posted into it, changing figures already closed
-- and reported. This trigger holds for every path, present and future.
-- (The year-end close needs the year's last period open, so it is no exception.)
--
-- Raises SQLSTATE JPC01, which the API answers with 409.

-- UP migration
CREATE FUNCTION check_journal_period_open() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  period_state TEXT;
  period_start DATE;
  period_end DATE;
BEGIN
  IF NEW.status <> 'POSTED' OR (TG_OP = 'UPDATE' AND OLD.status = 'POSTED' AND OLD.period_id = NEW.period_id) THEN
    RETURN NEW;
  END IF;
  SELECT state, start_date, end_date INTO period_state, period_start, period_end FROM period WHERE id = NEW.period_id;
  IF period_state IS NULL OR period_state NOT IN ('OPEN', 'SOFT_CLOSE') THEN
    RAISE EXCEPTION 'The period % to % is %: nothing can be posted to it', period_start, period_end, COALESCE(period_state, 'missing')
      USING ERRCODE = 'JPC01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_period_open
  BEFORE INSERT OR UPDATE OF status, period_id ON journal_header
  FOR EACH ROW EXECUTE FUNCTION check_journal_period_open();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS check_journal_period_open ON journal_header;
DROP FUNCTION IF EXISTS check_journal_period_open();
