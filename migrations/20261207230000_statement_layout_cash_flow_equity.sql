-- Migration: Cash flow and changes in equity statement layouts
-- Version: 20261207230000
-- Created: 2026-12-07
--
-- Statement layouts (20261207220000) covered the balance sheet and the P&L.
-- They now also cover the cash flow statement (lines take the cash effect of
-- their accounts' movements, plus opening and closing cash lines) and the
-- statement of changes in equity (lines are columns grouping equity
-- components). The lines themselves are validated by the API.

-- UP migration
ALTER TABLE statement_layout DROP CONSTRAINT statement_layout_statement_check;
ALTER TABLE statement_layout ADD CONSTRAINT statement_layout_statement_check
  CHECK (statement IN ('BALANCE_SHEET', 'PROFIT_AND_LOSS', 'CASH_FLOW', 'CHANGES_IN_EQUITY'));

-- DOWN migration
-- DOWN
DELETE FROM statement_layout WHERE statement IN ('CASH_FLOW', 'CHANGES_IN_EQUITY');
ALTER TABLE statement_layout DROP CONSTRAINT statement_layout_statement_check;
ALTER TABLE statement_layout ADD CONSTRAINT statement_layout_statement_check
  CHECK (statement IN ('BALANCE_SHEET', 'PROFIT_AND_LOSS'));
