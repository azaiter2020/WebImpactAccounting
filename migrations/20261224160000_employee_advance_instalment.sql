-- UP
-- How much of an advance comes out of each pay, agreed when the advance is prepared (and so approved
-- with it). Payroll runs propose it as the advance's recovery; the preparer can still change it.
-- Blank: no instalments, recovered only as typed in.
ALTER TABLE employee_advance
  ADD COLUMN instalment NUMERIC(19,4)
    CONSTRAINT employee_advance_instalment_range CHECK (instalment IS NULL OR (instalment > 0 AND instalment <= amount));

-- DOWN
ALTER TABLE employee_advance DROP COLUMN IF EXISTS instalment;
