-- Migration: Recurring supplier invoices
-- Version: 20261221100000
-- Created: 2026-12-21
--
-- Recurring invoices (20261221090000) for suppliers too: rent, utilities, subscriptions billed the
-- same every month, quarter or year. A template is a customer's (kind AR) or a supplier's (AP); on
-- each date it makes a DRAFT invoice of its kind, numbered <code>-<date>, prepared by its owner and
-- posted by someone else. Its occurrences name an ar_invoice or an ap_invoice accordingly.
--
-- * recurring_invoice.kind ('AR' or 'AP') and supplier_id; a template names exactly one party of its kind.
-- * Permission ap.recurring.manage for the roles that prepare supplier invoices.

-- UP migration

ALTER TABLE recurring_invoice
  ADD COLUMN kind VARCHAR(2) NOT NULL DEFAULT 'AR' CONSTRAINT recurring_invoice_kind_known CHECK (kind IN ('AR', 'AP')),
  ADD COLUMN supplier_id UUID REFERENCES supplier(id),
  ALTER COLUMN customer_id DROP NOT NULL,
  ADD CONSTRAINT recurring_invoice_party CHECK (
    (kind = 'AR' AND customer_id IS NOT NULL AND supplier_id IS NULL)
    OR (kind = 'AP' AND supplier_id IS NOT NULL AND customer_id IS NULL)
  );
CREATE INDEX idx_recurring_invoice_supplier ON recurring_invoice (supplier_id) WHERE supplier_id IS NOT NULL;

INSERT INTO permission (module, action, description) VALUES
  ('ap', 'recurring.manage', 'Create, change, pause and resume recurring supplier invoices, and make the next invoice now')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ap' AND p.action = 'recurring.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'ap_clerk')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ap' AND action = 'recurring.manage');
DELETE FROM permission WHERE module = 'ap' AND action = 'recurring.manage';
DELETE FROM recurring_invoice WHERE kind = 'AP';
ALTER TABLE recurring_invoice DROP CONSTRAINT IF EXISTS recurring_invoice_party;
DROP INDEX IF EXISTS idx_recurring_invoice_supplier;
ALTER TABLE recurring_invoice DROP COLUMN IF EXISTS supplier_id, DROP COLUMN IF EXISTS kind;
ALTER TABLE recurring_invoice ALTER COLUMN customer_id SET NOT NULL;
