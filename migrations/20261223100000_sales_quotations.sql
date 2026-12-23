-- UP
-- Sales quotations: an offer to a customer of items at prices, valid until a
-- date. It posts nothing. It is drafted, sent, then accepted (which makes a
-- sales order with the same lines, in the same transaction), declined or
-- cancelled. One that is still open past its valid-until date is expired; it
-- can't be accepted until its date is moved on.
--
-- Permissions: sales.quotation.read (everyone who reads sales orders),
-- sales.quotation.create (tenant_admin, sales_officer). Accepting also needs
-- sales.order.create.

CREATE TABLE sales_quotation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  quotation_number VARCHAR(100) NOT NULL,
  quotation_date DATE NOT NULL,
  valid_until DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  note TEXT,
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT'
    CONSTRAINT sales_quotation_status CHECK (status IN ('DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'CANCELLED')),
  sales_order_id UUID REFERENCES sales_order(id),
  sent_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT sales_quotation_number_key UNIQUE (legal_entity_id, quotation_number),
  CONSTRAINT sales_quotation_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT sales_quotation_valid CHECK (valid_until >= quotation_date),
  CONSTRAINT sales_quotation_accepted CHECK ((status = 'ACCEPTED') = (sales_order_id IS NOT NULL))
);
CREATE INDEX idx_sales_quotation_entity ON sales_quotation (legal_entity_id, quotation_date DESC);
CREATE INDEX idx_sales_quotation_customer ON sales_quotation (legal_entity_id, customer_id);
ALTER TABLE sales_quotation ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_quotation
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON sales_quotation USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.sales_quotation'::regclass);

CREATE TABLE sales_quotation_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  quotation_id UUID NOT NULL REFERENCES sales_quotation(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  warehouse_id UUID REFERENCES warehouse(id),
  quantity NUMERIC(19,6) NOT NULL CONSTRAINT sales_quotation_line_quantity CHECK (quantity > 0),
  unit_price NUMERIC(19,4) NOT NULL CONSTRAINT sales_quotation_line_price CHECK (unit_price >= 0),
  discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CONSTRAINT sales_quotation_line_discount CHECK (discount_amount >= 0),
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CONSTRAINT sales_quotation_line_tax CHECK (tax_amount >= 0),
  line_total NUMERIC(19,4) NOT NULL,
  CONSTRAINT sales_quotation_line_number UNIQUE (quotation_id, line_number)
);
ALTER TABLE sales_quotation_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_quotation_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON sales_quotation_line USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.sales_quotation_line'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('sales', 'quotation.read', 'See sales quotations'),
  ('sales', 'quotation.create', 'Draft, send, change, decline, cancel and accept sales quotations')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'sales' AND (
  (p.action = 'quotation.read' AND r.name IN ('tenant_admin', 'sales_officer', 'ar_clerk', 'auditor', 'chief_accountant', 'external_auditor', 'finance_director', 'general_accountant')) OR
  (p.action = 'quotation.create' AND r.name IN ('tenant_admin', 'sales_officer')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'sales' AND action IN ('quotation.read', 'quotation.create'));
DELETE FROM permission WHERE module = 'sales' AND action IN ('quotation.read', 'quotation.create');
DROP TABLE IF EXISTS sales_quotation_line;
DROP TABLE IF EXISTS sales_quotation;
