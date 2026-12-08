-- Migration: Fiscal calendar integrity
-- Version: 20261208120000
-- Created: 2026-12-08
--
-- Journals, reports and depreciation find "the" period of an entity that
-- contains a date. That only works when an entity's periods never overlap, so:
--   * an entity's fiscal years (fiscal_calendar) do not overlap,
--   * a fiscal year's periods do not overlap,
--   * a period lies inside its fiscal year (and a fiscal year cannot shrink
--     away from its periods),
--   * neither ends before it starts.
-- Together these mean no two periods of an entity overlap.

-- UP migration
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE fiscal_calendar
  ADD CONSTRAINT fiscal_calendar_dates_check CHECK (end_date >= start_date),
  ADD CONSTRAINT fiscal_calendar_no_overlap
    EXCLUDE USING gist (legal_entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&);

ALTER TABLE period
  ADD CONSTRAINT period_dates_check CHECK (end_date >= start_date),
  ADD CONSTRAINT period_number_check CHECK (period_number BETWEEN 1 AND 13),
  ADD CONSTRAINT period_no_overlap
    EXCLUDE USING gist (fiscal_calendar_id WITH =, daterange(start_date, end_date, '[]') WITH &&);

CREATE OR REPLACE FUNCTION period_within_fiscal_year() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM fiscal_calendar c
    WHERE c.id = NEW.fiscal_calendar_id AND NEW.start_date >= c.start_date AND NEW.end_date <= c.end_date
  ) THEN
    RAISE EXCEPTION 'Period % to % is outside its fiscal year', NEW.start_date, NEW.end_date
      USING ERRCODE = 'check_violation', CONSTRAINT = 'period_within_fiscal_year';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER period_within_fiscal_year
  BEFORE INSERT OR UPDATE OF start_date, end_date, fiscal_calendar_id ON period
  FOR EACH ROW EXECUTE FUNCTION period_within_fiscal_year();

CREATE OR REPLACE FUNCTION fiscal_year_covers_periods() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM period p
    WHERE p.fiscal_calendar_id = NEW.id AND (p.start_date < NEW.start_date OR p.end_date > NEW.end_date)
  ) THEN
    RAISE EXCEPTION 'Fiscal year % to % would leave periods outside it', NEW.start_date, NEW.end_date
      USING ERRCODE = 'check_violation', CONSTRAINT = 'period_within_fiscal_year';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER fiscal_year_covers_periods
  BEFORE UPDATE OF start_date, end_date ON fiscal_calendar
  FOR EACH ROW EXECUTE FUNCTION fiscal_year_covers_periods();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS fiscal_year_covers_periods ON fiscal_calendar;
DROP FUNCTION IF EXISTS fiscal_year_covers_periods();
DROP TRIGGER IF EXISTS period_within_fiscal_year ON period;
DROP FUNCTION IF EXISTS period_within_fiscal_year();
ALTER TABLE period
  DROP CONSTRAINT IF EXISTS period_no_overlap,
  DROP CONSTRAINT IF EXISTS period_number_check,
  DROP CONSTRAINT IF EXISTS period_dates_check;
ALTER TABLE fiscal_calendar
  DROP CONSTRAINT IF EXISTS fiscal_calendar_no_overlap,
  DROP CONSTRAINT IF EXISTS fiscal_calendar_dates_check;
DROP EXTENSION IF EXISTS btree_gist;
