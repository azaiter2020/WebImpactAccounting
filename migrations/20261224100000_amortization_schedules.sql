-- UP
-- Prepayments and deferred income spread over the months they cover. A schedule names an amount
-- already sitting on a balance sheet account (a prepaid expense asset, or deferred income owed), the
-- profit and loss account it is released to, the first month and how many months. Someone other than
-- its preparer approves it; from then on the system posts one journal a month, on the month's last
-- day, while that day's period is open (the last month takes what rounding left), until it ends or is
-- cancelled. Amounts are in the company's currency.
CREATE TABLE amortization_schedule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  kind VARCHAR(20) NOT NULL CONSTRAINT amortization_kind_known CHECK (kind IN ('PREPAID_EXPENSE', 'DEFERRED_INCOME')),
  description VARCHAR(500) NOT NULL,
  balance_account_id UUID NOT NULL REFERENCES account(id),
  pl_account_id UUID NOT NULL REFERENCES account(id),
  project_id UUID REFERENCES project(id),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT amortization_amount_positive CHECK (amount > 0),
  months SMALLINT NOT NULL CONSTRAINT amortization_months_range CHECK (months BETWEEN 1 AND 360),
  start_month DATE NOT NULL CONSTRAINT amortization_start_first_day CHECK (extract(day FROM start_month) = 1),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CONSTRAINT amortization_status_known CHECK (status IN ('DRAFT', 'ACTIVE', 'ENDED', 'CANCELLED')),
  last_problem JSONB,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by UUID REFERENCES "user"(id),
  approved_by UUID REFERENCES "user"(id),
  approved_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES "user"(id),
  cancelled_at TIMESTAMPTZ,
  cancel_reason VARCHAR(500),
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT amortization_code_unique UNIQUE (legal_entity_id, code),
  CONSTRAINT amortization_accounts_differ CHECK (balance_account_id <> pl_account_id),
  -- Segregation of duties: approved by someone who neither prepared nor last changed it.
  CONSTRAINT amortization_approver CHECK (approved_by IS NULL OR (approved_by <> created_by AND approved_by IS DISTINCT FROM last_edited_by)),
  CONSTRAINT amortization_approved CHECK ((status = 'DRAFT') = (approved_by IS NULL) OR status = 'CANCELLED')
);
CREATE INDEX idx_amortization_active ON amortization_schedule (legal_entity_id) WHERE status = 'ACTIVE';
ALTER TABLE amortization_schedule ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON amortization_schedule
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON amortization_schedule USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.amortization_schedule'::regclass);

CREATE TABLE amortization_posting (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  schedule_id UUID NOT NULL REFERENCES amortization_schedule(id) ON DELETE CASCADE,
  instalment SMALLINT NOT NULL,
  posting_date DATE NOT NULL,
  amount NUMERIC(19,4) NOT NULL CONSTRAINT amortization_posting_positive CHECK (amount > 0),
  journal_id UUID NOT NULL REFERENCES journal_header(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT amortization_posting_once UNIQUE (schedule_id, instalment)
);
ALTER TABLE amortization_posting ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON amortization_posting
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.amortization_posting'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('accounting', 'amortization.manage', 'Set up, change and cancel prepayment and deferred income schedules'),
  ('accounting', 'amortization.approve', 'Approve prepayment and deferred income schedules prepared by someone else')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'accounting' AND p.action = 'amortization.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'general_accountant', 'chief_accountant')
ON CONFLICT DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'accounting' AND p.action = 'amortization.approve'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant', 'finance_director')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'accounting' AND action IN ('amortization.manage', 'amortization.approve'));
DELETE FROM permission WHERE module = 'accounting' AND action IN ('amortization.manage', 'amortization.approve');
DROP TABLE IF EXISTS amortization_posting;
DROP TABLE IF EXISTS amortization_schedule;
