-- Migration: Declining-balance rate on asset categories
-- Version: 20261207310000
-- Created: 2026-12-07
--
-- A DECLINING_BALANCE category charges each month factor / useful life of the
-- carrying amount (factor 2 = double declining), switching to straight-line
-- when that is more. Existing declining-balance categories get factor 2; other
-- methods have none.

-- UP migration
ALTER TABLE asset_category ADD COLUMN declining_balance_factor NUMERIC(6,4);
UPDATE asset_category SET declining_balance_factor = 2 WHERE depreciation_method = 'DECLINING_BALANCE';
ALTER TABLE asset_category ADD CONSTRAINT asset_category_declining_balance_factor_check CHECK (
  (depreciation_method = 'DECLINING_BALANCE') = (declining_balance_factor IS NOT NULL)
  AND (declining_balance_factor IS NULL OR (declining_balance_factor > 0 AND declining_balance_factor <= 10))
);

-- DOWN migration
-- DOWN
ALTER TABLE asset_category DROP CONSTRAINT IF EXISTS asset_category_declining_balance_factor_check;
ALTER TABLE asset_category DROP COLUMN IF EXISTS declining_balance_factor;
