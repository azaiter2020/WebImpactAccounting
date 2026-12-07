-- Migration: Journal editing
-- Version: 20261207160000
-- Created: 2026-12-07
--
-- DRAFT and REJECTED manual journals can be edited (PUT /journals/:id).
-- last_edited_by / last_edited_at record the latest edit, and the
-- segregation-of-duties trigger from migration 20261207130000 is extended so
-- the last editor can't approve: otherwise someone could rewrite a journal
-- another user prepared and then approve their own figures.

-- UP migration
ALTER TABLE journal_header
  ADD COLUMN last_edited_by UUID,
  ADD COLUMN last_edited_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION prevent_journal_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.approved_by IS NULL THEN
      RAISE EXCEPTION 'Segregation of duties: a journal approval must name the approver'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.created_by OR NEW.approved_by = NEW.submitted_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who created or submitted it'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.last_edited_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who last edited it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- DOWN migration
-- DOWN
CREATE OR REPLACE FUNCTION prevent_journal_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.approved_by IS NULL THEN
      RAISE EXCEPTION 'Segregation of duties: a journal approval must name the approver'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.created_by OR NEW.approved_by = NEW.submitted_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who created or submitted it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE journal_header
  DROP COLUMN IF EXISTS last_edited_at,
  DROP COLUMN IF EXISTS last_edited_by;
