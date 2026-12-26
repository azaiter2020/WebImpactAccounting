-- Migration: Pay items for salary tax: untaxed earnings and rounding the tax up
-- Version: 20261226380000
-- Created: 2026-12-26
--
-- Lebanese salary tax (docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md section 4)
-- applies its brackets to taxable pay less the employee's family deductions,
-- leaves some earnings (the transport allowance) out, and rounds each
-- employee's tax up to the next 10,000. The rates and amounts stay company data;
-- these columns let a pay item say so (modules/assets-tax-payroll-projects/payroll-calc.ts):
--   taxable     an earning that is false is paid but left out of the tax base;
--   round_up_to a table (BRACKETS) item's amount is rounded up to a multiple of it.
-- A table item's amount, unused until now, is its tax-free allowance for the
-- period (an employee's own amount replaces it).

-- UP migration
ALTER TABLE payroll_element
  ADD COLUMN taxable BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN round_up_to NUMERIC(19,4) CHECK (round_up_to IS NULL OR round_up_to > 0);

-- DOWN migration
-- DOWN
ALTER TABLE payroll_element DROP COLUMN IF EXISTS round_up_to, DROP COLUMN IF EXISTS taxable;
