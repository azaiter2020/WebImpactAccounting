-- Migration: One depreciation run per period, and book value = cost - accumulated depreciation
-- Version: 20261207300000
-- Created: 2026-12-07
--
-- Depreciation now runs nightly as well as by hand. A period may hold one run,
-- so the job and a manual run (or two of either) can't depreciate it twice.
--
-- fixed_asset.current_book_value was set to cost - residual value when an asset
-- was created, so the residual was subtracted again when depreciating. The
-- carrying amount is cost less accumulated depreciation (IAS 16.6).

-- UP migration
CREATE UNIQUE INDEX depreciation_run_entity_period_key ON depreciation_run (legal_entity_id, period_id);

UPDATE fixed_asset SET current_book_value = acquisition_cost - accumulated_depreciation;

-- DOWN migration
-- DOWN
UPDATE fixed_asset SET current_book_value = GREATEST(0, acquisition_cost - residual_value - accumulated_depreciation);

DROP INDEX IF EXISTS depreciation_run_entity_period_key;
