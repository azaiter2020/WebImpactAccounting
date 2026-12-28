-- UP migration
-- Using what is left on a customer's or supplier's account against another of their
-- invoices later (ar-ap-cash/applications.ts): a receipt's or payment's unapplied cash,
-- or the part of a credit note left on the account.
--
-- Receipt and payment allocations made later carry the day they were made
-- (applied_on; null for one made with its receipt or payment, which counts from the
-- document's date), the journal booking any exchange difference (journal_id), and the
-- request's idempotency key. A receipt can now settle the same invoice more than once
-- (some with it, more later), so (receipt, invoice) is no longer unique.
--
-- A credit note's later allocations go in ar_credit_note_allocation and
-- ap_credit_note_allocation, with the same columns.
ALTER TABLE ar_receipt_allocation
  DROP CONSTRAINT IF EXISTS ar_receipt_allocation_receipt_id_invoice_id_key,
  ADD COLUMN applied_on DATE,
  ADD COLUMN journal_id UUID REFERENCES journal_header(id),
  ADD COLUMN idempotency_key VARCHAR(255);
ALTER TABLE ap_payment_allocation
  DROP CONSTRAINT IF EXISTS ap_payment_allocation_payment_id_invoice_id_key,
  ADD COLUMN applied_on DATE,
  ADD COLUMN journal_id UUID REFERENCES journal_header(id),
  ADD COLUMN idempotency_key VARCHAR(255);
CREATE UNIQUE INDEX ux_ar_receipt_allocation_key ON ar_receipt_allocation (receipt_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX ux_ap_payment_allocation_key ON ap_payment_allocation (payment_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_ar_receipt_allocation_invoice ON ar_receipt_allocation (invoice_id);
CREATE INDEX idx_ap_payment_allocation_invoice ON ap_payment_allocation (invoice_id);

CREATE TABLE ar_credit_note_allocation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id UUID NOT NULL REFERENCES ar_credit_note(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES ar_invoice(id),
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  settled_func NUMERIC(19,4) NOT NULL,
  realized_fx NUMERIC(19,4) NOT NULL DEFAULT 0,
  applied_on DATE NOT NULL,
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (credit_note_id, idempotency_key)
);
CREATE TABLE ap_credit_note_allocation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id UUID NOT NULL REFERENCES ap_credit_note(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES ap_invoice(id),
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  settled_func NUMERIC(19,4) NOT NULL,
  realized_fx NUMERIC(19,4) NOT NULL DEFAULT 0,
  applied_on DATE NOT NULL,
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (credit_note_id, idempotency_key)
);
CREATE INDEX idx_ar_credit_note_allocation_invoice ON ar_credit_note_allocation (invoice_id);
CREATE INDEX idx_ap_credit_note_allocation_invoice ON ap_credit_note_allocation (invoice_id);

-- They follow their credit note.
ALTER TABLE ar_credit_note_allocation ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_note_isolation ON ar_credit_note_allocation
  USING (EXISTS (SELECT 1 FROM ar_credit_note c WHERE c.id = credit_note_id));
ALTER TABLE ap_credit_note_allocation ENABLE ROW LEVEL SECURITY;
CREATE POLICY credit_note_isolation ON ap_credit_note_allocation
  USING (EXISTS (SELECT 1 FROM ap_credit_note c WHERE c.id = credit_note_id));
GRANT SELECT, INSERT ON ar_credit_note_allocation, ap_credit_note_allocation TO impact_erp_app;
SELECT enable_audit('public.ar_credit_note_allocation'::regclass);
SELECT enable_audit('public.ap_credit_note_allocation'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS ap_credit_note_allocation;
DROP TABLE IF EXISTS ar_credit_note_allocation;
DROP INDEX IF EXISTS idx_ap_payment_allocation_invoice;
DROP INDEX IF EXISTS idx_ar_receipt_allocation_invoice;
DROP INDEX IF EXISTS ux_ap_payment_allocation_key;
DROP INDEX IF EXISTS ux_ar_receipt_allocation_key;
ALTER TABLE ap_payment_allocation DROP COLUMN IF EXISTS idempotency_key, DROP COLUMN IF EXISTS journal_id, DROP COLUMN IF EXISTS applied_on;
ALTER TABLE ar_receipt_allocation DROP COLUMN IF EXISTS idempotency_key, DROP COLUMN IF EXISTS journal_id, DROP COLUMN IF EXISTS applied_on;
