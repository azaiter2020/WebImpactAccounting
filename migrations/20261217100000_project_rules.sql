-- Migration: Project rules
-- Version: 20261217100000
-- Created: 2026-12-17
--
-- Projects took any code twice in a company, an end date before the start
-- date, a budget with no currency, and costs of zero. Costs are tracked
-- against a project's budget in the company's currency; they do not post to
-- the ledger (the journal that carried the cost does that).

-- A project's code names it once in its company (case aside).
CREATE UNIQUE INDEX IF NOT EXISTS project_code_once
  ON project (legal_entity_id, lower(code)) WHERE code IS NOT NULL;

ALTER TABLE project DROP CONSTRAINT IF EXISTS project_dates_in_order;
ALTER TABLE project ADD CONSTRAINT project_dates_in_order
  CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date);

ALTER TABLE project DROP CONSTRAINT IF EXISTS project_status_known;
ALTER TABLE project ADD CONSTRAINT project_status_known
  CHECK (status IN ('ACTIVE', 'CLOSED'));

ALTER TABLE project DROP CONSTRAINT IF EXISTS project_budget_not_negative;
ALTER TABLE project ADD CONSTRAINT project_budget_not_negative
  CHECK (budget_amount IS NULL OR budget_amount >= 0);

-- A budget is in the company's currency.
UPDATE project p SET budget_currency = le.base_currency
  FROM legal_entity le
 WHERE le.id = p.legal_entity_id AND p.budget_currency IS NULL;

-- A cost of nothing records nothing.
ALTER TABLE project_cost DROP CONSTRAINT IF EXISTS project_cost_amount_check;
ALTER TABLE project_cost DROP CONSTRAINT IF EXISTS project_cost_amount_positive;
ALTER TABLE project_cost ADD CONSTRAINT project_cost_amount_positive CHECK (amount > 0);

ALTER TABLE project_cost DROP CONSTRAINT IF EXISTS project_cost_type_known;
ALTER TABLE project_cost ADD CONSTRAINT project_cost_type_known
  CHECK (cost_type IN ('LABOR', 'MATERIAL', 'EXPENSE', 'OTHER'));

CREATE INDEX IF NOT EXISTS idx_project_cost_project ON project_cost (project_id, cost_date);

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_project_cost_project;
ALTER TABLE project_cost DROP CONSTRAINT IF EXISTS project_cost_type_known;
ALTER TABLE project_cost DROP CONSTRAINT IF EXISTS project_cost_amount_positive;
ALTER TABLE project_cost ADD CONSTRAINT project_cost_amount_check CHECK (amount >= 0);
ALTER TABLE project DROP CONSTRAINT IF EXISTS project_budget_not_negative;
ALTER TABLE project DROP CONSTRAINT IF EXISTS project_status_known;
ALTER TABLE project DROP CONSTRAINT IF EXISTS project_dates_in_order;
DROP INDEX IF EXISTS project_code_once;
