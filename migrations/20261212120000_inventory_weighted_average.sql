-- Migration: Inventory at moving weighted average cost, reconcilable to the ledger
-- Version: 20261212120000
-- Created: 2026-12-12
--
-- Decided 2026-12-12: moving weighted average now (items set to FIFO,
-- standard or lot costing are refused until those are built); a goods receipt
-- credits a "goods received not invoiced" clearing account set per company,
-- which the supplier invoice later clears; stock may not go negative.
--
-- * Each stock row keeps its exact value (stock_value); the average cost is
--   value / quantity, so rounding never drifts.
-- * Each movement records what it did to the company's stock: quantity_change
--   and value_change (signed; a transfer moves both between warehouses and
--   changes neither). The inventory reconciliation sums them as of a date.
-- * A COUNT records the quantity counted, which may be zero.
-- * inventory_accounts: per company, the GRNI clearing account (receipts) and
--   the stock adjustment account (adjustments and count differences).

-- UP migration
ALTER TABLE inventory_stock ADD COLUMN stock_value NUMERIC(19,4) NOT NULL DEFAULT 0;
UPDATE inventory_stock SET stock_value = ROUND(on_hand_quantity * weighted_average_cost, 4);

ALTER TABLE inventory_movement ADD COLUMN quantity_change NUMERIC(19,6) NOT NULL DEFAULT 0;
ALTER TABLE inventory_movement ADD COLUMN value_change NUMERIC(19,4) NOT NULL DEFAULT 0;
ALTER TABLE inventory_movement DROP CONSTRAINT inventory_movement_quantity_check;
ALTER TABLE inventory_movement ADD CONSTRAINT inventory_movement_quantity_check
  CHECK (quantity > 0 OR (movement_type = 'COUNT' AND quantity = 0));

CREATE TABLE inventory_accounts (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  grni_account_id UUID NOT NULL REFERENCES account(id),
  adjustment_account_id UUID NOT NULL REFERENCES account(id),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE inventory_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_accounts
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON inventory_accounts TO impact_erp_app;
SELECT enable_audit('public.inventory_accounts'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('inventory', 'accounts.manage', 'Set the GRNI clearing and stock adjustment accounts')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'inventory' AND p.action = 'accounts.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'inventory' AND action = 'accounts.manage');
DELETE FROM permission WHERE module = 'inventory' AND action = 'accounts.manage';
DROP TABLE IF EXISTS inventory_accounts;
DELETE FROM inventory_movement WHERE movement_type = 'COUNT' AND quantity = 0;
ALTER TABLE inventory_movement DROP CONSTRAINT inventory_movement_quantity_check;
ALTER TABLE inventory_movement ADD CONSTRAINT inventory_movement_quantity_check CHECK (quantity > 0);
ALTER TABLE inventory_movement DROP COLUMN IF EXISTS value_change;
ALTER TABLE inventory_movement DROP COLUMN IF EXISTS quantity_change;
ALTER TABLE inventory_stock DROP COLUMN IF EXISTS stock_value;
