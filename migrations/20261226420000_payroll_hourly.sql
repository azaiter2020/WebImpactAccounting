-- Migration: Pay items paid by the hour (overtime)
-- Version: 20261226420000
-- Created: 2026-12-26
--
-- calculation HOURLY: an earning paid for hours typed on a payroll run's line
-- (kept in payroll_line.details.hours). The basic salary divided by the hours a
-- month it covers (the item's amount, or an employee's own) gives the hourly
-- basic; the item's rate is a premium on top (50: paid at 150%), as the
-- Lebanese Labour Code Art. 33 sets for overtime
-- (modules/assets-tax-payroll-projects/payroll-calc.ts). Only an earning, and
-- only with the hours a month above zero (checked by the API).

-- UP migration
ALTER TABLE payroll_element DROP CONSTRAINT payroll_element_calculation_check;
ALTER TABLE payroll_element ADD CONSTRAINT payroll_element_calculation_check
  CHECK (calculation IN ('FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS', 'HOURLY'));
ALTER TABLE payroll_element ADD CONSTRAINT payroll_element_hourly_earning
  CHECK (calculation <> 'HOURLY' OR (kind = 'EARNING' AND amount > 0));

-- DOWN migration
-- DOWN
ALTER TABLE payroll_element DROP CONSTRAINT IF EXISTS payroll_element_hourly_earning;
ALTER TABLE payroll_element DROP CONSTRAINT payroll_element_calculation_check;
ALTER TABLE payroll_element ADD CONSTRAINT payroll_element_calculation_check
  CHECK (calculation IN ('FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS'));
