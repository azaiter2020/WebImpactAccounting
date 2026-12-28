-- Migration: Maternity leave as its own leave type
-- Version: 20261227100000
-- Created: 2026-12-27
--
-- employee_leave.leave_type may be MATERNITY, counted apart in the year's
-- balances (modules/assets-tax-payroll-projects/employee-leave.ts). It is paid
-- leave: it does not show among the unpaid leave on a run. The Lebanese pack
-- gives the statutory length as guidance (10 weeks on full pay, Labour Code
-- Art. 28 as amended by Law 267 of 2014).

-- UP migration
ALTER TABLE employee_leave DROP CONSTRAINT employee_leave_type;
ALTER TABLE employee_leave ADD CONSTRAINT employee_leave_type CHECK (leave_type IN ('ANNUAL', 'SICK', 'UNPAID', 'MATERNITY', 'OTHER'));

-- DOWN migration
-- DOWN
ALTER TABLE employee_leave DROP CONSTRAINT employee_leave_type;
ALTER TABLE employee_leave ADD CONSTRAINT employee_leave_type CHECK (leave_type IN ('ANNUAL', 'SICK', 'UNPAID', 'OTHER'));
