-- UP
-- Landed costs (IAS 2.10-11): freight, import duties, insurance and handling
-- on goods bought are part of their cost. A landed cost voucher spreads an
-- amount over chosen goods receipts (RECEIPT movements), by their value or by
-- their quantity. For each receipt, the share for goods still in the
-- warehouse goes into the stock (a LANDED_COST movement: no quantity, value
-- only, so the average rises and the inventory reconciliation still holds);
-- the share for goods already gone goes to cost of sales. The other side is
-- the clearing account the charge was booked to (a freight or customs
-- supplier's invoice, say): Dr inventory (and cost of sales), Cr clearing.
--
-- Permission inventory.landed_cost.create: tenant_admin, chief_accountant,
-- general_accountant.

CREATE TABLE landed_cost (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  landed_cost_number VARCHAR(50) NOT NULL,
  landed_cost_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  clearing_account_id UUID NOT NULL REFERENCES account(id),
  method VARCHAR(10) NOT NULL CONSTRAINT landed_cost_method CHECK (method IN ('VALUE', 'QUANTITY')),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT landed_cost_positive CHECK (amount > 0),
  to_stock NUMERIC(19,4) NOT NULL,
  to_cost_of_sales NUMERIC(19,4) NOT NULL,
  description TEXT NOT NULL CONSTRAINT landed_cost_description CHECK (length(btrim(description)) > 0),
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT landed_cost_split CHECK (to_stock + to_cost_of_sales = amount),
  CONSTRAINT landed_cost_number_key UNIQUE (legal_entity_id, landed_cost_number),
  CONSTRAINT landed_cost_key UNIQUE (legal_entity_id, idempotency_key)
);
CREATE INDEX idx_landed_cost_entity ON landed_cost (legal_entity_id, landed_cost_date DESC);
ALTER TABLE landed_cost ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON landed_cost
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON landed_cost USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.landed_cost'::regclass);

CREATE TABLE landed_cost_receipt (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  landed_cost_id UUID NOT NULL REFERENCES landed_cost(id) ON DELETE CASCADE,
  receipt_id UUID NOT NULL REFERENCES inventory_movement(id),
  allocated NUMERIC(19,4) NOT NULL CONSTRAINT landed_cost_receipt_not_negative CHECK (allocated >= 0),
  to_stock NUMERIC(19,4) NOT NULL,
  to_cost_of_sales NUMERIC(19,4) NOT NULL,
  movement_id UUID REFERENCES inventory_movement(id),
  CONSTRAINT landed_cost_receipt_split CHECK (to_stock + to_cost_of_sales = allocated),
  CONSTRAINT landed_cost_receipt_once UNIQUE (landed_cost_id, receipt_id)
);
CREATE INDEX idx_landed_cost_receipt_receipt ON landed_cost_receipt (receipt_id);
ALTER TABLE landed_cost_receipt ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON landed_cost_receipt
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON landed_cost_receipt USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.landed_cost_receipt'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('inventory', 'landed_cost.create', 'Add landed costs (freight, duties) to the cost of goods received')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'inventory' AND p.action = 'landed_cost.create'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant', 'general_accountant')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'inventory' AND action = 'landed_cost.create');
DELETE FROM permission WHERE module = 'inventory' AND action = 'landed_cost.create';
DROP TABLE IF EXISTS landed_cost_receipt;
DROP TABLE IF EXISTS landed_cost;
