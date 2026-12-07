-- Migration: Journal version (optimistic concurrency)
-- Version: 20261207170000
-- Created: 2026-12-07
--
-- Every change to a journal header (edit, submit, approve, reject, post, ...)
-- raises its version by one, whatever code path makes it. A client sends back
-- the version it loaded when it edits a journal; if the journal changed in
-- the meantime the API answers 409 instead of silently overwriting it.
-- Line edits always go through the header update, so they bump it too.

-- UP migration
ALTER TABLE journal_header ADD COLUMN version INT NOT NULL DEFAULT 1;

CREATE FUNCTION bump_journal_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

CREATE TRIGGER bump_version BEFORE UPDATE ON journal_header
  FOR EACH ROW EXECUTE FUNCTION bump_journal_version();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS bump_version ON journal_header;
DROP FUNCTION IF EXISTS bump_journal_version();
ALTER TABLE journal_header DROP COLUMN IF EXISTS version;
