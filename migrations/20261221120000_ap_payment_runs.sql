-- Migration: Supplier payment runs
-- Version: 20261221120000
-- Created: 2026-12-21
--
-- A payment run is a list of supplier invoices to pay from one cash or bank
-- account on one date, in that account's currency. Someone who records supplier
-- payments (ap.payment.create) prepares it, usually from the invoices due by a
-- date, and may change it while it is a DRAFT. Someone else with
-- ap.payment.release releases it: one posted supplier payment per supplier is
-- then recorded, settling that supplier's invoices in the run, exactly as a
-- payment typed in. A foreign-currency run is released with the rate the
-- releaser states (no rate is looked up, PD-005). A draft run can be cancelled.
--
-- * ap_payment_run: the run, who prepared, released or cancelled it, and when.
-- * ap_payment_run_line: each invoice and the amount to pay on it, and the
--   payment that paid it once released.
-- * The releaser is never the preparer (checked here as well as in the API).
-- * Permission ap.payment.release already exists (cashier, tenant_admin) and
--   was not used until now.

-- UP migration

CREATE TABLE ap_payment_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  run_number VARCHAR(50) NOT NULL,
  payment_date DATE NOT NULL,
  -- Invoices due on or before this date were proposed (a note of how it was made).
  due_by DATE,
  cash_account_id UUID NOT NULL REFERENCES cash_account(id),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  payment_method VARCHAR(50) NOT NULL,
  note VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CONSTRAINT ap_payment_run_status_known CHECK (status IN ('DRAFT', 'RELEASED', 'CANCELLED')),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES "user"(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_by UUID REFERENCES "user"(id),
  released_at TIMESTAMPTZ,
  exchange_rate NUMERIC(19,8),
  cancelled_by UUID REFERENCES "user"(id),
  cancelled_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT ap_payment_run_number_unique UNIQUE (legal_entity_id, run_number),
  CONSTRAINT ap_payment_run_idempotency_unique UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT ap_payment_run_released CHECK ((status = 'RELEASED') = (released_by IS NOT NULL AND released_at IS NOT NULL)),
  CONSTRAINT ap_payment_run_cancelled CHECK ((status = 'CANCELLED') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  -- Segregation of duties: whoever prepared or last changed the run does not release it.
  CONSTRAINT ap_payment_run_released_by_other CHECK (released_by IS NULL OR (released_by <> created_by AND released_by IS DISTINCT FROM updated_by))
);
CREATE INDEX idx_ap_payment_run_entity ON ap_payment_run (legal_entity_id, payment_date DESC);
ALTER TABLE ap_payment_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ap_payment_run
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON ap_payment_run USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.ap_payment_run'::regclass);

CREATE TABLE ap_payment_run_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES ap_payment_run(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES ap_invoice(id),
  supplier_id UUID NOT NULL REFERENCES supplier(id),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT ap_payment_run_line_amount CHECK (amount > 0),
  payment_id UUID REFERENCES ap_payment(id),
  CONSTRAINT ap_payment_run_line_once UNIQUE (run_id, invoice_id)
);
CREATE INDEX idx_ap_payment_run_line_invoice ON ap_payment_run_line (invoice_id);
ALTER TABLE ap_payment_run_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ap_payment_run_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.ap_payment_run_line'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS ap_payment_run_line;
DROP TABLE IF EXISTS ap_payment_run;
