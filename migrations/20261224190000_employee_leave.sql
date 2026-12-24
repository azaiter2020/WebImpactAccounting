-- UP
-- Employee leave: days off recorded for an employee (annual, sick, unpaid, other), approved or
-- refused by someone who neither recorded nor last changed the request. Each employee may carry an
-- annual leave entitlement (days a year) that the company sets: no number is assumed here, the
-- labour-law minimum is the company's to apply. A calendar year's balance is that entitlement less
-- the annual leave approved in the year; nothing carries over and nothing is pro-rated. Leave is
-- recorded within one calendar year, and an employee's live requests never overlap. Nothing is
-- posted and payroll is not changed: unpaid leave is shown for the payroll officer to act on.
--
-- Permissions: payroll.leave.manage (record, change, cancel requests; set entitlements):
-- tenant_admin, payroll_officer. payroll.leave.approve: whoever holds payroll.run.approve.

ALTER TABLE payroll_employee
  ADD COLUMN annual_leave_days NUMERIC(6,2) CONSTRAINT payroll_employee_leave_days CHECK (annual_leave_days IS NULL OR (annual_leave_days >= 0 AND annual_leave_days <= 366));

CREATE TABLE employee_leave (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  leave_type VARCHAR(10) NOT NULL CONSTRAINT employee_leave_type CHECK (leave_type IN ('ANNUAL', 'SICK', 'UNPAID', 'OTHER')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days NUMERIC(6,2) NOT NULL,
  note VARCHAR(500),
  status VARCHAR(10) NOT NULL DEFAULT 'DRAFT' CONSTRAINT employee_leave_status CHECK (status IN ('DRAFT', 'APPROVED', 'REJECTED', 'CANCELLED')),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by UUID REFERENCES "user"(id),
  last_edited_at TIMESTAMPTZ,
  decided_by UUID REFERENCES "user"(id),
  decided_at TIMESTAMPTZ,
  decision_note VARCHAR(500),
  CONSTRAINT employee_leave_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT employee_leave_dates CHECK (end_date >= start_date AND date_trunc('year', start_date) = date_trunc('year', end_date)),
  CONSTRAINT employee_leave_days CHECK (days > 0 AND days <= (end_date - start_date + 1)),
  -- Approved or refused: decided by someone. Cancelled leave keeps who had approved it, if anyone.
  CONSTRAINT employee_leave_decided CHECK ((status NOT IN ('APPROVED', 'REJECTED') OR decided_by IS NOT NULL) AND (status <> 'DRAFT' OR decided_by IS NULL)),
  CONSTRAINT employee_leave_by_other CHECK (decided_by IS NULL OR (decided_by <> created_by AND decided_by IS DISTINCT FROM last_edited_by))
);
CREATE INDEX idx_employee_leave_employee ON employee_leave (legal_entity_id, employee_id, start_date);
ALTER TABLE employee_leave ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON employee_leave
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON employee_leave USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.employee_leave'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('payroll', 'leave.manage', 'Record employee leave requests and set annual leave entitlements'),
  ('payroll', 'leave.approve', 'Approve or refuse leave requests someone else recorded')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'payroll' AND p.action = 'leave.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'payroll_officer')
ON CONFLICT DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT rp.role_id, p.id, rp.scope_type, rp.scope_id, rp.granted_by, NOW()
FROM role_permission rp
JOIN permission held ON held.id = rp.permission_id AND held.module = 'payroll' AND held.action = 'run.approve'
JOIN permission p ON p.module = 'payroll' AND p.action = 'leave.approve'
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'payroll' AND action IN ('leave.manage', 'leave.approve'));
DELETE FROM permission WHERE module = 'payroll' AND action IN ('leave.manage', 'leave.approve');
DROP TABLE IF EXISTS employee_leave;
ALTER TABLE payroll_employee DROP COLUMN IF EXISTS annual_leave_days;
