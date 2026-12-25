-- UP
-- A supplier can be put on payment hold (a disputed invoice, missing documents, a fraud check): while
-- held, nothing is paid to it, by a single payment or by a payment run, until the hold is lifted.
-- Who held it, when and why are kept; the audit trail keeps each change.
ALTER TABLE supplier
  ADD COLUMN payment_hold BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN payment_hold_reason TEXT,
  ADD COLUMN payment_hold_by UUID REFERENCES "user"(id),
  ADD COLUMN payment_hold_at TIMESTAMPTZ,
  ADD CONSTRAINT supplier_payment_hold_reason CHECK (
    (NOT payment_hold AND payment_hold_reason IS NULL AND payment_hold_by IS NULL AND payment_hold_at IS NULL)
    OR (payment_hold AND btrim(coalesce(payment_hold_reason, '')) <> '' AND payment_hold_by IS NOT NULL AND payment_hold_at IS NOT NULL)
  );

INSERT INTO permission (module, action, description) VALUES
  ('ap', 'supplier.hold', 'Put a supplier on payment hold, or lift the hold')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ap' AND p.action = 'supplier.hold'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ap' AND action = 'supplier.hold');
DELETE FROM permission WHERE module = 'ap' AND action = 'supplier.hold';
ALTER TABLE supplier DROP CONSTRAINT IF EXISTS supplier_payment_hold_reason,
  DROP COLUMN IF EXISTS payment_hold_at, DROP COLUMN IF EXISTS payment_hold_by,
  DROP COLUMN IF EXISTS payment_hold_reason, DROP COLUMN IF EXISTS payment_hold;
