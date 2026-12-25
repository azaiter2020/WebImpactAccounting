-- UP
-- A customer can be put on sales hold (an unpaid balance in dispute, a credit check): while held, no
-- sales order is made for it (directly or from a quotation) and no customer invoice of its is posted,
-- until the hold is lifted. Receipts from it are still taken. Who held it, when and why are kept.
ALTER TABLE customer
  ADD COLUMN sales_hold BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN sales_hold_reason TEXT,
  ADD COLUMN sales_hold_by UUID REFERENCES "user"(id),
  ADD COLUMN sales_hold_at TIMESTAMPTZ,
  ADD CONSTRAINT customer_sales_hold_reason CHECK (
    (NOT sales_hold AND sales_hold_reason IS NULL AND sales_hold_by IS NULL AND sales_hold_at IS NULL)
    OR (sales_hold AND btrim(coalesce(sales_hold_reason, '')) <> '' AND sales_hold_by IS NOT NULL AND sales_hold_at IS NOT NULL)
  );

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'customer.hold', 'Put a customer on sales hold, or lift the hold')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ar' AND p.action = 'customer.hold'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'customer.hold');
DELETE FROM permission WHERE module = 'ar' AND action = 'customer.hold';
ALTER TABLE customer DROP CONSTRAINT IF EXISTS customer_sales_hold_reason,
  DROP COLUMN IF EXISTS sales_hold_at, DROP COLUMN IF EXISTS sales_hold_by,
  DROP COLUMN IF EXISTS sales_hold_reason, DROP COLUMN IF EXISTS sales_hold;
