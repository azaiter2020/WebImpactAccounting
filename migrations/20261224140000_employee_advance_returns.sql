-- UP
-- An employee hands back what they did not spend of an advance: a cash_transaction of type
-- ADVANCE_RETURN (money in) to a cash or bank account in the company's currency, DR cash, CR the
-- advances account (tagged with the employee). An advance is used up (SETTLED) when what claims used
-- plus what was handed back comes to the whole amount. Several returns may be made against one advance.
ALTER TABLE employee_advance
  ADD COLUMN returned_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  DROP CONSTRAINT employee_advance_settled,
  ADD CONSTRAINT employee_advance_settled CHECK (
    settled_amount >= 0 AND returned_amount >= 0 AND settled_amount + returned_amount <= amount
    AND (status = 'SETTLED') = (settled_amount + returned_amount = amount AND payment_transaction_id IS NOT NULL)
  );

CREATE TABLE employee_advance_return (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  advance_id UUID NOT NULL REFERENCES employee_advance(id) ON DELETE CASCADE,
  cash_transaction_id UUID NOT NULL REFERENCES cash_transaction(id) CONSTRAINT employee_advance_return_once UNIQUE,
  amount NUMERIC(19,4) NOT NULL CONSTRAINT employee_advance_return_positive CHECK (amount > 0),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_employee_advance_return_advance ON employee_advance_return (advance_id);
ALTER TABLE employee_advance_return ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON employee_advance_return
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.employee_advance_return'::regclass);

ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE', 'CLAIM_PAYMENT', 'ADVANCE', 'ADVANCE_RETURN')),
  ADD CONSTRAINT cash_transaction_advance_return CHECK (
    transaction_type <> 'ADVANCE_RETURN'
    OR (direction = 'IN' AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

-- DOWN
UPDATE bank_statement_line SET matched_cash_transaction_id = NULL
  WHERE matched_cash_transaction_id IN (SELECT id FROM cash_transaction WHERE transaction_type = 'ADVANCE_RETURN');
DROP TABLE IF EXISTS employee_advance_return;
DELETE FROM cash_transaction WHERE transaction_type = 'ADVANCE_RETURN';
ALTER TABLE cash_transaction
  DROP CONSTRAINT IF EXISTS cash_transaction_advance_return,
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE', 'CLAIM_PAYMENT', 'ADVANCE'));
UPDATE employee_advance SET status = 'PAID' WHERE status = 'SETTLED' AND settled_amount < amount;
ALTER TABLE employee_advance
  DROP CONSTRAINT employee_advance_settled,
  DROP COLUMN returned_amount,
  ADD CONSTRAINT employee_advance_settled CHECK (settled_amount >= 0 AND settled_amount <= amount AND (status = 'SETTLED') = (settled_amount = amount AND payment_transaction_id IS NOT NULL));
