-- Migration: Manufacturing: bills of materials and production orders
-- Version: 20261220170000
-- Created: 2026-12-20
--
-- Raw materials are bought and received as stock as before. A bill of
-- materials says what goes into a finished good; a production order makes a
-- quantity of it:
--
--   DRAFT -> RELEASED -> COMPLETED            (or CANCELLED with nothing left in WIP)
--
-- * Issuing materials (PRODUCTION_ISSUE): stock leaves the materials warehouse
--   at its weighted average; Dr work in progress, Cr the item's inventory.
-- * Returning unused materials (PRODUCTION_RETURN): back at what they were
--   issued at on the order; Dr inventory, Cr work in progress.
-- * Completing (PRODUCTION_RECEIPT): the finished goods come into stock at the
--   order's actual cost: the materials issued, plus any conversion cost
--   (labour and overhead) applied; Dr finished goods inventory, Cr work in
--   progress (materials), Cr the conversion cost account (applied). The order
--   leaves nothing in work in progress.
--
-- Finished goods are stock items like any other: they are sold through sales
-- orders and deliveries (Dr cost of sales at their average, which is the
-- production cost).
--
-- * item.production_role: RAW_MATERIAL or FINISHED_GOOD (NULL: bought and sold
--   as it is).
-- * manufacturing_accounts: the company's work in progress account (asset) and
--   the account conversion cost is credited to when applied (expense).
-- * bom, bom_line; production_order, production_order_line (the materials,
--   copied from the bill when the order is made, so changing the bill later
--   does not change an order).
-- * Permissions: manufacturing.read, manufacturing.bom.manage,
--   manufacturing.order.create (make, release, cancel), manufacturing.order.execute
--   (issue, return, complete), manufacturing.accounts.manage; a new system role
--   production_manager.

-- UP migration

ALTER TABLE item ADD COLUMN production_role VARCHAR(20)
  CONSTRAINT item_production_role_known CHECK (production_role IN ('RAW_MATERIAL', 'FINISHED_GOOD'));

CREATE TABLE manufacturing_accounts (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  wip_account_id UUID NOT NULL REFERENCES account(id),
  conversion_account_id UUID REFERENCES account(id),
  updated_by UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE manufacturing_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON manufacturing_accounts
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON manufacturing_accounts USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.manufacturing_accounts'::regclass);

CREATE TABLE bom (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  finished_item_id UUID NOT NULL REFERENCES item(id),
  output_quantity NUMERIC(19,6) NOT NULL CHECK (output_quantity > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);
ALTER TABLE bom ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bom
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON bom USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.bom'::regclass);

CREATE TABLE bom_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_id UUID NOT NULL REFERENCES bom(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  quantity NUMERIC(19,6) NOT NULL CHECK (quantity > 0),
  scrap_percent NUMERIC(9,4) NOT NULL DEFAULT 0 CHECK (scrap_percent >= 0 AND scrap_percent < 100),
  UNIQUE (bom_id, item_id)
);
ALTER TABLE bom_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bom_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.bom_line'::regclass);

CREATE TABLE production_order (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  order_number VARCHAR(100) NOT NULL,
  bom_id UUID NOT NULL REFERENCES bom(id),
  finished_item_id UUID NOT NULL REFERENCES item(id),
  planned_quantity NUMERIC(19,6) NOT NULL CHECK (planned_quantity > 0),
  planned_date DATE NOT NULL,
  materials_warehouse_id UUID NOT NULL REFERENCES warehouse(id),
  output_warehouse_id UUID NOT NULL REFERENCES warehouse(id),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
    CONSTRAINT production_order_status_known CHECK (status IN ('DRAFT', 'RELEASED', 'COMPLETED', 'CANCELLED')),
  notes VARCHAR(500),
  produced_quantity NUMERIC(19,6),
  completed_date DATE,
  material_cost NUMERIC(19,4),
  conversion_cost NUMERIC(19,4),
  finished_value NUMERIC(19,4),
  completion_journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  released_by UUID,
  released_at TIMESTAMPTZ,
  completed_by UUID,
  cancelled_reason VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, order_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT production_order_completed_facts CHECK (
    status <> 'COMPLETED' OR (produced_quantity > 0 AND completed_date IS NOT NULL AND material_cost IS NOT NULL
      AND conversion_cost IS NOT NULL AND finished_value = material_cost + conversion_cost))
);
CREATE INDEX idx_production_order_status ON production_order (legal_entity_id, status);
ALTER TABLE production_order ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON production_order
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON production_order USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.production_order'::regclass);

CREATE TABLE production_order_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES production_order(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  required_quantity NUMERIC(19,6) NOT NULL CHECK (required_quantity > 0),
  issued_quantity NUMERIC(19,6) NOT NULL DEFAULT 0 CHECK (issued_quantity >= 0),
  issued_value NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (issued_value >= 0),
  UNIQUE (order_id, item_id)
);
ALTER TABLE production_order_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON production_order_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.production_order_line'::regclass);

-- The production role: manufacturing, and reading the stock it works with.
INSERT INTO role (id, tenant_id, name, description, is_system) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0016', NULL, 'production_manager',
   'Production manager: bills of materials and production orders', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO permission (module, action, description) VALUES
  ('manufacturing', 'read', 'See bills of materials, production orders and work in progress'),
  ('manufacturing', 'bom.manage', 'Create and change bills of materials'),
  ('manufacturing', 'order.create', 'Make, release and cancel production orders'),
  ('manufacturing', 'order.execute', 'Issue and return materials and complete production orders'),
  ('manufacturing', 'accounts.manage', 'Set the work in progress and conversion cost accounts')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON (
     (p.module = 'manufacturing' AND p.action = 'read' AND r.name IN (
        'tenant_admin', 'production_manager', 'warehouse_operator', 'chief_accountant', 'finance_director',
        'general_accountant', 'executive', 'auditor', 'external_auditor'))
  OR (p.module = 'manufacturing' AND p.action IN ('bom.manage', 'order.create') AND r.name IN ('tenant_admin', 'production_manager'))
  OR (p.module = 'manufacturing' AND p.action = 'order.execute' AND r.name IN ('tenant_admin', 'production_manager', 'warehouse_operator'))
  OR (p.module = 'manufacturing' AND p.action = 'accounts.manage' AND r.name IN ('tenant_admin', 'chief_accountant'))
  OR (p.module = 'inventory' AND p.action IN ('item.read', 'warehouse.read') AND r.name = 'production_manager'))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'manufacturing');
DELETE FROM permission WHERE module = 'manufacturing';
DELETE FROM role_assignment WHERE role_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0016';
DELETE FROM role_permission WHERE role_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0016';
DELETE FROM role WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0016';
DROP TABLE IF EXISTS production_order_line;
DROP TABLE IF EXISTS production_order;
DROP TABLE IF EXISTS bom_line;
DROP TABLE IF EXISTS bom;
DROP TABLE IF EXISTS manufacturing_accounts;
ALTER TABLE item DROP CONSTRAINT IF EXISTS item_production_role_known;
ALTER TABLE item DROP COLUMN IF EXISTS production_role;
