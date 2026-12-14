-- Migration: An inactive company's journals do not change
-- Version: 20261215140000
-- Created: 2026-12-15
--
-- A company (legal entity) is ACTIVE or INACTIVE. An inactive company keeps its books
-- for reading and reporting, but nothing in them changes. The API refuses every change
-- under /entities/:entityId while the company is inactive. Journal actions are addressed
-- by journal id (/journals/:id/...), so this trigger refuses any new or changed journal
-- in an inactive company, on every path (background jobs included).
--
-- Raises SQLSTATE JEI01, which the API answers with 409.

-- UP migration
ALTER TABLE legal_entity ADD CONSTRAINT legal_entity_status_known CHECK (status IN ('ACTIVE', 'INACTIVE'));

CREATE FUNCTION check_journal_entity_active() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entity_status TEXT;
  entity_name TEXT;
BEGIN
  SELECT status, name INTO entity_status, entity_name FROM legal_entity WHERE id = NEW.legal_entity_id;
  IF entity_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'The company % is inactive: reactivate it to change its journals', entity_name USING ERRCODE = 'JEI01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_journal_entity_active
  BEFORE INSERT OR UPDATE ON journal_header
  FOR EACH ROW EXECUTE FUNCTION check_journal_entity_active();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS check_journal_entity_active ON journal_header;
DROP FUNCTION IF EXISTS check_journal_entity_active();
ALTER TABLE legal_entity DROP CONSTRAINT IF EXISTS legal_entity_status_known;
