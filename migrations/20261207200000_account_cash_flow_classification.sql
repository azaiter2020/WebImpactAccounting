-- Migration: Cash flow classification, including cash and cash equivalents
-- Version: 20261207200000
-- Created: 2026-12-07
--
-- account.cash_flow_classification existed without a constraint. It now
-- takes CASH (the account is cash or a cash equivalent: an asset), or the
-- IAS 7 activity its movements belong to: OPERATING, INVESTING or FINANCING.
-- The cash flow statement (indirect method) reports the change in CASH
-- accounts and explains it by the movements of every other account.
-- NULL on a revenue or expense account reads as operating (it is part of
-- profit); NULL on a balance sheet account means "not classified yet".

-- UP migration
ALTER TABLE account ADD CONSTRAINT account_cash_flow_classification_valid CHECK (
  cash_flow_classification IS NULL
  OR cash_flow_classification IN ('OPERATING', 'INVESTING', 'FINANCING')
  OR (cash_flow_classification = 'CASH' AND account_type = 'ASSET')
);

-- DOWN migration
-- DOWN
ALTER TABLE account DROP CONSTRAINT IF EXISTS account_cash_flow_classification_valid;
