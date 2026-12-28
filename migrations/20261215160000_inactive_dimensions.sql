-- Migration: Nothing is posted to an inactive branch, department, cost or profit centre
-- Version: 20261215160000
-- Created: 2026-12-15
--
-- Branches, departments, cost centres and profit centres are retired by deactivating
-- them (journal lines refer to them, so they are not deleted). A retired one takes no
-- new postings: a journal line naming it is refused when the line is written, and a
-- journal naming it is refused when it is posted (a draft written before it was
-- retired). Lines already posted keep it. The year-end close is exempt, as for
-- accounts (migration 20261214210000).
--
-- Raises SQLSTATE JDI01, which the API answers with 409.

-- UP migration
CREATE FUNCTION journal_line_dimension_problem(l journal_line) RETURNS TEXT
LANGUAGE plpgsql STABLE AS $$
DECLARE
  found_name TEXT;
BEGIN
  IF l.branch_id IS NOT NULL THEN
    SELECT name INTO found_name FROM branch WHERE id = l.branch_id AND NOT is_active;
    IF FOUND THEN RETURN format('Journal line %s: branch %s is inactive', l.line_number, found_name); END IF;
  END IF;
  IF l.department_id IS NOT NULL THEN
    SELECT COALESCE(code, name) INTO found_name FROM department WHERE id = l.department_id AND NOT is_active;
    IF FOUND THEN RETURN format('Journal line %s: department %s is inactive', l.line_number, found_name); END IF;
  END IF;
  IF l.cost_center_id IS NOT NULL THEN
    SELECT code INTO found_name FROM cost_center WHERE id = l.cost_center_id AND NOT is_active;
    IF FOUND THEN RETURN format('Journal line %s: cost centre %s is inactive', l.line_number, found_name); END IF;
  END IF;
  IF l.profit_center_id IS NOT NULL THEN
    SELECT code INTO found_name FROM profit_center WHERE id = l.profit_center_id AND NOT is_active;
    IF FOUND THEN RETURN format('Journal line %s: profit centre %s is inactive', l.line_number, found_name); END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION check_journal_line_dimensions() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  problem TEXT;
BEGIN
  IF (SELECT source FROM journal_header WHERE id = NEW.journal_id) = 'YEAR_END_CLOSE' THEN
    RETURN NEW;
  END IF;
  problem := journal_line_dimension_problem(NEW);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'JDI01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_line_dimensions
  BEFORE INSERT OR UPDATE OF branch_id, department_id, cost_center_id, profit_center_id ON journal_line
  FOR EACH ROW EXECUTE FUNCTION check_journal_line_dimensions();

CREATE FUNCTION check_journal_dimensions_on_post() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  l journal_line;
  problem TEXT;
BEGIN
  IF NEW.status <> 'POSTED' OR OLD.status = 'POSTED' OR NEW.source = 'YEAR_END_CLOSE' THEN
    RETURN NEW;
  END IF;
  FOR l IN SELECT * FROM journal_line WHERE journal_id = NEW.id ORDER BY line_number LOOP
    problem := journal_line_dimension_problem(l);
    IF problem IS NOT NULL THEN
      RAISE EXCEPTION '%', problem USING ERRCODE = 'JDI01';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_dimensions_on_post
  BEFORE UPDATE OF status ON journal_header
  FOR EACH ROW EXECUTE FUNCTION check_journal_dimensions_on_post();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS check_journal_dimensions_on_post ON journal_header;
DROP FUNCTION IF EXISTS check_journal_dimensions_on_post();
DROP TRIGGER IF EXISTS check_journal_line_dimensions ON journal_line;
DROP FUNCTION IF EXISTS check_journal_line_dimensions();
DROP FUNCTION IF EXISTS journal_line_dimension_problem(journal_line);
