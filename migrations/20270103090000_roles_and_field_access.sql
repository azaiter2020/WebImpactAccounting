-- Migration: Company-made roles, field permissions, and customer relations as a module of its own
-- Version: 20270103090000
-- Created: 2027-01-03
--
-- 1. Permissions for sensitive fields: what an employee is paid, an employee's personal details, a
--    supplier's bank details, a customer's credit limit, and what stock costs. Each role, a company's own
--    included, that could see or change such a field before still can: nothing changes until a company
--    makes a role without them.
-- 2. Customer relations was switched off together with sales and receivables. It now has a switch of its
--    own (services/modules.ts); companies with sales switched off keep customer relations off.
-- 3. A company's own role cannot take the name of another of its roles, whatever the letter case, nor the
--    name of a role the programs know by name.

-- UP migration
INSERT INTO permission (module, action, description) VALUES
  ('inventory', 'item.cost_read', 'See what stock costs: unit costs, stock values and sales margins'),
  ('ar', 'customer.credit_read', 'See customers'' credit limits'),
  ('ar', 'customer.credit_update', 'Change customers'' credit limits'),
  ('ap', 'supplier.bank_read', 'See suppliers'' bank details'),
  ('ap', 'supplier.bank_update', 'Change suppliers'' bank details'),
  ('payroll', 'employee.pay_read', 'See what employees are paid: salaries, pay items, payroll runs and payslips'),
  ('payroll', 'employee.pay_update', 'Change employees'' salaries and pay items'),
  ('payroll', 'employee.personal_read', 'See employees'' social security numbers and bank accounts'),
  ('payroll', 'employee.personal_update', 'Change employees'' social security numbers and bank accounts')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at, expires_at)
SELECT DISTINCT ON (rp.role_id, field.id, rp.scope_type, rp.scope_id)
       rp.role_id, field.id, rp.scope_type, rp.scope_id, rp.granted_by, now(), rp.expires_at
FROM (VALUES
  ('inventory.item.cost_read', 'inventory.item.read'), ('inventory.item.cost_read', 'manufacturing.read'), ('inventory.item.cost_read', 'ar.invoice.read'),
  ('inventory.item.cost_read', 'inventory.reconcile'), ('inventory.item.cost_read', 'ap.invoice.read'), ('inventory.item.cost_read', 'inventory.landed_cost.create'),
  ('ar.customer.credit_read', 'ar.customer.read'), ('ar.customer.credit_read', 'ar.invoice.read'),
  ('ar.customer.credit_update', 'ar.customer.update'), ('ar.customer.credit_update', 'ar.customer.create'),
  ('ap.supplier.bank_read', 'ap.supplier.read'), ('ap.supplier.bank_read', 'ap.invoice.read'),
  ('ap.supplier.bank_read', 'ap.payment.create'), ('ap.supplier.bank_read', 'ap.payment.release'),
  ('ap.supplier.bank_update', 'ap.supplier.update'), ('ap.supplier.bank_update', 'ap.supplier.create'),
  ('payroll.employee.pay_read', 'payroll.run.read'), ('payroll.employee.pay_read', 'payroll.run.create'),
  ('payroll.employee.pay_read', 'payroll.run.approve'), ('payroll.employee.pay_read', 'payroll.run.pay'), ('payroll.employee.pay_read', 'payroll.remittance.create'),
  ('payroll.employee.pay_update', 'payroll.employee.manage'), ('payroll.employee.pay_update', 'payroll.element.manage'),
  ('payroll.employee.personal_read', 'payroll.run.read'),
  ('payroll.employee.personal_update', 'payroll.employee.manage')) AS given(field, held)
JOIN permission field ON field.module || '.' || field.action = given.field
JOIN permission held ON held.module || '.' || held.action = given.held
JOIN role_permission rp ON rp.permission_id = held.id
ORDER BY rp.role_id, field.id, rp.scope_type, rp.scope_id, rp.expires_at DESC NULLS FIRST
ON CONFLICT DO NOTHING;

INSERT INTO entitlement (tenant_id, module, enabled)
SELECT tenant_id, 'crm', false FROM entitlement WHERE module = 'receivables' AND enabled = false
ON CONFLICT (tenant_id, module) DO NOTHING;

CREATE UNIQUE INDEX role_name_once ON role (tenant_id, lower(name)) WHERE tenant_id IS NOT NULL;
ALTER TABLE role ADD CONSTRAINT role_reserved_name CHECK (
  tenant_id IS NULL OR lower(btrim(name)) NOT IN ('platform_operator', 'tenant_admin', 'external_auditor')) NOT VALID;

-- DOWN
ALTER TABLE role DROP CONSTRAINT IF EXISTS role_reserved_name;
DROP INDEX IF EXISTS role_name_once;
DELETE FROM entitlement WHERE module IN ('crm', 'ledger');
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module || '.' || action IN (
  'inventory.item.cost_read', 'ar.customer.credit_read', 'ar.customer.credit_update', 'ap.supplier.bank_read', 'ap.supplier.bank_update',
  'payroll.employee.pay_read', 'payroll.employee.pay_update', 'payroll.employee.personal_read', 'payroll.employee.personal_update'));
DELETE FROM permission WHERE module || '.' || action IN (
  'inventory.item.cost_read', 'ar.customer.credit_read', 'ar.customer.credit_update', 'ap.supplier.bank_read', 'ap.supplier.bank_update',
  'payroll.employee.pay_read', 'payroll.employee.pay_update', 'payroll.employee.personal_read', 'payroll.employee.personal_update');
