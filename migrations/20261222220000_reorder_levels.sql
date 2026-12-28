-- UP
-- Reorder levels: for an item in a warehouse, the stock level at which more
-- should be bought (reorder point) and how much to buy at a time (reorder
-- quantity), with the supplier usually bought from. The stock-to-reorder list
-- compares each level with what is on hand, still to come on open purchase
-- orders and still to go on open sales orders. Nothing here posts.
--
-- Permission inventory.reorder.manage: tenant_admin, warehouse_operator,
-- procurement_officer.

CREATE TABLE item_reorder_level (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES item(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouse(id) ON DELETE CASCADE,
  reorder_point NUMERIC(19,6) NOT NULL CONSTRAINT item_reorder_point_not_negative CHECK (reorder_point >= 0),
  reorder_quantity NUMERIC(19,6) NOT NULL CONSTRAINT item_reorder_quantity_positive CHECK (reorder_quantity > 0),
  supplier_id UUID REFERENCES supplier(id),
  updated_by UUID NOT NULL REFERENCES "user"(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT item_reorder_level_once UNIQUE (item_id, warehouse_id)
);
CREATE INDEX idx_item_reorder_level_entity ON item_reorder_level (legal_entity_id);
ALTER TABLE item_reorder_level ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON item_reorder_level
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON item_reorder_level USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.item_reorder_level'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('inventory', 'reorder.manage', 'Set reorder levels for items in warehouses')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'inventory' AND p.action = 'reorder.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'warehouse_operator', 'procurement_officer')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'inventory' AND action = 'reorder.manage');
DELETE FROM permission WHERE module = 'inventory' AND action = 'reorder.manage';
DROP TABLE IF EXISTS item_reorder_level;
