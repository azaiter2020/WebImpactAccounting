-- UP
-- Statements read from a bank's OFX (or QFX) download, recorded as such.
ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format;
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_format CHECK (import_format IN ('MANUAL', 'CSV', 'MT940', 'CAMT053', 'OFX'));

-- DOWN
UPDATE bank_statement SET import_format = 'MANUAL' WHERE import_format = 'OFX';
ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format;
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_format CHECK (import_format IN ('MANUAL', 'CSV', 'MT940', 'CAMT053'));
