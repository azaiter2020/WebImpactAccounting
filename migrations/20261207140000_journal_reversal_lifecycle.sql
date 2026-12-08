-- Migration: Journal reversal lifecycle
-- Version: 20261207140000
-- Created: 2026-12-07
--
-- A reversal is an ordinary journal (source 'REVERSAL') that goes through
-- draft -> submit -> approve -> post. The journal it reverses stays POSTED
-- until posted reversals cover every one of its lines in full; only then is
-- it marked REVERSED (the API does that in the same transaction as the post).
-- A journal may be reversed in several partial steps.
--
-- reverses_journal_id links a reversal to the journal it reverses. It
-- replaces looking the original up through document_reference JSON, and lets
-- the API total what has already been reversed (or is pending) per line.

-- UP migration
ALTER TABLE journal_header
  ADD COLUMN reverses_journal_id UUID REFERENCES journal_header(id);

CREATE INDEX idx_journal_header_reverses ON journal_header (reverses_journal_id)
  WHERE reverses_journal_id IS NOT NULL;

-- Reversals created before this migration carry the link in document_reference.
UPDATE journal_header
SET reverses_journal_id = (document_reference->>'id')::uuid
WHERE source = 'REVERSAL'
  AND document_reference->>'type' = 'journal_entry'
  AND reverses_journal_id IS NULL;

-- Before this migration an original was marked REVERSED as soon as its DRAFT
-- reversal was created. Put back any whose reversal has not been posted.
UPDATE journal_header o
SET status = 'POSTED', reversed_by = NULL, reversed_at = NULL,
    reversal_journal_id = NULL, reversal_reason = NULL
WHERE o.status = 'REVERSED'
  AND NOT EXISTS (
    SELECT 1 FROM journal_header r
    WHERE r.id = o.reversal_journal_id AND r.status = 'POSTED'
  );

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_journal_header_reverses;
ALTER TABLE journal_header DROP COLUMN IF EXISTS reverses_journal_id;
