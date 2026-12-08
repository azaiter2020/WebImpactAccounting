-- Migration: What a management report run produced
-- Version: 20261207290000
-- Created: 2026-12-07
--
-- A report run now records the report definition as it was when the run was
-- asked for (definitions can change later), and, for a STATEMENT report,
-- the statement run it produced: the saved statement with its layout
-- version, dates, output and output hash (20261207270000). Runs that cannot
-- run end FAILED with the reason in error_message.

-- UP migration
ALTER TABLE report_run ADD COLUMN definition_snapshot JSONB;
ALTER TABLE report_run ADD COLUMN statement_run_id UUID REFERENCES statement_run(id);
ALTER TABLE report_run ADD CONSTRAINT report_run_status_valid CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED'));

-- DOWN migration
-- DOWN
ALTER TABLE report_run DROP CONSTRAINT IF EXISTS report_run_status_valid;
ALTER TABLE report_run DROP COLUMN IF EXISTS statement_run_id;
ALTER TABLE report_run DROP COLUMN IF EXISTS definition_snapshot;
