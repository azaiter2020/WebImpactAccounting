-- UP
-- Employee expense claims: what an employee spent for the company, paid back to them. A claim lists
-- the expenses (date, expense account, amount, optionally a project) in the company's currency; it is
-- prepared, submitted, and approved by someone who neither prepared nor last changed it. Approving
-- posts it: DR each expense, CR the claims payable account chosen on the claim (tagged with the
-- employee). Reimbursing it is a cash_transaction of type CLAIM_PAYMENT out of a cash or bank account
-- in the company's currency: DR claims payable, CR cash; the bank reconciliation matches it like any
-- other movement. Sent back with a reason, it can be changed and submitted again; a draft or sent-back
-- claim can be cancelled.
CREATE TABLE expense_claim (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  claim_number VARCHAR(50) NOT NULL,
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  claim_date DATE NOT NULL,
  description VARCHAR(500) NOT NULL,
  payable_account_id UUID NOT NULL REFERENCES account(id),
  total NUMERIC(19,4) NOT NULL CONSTRAINT expense_claim_total_positive CHECK (total > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
    CONSTRAINT expense_claim_status_known CHECK (status IN ('DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'PAID', 'CANCELLED')),
  journal_id UUID REFERENCES journal_header(id),
  payment_transaction_id UUID REFERENCES cash_transaction(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by UUID REFERENCES "user"(id),
  last_edited_at TIMESTAMPTZ,
  submitted_by UUID REFERENCES "user"(id),
  submitted_at TIMESTAMPTZ,
  approved_by UUID REFERENCES "user"(id),
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES "user"(id),
  rejected_at TIMESTAMPTZ,
  rejection_reason VARCHAR(500),
  cancelled_by UUID REFERENCES "user"(id),
  cancelled_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT expense_claim_number_unique UNIQUE (legal_entity_id, claim_number),
  CONSTRAINT expense_claim_key_unique UNIQUE (legal_entity_id, idempotency_key),
  -- Segregation of duties: approved by someone who neither prepared nor last changed it.
  CONSTRAINT expense_claim_approver CHECK (approved_by IS NULL OR (approved_by <> created_by AND approved_by IS DISTINCT FROM last_edited_by)),
  CONSTRAINT expense_claim_posted CHECK ((status IN ('APPROVED', 'PAID')) = (journal_id IS NOT NULL AND approved_by IS NOT NULL)),
  CONSTRAINT expense_claim_paid CHECK ((status = 'PAID') = (payment_transaction_id IS NOT NULL))
);
CREATE INDEX idx_expense_claim_status ON expense_claim (legal_entity_id, status);
ALTER TABLE expense_claim ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_claim
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON expense_claim USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.expense_claim'::regclass);

CREATE TABLE expense_claim_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  claim_id UUID NOT NULL REFERENCES expense_claim(id) ON DELETE CASCADE,
  line_number SMALLINT NOT NULL,
  expense_date DATE NOT NULL,
  account_id UUID NOT NULL REFERENCES account(id),
  description VARCHAR(500) NOT NULL,
  amount NUMERIC(19,4) NOT NULL CONSTRAINT expense_claim_line_positive CHECK (amount > 0),
  project_id UUID REFERENCES project(id),
  CONSTRAINT expense_claim_line_number UNIQUE (claim_id, line_number)
);
ALTER TABLE expense_claim_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_claim_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.expense_claim_line'::regclass);

ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE', 'CLAIM_PAYMENT')),
  ADD CONSTRAINT cash_transaction_claim_payment CHECK (
    transaction_type <> 'CLAIM_PAYMENT'
    OR (direction = 'OUT' AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

INSERT INTO permission (module, action, description) VALUES
  ('ap', 'claim.create', 'Prepare, change, submit and cancel employee expense claims'),
  ('ap', 'claim.approve', 'Approve (post) or send back employee expense claims prepared by someone else'),
  ('ap', 'claim.pay', 'Reimburse approved employee expense claims from a cash or bank account')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ap' AND (
     (p.action = 'claim.create' AND r.name IN ('tenant_admin', 'ap_clerk', 'general_accountant', 'chief_accountant', 'payroll_officer'))
  OR (p.action = 'claim.approve' AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director'))
  OR (p.action = 'claim.pay' AND r.name IN ('tenant_admin', 'cashier', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ap' AND action IN ('claim.create', 'claim.approve', 'claim.pay'));
DELETE FROM permission WHERE module = 'ap' AND action IN ('claim.create', 'claim.approve', 'claim.pay');
DROP TABLE IF EXISTS expense_claim_line;
DROP TABLE IF EXISTS expense_claim;
DELETE FROM cash_transaction WHERE transaction_type = 'CLAIM_PAYMENT';
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_claim_payment,
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY', 'REFUND', 'BOUNCE'));
