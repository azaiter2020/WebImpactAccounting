-- Migration: Budget lines by department and cost centre
-- Version: 20261222120000
-- Created: 2026-12-22
--
-- budget_line has had department_id and cost_center_id since it was made,
-- but nothing used them and its once-only index ignored them. A line may now
-- budget an account for one department and/or cost centre, so the same
-- account may appear once per department, centre and period. The API checks
-- the department and centre are the company's and that an account's lines do
-- not overlap (all company-wide, or all by the same kind of dimension).

DROP INDEX IF EXISTS budget_line_account_period_once;
CREATE UNIQUE INDEX budget_line_account_period_once ON budget_line (
  budget_id, account_id,
  COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(cost_center_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(period_id, '00000000-0000-0000-0000-000000000000'::uuid)
);

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS budget_line_account_period_once;
CREATE UNIQUE INDEX budget_line_account_period_once ON budget_line (
  budget_id, account_id, COALESCE(period_id, '00000000-0000-0000-0000-000000000000'::uuid)
);
