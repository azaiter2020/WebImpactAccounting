-- UP
-- Opening balances: what a company brings with it when it starts using the
-- system. A CSV file of unpaid customer invoices, unpaid supplier invoices,
-- stock or fixed assets is checked and kept as a draft; someone else posts it,
-- all or none, on the opening date and against a clearing account that ends at
-- zero once everything (the general ledger's own opening journal too) is in.
--
-- opening_balance_batch: one file, who loaded it, who posted it, its journals.
-- ar_invoice / ap_invoice .original_date: set only on invoices loaded as opening
--   balances: the date on the document. invoice_date is then the opening date,
--   so balances as of a date stay right, and sales and tax reports leave them out.
-- fixed_asset .opening_date, .opening_accumulated_depreciation: set only on assets
--   loaded as opening balances: when, and what had been depreciated by then.
--
-- Only additions: no existing row changes. Permissions: the journal ones
-- (accounting.journal.read, .create to load, .approve to post).

CREATE TABLE opening_balance_batch (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CONSTRAINT opening_balance_batch_kind CHECK (kind IN ('CUSTOMER_INVOICES', 'SUPPLIER_INVOICES', 'STOCK', 'ASSETS')),
  opening_date DATE NOT NULL,
  clearing_account_id UUID NOT NULL REFERENCES account(id),
  file_name VARCHAR(255) NOT NULL,
  csv TEXT NOT NULL,
  -- The rows as checked (what the screen lists).
  rows JSONB NOT NULL,
  row_count INTEGER NOT NULL CONSTRAINT opening_balance_batch_rows CHECK (row_count > 0),
  -- In the company's currency: what is owed, the stock's value, the assets' book value.
  total NUMERIC(19,4) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  journal_ids UUID[] NOT NULL DEFAULT '{}',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_by UUID REFERENCES "user"(id),
  posted_at TIMESTAMPTZ,
  CONSTRAINT opening_balance_batch_status CHECK (status IN ('DRAFT', 'POSTED')
    AND (status = 'POSTED') = (posted_by IS NOT NULL) AND (status = 'POSTED') = (posted_at IS NOT NULL)),
  -- Segregation of duties: never posted by whoever loaded it.
  CONSTRAINT opening_balance_batch_two_people CHECK (posted_by IS NULL OR posted_by <> created_by),
  CONSTRAINT opening_balance_batch_key UNIQUE (legal_entity_id, idempotency_key)
);
ALTER TABLE opening_balance_batch ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON opening_balance_batch
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON opening_balance_batch USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.opening_balance_batch'::regclass);

CREATE FUNCTION refuse_posted_opening_change() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'POSTED' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  -- Deleted only with its tenant or company.
  IF TG_OP = 'DELETE' AND NOT owner_still_exists(OLD.tenant_id, OLD.legal_entity_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Opening balances % is posted: it cannot be changed', OLD.file_name USING ERRCODE = 'JIM04';
END $$;
CREATE TRIGGER posted_opening_immutable BEFORE UPDATE OR DELETE ON opening_balance_batch
  FOR EACH ROW EXECUTE FUNCTION refuse_posted_opening_change();

ALTER TABLE ar_invoice ADD COLUMN original_date DATE CONSTRAINT ar_invoice_original_date CHECK (original_date <= invoice_date);
ALTER TABLE ap_invoice ADD COLUMN original_date DATE CONSTRAINT ap_invoice_original_date CHECK (original_date <= invoice_date);

ALTER TABLE fixed_asset
  ADD COLUMN opening_date DATE,
  ADD COLUMN opening_accumulated_depreciation NUMERIC(19,4),
  ADD CONSTRAINT fixed_asset_opening CHECK ((opening_date IS NULL) = (opening_accumulated_depreciation IS NULL)
    AND (opening_date IS NULL OR (opening_accumulated_depreciation >= 0 AND acquisition_date <= opening_date)));

-- DOWN
ALTER TABLE fixed_asset DROP CONSTRAINT IF EXISTS fixed_asset_opening;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS opening_accumulated_depreciation, DROP COLUMN IF EXISTS opening_date;
ALTER TABLE ap_invoice DROP COLUMN IF EXISTS original_date;
ALTER TABLE ar_invoice DROP COLUMN IF EXISTS original_date;
DROP TABLE IF EXISTS opening_balance_batch;
DROP FUNCTION IF EXISTS refuse_posted_opening_change();
