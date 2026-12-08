-- Migration: Period reopen approvals
-- Version: 20261208140000
-- Created: 2026-12-08
--
-- Reopening a period needs approvals (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7.3):
--   SOFT_CLOSE -> OPEN    a controller
--   CLOSED     -> OPEN    a finance director and a controller
--   LOCKED     -> CLOSED  a CFO and an external auditor, with evidence
-- A user with organization.period.reopen asks (period_reopen_request, with a
-- reason); each required capacity is approved by a different user, never the
-- requester (period_reopen_approval). The last approval applies the reopen.
-- One rejection ends the request. Each capacity is a permission:
-- organization.period.reopen_approve_<capacity>.

-- UP migration
CREATE TABLE period_reopen_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  period_id UUID NOT NULL REFERENCES period(id) ON DELETE CASCADE,
  from_state VARCHAR(20) NOT NULL CHECK (from_state IN ('SOFT_CLOSE', 'CLOSED', 'LOCKED')),
  to_state VARCHAR(20) NOT NULL CHECK (to_state IN ('OPEN', 'CLOSED')),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  evidence TEXT,
  required_capacities TEXT[] NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by UUID NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_by UUID,
  resolved_at TIMESTAMPTZ,
  resolution_note TEXT,
  CHECK (from_state <> 'LOCKED' OR length(btrim(coalesce(evidence, ''))) > 0)
);

-- At most one open request per period.
CREATE UNIQUE INDEX period_reopen_request_one_pending ON period_reopen_request (period_id) WHERE status = 'PENDING';
CREATE INDEX idx_period_reopen_request_entity ON period_reopen_request (legal_entity_id, status);

CREATE TABLE period_reopen_approval (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  request_id UUID NOT NULL REFERENCES period_reopen_request(id) ON DELETE CASCADE,
  capacity VARCHAR(30) NOT NULL CHECK (capacity IN ('CONTROLLER', 'FINANCE_DIRECTOR', 'CFO', 'EXTERNAL_AUDITOR')),
  approver_id UUID NOT NULL,
  note TEXT,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (request_id, capacity),
  UNIQUE (request_id, approver_id)
);

-- Backstop for the API's checks: an approval is for a pending request, in a
-- capacity it requires, and not by the requester (SOD01, answered as 403).
CREATE FUNCTION check_period_reopen_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  req period_reopen_request%ROWTYPE;
BEGIN
  SELECT * INTO req FROM period_reopen_request WHERE id = NEW.request_id;
  IF req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'The reopen request is %, not pending', req.status USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (NEW.capacity = ANY (req.required_capacities)) THEN
    RAISE EXCEPTION 'The reopen request does not need % approval', NEW.capacity USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approver_id = req.requested_by THEN
    RAISE EXCEPTION 'Segregation of duties: a reopen request cannot be approved by the user who made it'
      USING ERRCODE = 'SOD01';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER check_period_reopen_approval BEFORE INSERT ON period_reopen_approval
  FOR EACH ROW EXECUTE FUNCTION check_period_reopen_approval();

ALTER TABLE period_reopen_request ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON period_reopen_request
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
ALTER TABLE period_reopen_approval ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON period_reopen_approval
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON period_reopen_request TO impact_erp_app;
GRANT SELECT, INSERT ON period_reopen_approval TO impact_erp_app;
SELECT enable_audit('public.period_reopen_request'::regclass);
SELECT enable_audit('public.period_reopen_approval'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('organization', 'period.reopen_approve_controller', 'Approve period reopening as controller'),
  ('organization', 'period.reopen_approve_finance_director', 'Approve period reopening as finance director'),
  ('organization', 'period.reopen_approve_cfo', 'Approve unlocking a year-end period as CFO'),
  ('organization', 'period.reopen_approve_external_auditor', 'Approve unlocking a year-end period as external auditor')
ON CONFLICT (module, action) DO NOTHING;

-- No system role gets the external-auditor capacity: the auditor role is
-- read-only, and a tenant admin must not stand in for the external auditor.
-- Grant it to the role of whoever acts as the tenant's external auditor.
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM (VALUES
  ('chief_accountant', 'period.reopen_approve_controller'),
  ('tenant_admin', 'period.reopen_approve_controller'),
  ('finance_director', 'period.reopen_approve_finance_director'),
  ('tenant_admin', 'period.reopen_approve_finance_director'),
  ('executive', 'period.reopen_approve_cfo'),
  ('tenant_admin', 'period.reopen_approve_cfo')
) AS g(role_name, action)
JOIN role r ON r.name = g.role_name AND r.is_system = true AND r.tenant_id IS NULL
JOIN permission p ON p.module = 'organization' AND p.action = g.action
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (
  SELECT id FROM permission WHERE module = 'organization' AND action LIKE 'period.reopen\_approve\_%');
DELETE FROM permission WHERE module = 'organization' AND action LIKE 'period.reopen\_approve\_%';
DROP TABLE IF EXISTS period_reopen_approval;
DROP TABLE IF EXISTS period_reopen_request;
DROP FUNCTION IF EXISTS check_period_reopen_approval();
