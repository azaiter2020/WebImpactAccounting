-- UP
-- The accounts and tax codes an invoice line takes when nobody chooses others: the company's (default_accounts, one row per
-- company, each of them optional), or an item's own where the item names one.
-- An item's sales, inventory and cost of sales accounts are already on it; these are the rest.
-- Nothing is set here: until someone does, every form asks for its accounts as before.
CREATE TABLE default_accounts (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  sales_account_id UUID REFERENCES account(id),
  sales_tax_account_id UUID REFERENCES account(id),
  sales_tax_code_id UUID REFERENCES tax_code(id),
  purchase_account_id UUID REFERENCES account(id),
  purchase_tax_account_id UUID REFERENCES account(id),
  purchase_tax_code_id UUID REFERENCES tax_code(id),
  inventory_account_id UUID REFERENCES account(id),
  cogs_account_id UUID REFERENCES account(id),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE default_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON default_accounts
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON default_accounts TO impact_erp_app;
SELECT enable_audit('public.default_accounts'::regclass);

ALTER TABLE item ADD COLUMN sales_tax_account_id UUID REFERENCES account(id);
ALTER TABLE item ADD COLUMN sales_tax_code_id UUID REFERENCES tax_code(id);
ALTER TABLE item ADD COLUMN purchase_account_id UUID REFERENCES account(id);
ALTER TABLE item ADD COLUMN purchase_tax_account_id UUID REFERENCES account(id);
ALTER TABLE item ADD COLUMN purchase_tax_code_id UUID REFERENCES tax_code(id);

-- DOWN
-- Invoices keep the accounts and tax codes saved on them.
ALTER TABLE item DROP COLUMN IF EXISTS purchase_tax_code_id;
ALTER TABLE item DROP COLUMN IF EXISTS purchase_tax_account_id;
ALTER TABLE item DROP COLUMN IF EXISTS purchase_account_id;
ALTER TABLE item DROP COLUMN IF EXISTS sales_tax_code_id;
ALTER TABLE item DROP COLUMN IF EXISTS sales_tax_account_id;
DROP TABLE IF EXISTS default_accounts;
