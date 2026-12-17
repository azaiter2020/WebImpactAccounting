-- Migration: Reading sales and purchase orders
-- Version: 20261217120000
-- Created: 2026-12-17
--
-- Orders could be created but not listed or read back. Reading them is its
-- own permission: whoever raises them, the clerks who invoice against them,
-- the accountants who oversee them and the auditors.

INSERT INTO permission (module, action, description) VALUES
  ('sales', 'order.read', 'See sales orders and their lines'),
  ('purchase', 'order.read', 'See purchase orders and their lines')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.action = 'order.read' AND (
     (p.module = 'sales' AND r.name IN ('sales_officer', 'ar_clerk', 'chief_accountant', 'finance_director', 'general_accountant', 'auditor', 'external_auditor', 'tenant_admin'))
  OR (p.module = 'purchase' AND r.name IN ('procurement_officer', 'ap_clerk', 'warehouse_operator', 'chief_accountant', 'finance_director', 'general_accountant', 'auditor', 'external_auditor', 'tenant_admin')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module IN ('sales', 'purchase') AND action = 'order.read');
DELETE FROM permission WHERE module IN ('sales', 'purchase') AND action = 'order.read';
