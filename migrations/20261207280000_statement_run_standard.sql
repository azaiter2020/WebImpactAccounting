-- Migration: Saved runs of the fixed statements
-- Version: 20261207280000
-- Created: 2026-12-07
--
-- Saved statement runs (20261207270000) covered statements on a layout. Runs
-- of the fixed (IAS 1) balance sheet, P&L, cash flow and changes in equity
-- are saved too: they have no layout, so the layout columns may be null
-- (all three together).

-- UP migration
ALTER TABLE statement_run ALTER COLUMN layout_id DROP NOT NULL;
ALTER TABLE statement_run ALTER COLUMN layout_code DROP NOT NULL;
ALTER TABLE statement_run ALTER COLUMN layout_version DROP NOT NULL;
ALTER TABLE statement_run ADD CONSTRAINT statement_run_layout_complete CHECK (
  (layout_id IS NULL) = (layout_code IS NULL) AND (layout_id IS NULL) = (layout_version IS NULL)
);
ALTER TABLE statement_run ADD CONSTRAINT statement_run_statement_valid CHECK (
  statement IN ('BALANCE_SHEET', 'PROFIT_AND_LOSS', 'CASH_FLOW', 'CHANGES_IN_EQUITY')
);

-- DOWN migration
-- DOWN
DELETE FROM statement_run WHERE layout_id IS NULL;
ALTER TABLE statement_run DROP CONSTRAINT IF EXISTS statement_run_statement_valid;
ALTER TABLE statement_run DROP CONSTRAINT IF EXISTS statement_run_layout_complete;
ALTER TABLE statement_run ALTER COLUMN layout_version SET NOT NULL;
ALTER TABLE statement_run ALTER COLUMN layout_code SET NOT NULL;
ALTER TABLE statement_run ALTER COLUMN layout_id SET NOT NULL;
