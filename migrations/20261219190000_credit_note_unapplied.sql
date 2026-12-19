-- UP migration
-- A credit note may credit more than its invoice still has open (an invoice already
-- paid, in part or in full): the part beyond what is open is left on the customer's or
-- supplier's account, as unapplied cash is. Posting records how much was taken off the
-- invoice (applied_amount) and that part in the company's currency (applied_func); the
-- rest (total_amount - applied_amount) is the credit left on the account.
ALTER TABLE ar_credit_note
  ADD COLUMN applied_amount NUMERIC(19,4),
  ADD COLUMN applied_func NUMERIC(19,4),
  ADD CONSTRAINT ar_credit_note_applied_check CHECK (
    (status = 'POSTED') = (applied_amount IS NOT NULL AND applied_func IS NOT NULL)
    AND (applied_amount IS NULL OR (applied_amount >= 0 AND applied_amount <= total_amount))
  );
ALTER TABLE ap_credit_note
  ADD COLUMN applied_amount NUMERIC(19,4),
  ADD COLUMN applied_func NUMERIC(19,4),
  ADD CONSTRAINT ap_credit_note_applied_check CHECK (
    (status = 'POSTED') = (applied_amount IS NOT NULL AND applied_func IS NOT NULL)
    AND (applied_amount IS NULL OR (applied_amount >= 0 AND applied_amount <= total_amount))
  );

-- DOWN migration
-- DOWN
ALTER TABLE ap_credit_note DROP CONSTRAINT IF EXISTS ap_credit_note_applied_check, DROP COLUMN IF EXISTS applied_func, DROP COLUMN IF EXISTS applied_amount;
ALTER TABLE ar_credit_note DROP CONSTRAINT IF EXISTS ar_credit_note_applied_check, DROP COLUMN IF EXISTS applied_func, DROP COLUMN IF EXISTS applied_amount;
