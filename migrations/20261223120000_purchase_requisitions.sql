-- UP
-- Purchase requisitions: a request to buy items (how many, for which
-- warehouse, by when, at a guessed price, perhaps from a suggested supplier).
-- It posts nothing. The requester drafts and submits it; someone else
-- approves or rejects it; purchasing then turns an approved one into a draft
-- purchase order (supplier and prices chosen then), which the requisition
-- names. A draft, submitted or approved requisition may be cancelled.
--
-- Permissions: purchase.requisition.read, .create (tenant_admin,
-- warehouse_operator, production_manager, procurement_officer), .approve
-- (tenant_admin, finance_director, executive). Ordering needs
-- purchase.order.create. Nobody approves their own requisition.

CREATE TABLE purchase_requisition (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  requisition_number VARCHAR(100) NOT NULL,
  request_date DATE NOT NULL,
  needed_by DATE,
  purpose TEXT,
  suggested_supplier_id UUID REFERENCES supplier(id),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  estimated_total NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT'
    CONSTRAINT purchase_requisition_status CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'ORDERED', 'CANCELLED')),
  submitted_at TIMESTAMPTZ,
  decided_by UUID REFERENCES "user"(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  purchase_order_id UUID REFERENCES purchase_order(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT purchase_requisition_number_key UNIQUE (legal_entity_id, requisition_number),
  CONSTRAINT purchase_requisition_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT purchase_requisition_needed CHECK (needed_by IS NULL OR needed_by >= request_date),
  CONSTRAINT purchase_requisition_ordered CHECK ((status = 'ORDERED') = (purchase_order_id IS NOT NULL)),
  CONSTRAINT purchase_requisition_decided CHECK (status NOT IN ('APPROVED', 'REJECTED', 'ORDERED') OR decided_by IS NOT NULL),
  CONSTRAINT purchase_requisition_not_own CHECK (decided_by IS NULL OR decided_by <> created_by)
);
CREATE INDEX idx_purchase_requisition_entity ON purchase_requisition (legal_entity_id, request_date DESC);
CREATE INDEX idx_purchase_requisition_status ON purchase_requisition (legal_entity_id, status);
ALTER TABLE purchase_requisition ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_requisition
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON purchase_requisition USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.purchase_requisition'::regclass);

CREATE TABLE purchase_requisition_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  requisition_id UUID NOT NULL REFERENCES purchase_requisition(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  item_id UUID NOT NULL REFERENCES item(id),
  warehouse_id UUID REFERENCES warehouse(id),
  quantity NUMERIC(19,6) NOT NULL CONSTRAINT purchase_requisition_line_quantity CHECK (quantity > 0),
  estimated_price NUMERIC(19,4) CONSTRAINT purchase_requisition_line_price CHECK (estimated_price >= 0),
  CONSTRAINT purchase_requisition_line_number UNIQUE (requisition_id, line_number)
);
ALTER TABLE purchase_requisition_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_requisition_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON purchase_requisition_line USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.purchase_requisition_line'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('purchase', 'requisition.read', 'See purchase requisitions'),
  ('purchase', 'requisition.create', 'Draft, change, submit and cancel purchase requisitions'),
  ('purchase', 'requisition.approve', 'Approve or reject purchase requisitions someone else made')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'purchase' AND (
  (p.action = 'requisition.read' AND r.name IN ('tenant_admin', 'warehouse_operator', 'production_manager', 'procurement_officer', 'finance_director',
    'executive', 'chief_accountant', 'ap_clerk', 'auditor', 'external_auditor')) OR
  (p.action = 'requisition.create' AND r.name IN ('tenant_admin', 'warehouse_operator', 'production_manager', 'procurement_officer')) OR
  (p.action = 'requisition.approve' AND r.name IN ('tenant_admin', 'finance_director', 'executive')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'purchase' AND action IN ('requisition.read', 'requisition.create', 'requisition.approve'));
DELETE FROM permission WHERE module = 'purchase' AND action IN ('requisition.read', 'requisition.create', 'requisition.approve');
DROP TABLE IF EXISTS purchase_requisition_line;
DROP TABLE IF EXISTS purchase_requisition;
