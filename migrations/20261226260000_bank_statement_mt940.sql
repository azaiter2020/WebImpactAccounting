-- UP
-- Statements read from a bank's MT940 (SWIFT) export, recorded as such.
ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format;
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_format CHECK (import_format IN ('MANUAL', 'CSV', 'MT940'));

-- DOWN
UPDATE bank_statement SET import_format = 'MANUAL' WHERE import_format = 'MT940';
ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format;
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_format CHECK (import_format IN ('MANUAL', 'CSV'));
