-- UP
-- Accruals that undo themselves: a manual journal may name the day its full reversal is posted
-- (usually the first day of the next period). The reversal is posted on that day by the system
-- once the journal is posted and that day's period is open; until it can be, why not is kept.
ALTER TABLE journal_header
  ADD COLUMN reverse_on DATE,
  ADD COLUMN auto_reversal_problem JSONB,
  ADD CONSTRAINT journal_reverse_on CHECK (reverse_on IS NULL OR (source = 'MANUAL' AND reverse_on > accounting_date));
CREATE INDEX journal_header_reverse_due ON journal_header (reverse_on) WHERE reverse_on IS NOT NULL AND status = 'POSTED';

-- DOWN
DROP INDEX IF EXISTS journal_header_reverse_due;
ALTER TABLE journal_header
  DROP CONSTRAINT IF EXISTS journal_reverse_on,
  DROP COLUMN IF EXISTS auto_reversal_problem,
  DROP COLUMN IF EXISTS reverse_on;
