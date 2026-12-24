-- UP
-- The people to deal with at a customer or supplier: name, job title, email, phone. At most one is
-- the main contact. Readable and changed by those who read and change the customer or supplier.
CREATE TABLE party_contact (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES customer(id) ON DELETE CASCADE,
  supplier_id UUID REFERENCES supplier(id) ON DELETE CASCADE,
  name VARCHAR(200) NOT NULL,
  job_title VARCHAR(200),
  email VARCHAR(254),
  phone VARCHAR(50),
  note VARCHAR(500),
  is_primary BOOLEAN NOT NULL DEFAULT false,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT party_contact_one_party CHECK ((customer_id IS NULL) <> (supplier_id IS NULL)),
  CONSTRAINT party_contact_name CHECK (length(btrim(name)) > 0)
);
CREATE INDEX idx_party_contact_customer ON party_contact (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_party_contact_supplier ON party_contact (supplier_id) WHERE supplier_id IS NOT NULL;
CREATE UNIQUE INDEX party_contact_primary_customer ON party_contact (customer_id) WHERE is_primary AND customer_id IS NOT NULL;
CREATE UNIQUE INDEX party_contact_primary_supplier ON party_contact (supplier_id) WHERE is_primary AND supplier_id IS NOT NULL;
ALTER TABLE party_contact ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON party_contact
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON party_contact USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.party_contact'::regclass);

-- DOWN
DROP TABLE IF EXISTS party_contact;
