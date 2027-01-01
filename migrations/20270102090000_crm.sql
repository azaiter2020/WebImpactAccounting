-- UP
-- Customer relations: who might buy (leads), what they might buy (opportunities), and what was said and is
-- to be done (activities, which are also the follow-ups). None of it posts to the books.
--
-- crm_lead: a company or person who is not a customer yet. Converting one names the customer it became.
-- crm_opportunity: a possible sale to a lead or a customer, with its stage and expected value. Converting
--   the lead gives its opportunities the customer. Quotations name the opportunity they were made for.
-- crm_activity: a call, meeting, email, note or task on a lead, an opportunity or a customer. Done when
--   done_at is set; until then it is a follow-up due on `day` for assigned_to.
--
-- Permissions: crm.pipeline.read and crm.pipeline.manage.

CREATE TABLE crm_lead (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  lead_number VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL CONSTRAINT crm_lead_name CHECK (length(btrim(name)) > 0),
  contact_name VARCHAR(200),
  email VARCHAR(254),
  phone VARCHAR(50),
  source VARCHAR(12) CONSTRAINT crm_lead_source CHECK (source IN ('WEBSITE', 'REFERRAL', 'CALL', 'EVENT', 'SOCIAL', 'OTHER')),
  note VARCHAR(2000),
  status VARCHAR(12) NOT NULL DEFAULT 'NEW' CONSTRAINT crm_lead_status CHECK (status IN ('NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'LOST')),
  lost_reason VARCHAR(500),
  owner_id UUID NOT NULL REFERENCES "user"(id),
  customer_id UUID REFERENCES customer(id),
  converted_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT crm_lead_number_key UNIQUE (legal_entity_id, lead_number),
  CONSTRAINT crm_lead_converted CHECK ((status = 'CONVERTED') = (customer_id IS NOT NULL)),
  CONSTRAINT crm_lead_lost CHECK ((status = 'LOST') = (lost_reason IS NOT NULL))
);
CREATE INDEX idx_crm_lead_entity ON crm_lead (legal_entity_id, created_at DESC);
CREATE INDEX idx_crm_lead_customer ON crm_lead (customer_id) WHERE customer_id IS NOT NULL;

CREATE TABLE crm_opportunity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  opportunity_number VARCHAR(50) NOT NULL,
  title VARCHAR(255) NOT NULL CONSTRAINT crm_opportunity_title CHECK (length(btrim(title)) > 0),
  lead_id UUID REFERENCES crm_lead(id),
  customer_id UUID REFERENCES customer(id),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  expected_value NUMERIC(19,4) NOT NULL DEFAULT 0 CONSTRAINT crm_opportunity_value CHECK (expected_value >= 0),
  expected_close DATE,
  note VARCHAR(2000),
  stage VARCHAR(12) NOT NULL DEFAULT 'NEW' CONSTRAINT crm_opportunity_stage CHECK (stage IN ('NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST')),
  lost_reason VARCHAR(500),
  closed_at TIMESTAMPTZ,
  owner_id UUID NOT NULL REFERENCES "user"(id),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT crm_opportunity_number_key UNIQUE (legal_entity_id, opportunity_number),
  CONSTRAINT crm_opportunity_party CHECK (lead_id IS NOT NULL OR customer_id IS NOT NULL),
  CONSTRAINT crm_opportunity_closed CHECK ((stage IN ('WON', 'LOST')) = (closed_at IS NOT NULL)),
  CONSTRAINT crm_opportunity_lost CHECK ((stage = 'LOST') = (lost_reason IS NOT NULL))
);
CREATE INDEX idx_crm_opportunity_entity ON crm_opportunity (legal_entity_id, created_at DESC);
CREATE INDEX idx_crm_opportunity_lead ON crm_opportunity (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX idx_crm_opportunity_customer ON crm_opportunity (customer_id) WHERE customer_id IS NOT NULL;

CREATE TABLE crm_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  lead_id UUID REFERENCES crm_lead(id),
  opportunity_id UUID REFERENCES crm_opportunity(id),
  customer_id UUID REFERENCES customer(id),
  kind VARCHAR(10) NOT NULL CONSTRAINT crm_activity_kind CHECK (kind IN ('CALL', 'MEETING', 'EMAIL', 'NOTE', 'TASK')),
  summary VARCHAR(200) NOT NULL CONSTRAINT crm_activity_summary CHECK (length(btrim(summary)) > 0),
  details VARCHAR(4000),
  -- The day it happened, or while it is not done the day it is due.
  day DATE NOT NULL,
  done_at TIMESTAMPTZ,
  assigned_to UUID NOT NULL REFERENCES "user"(id),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT crm_activity_one_subject CHECK (num_nonnulls(lead_id, opportunity_id, customer_id) = 1)
);
CREATE INDEX idx_crm_activity_lead ON crm_activity (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX idx_crm_activity_opportunity ON crm_activity (opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX idx_crm_activity_customer ON crm_activity (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_crm_activity_due ON crm_activity (legal_entity_id, day) WHERE done_at IS NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_lead', 'crm_opportunity', 'crm_activity'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id())', t);
    EXECUTE format('CREATE POLICY entity_isolation ON %I USING (legal_entity_id = get_current_entity_id())', t);
    PERFORM enable_audit(format('public.%I', t)::regclass);
  END LOOP;
END $$;

ALTER TABLE sales_quotation ADD COLUMN opportunity_id UUID REFERENCES crm_opportunity(id);
CREATE INDEX idx_sales_quotation_opportunity ON sales_quotation (opportunity_id) WHERE opportunity_id IS NOT NULL;

ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT',
    'JOURNAL', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT',
    'WAREHOUSE', 'ITEM_CATEGORY', 'PRICE_LIST', 'BOM', 'ASSET_CATEGORY', 'CASH_ACCOUNT', 'LEAD', 'OPPORTUNITY'));

INSERT INTO permission (module, action, description) VALUES
  ('crm', 'pipeline.read', 'See leads, opportunities and their activities'),
  ('crm', 'pipeline.manage', 'Add and change leads, opportunities, activities and follow-ups')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'crm' AND (
  (p.action = 'pipeline.read' AND r.name IN ('tenant_admin', 'sales_officer', 'finance_director', 'executive', 'auditor', 'external_auditor')) OR
  (p.action = 'pipeline.manage' AND r.name IN ('tenant_admin', 'sales_officer')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'crm');
DELETE FROM permission WHERE module = 'crm';
DELETE FROM notification WHERE kind = 'crm_follow_up';
DELETE FROM document_series WHERE document_type IN ('LEAD', 'OPPORTUNITY');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT',
    'JOURNAL', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT',
    'WAREHOUSE', 'ITEM_CATEGORY', 'PRICE_LIST', 'BOM', 'ASSET_CATEGORY', 'CASH_ACCOUNT'));
ALTER TABLE sales_quotation DROP COLUMN opportunity_id;
DROP TABLE IF EXISTS crm_activity;
DROP TABLE IF EXISTS crm_opportunity;
DROP TABLE IF EXISTS crm_lead;
