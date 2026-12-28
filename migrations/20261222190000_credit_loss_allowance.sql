-- UP
-- Allowance for expected credit losses on customer receivables (IFRS 9.5.5.15,
-- the simplified approach with a provision matrix).
--
-- A run is made as of a date with a loss rate (a percentage the company sets,
-- never a default) for each age of receivable: not yet due, 1-30, 31-60, 61-90
-- and over 90 days past due. The allowance the receivables need is each age's
-- open amount (in the company currency) times its rate; the run posts the
-- difference from what the allowance account already holds:
--   more needed: Dr credit loss expense, Cr allowance
--   less needed: Dr allowance, Cr credit loss expense
-- A run with no difference is kept with no journal.
--
-- Permission ar.allowance.manage: tenant_admin, chief_accountant, finance_director.

CREATE TABLE credit_loss_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  as_of_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  allowance_account_id UUID NOT NULL REFERENCES account(id),
  expense_account_id UUID NOT NULL REFERENCES account(id),
  rate_current NUMERIC(7,4) NOT NULL,
  rate_1_30 NUMERIC(7,4) NOT NULL,
  rate_31_60 NUMERIC(7,4) NOT NULL,
  rate_61_90 NUMERIC(7,4) NOT NULL,
  rate_over_90 NUMERIC(7,4) NOT NULL,
  open_current NUMERIC(19,4) NOT NULL,
  open_1_30 NUMERIC(19,4) NOT NULL,
  open_31_60 NUMERIC(19,4) NOT NULL,
  open_61_90 NUMERIC(19,4) NOT NULL,
  open_over_90 NUMERIC(19,4) NOT NULL,
  required_allowance NUMERIC(19,4) NOT NULL CONSTRAINT credit_loss_run_required_not_negative CHECK (required_allowance >= 0),
  previous_allowance NUMERIC(19,4) NOT NULL,
  adjustment NUMERIC(19,4) NOT NULL,
  note TEXT,
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT credit_loss_run_rates CHECK (
    rate_current BETWEEN 0 AND 100 AND rate_1_30 BETWEEN 0 AND 100 AND rate_31_60 BETWEEN 0 AND 100
    AND rate_61_90 BETWEEN 0 AND 100 AND rate_over_90 BETWEEN 0 AND 100),
  CONSTRAINT credit_loss_run_accounts CHECK (allowance_account_id <> expense_account_id),
  CONSTRAINT credit_loss_run_adjustment CHECK (adjustment = required_allowance - previous_allowance),
  CONSTRAINT credit_loss_run_key UNIQUE (legal_entity_id, idempotency_key)
);
CREATE INDEX idx_credit_loss_run_entity ON credit_loss_run (legal_entity_id, as_of_date DESC, created_at DESC);
ALTER TABLE credit_loss_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_loss_run
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON credit_loss_run USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.credit_loss_run'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'allowance.manage', 'Set the allowance for expected credit losses on receivables')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'ar' AND p.action = 'allowance.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'allowance.manage');
DELETE FROM permission WHERE module = 'ar' AND action = 'allowance.manage';
DROP TABLE IF EXISTS credit_loss_run;
