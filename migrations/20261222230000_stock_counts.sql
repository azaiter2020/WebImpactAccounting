-- UP
-- Stock counts (stock takes): a sheet for one warehouse on a day listing the
-- items expected there (the quantity on hand when the sheet was made). The
-- counter enters what was found; someone else posts the sheet, which records
-- a COUNT movement for every line (all of them or none): a difference
-- adjusts the stock and posts to the stock adjustment account, a line found
-- right still shows the item was counted (the close checklist's inventory step).
--
-- Permissions: inventory.count.manage (make, fill in, cancel a sheet):
-- tenant_admin, warehouse_operator. inventory.count.post: tenant_admin,
-- chief_accountant. The poster is never the one who made the sheet or last
-- entered counts on it.

CREATE TABLE stock_count (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  count_number VARCHAR(50) NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES warehouse(id),
  count_date DATE NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT' CONSTRAINT stock_count_status CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
  note TEXT,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  counted_by UUID REFERENCES "user"(id),
  counted_at TIMESTAMPTZ,
  posted_by UUID REFERENCES "user"(id),
  posted_at TIMESTAMPTZ,
  CONSTRAINT stock_count_number_key UNIQUE (legal_entity_id, count_number),
  CONSTRAINT stock_count_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT stock_count_posted CHECK ((status = 'POSTED') = (posted_by IS NOT NULL))
);
CREATE INDEX idx_stock_count_entity ON stock_count (legal_entity_id, count_date DESC);
ALTER TABLE stock_count ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_count
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON stock_count USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.stock_count'::regclass);

CREATE TABLE stock_count_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  count_id UUID NOT NULL REFERENCES stock_count(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  expected_quantity NUMERIC(19,6) NOT NULL,
  counted_quantity NUMERIC(19,6) CONSTRAINT stock_count_line_counted CHECK (counted_quantity >= 0),
  unit_cost NUMERIC(19,4) CONSTRAINT stock_count_line_cost CHECK (unit_cost >= 0),
  movement_id UUID REFERENCES inventory_movement(id),
  CONSTRAINT stock_count_line_item UNIQUE (count_id, item_id),
  CONSTRAINT stock_count_line_number UNIQUE (count_id, line_number)
);
ALTER TABLE stock_count_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_count_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON stock_count_line USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.stock_count_line'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('inventory', 'count.manage', 'Make stock count sheets and enter what was counted'),
  ('inventory', 'count.post', 'Post stock count sheets someone else counted')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'inventory' AND (
  (p.action = 'count.manage' AND r.name IN ('tenant_admin', 'warehouse_operator')) OR
  (p.action = 'count.post' AND r.name IN ('tenant_admin', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'inventory' AND action IN ('count.manage', 'count.post'));
DELETE FROM permission WHERE module = 'inventory' AND action IN ('count.manage', 'count.post');
DROP TABLE IF EXISTS stock_count_line;
DROP TABLE IF EXISTS stock_count;
