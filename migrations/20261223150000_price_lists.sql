-- UP
-- Sales price lists: the price of each item in one currency, from a date on
-- (the price on a day is the one with the latest valid_from on or before it).
-- A customer may follow one list; quotation and sales order lines for that
-- customer then start at the list's price, which may still be typed over.
-- Lists post nothing.
--
-- Permissions: sales.price.read (who reads quotations), sales.price.manage
-- (tenant_admin, sales_officer, finance_director): lists, their prices and
-- which customers follow them.

CREATE TABLE price_list (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT price_list_code_key UNIQUE (legal_entity_id, code)
);
ALTER TABLE price_list ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON price_list
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON price_list USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.price_list'::regclass);

CREATE TABLE price_list_price (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  price_list_id UUID NOT NULL REFERENCES price_list(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES item(id),
  valid_from DATE NOT NULL,
  unit_price NUMERIC(19,4) NOT NULL CONSTRAINT price_list_price_positive CHECK (unit_price >= 0),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT price_list_price_key UNIQUE (price_list_id, item_id, valid_from)
);
CREATE INDEX idx_price_list_price_item ON price_list_price (price_list_id, item_id, valid_from DESC);
ALTER TABLE price_list_price ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON price_list_price
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON price_list_price USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.price_list_price'::regclass);

ALTER TABLE customer ADD COLUMN price_list_id UUID REFERENCES price_list(id);

INSERT INTO permission (module, action, description) VALUES
  ('sales', 'price.read', 'See sales price lists and the prices they give'),
  ('sales', 'price.manage', 'Make and change sales price lists, their prices and the customers on them')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'sales' AND (
  (p.action = 'price.read' AND r.name IN ('tenant_admin', 'sales_officer', 'ar_clerk', 'auditor', 'chief_accountant', 'external_auditor', 'finance_director', 'general_accountant')) OR
  (p.action = 'price.manage' AND r.name IN ('tenant_admin', 'sales_officer', 'finance_director')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'sales' AND action IN ('price.read', 'price.manage'));
DELETE FROM permission WHERE module = 'sales' AND action IN ('price.read', 'price.manage');
ALTER TABLE customer DROP COLUMN IF EXISTS price_list_id;
DROP TABLE IF EXISTS price_list_price;
DROP TABLE IF EXISTS price_list;
