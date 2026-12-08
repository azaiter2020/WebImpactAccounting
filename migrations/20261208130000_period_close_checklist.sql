-- Migration: Period close checklist
-- Version: 20261208130000
-- Created: 2026-12-08
--
-- The close checklist of docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7.2. Steps
-- 1-9 are signed off per period (DONE, or NOT_APPLICABLE with a note); a step
-- with no row is pending. Depreciation (step 4) is checked by the system and
-- has no rows. Step 10, approval and close, is closing the period, which
-- requires every other step to be complete. Reopening a period clears its
-- sign-offs (the audit trail keeps them).

-- UP migration
CREATE TABLE period_close_task (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  period_id UUID NOT NULL REFERENCES period(id) ON DELETE CASCADE,
  step_code VARCHAR(40) NOT NULL CHECK (step_code IN (
    'SUBLEDGER_RECONCILIATION', 'BANK_RECONCILIATION', 'INVENTORY_VALUATION', 'FX_REVALUATION',
    'ACCRUALS', 'TAX_REVIEW', 'TRIAL_BALANCE_REVIEW', 'STATEMENT_PREVIEW')),
  status VARCHAR(20) NOT NULL CHECK (status IN ('DONE', 'NOT_APPLICABLE')),
  note TEXT,
  completed_by UUID NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (period_id, step_code),
  CHECK (status <> 'NOT_APPLICABLE' OR length(btrim(coalesce(note, ''))) > 0)
);

CREATE INDEX idx_period_close_task_entity ON period_close_task (legal_entity_id);

ALTER TABLE period_close_task ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON period_close_task
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON period_close_task TO impact_erp_app;
SELECT enable_audit('public.period_close_task'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('organization', 'period.checklist', 'Sign off period close checklist steps')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'organization' AND p.action = 'period.checklist'
WHERE r.is_system = true AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'finance_director', 'chief_accountant')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'organization' AND action = 'period.checklist');
DELETE FROM permission WHERE module = 'organization' AND action = 'period.checklist';
DROP TABLE IF EXISTS period_close_task;
