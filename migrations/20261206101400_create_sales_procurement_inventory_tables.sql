-- Migration: Create Sales, Procurement, and Inventory tables
-- Version: 20261206101400
-- Created: 2026-12-06

-- UP migration

CREATE TABLE item_category (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  parent_id UUID REFERENCES item_category(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE uom (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(20) NOT NULL,
  name VARCHAR(100) NOT NULL,
  name_ar VARCHAR(100),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  category_id UUID REFERENCES item_category(id),
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  barcode VARCHAR(100),
  item_type VARCHAR(20) NOT NULL DEFAULT 'STOCK',
  valuation_method VARCHAR(20) NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
  base_uom_id UUID NOT NULL REFERENCES uom(id),
  sales_account_id UUID REFERENCES account(id),
  cogs_account_id UUID REFERENCES account(id),
  inventory_account_id UUID REFERENCES account(id),
  standard_cost NUMERIC(19,4) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  settings JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE warehouse (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  branch_id UUID REFERENCES branch(id),
  allow_negative_stock BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE warehouse_location (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouse(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (warehouse_id, code)
);

CREATE TABLE inventory_stock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouse(id),
  location_id UUID REFERENCES warehouse_location(id),
  item_id UUID NOT NULL REFERENCES item(id),
  on_hand_quantity NUMERIC(19,6) NOT NULL DEFAULT 0,
  reserved_quantity NUMERIC(19,6) NOT NULL DEFAULT 0,
  weighted_average_cost NUMERIC(19,4) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (warehouse_id, location_id, item_id)
);

CREATE TABLE inventory_movement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  movement_number VARCHAR(100) NOT NULL,
  movement_date DATE NOT NULL,
  movement_type VARCHAR(20) NOT NULL,
  from_warehouse_id UUID REFERENCES warehouse(id),
  to_warehouse_id UUID REFERENCES warehouse(id),
  item_id UUID NOT NULL REFERENCES item(id),
  quantity NUMERIC(19,6) NOT NULL,
  unit_cost NUMERIC(19,4) NOT NULL DEFAULT 0,
  reference_type VARCHAR(50),
  reference_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, movement_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (quantity > 0)
);

CREATE TABLE sales_order (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  order_number VARCHAR(100) NOT NULL,
  order_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, order_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE sales_order_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES sales_order(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  warehouse_id UUID REFERENCES warehouse(id),
  quantity NUMERIC(19,6) NOT NULL,
  unit_price NUMERIC(19,4) NOT NULL,
  discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  line_total NUMERIC(19,4) NOT NULL,
  UNIQUE (order_id, line_number),
  CHECK (quantity > 0)
);

CREATE TABLE purchase_order (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES supplier(id),
  order_number VARCHAR(100) NOT NULL,
  order_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, order_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE purchase_order_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  warehouse_id UUID REFERENCES warehouse(id),
  quantity NUMERIC(19,6) NOT NULL,
  unit_price NUMERIC(19,4) NOT NULL,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  line_total NUMERIC(19,4) NOT NULL,
  received_quantity NUMERIC(19,6) NOT NULL DEFAULT 0,
  UNIQUE (order_id, line_number),
  CHECK (quantity > 0),
  CHECK (received_quantity >= 0),
  CHECK (received_quantity <= quantity)
);

CREATE TABLE goods_receipt (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  purchase_order_id UUID NOT NULL REFERENCES purchase_order(id),
  receipt_number VARCHAR(100) NOT NULL,
  receipt_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, receipt_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE goods_receipt_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES goods_receipt(id) ON DELETE CASCADE,
  purchase_order_line_id UUID NOT NULL REFERENCES purchase_order_line(id),
  item_id UUID NOT NULL REFERENCES item(id),
  warehouse_id UUID NOT NULL REFERENCES warehouse(id),
  quantity NUMERIC(19,6) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(19,4) NOT NULL CHECK (unit_cost >= 0)
);

ALTER TABLE item_category ENABLE ROW LEVEL SECURITY;
ALTER TABLE uom ENABLE ROW LEVEL SECURITY;
ALTER TABLE item ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_location ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_receipt_line ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON item_category USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON uom USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON item USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON warehouse USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON warehouse_location USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON inventory_stock USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON inventory_movement USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON sales_order USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON sales_order_line USING (order_id IN (SELECT id FROM sales_order WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON purchase_order USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON purchase_order_line USING (order_id IN (SELECT id FROM purchase_order WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON goods_receipt USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON goods_receipt_line USING (receipt_id IN (SELECT id FROM goods_receipt WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY entity_isolation ON item_category USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON uom USING (legal_entity_id = get_current_entity_id() OR legal_entity_id IS NULL);
CREATE POLICY entity_isolation ON item USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON warehouse USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON warehouse_location USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON inventory_stock USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON inventory_movement USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON sales_order USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON sales_order_line USING (order_id IN (SELECT id FROM sales_order WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON purchase_order USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON purchase_order_line USING (order_id IN (SELECT id FROM purchase_order WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON goods_receipt USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON goods_receipt_line USING (receipt_id IN (SELECT id FROM goods_receipt WHERE legal_entity_id = get_current_entity_id()));

CREATE INDEX idx_item_entity_category ON item (legal_entity_id, category_id);
CREATE INDEX idx_item_code ON item (legal_entity_id, code);
CREATE INDEX idx_warehouse_entity ON warehouse (legal_entity_id);
CREATE INDEX idx_inventory_stock_item ON inventory_stock (item_id);
CREATE INDEX idx_inventory_stock_warehouse ON inventory_stock (warehouse_id);
CREATE INDEX idx_inventory_movement_entity_date ON inventory_movement (legal_entity_id, movement_date);
CREATE INDEX idx_sales_order_entity_customer ON sales_order (legal_entity_id, customer_id);
CREATE INDEX idx_sales_order_status ON sales_order (status);
CREATE INDEX idx_purchase_order_entity_supplier ON purchase_order (legal_entity_id, supplier_id);
CREATE INDEX idx_purchase_order_status ON purchase_order (status);
CREATE INDEX idx_goods_receipt_order ON goods_receipt (purchase_order_id);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS goods_receipt_line;
DROP TABLE IF EXISTS goods_receipt;
DROP TABLE IF EXISTS purchase_order_line;
DROP TABLE IF EXISTS purchase_order;
DROP TABLE IF EXISTS sales_order_line;
DROP TABLE IF EXISTS sales_order;
DROP TABLE IF EXISTS inventory_movement;
DROP TABLE IF EXISTS inventory_stock;
DROP TABLE IF EXISTS warehouse_location;
DROP TABLE IF EXISTS warehouse;
DROP TABLE IF EXISTS item;
DROP TABLE IF EXISTS uom;
DROP TABLE IF EXISTS item_category;
