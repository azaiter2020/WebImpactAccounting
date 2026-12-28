-- UP
-- Employee advances: money given to an employee before they spend it for the company, settled later
-- against their expense claims. An advance is prepared, approved by someone who neither prepared nor
-- last changed it, then paid out of a cash or bank account in the company's currency: a
-- cash_transaction of type ADVANCE (money out), DR the advances account chosen (an asset, tagged with
-- the employee), CR cash. When one of the employee's approved claims is paid, open advances can be set
-- against it (expense_claim_advance): DR claims payable, CR the advances account, and only the rest is
-- paid in cash. A claim fully covered by advances is paid with no cash movement. The same permissions
-- as claims: ap.claim.create prepares, ap.claim.approve approves, ap.claim.pay pays.
CREATE TABLE employee_advance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  advance_number VARCHAR(50) NOT NULL,
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  advance_date DATE NOT NULL,
  description VARCHAR(500) NOT NULL,
  advance_account_id UUID NOT NULL REFERENCES account(id),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT employee_advance_amount_positive CHECK (amount > 0),
  settled_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
    CONSTRAINT employee_advance_status_known CHECK (status IN ('DRAFT', 'APPROVED', 'PAID', 'SETTLED', 'CANCELLED')),
  payment_transaction_id UUID REFERENCES cash_transaction(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by UUID REFERENCES "user"(id),
  approved_by UUID REFERENCES "user"(id),
  approved_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES "user"(id),
  cancelled_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT employee_advance_number_unique UNIQUE (legal_entity_id, advance_number),
  CONSTRAINT employee_advance_key_unique UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT employee_advance_approver CHECK (approved_by IS NULL OR (approved_by <> created_by AND approved_by IS DISTINCT FROM last_edited_by)),
  CONSTRAINT employee_advance_approved CHECK ((status IN ('APPROVED', 'PAID', 'SETTLED')) = (approved_by IS NOT NULL)),
  CONSTRAINT employee_advance_paid CHECK ((status IN ('PAID', 'SETTLED')) = (payment_transaction_id IS NOT NULL)),
  CONSTRAINT employee_advance_settled CHECK (settled_amount >= 0 AND settled_amount <= amount AND (status = 'SETTLED') = (settled_amount = amount AND payment_transaction_id IS NOT NULL))
);
CREATE INDEX idx_employee_advance_open ON employee_advance (legal_entity_id, employee_id, status);
ALTER TABLE employee_advance ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON employee_advance
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON employee_advance USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.employee_advance'::regclass);

-- What of each advance a claim's payment used.
CREATE TABLE expense_claim_advance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  claim_id UUID NOT NULL REFERENCES expense_claim(id) ON DELETE CASCADE,
  advance_id UUID NOT NULL REFERENCES employee_advance(id) ON DELETE CASCADE,
  amount NUMERIC(19,4) NOT NULL CONSTRAINT expense_claim_advance_positive CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT expense_claim_advance_once UNIQUE (claim_id, advance_id)
);
ALTER TABLE expense_claim_advance ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_claim_advance
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.expense_claim_advance'::regclass);

-- A claim is paid by cash, by advances, or both: the advances it used, and the date it was settled.
ALTER TABLE expense_claim
  ADD COLUMN advance_applied NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN paid_date DATE,
  ADD COLUMN settlement_journal_id UUID REFERENCES journal_header(id),
  ADD CONSTRAINT expense_claim_advance_applied CHECK (advance_applied >= 0 AND advance_applied <= total),
  DROP CONSTRAINT expense_claim_paid,
  ADD CONSTRAINT expense_claim_paid CHECK (
    (status = 'PAID') = (paid_date IS NOT NULL AND settlement_journal_id IS NOT NULL)
    AND (status = 'PAID' OR (payment_transaction_id IS NULL AND advance_applied = 0))
    AND (status <> 'PAID' OR payment_transaction_id IS NOT NULL OR advance_applied = total)
  ) NOT VALID;
-- Claims paid before advances existed: their settlement is the cash payment's journal.
UPDATE expense_claim c SET paid_date = t.transaction_date, settlement_journal_id = t.journal_id
FROM cash_transaction t WHERE t.id = c.payment_transaction_id AND c.status = 'PAID';
ALTER TABLE expense_claim VALIDATE CONSTRAINT expense_claim_paid;

ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE', 'CLAIM_PAYMENT', 'ADVANCE')),
  ADD CONSTRAINT cash_transaction_advance CHECK (
    transaction_type <> 'ADVANCE'
    OR (direction = 'OUT' AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

-- DOWN
DROP TABLE IF EXISTS expense_claim_advance;
ALTER TABLE expense_claim DROP CONSTRAINT IF EXISTS expense_claim_paid;
DELETE FROM expense_claim WHERE status = 'PAID' AND payment_transaction_id IS NULL;
ALTER TABLE expense_claim
  DROP CONSTRAINT IF EXISTS expense_claim_advance_applied,
  DROP COLUMN IF EXISTS settlement_journal_id,
  DROP COLUMN IF EXISTS paid_date,
  DROP COLUMN IF EXISTS advance_applied,
  ADD CONSTRAINT expense_claim_paid CHECK ((status = 'PAID') = (payment_transaction_id IS NOT NULL));
DROP TABLE IF EXISTS employee_advance;
DELETE FROM cash_transaction WHERE transaction_type = 'ADVANCE';
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_advance,
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE', 'CLAIM_PAYMENT'));
