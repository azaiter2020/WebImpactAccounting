-- Migration: Payroll posted in full and reconcilable to the ledger
-- Version: 20261214120000
-- Created: 2026-12-14
--
-- A payroll run was posted only when the caller named two accounts, as one
-- line pair (expense against one liability), outside the run's transaction.
-- Now each company sets its payroll accounts once, and every run posts, with
-- the run, one journal:
--
--   Dr wages expense                    gross pay
--   Dr employer contributions expense   employer contributions
--     Cr net pay payable                  gross less employee deductions
--     Cr employee deductions payable      employee deductions (tax, NSSF share)
--     Cr employer contributions payable   employer contributions
--
-- Paying the net pay is a second journal (Dr net pay payable, Cr the bank or
-- cash account paid from). The run keeps the accounts it used, so the payroll
-- reconciliation reads each liability against the runs that made it even
-- after the settings change.
--
-- * payroll_accounts: per company, the five accounts above.
-- * payroll_run: the deduction and contribution accounts it used, the
--   employer contributions expense account, and its payment (date, journal).
--   payroll_expense_account_id is the wages expense account,
--   payroll_liability_account_id the net pay payable account and
--   payroll_cash_account_id the account the net pay was paid from.
-- * New permissions: payroll.run.read (the runs, employees and the
--   reconciliation; amounts are sensitive, so not every role), payroll.run.pay
--   and payroll.accounts.manage.

-- UP migration
CREATE TABLE payroll_accounts (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  wages_expense_account_id UUID NOT NULL REFERENCES account(id),
  employer_cost_expense_account_id UUID NOT NULL REFERENCES account(id),
  net_pay_account_id UUID NOT NULL REFERENCES account(id),
  deductions_account_id UUID NOT NULL REFERENCES account(id),
  contributions_account_id UUID NOT NULL REFERENCES account(id),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE payroll_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_accounts
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON payroll_accounts TO impact_erp_app;
SELECT enable_audit('public.payroll_accounts'::regclass);

ALTER TABLE payroll_run ADD COLUMN employer_cost_expense_account_id UUID REFERENCES account(id);
ALTER TABLE payroll_run ADD COLUMN deductions_account_id UUID REFERENCES account(id);
ALTER TABLE payroll_run ADD COLUMN contributions_account_id UUID REFERENCES account(id);
ALTER TABLE payroll_run ADD COLUMN paid_date DATE;
ALTER TABLE payroll_run ADD COLUMN payment_journal_id UUID REFERENCES journal_header(id);
ALTER TABLE payroll_run ADD CONSTRAINT payroll_run_paid_after_run CHECK (paid_date IS NULL OR paid_date >= payroll_date);

INSERT INTO permission (module, action, description) VALUES
  ('payroll', 'run.read', 'See payroll runs, employees and the payroll reconciliation'),
  ('payroll', 'run.pay', 'Pay the net pay of a payroll run'),
  ('payroll', 'accounts.manage', 'Set the payroll expense and liability accounts')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'payroll' AND (
     (p.action = 'run.read' AND r.name IN ('tenant_admin', 'payroll_officer', 'chief_accountant', 'finance_director', 'auditor', 'external_auditor'))
  OR (p.action = 'run.pay' AND r.name IN ('tenant_admin', 'chief_accountant'))
  OR (p.action = 'accounts.manage' AND r.name IN ('tenant_admin', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (
  SELECT id FROM permission WHERE module = 'payroll' AND action IN ('run.read', 'run.pay', 'accounts.manage'));
DELETE FROM permission WHERE module = 'payroll' AND action IN ('run.read', 'run.pay', 'accounts.manage');
ALTER TABLE payroll_run DROP CONSTRAINT IF EXISTS payroll_run_paid_after_run;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS payment_journal_id;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS paid_date;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS contributions_account_id;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS deductions_account_id;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS employer_cost_expense_account_id;
DROP TABLE IF EXISTS payroll_accounts;
