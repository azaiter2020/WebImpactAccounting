-- Migration: Index for the next JE journal number
-- Version: 20261226370000
-- Created: 2026-12-26
--
-- A new manual journal takes the next JE-n number of its company: the largest
-- n so far plus one, read while the company's numbering lock is held
-- (modules/accounting/journal-drafts.ts insertManualJournal). Without an index
-- that read scans every JE journal of the company, inside the lock, so every
-- create waits longer as the ledger grows. This partial expression index lets
-- MAX(n) read one index entry. Its predicate is the query's, word for word,
-- which the planner needs to use it; numbers of more than 18 digits (which do
-- not fit a bigint) are left out of both.

-- UP migration
CREATE INDEX journal_header_je_number_idx
  ON journal_header (legal_entity_id, (substring(journal_number FROM 4)::bigint))
  WHERE journal_number ~ '^JE-[0-9]{1,18}$';

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS journal_header_je_number_idx;
