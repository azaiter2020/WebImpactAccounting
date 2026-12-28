-- Migration: Budgets for a fiscal year, approved, and compared with actuals
-- Version: 20261214230000
-- Created: 2026-12-14
--
-- A budget had a bare year number, lines naming any account or period (of any
-- company), no way to be listed, read or approved, and its budget-vs-actual
-- summed every journal line on the account, drafts included and all years, once
-- per budget line, with revenue negative.
--
-- * budget.fiscal_calendar_id: the company's fiscal year the budget is for.
-- * budget.status DRAFT or APPROVED; approved_by/at; last_edited_by/at. The
--   approver is neither who prepared nor who last edited it.
-- * budget_line: one line per account and period (period NULL = the whole year);
--   cost centre and department stay unused for now.
-- * Permissions: budget.read (see budgets and budget vs actual) and
--   budget.approve; budget.manage also for the chief accountant.

-- UP migration
ALTER TABLE budget ADD COLUMN fiscal_calendar_id UUID REFERENCES fiscal_calendar(id);
ALTER TABLE budget ADD COLUMN approved_by UUID;
ALTER TABLE budget ADD COLUMN approved_at TIMESTAMPTZ;
ALTER TABLE budget ADD COLUMN last_edited_by UUID;
ALTER TABLE budget ADD COLUMN last_edited_at TIMESTAMPTZ;
-- Existing budgets: link them to their fiscal year, and any budget with no
-- recorded approver (or an unknown status) goes back to DRAFT to be approved.
UPDATE budget b SET fiscal_calendar_id = fc.id
  FROM fiscal_calendar fc
 WHERE fc.legal_entity_id = b.legal_entity_id AND fc.year = b.fiscal_year AND b.fiscal_calendar_id IS NULL;
UPDATE budget SET status = 'DRAFT' WHERE status <> 'DRAFT';
ALTER TABLE budget ADD CONSTRAINT budget_status_known CHECK (status IN ('DRAFT', 'APPROVED'));
ALTER TABLE budget ADD CONSTRAINT budget_approval_complete CHECK ((status = 'APPROVED') = (approved_by IS NOT NULL AND approved_at IS NOT NULL));

CREATE UNIQUE INDEX budget_line_account_period_once
  ON budget_line (budget_id, account_id, COALESCE(period_id, '00000000-0000-0000-0000-000000000000'::uuid));

INSERT INTO permission (module, action, description) VALUES
  ('budget', 'read', 'See budgets and budget against actual'),
  ('budget', 'approve', 'Approve a budget someone else prepared')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'budget' AND (
     (p.action = 'read' AND r.name IN ('tenant_admin', 'finance_director', 'chief_accountant', 'general_accountant', 'executive', 'auditor', 'external_auditor'))
  OR (p.action = 'approve' AND r.name IN ('tenant_admin', 'finance_director'))
  OR (p.action = 'manage' AND r.name IN ('chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'budget' AND action IN ('read', 'approve'));
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'budget' AND action = 'manage')
  AND role_id IN (SELECT id FROM role WHERE is_system AND tenant_id IS NULL AND name = 'chief_accountant');
DELETE FROM permission WHERE module = 'budget' AND action IN ('read', 'approve');
DROP INDEX IF EXISTS budget_line_account_period_once;
ALTER TABLE budget DROP CONSTRAINT IF EXISTS budget_approval_complete;
ALTER TABLE budget DROP CONSTRAINT IF EXISTS budget_status_known;
ALTER TABLE budget DROP COLUMN IF EXISTS last_edited_at;
ALTER TABLE budget DROP COLUMN IF EXISTS last_edited_by;
ALTER TABLE budget DROP COLUMN IF EXISTS approved_at;
ALTER TABLE budget DROP COLUMN IF EXISTS approved_by;
ALTER TABLE budget DROP COLUMN IF EXISTS fiscal_calendar_id;
