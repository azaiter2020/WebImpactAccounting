-- Migration: Payroll worked out from pay items, approved by someone else, paid over to the authorities
-- Version: 20261220150000
-- Created: 2026-12-20
--
-- Until now a payroll run was typed in employee by employee (gross, deductions,
-- contributions as three lump sums) and posted at once by whoever entered it.
--
-- * payroll_element: the company's pay items. An EARNING adds to gross pay, a
--   DEDUCTION is taken from the employee's pay and owed to an authority, a
--   CONTRIBUTION is the employer's cost on top, also owed. Each is a FIXED
--   amount, a PERCENT_OF_BASIC or PERCENT_OF_GROSS (up to an optional ceiling),
--   or BRACKETS: a progressive table the company enters (rates are the
--   company's, never built in: PD-007). A pre_tax deduction is taken off the
--   base the BRACKETS items are worked out on. applies_to_all puts it on every
--   employee unless they are excluded.
-- * payroll_employee_element: an item on one employee, with the employee's own
--   amount or rate, or excluded from an item that applies to all.
-- * payroll_employee: Arabic name, job title, and the day and reason the
--   contract ended (status TERMINATED).
-- * payroll_run: DRAFT (lines can change) -> SUBMITTED -> POSTED, with who
--   submitted and approved it; approving posts the journal. The approver is
--   never the one who prepared the run.
-- * payroll_remittance: deductions or contributions paid over to the authority
--   (Dr the payable, Cr the bank), so payroll's liabilities reconcile.
-- * Permissions: payroll.element.manage, payroll.run.approve,
--   payroll.remittance.create.

-- UP migration

CREATE TABLE payroll_element (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  name_ar VARCHAR(200),
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('EARNING', 'DEDUCTION', 'CONTRIBUTION')),
  calculation VARCHAR(20) NOT NULL CHECK (calculation IN ('FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS')),
  amount NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  rate NUMERIC(9,4) NOT NULL DEFAULT 0 CHECK (rate >= 0 AND rate <= 100),
  ceiling NUMERIC(19,4) CHECK (ceiling IS NULL OR ceiling > 0),
  brackets JSONB NOT NULL DEFAULT '[]',
  pre_tax BOOLEAN NOT NULL DEFAULT false,
  applies_to_all BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code),
  CHECK (NOT pre_tax OR kind = 'DEDUCTION')
);
ALTER TABLE payroll_element ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_element
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON payroll_element USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.payroll_element'::regclass);

CREATE TABLE payroll_employee_element (
  employee_id UUID NOT NULL REFERENCES payroll_employee(id) ON DELETE CASCADE,
  element_id UUID NOT NULL REFERENCES payroll_element(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  amount NUMERIC(19,4) CHECK (amount IS NULL OR amount >= 0),
  rate NUMERIC(9,4) CHECK (rate IS NULL OR (rate >= 0 AND rate <= 100)),
  excluded BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, element_id)
);
ALTER TABLE payroll_employee_element ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_employee_element
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.payroll_employee_element'::regclass);

ALTER TABLE payroll_employee ADD COLUMN name_ar VARCHAR(200);
ALTER TABLE payroll_employee ADD COLUMN job_title VARCHAR(200);
ALTER TABLE payroll_employee ADD COLUMN termination_reason VARCHAR(500);
ALTER TABLE payroll_employee ADD CONSTRAINT payroll_employee_status_known CHECK (employment_status IN ('ACTIVE', 'TERMINATED'));
ALTER TABLE payroll_employee ADD CONSTRAINT payroll_employee_ends_after_start CHECK (contract_end_date IS NULL OR contract_end_date >= contract_start_date);

ALTER TABLE payroll_run ADD COLUMN submitted_by UUID;
ALTER TABLE payroll_run ADD COLUMN submitted_at TIMESTAMPTZ;
ALTER TABLE payroll_run ADD COLUMN approved_by UUID;
ALTER TABLE payroll_run ADD COLUMN approved_at TIMESTAMPTZ;
ALTER TABLE payroll_run ADD COLUMN returned_reason VARCHAR(500);
ALTER TABLE payroll_run ADD CONSTRAINT payroll_run_status_known CHECK (status IN ('DRAFT', 'SUBMITTED', 'POSTED'));
-- Whoever approves (posts) a run did not prepare it.
ALTER TABLE payroll_run ADD CONSTRAINT payroll_run_approver_not_preparer CHECK (approved_by IS NULL OR approved_by <> created_by);

CREATE TABLE payroll_remittance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('DEDUCTIONS', 'CONTRIBUTIONS')),
  payment_date DATE NOT NULL,
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  liability_account_id UUID NOT NULL REFERENCES account(id),
  paid_from_account_id UUID NOT NULL REFERENCES account(id),
  reference VARCHAR(200),
  journal_id UUID NOT NULL REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, idempotency_key)
);
ALTER TABLE payroll_remittance ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_remittance
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON payroll_remittance USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.payroll_remittance'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('payroll', 'element.manage', 'Set up pay items (earnings, deductions, employer contributions) and give them to employees'),
  ('payroll', 'run.approve', 'Approve and post a payroll run someone else prepared'),
  ('payroll', 'remittance.create', 'Pay payroll deductions and contributions over to the authorities')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'payroll' AND (
     (p.action = 'element.manage' AND r.name IN ('tenant_admin', 'payroll_officer', 'chief_accountant'))
  OR (p.action = 'run.approve' AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director'))
  OR (p.action = 'remittance.create' AND r.name IN ('tenant_admin', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (
  SELECT id FROM permission WHERE module = 'payroll' AND action IN ('element.manage', 'run.approve', 'remittance.create'));
DELETE FROM permission WHERE module = 'payroll' AND action IN ('element.manage', 'run.approve', 'remittance.create');
DROP TABLE IF EXISTS payroll_remittance;
ALTER TABLE payroll_run DROP CONSTRAINT IF EXISTS payroll_run_approver_not_preparer;
ALTER TABLE payroll_run DROP CONSTRAINT IF EXISTS payroll_run_status_known;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS returned_reason;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS approved_at;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS approved_by;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS submitted_at;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS submitted_by;
ALTER TABLE payroll_employee DROP CONSTRAINT IF EXISTS payroll_employee_ends_after_start;
ALTER TABLE payroll_employee DROP CONSTRAINT IF EXISTS payroll_employee_status_known;
ALTER TABLE payroll_employee DROP COLUMN IF EXISTS termination_reason;
ALTER TABLE payroll_employee DROP COLUMN IF EXISTS job_title;
ALTER TABLE payroll_employee DROP COLUMN IF EXISTS name_ar;
DROP TABLE IF EXISTS payroll_employee_element;
DROP TABLE IF EXISTS payroll_element;
