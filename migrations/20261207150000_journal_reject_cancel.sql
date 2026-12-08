-- Migration: Journal rejection and cancellation
-- Version: 20261207150000
-- Created: 2026-12-07
--
-- Records who rejected or cancelled a journal, when and why, and enforces the
-- journal status lifecycle in the database:
--
--   DRAFT     -> SUBMITTED, CANCELLED
--   SUBMITTED -> APPROVED, REJECTED, CANCELLED
--   APPROVED  -> POSTED, REJECTED
--   REJECTED  -> SUBMITTED, CANCELLED
--   POSTED    -> REVERSED
--   REVERSED, CANCELLED: final
--
-- A posted journal can only be undone by a reversal journal. Any other status
-- change raises SQLSTATE JST01, which the API maps to 409. Inserting a journal
-- in any status (subledger postings insert POSTED) is not affected.

-- UP migration
ALTER TABLE journal_header
  ADD COLUMN rejected_by UUID,
  ADD COLUMN rejected_at TIMESTAMPTZ,
  ADD COLUMN rejection_reason TEXT,
  ADD COLUMN cancelled_by UUID,
  ADD COLUMN cancelled_at TIMESTAMPTZ,
  ADD COLUMN cancellation_reason TEXT;

CREATE FUNCTION enforce_journal_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) IN (
    ('DRAFT', 'SUBMITTED'), ('DRAFT', 'CANCELLED'),
    ('SUBMITTED', 'APPROVED'), ('SUBMITTED', 'REJECTED'), ('SUBMITTED', 'CANCELLED'),
    ('APPROVED', 'POSTED'), ('APPROVED', 'REJECTED'),
    ('REJECTED', 'SUBMITTED'), ('REJECTED', 'CANCELLED'),
    ('POSTED', 'REVERSED')
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A journal cannot go from % to %', OLD.status, NEW.status
    USING ERRCODE = 'JST01';
END $$;

CREATE TRIGGER enforce_status_transition BEFORE UPDATE OF status ON journal_header
  FOR EACH ROW EXECUTE FUNCTION enforce_journal_status_transition();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS enforce_status_transition ON journal_header;
DROP FUNCTION IF EXISTS enforce_journal_status_transition();
ALTER TABLE journal_header
  DROP COLUMN IF EXISTS cancellation_reason,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS cancelled_by,
  DROP COLUMN IF EXISTS rejection_reason,
  DROP COLUMN IF EXISTS rejected_at,
  DROP COLUMN IF EXISTS rejected_by;
