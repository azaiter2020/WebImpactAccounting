-- Migration: Earnings left out of the pay that percent-of-gross items apply to
-- Version: 20261226400000
-- Created: 2026-12-26
--
-- A percent-of-gross item (social security contributions) applies to gross pay.
-- Some earnings are paid but left out of that base: the owner decided on
-- 2026-12-26 that the Lebanese transport allowance is outside the NSSF base
-- (docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md). in_gross_base = false on an
-- earning leaves it out of the base of every PERCENT_OF_GROSS item
-- (modules/assets-tax-payroll-projects/payroll-calc.ts). Only earnings can be false.

-- UP migration
ALTER TABLE payroll_element ADD COLUMN in_gross_base BOOLEAN NOT NULL DEFAULT true;

-- DOWN migration
-- DOWN
ALTER TABLE payroll_element DROP COLUMN IF EXISTS in_gross_base;
