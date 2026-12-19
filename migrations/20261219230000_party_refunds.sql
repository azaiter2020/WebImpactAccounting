-- UP migration
-- Refunding what is left on a customer's or supplier's account (ar-ap-cash/refunds.ts):
-- paying a customer back their unapplied cash or credit note credit, or receiving it back
-- from a supplier. The money is a cash_transaction of type REFUND (out to a customer, in
-- from a supplier) against the customer's or supplier's account, so cash account
-- activity and bank reconciliation see it like any other movement. party_refund ties it
-- to the receipt, payment or credit note whose credit it uses, and keeps that credit's
-- value in the company's currency and the exchange difference against the cash.
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND')),
  ADD CONSTRAINT cash_transaction_refund CHECK (
    transaction_type <> 'REFUND'
    OR (direction IN ('IN', 'OUT') AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL
        AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

CREATE TABLE party_refund (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  cash_transaction_id UUID NOT NULL UNIQUE REFERENCES cash_transaction(id) ON DELETE CASCADE,
  side VARCHAR(2) NOT NULL CHECK (side IN ('AR', 'AP')),
  customer_id UUID REFERENCES customer(id),
  supplier_id UUID REFERENCES supplier(id),
  receipt_id UUID REFERENCES ar_receipt(id) ON DELETE CASCADE,
  payment_id UUID REFERENCES ap_payment(id) ON DELETE CASCADE,
  ar_credit_note_id UUID REFERENCES ar_credit_note(id) ON DELETE CASCADE,
  ap_credit_note_id UUID REFERENCES ap_credit_note(id) ON DELETE CASCADE,
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  -- The credit used, at the rate it was left on the account at.
  credit_func NUMERIC(19,4) NOT NULL,
  -- Gain (positive) or loss between that and the cash at the refund's rate.
  realized_fx NUMERIC(19,4) NOT NULL DEFAULT 0,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((side = 'AR') = (customer_id IS NOT NULL AND supplier_id IS NULL)),
  CHECK (
    (side = 'AR' AND payment_id IS NULL AND ap_credit_note_id IS NULL AND (receipt_id IS NULL) <> (ar_credit_note_id IS NULL))
    OR (side = 'AP' AND receipt_id IS NULL AND ar_credit_note_id IS NULL AND (payment_id IS NULL) <> (ap_credit_note_id IS NULL))
  )
);
CREATE INDEX idx_party_refund_receipt ON party_refund (receipt_id) WHERE receipt_id IS NOT NULL;
CREATE INDEX idx_party_refund_payment ON party_refund (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX idx_party_refund_ar_credit ON party_refund (ar_credit_note_id) WHERE ar_credit_note_id IS NOT NULL;
CREATE INDEX idx_party_refund_ap_credit ON party_refund (ap_credit_note_id) WHERE ap_credit_note_id IS NOT NULL;
CREATE INDEX idx_party_refund_entity ON party_refund (legal_entity_id, side);

ALTER TABLE party_refund ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON party_refund
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON party_refund USING (legal_entity_id = get_current_entity_id());
GRANT SELECT, INSERT ON party_refund TO impact_erp_app;
SELECT enable_audit('public.party_refund'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS party_refund;
DELETE FROM cash_transaction WHERE transaction_type = 'REFUND';
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_refund,
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY'));
