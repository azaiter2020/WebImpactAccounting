-- Migration: Statement layout effective dates
-- Version: 20261207250000
-- Created: 2026-12-07
--
-- Each layout version may say when it is in force (accounting engine spec
-- §8.2: effectiveFrom / effectiveTo); either end may stay open. A report run
-- without a version uses the latest version in force on its date, the
-- entity's own when one is in force, else the tenant's template. Versions
-- stay immutable: to change a layout from a date, save a new version
-- effective from that date (the latest version wins where versions overlap).

-- UP migration
ALTER TABLE statement_layout ADD COLUMN effective_from DATE;
ALTER TABLE statement_layout ADD COLUMN effective_to DATE;
ALTER TABLE statement_layout ADD CONSTRAINT statement_layout_effective_dates CHECK (
  effective_from IS NULL OR effective_to IS NULL OR effective_to >= effective_from
);

-- DOWN migration
-- DOWN
ALTER TABLE statement_layout DROP COLUMN IF EXISTS effective_to;
ALTER TABLE statement_layout DROP COLUMN IF EXISTS effective_from;
