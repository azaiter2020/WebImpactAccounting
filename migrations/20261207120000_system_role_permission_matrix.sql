-- Migration: Give each system role its own permission set
-- Version: 20261207120000
-- Created: 2026-12-07
--
-- 20261206101100 granted every permission to every system role, so an auditor
-- or warehouse operator could post journals, manage users and run payroll.
-- This replaces those grants with the bundles described in
-- docs/phase-0/05_TENANCY_AND_SECURITY.md §3.3:
--
--   platform_operator    platform.* only; no tenant or financial data
--   tenant_admin         every tenant permission (no platform.*)
--   finance_director     approvals, period close, policies, all reports; does not prepare entries
--   chief_accountant     accounting setup, journal review (approve/post/reverse, not prepare), reconciliations
--   general_accountant   prepares and posts journals (not approve), GL reports
--   ap_clerk / ar_clerk  their subledger; no approvals, no payment release
--   cashier              cash accounts, receipts, payment release, reconciliation
--   procurement_officer  suppliers and purchase orders
--   sales_officer        customers and sales orders
--   warehouse_operator   items and inventory movements
--   payroll_officer      employees and payroll runs
--   auditor              every read permission plus report and audit export
--   executive            reports and read-only drill-down
--
-- Separation of duties built into the bundles: no single role other than
-- tenant_admin can both create and approve an invoice or journal, and AP
-- invoice creation, approval and payment release sit in different roles.
-- Tenant admins can still combine roles; per-action SoD checks are separate work.

-- UP migration
DELETE FROM role_permission
WHERE role_id IN (SELECT id FROM role WHERE is_system = true AND tenant_id IS NULL);

CREATE TEMP TABLE role_matrix ON COMMIT DROP AS
WITH
org_read(p) AS (VALUES
  ('organization.entity.read'), ('organization.branch.read'),
  ('organization.dimension.read'), ('organization.period.read')),
masterdata_read(p) AS (VALUES
  ('masterdata.currency.read'), ('masterdata.exchangerate.read'), ('masterdata.taxcode.read')),
base(p) AS (SELECT p FROM org_read UNION SELECT p FROM masterdata_read),
grants(role_name, p) AS (
  -- platform_operator
  SELECT 'platform_operator', module || '.' || action FROM permission WHERE module = 'platform'

  -- tenant_admin: everything a tenant can do
  UNION ALL SELECT 'tenant_admin', module || '.' || action FROM permission WHERE module <> 'platform'

  -- finance_director
  UNION ALL SELECT 'finance_director', p FROM base
  UNION ALL SELECT 'finance_director', unnest(ARRAY[
    'accounting.coa.read', 'accounting.coa.manage',
    'accounting.journal.read', 'accounting.journal.approve', 'accounting.journal.post', 'accounting.journal.reverse',
    'accounting.period.close', 'accounting.period.reopen',
    'accounting.postingrule.read', 'accounting.postingrule.create', 'accounting.postingrule.update',
    'accounting.reconcile', 'accounting.report.view', 'accounting.report.export',
    'organization.period.manage', 'organization.period.close', 'organization.period.reopen',
    'masterdata.exchangerate.create', 'masterdata.exchangerate.update',
    'masterdata.taxcode.create', 'masterdata.taxcode.update',
    'ar.customer.read', 'ar.invoice.read', 'ar.invoice.approve',
    'ap.supplier.read', 'ap.invoice.read', 'ap.invoice.approve',
    'inventory.item.read', 'inventory.warehouse.read',
    'assets.asset.read', 'tax.report.read', 'projects.project.read', 'budget.manage',
    'consolidation.group.read', 'consolidation.group.manage', 'consolidation.run.create', 'consolidation.elimination.manage',
    'report.definition.manage', 'report.run.create', 'report.schedule.manage',
    'audit.read', 'audit.export', 'identity.user.read', 'identity.role.read'])

  -- chief_accountant
  UNION ALL SELECT 'chief_accountant', p FROM base
  UNION ALL SELECT 'chief_accountant', unnest(ARRAY[
    'accounting.coa.read', 'accounting.coa.manage',
    'accounting.journal.read', 'accounting.journal.approve', 'accounting.journal.post', 'accounting.journal.reverse',
    'accounting.postingrule.read', 'accounting.postingrule.create', 'accounting.postingrule.update',
    'accounting.reconcile', 'accounting.report.view', 'accounting.report.export',
    'organization.period.manage', 'organization.dimension.create', 'organization.dimension.update',
    'masterdata.exchangerate.create', 'masterdata.taxcode.create', 'masterdata.taxcode.update',
    'ar.customer.read', 'ar.invoice.read', 'ap.supplier.read', 'ap.invoice.read',
    'inventory.item.read', 'inventory.warehouse.read', 'inventory.reconcile',
    'assets.asset.read', 'assets.category.manage', 'assets.depreciation.run',
    'tax.transaction.create', 'tax.report.read', 'projects.project.read',
    'consolidation.group.read', 'consolidation.run.create', 'consolidation.elimination.manage',
    'report.run.create', 'audit.read'])

  -- general_accountant
  UNION ALL SELECT 'general_accountant', p FROM base
  UNION ALL SELECT 'general_accountant', unnest(ARRAY[
    'accounting.coa.read', 'accounting.journal.read', 'accounting.journal.create', 'accounting.journal.update',
    'accounting.journal.delete', 'accounting.journal.submit', 'accounting.journal.post',
    'accounting.postingrule.read', 'accounting.report.view',
    'ar.customer.read', 'ar.invoice.read', 'ap.supplier.read', 'ap.invoice.read',
    'inventory.item.read', 'assets.asset.read', 'tax.transaction.create', 'tax.report.read',
    'projects.project.read', 'report.run.create'])

  -- ap_clerk
  UNION ALL SELECT 'ap_clerk', p FROM base
  UNION ALL SELECT 'ap_clerk', unnest(ARRAY[
    'accounting.coa.read', 'ap.supplier.read', 'ap.supplier.create', 'ap.supplier.update',
    'ap.invoice.read', 'ap.invoice.create', 'ap.payment.create', 'inventory.item.read'])

  -- ar_clerk
  UNION ALL SELECT 'ar_clerk', p FROM base
  UNION ALL SELECT 'ar_clerk', unnest(ARRAY[
    'accounting.coa.read', 'ar.customer.read', 'ar.customer.create', 'ar.customer.update',
    'ar.invoice.read', 'ar.invoice.create', 'ar.receipt.create', 'ar.receipt.allocate', 'inventory.item.read'])

  -- cashier
  UNION ALL SELECT 'cashier', p FROM base
  UNION ALL SELECT 'cashier', unnest(ARRAY[
    'accounting.coa.read', 'accounting.reconcile', 'cash.account.manage',
    'ar.customer.read', 'ar.invoice.read', 'ar.receipt.create', 'ar.receipt.allocate',
    'ap.supplier.read', 'ap.invoice.read', 'ap.payment.release'])

  -- procurement_officer
  UNION ALL SELECT 'procurement_officer', p FROM base
  UNION ALL SELECT 'procurement_officer', unnest(ARRAY[
    'ap.supplier.read', 'ap.supplier.create', 'ap.supplier.update', 'purchase.order.create',
    'inventory.item.read', 'inventory.warehouse.read'])

  -- sales_officer
  UNION ALL SELECT 'sales_officer', p FROM base
  UNION ALL SELECT 'sales_officer', unnest(ARRAY[
    'ar.customer.read', 'ar.customer.create', 'ar.customer.update', 'sales.order.create',
    'inventory.item.read', 'inventory.warehouse.read'])

  -- warehouse_operator
  UNION ALL SELECT 'warehouse_operator', p FROM org_read
  UNION ALL SELECT 'warehouse_operator', unnest(ARRAY[
    'inventory.item.read', 'inventory.item.create', 'inventory.warehouse.read', 'inventory.movement.create'])

  -- payroll_officer
  UNION ALL SELECT 'payroll_officer', p FROM base
  UNION ALL SELECT 'payroll_officer', unnest(ARRAY[
    'accounting.coa.read', 'payroll.employee.manage', 'payroll.run.create'])

  -- auditor: read-only plus evidence export
  UNION ALL SELECT 'auditor', module || '.' || action FROM permission
    WHERE module <> 'platform' AND (action LIKE '%read' OR action LIKE '%.view')
  UNION ALL SELECT 'auditor', unnest(ARRAY['accounting.report.export', 'audit.export'])

  -- executive
  UNION ALL SELECT 'executive', p FROM org_read
  UNION ALL SELECT 'executive', unnest(ARRAY[
    'accounting.coa.read', 'accounting.journal.read', 'accounting.report.view',
    'assets.asset.read', 'tax.report.read', 'projects.project.read', 'consolidation.group.read'])
)
SELECT DISTINCT role_name, p FROM grants;

-- Fail on a misspelled role or permission rather than silently skipping it.
DO $$
DECLARE bad TEXT;
BEGIN
  SELECT string_agg(DISTINCT m.role_name || ':' || m.p, ', ') INTO bad
  FROM role_matrix m
  WHERE NOT EXISTS (SELECT 1 FROM permission WHERE module || '.' || action = m.p)
     OR NOT EXISTS (SELECT 1 FROM role WHERE name = m.role_name AND is_system AND tenant_id IS NULL);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'role matrix names unknown roles or permissions: %', bad;
  END IF;
END $$;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, perm.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000'::uuid, r.id, NOW()
FROM role_matrix m
JOIN role r ON r.name = m.role_name AND r.is_system = true AND r.tenant_id IS NULL
JOIN permission perm ON perm.module || '.' || perm.action = m.p;

DROP TABLE role_matrix;

-- DOWN migration
-- DOWN
-- Restores the previous (every system role holds every permission) grants.
DELETE FROM role_permission
WHERE role_id IN (SELECT id FROM role WHERE is_system = true AND tenant_id IS NULL);
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r CROSS JOIN permission p
WHERE r.is_system = true
ON CONFLICT DO NOTHING;
