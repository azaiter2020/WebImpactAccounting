-- Migration: Customer credit limits enforced at posting
-- Version: 20261221110000
-- Created: 2026-12-21
--
-- customer.credit_limit was stored but never checked. A customer invoice is now refused at posting
-- when it would take what the customer owes (posted documents, in the company's currency, as the
-- receivables reconciliation counts it) above the customer's limit. A limit of 0 means none.
-- Someone allowed to override may post it anyway by saying so; who, when, and the figures they
-- saw are kept on the invoice.
--
-- * ar_invoice.credit_override: { by, at, limit, owed, invoice } when posted over the limit.
-- * Permission ar.credit.override for tenant_admin and finance_director (who post customer invoices).

-- UP migration

ALTER TABLE ar_invoice ADD COLUMN credit_override JSONB;

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'credit.override', 'Post a customer invoice that takes the customer over their credit limit')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ar' AND p.action = 'credit.override'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'finance_director')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'credit.override');
DELETE FROM permission WHERE module = 'ar' AND action = 'credit.override';
ALTER TABLE ar_invoice DROP COLUMN IF EXISTS credit_override;
