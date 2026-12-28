-- UP
-- Hours employees worked on a project (and one of its tasks), day by day. Someone who neither recorded
-- nor last changed an entry approves or refuses it. Nothing is posted: no labour rate is assumed, and
-- costs still come into a project through journals and project costs.
CREATE TABLE project_time (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  task_id UUID REFERENCES project_task(id),
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  work_date DATE NOT NULL,
  hours NUMERIC(5,2) NOT NULL,
  note VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_edited_by UUID,
  last_edited_at TIMESTAMPTZ,
  decided_by UUID,
  decided_at TIMESTAMPTZ,
  decision_note VARCHAR(500),
  CONSTRAINT project_time_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT project_time_hours CHECK (hours > 0 AND hours <= 24),
  CONSTRAINT project_time_status CHECK (status IN ('DRAFT', 'APPROVED', 'REJECTED')),
  CONSTRAINT project_time_decided CHECK ((status = 'DRAFT') = (decided_by IS NULL)),
  CONSTRAINT project_time_by_other CHECK (decided_by IS NULL OR (decided_by <> created_by AND decided_by IS DISTINCT FROM last_edited_by))
);
CREATE INDEX idx_project_time_project ON project_time (legal_entity_id, project_id, work_date);
CREATE INDEX idx_project_time_employee ON project_time (employee_id, work_date);
ALTER TABLE project_time ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON project_time
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON project_time USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.project_time'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('projects', 'time.record', 'Record hours employees worked on projects'),
  ('projects', 'time.approve', 'Approve or refuse project hours someone else recorded')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'projects' AND p.action = 'time.record'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'general_accountant')
ON CONFLICT DO NOTHING;

-- Approved by whoever approves payroll runs, and by those who manage projects.
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT rp.role_id, p.id, rp.scope_type, rp.scope_id, rp.granted_by, NOW()
FROM role_permission rp
JOIN permission held ON held.id = rp.permission_id AND ((held.module = 'payroll' AND held.action = 'run.approve') OR (held.module = 'projects' AND held.action = 'project.manage'))
JOIN permission p ON p.module = 'projects' AND p.action = 'time.approve'
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'projects' AND action IN ('time.record', 'time.approve'));
DELETE FROM permission WHERE module = 'projects' AND action IN ('time.record', 'time.approve');
DROP TABLE IF EXISTS project_time;
