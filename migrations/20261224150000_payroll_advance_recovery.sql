-- UP
-- Recovering an employee's open advance through payroll: on a draft run the preparer says how much
-- of which paid advance comes out of the employee's net pay. The run's journal then credits net pay
-- payable with only what is left to pay, and the advances account (tagged with the employee) with
-- what was recovered; paying the run pays only that rest. On approval each recovery is recorded
-- against the advance as money handed back (employee_advance_return, here with the run instead of a
-- cash movement), so it counts towards using the advance up. Amounts are typed in: no rates.
ALTER TABLE payroll_run
  ADD COLUMN advance_recovery_total NUMERIC(19,4) NOT NULL DEFAULT 0
    CONSTRAINT payroll_run_advance_recovery_positive CHECK (advance_recovery_total >= 0);

CREATE TABLE payroll_advance_recovery (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES payroll_run(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  advance_id UUID NOT NULL REFERENCES employee_advance(id),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT payroll_advance_recovery_amount CHECK (amount > 0),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payroll_advance_recovery_once UNIQUE (run_id, advance_id)
);
CREATE INDEX idx_payroll_advance_recovery_advance ON payroll_advance_recovery (advance_id);
ALTER TABLE payroll_advance_recovery ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_advance_recovery
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.payroll_advance_recovery'::regclass);

-- Money handed back is either cash (a cash movement) or taken from pay (a payroll run).
ALTER TABLE employee_advance_return
  ALTER COLUMN cash_transaction_id DROP NOT NULL,
  ADD COLUMN payroll_run_id UUID REFERENCES payroll_run(id),
  ADD CONSTRAINT employee_advance_return_how CHECK ((cash_transaction_id IS NULL) <> (payroll_run_id IS NULL)),
  ADD CONSTRAINT employee_advance_return_run_once UNIQUE (advance_id, payroll_run_id);

-- DOWN
ALTER TABLE employee_advance_return DROP CONSTRAINT IF EXISTS employee_advance_return_run_once, DROP CONSTRAINT IF EXISTS employee_advance_return_how;
UPDATE employee_advance d SET returned_amount = returned_amount - x.amount,
  status = CASE WHEN d.status = 'SETTLED' THEN 'PAID' ELSE d.status END
FROM (SELECT advance_id, SUM(amount) AS amount FROM employee_advance_return WHERE payroll_run_id IS NOT NULL GROUP BY advance_id) x
WHERE x.advance_id = d.id;
DELETE FROM employee_advance_return WHERE payroll_run_id IS NOT NULL;
ALTER TABLE employee_advance_return DROP COLUMN IF EXISTS payroll_run_id, ALTER COLUMN cash_transaction_id SET NOT NULL;
DROP TABLE IF EXISTS payroll_advance_recovery;
ALTER TABLE payroll_run DROP COLUMN IF EXISTS advance_recovery_total;
