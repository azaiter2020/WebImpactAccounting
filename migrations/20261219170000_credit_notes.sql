-- Migration: Customer and supplier credit notes
-- Version: 20261219170000
-- Created: 2026-12-19
--
-- A posted invoice could not be reduced or corrected by any document. A credit note
-- names one posted invoice of the same customer (supplier), in its currency and at
-- its rate, and credits part of it: its own lines (account, quantity, price, tax),
-- for a reason. Posting it (by someone other than who wrote it) reverses those
-- amounts in the ledger and takes them off what the invoice still has open, the way
-- a receipt (payment) allocation does. Up to the invoice's open amount: crediting
-- an invoice already paid (a refund) is not covered yet.

CREATE TABLE ar_credit_note (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  invoice_id UUID NOT NULL REFERENCES ar_invoice(id),
  credit_number VARCHAR(100) NOT NULL,
  credit_date DATE NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL CHECK (total_amount > 0),
  -- In the company's currency, set when posted: what it takes off the invoice there.
  total_func NUMERIC(19,4),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  last_edited_by UUID,
  posted_by UUID,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, credit_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK ((status = 'POSTED') = (journal_id IS NOT NULL AND total_func IS NOT NULL))
);
CREATE TABLE ar_credit_note_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id UUID NOT NULL REFERENCES ar_credit_note(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  description TEXT,
  quantity NUMERIC(19,6) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(19,4) NOT NULL CHECK (unit_price >= 0),
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total NUMERIC(19,4) NOT NULL,
  revenue_account_id UUID NOT NULL REFERENCES account(id),
  UNIQUE (credit_note_id, line_number)
);

CREATE TABLE ap_credit_note (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES supplier(id),
  invoice_id UUID NOT NULL REFERENCES ap_invoice(id),
  credit_number VARCHAR(100) NOT NULL,
  supplier_reference VARCHAR(255),
  credit_date DATE NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL CHECK (total_amount > 0),
  total_func NUMERIC(19,4),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  last_edited_by UUID,
  posted_by UUID,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, credit_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK ((status = 'POSTED') = (journal_id IS NOT NULL AND total_func IS NOT NULL))
);
CREATE TABLE ap_credit_note_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id UUID NOT NULL REFERENCES ap_credit_note(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  description TEXT,
  quantity NUMERIC(19,6) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(19,4) NOT NULL CHECK (unit_price >= 0),
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total NUMERIC(19,4) NOT NULL,
  expense_account_id UUID NOT NULL REFERENCES account(id),
  UNIQUE (credit_note_id, line_number)
);

CREATE INDEX idx_ar_credit_note_invoice ON ar_credit_note (invoice_id);
CREATE INDEX idx_ar_credit_note_customer ON ar_credit_note (legal_entity_id, customer_id);
CREATE INDEX idx_ap_credit_note_invoice ON ap_credit_note (invoice_id);
CREATE INDEX idx_ap_credit_note_supplier ON ap_credit_note (legal_entity_id, supplier_id);

ALTER TABLE ar_credit_note ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ar_credit_note
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON ar_credit_note USING (legal_entity_id = get_current_entity_id());
ALTER TABLE ap_credit_note ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ap_credit_note
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON ap_credit_note USING (legal_entity_id = get_current_entity_id());
-- Lines follow their credit note.
ALTER TABLE ar_credit_note_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_note_isolation ON ar_credit_note_line
  USING (EXISTS (SELECT 1 FROM ar_credit_note c WHERE c.id = credit_note_id));
ALTER TABLE ap_credit_note_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_note_isolation ON ap_credit_note_line
  USING (EXISTS (SELECT 1 FROM ap_credit_note c WHERE c.id = credit_note_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON ar_credit_note, ar_credit_note_line, ap_credit_note, ap_credit_note_line TO impact_erp_app;
SELECT enable_audit('public.ar_credit_note'::regclass);
SELECT enable_audit('public.ar_credit_note_line'::regclass);
SELECT enable_audit('public.ap_credit_note'::regclass);
SELECT enable_audit('public.ap_credit_note_line'::regclass);

-- The writer can't post it (as for invoices; the API refuses first).
CREATE TRIGGER prevent_self_approval BEFORE UPDATE OF status ON ar_credit_note
  FOR EACH ROW EXECUTE FUNCTION prevent_invoice_self_approval();
CREATE TRIGGER prevent_self_approval BEFORE UPDATE OF status ON ap_credit_note
  FOR EACH ROW EXECUTE FUNCTION prevent_invoice_self_approval();

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS ap_credit_note_line;
DROP TABLE IF EXISTS ap_credit_note;
DROP TABLE IF EXISTS ar_credit_note_line;
DROP TABLE IF EXISTS ar_credit_note;
