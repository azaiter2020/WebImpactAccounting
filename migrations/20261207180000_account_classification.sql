-- Migration: Current / non-current account classification
-- Version: 20261207180000
-- Created: 2026-12-07
--
-- IAS 1 presents assets and liabilities as current or non-current. Each
-- asset and liability account can carry that classification; the balance
-- sheet groups its lines by it. It stays NULL on equity, revenue and expense
-- accounts, and NULL on an asset or liability means "not classified yet"
-- (shown in its own group so the statement still balances).

-- UP migration
ALTER TABLE account ADD COLUMN balance_sheet_classification VARCHAR(12);

ALTER TABLE account ADD CONSTRAINT account_bs_classification_valid
  CHECK (balance_sheet_classification IN ('CURRENT', 'NON_CURRENT'));

ALTER TABLE account ADD CONSTRAINT account_bs_classification_type
  CHECK (balance_sheet_classification IS NULL OR account_type IN ('ASSET', 'LIABILITY'));

-- DOWN migration
-- DOWN
ALTER TABLE account DROP COLUMN IF EXISTS balance_sheet_classification;
