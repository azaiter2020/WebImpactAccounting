-- Migration: Report schedule stop codes
-- Version: 20261222150000
-- Created: 2026-12-22
--
-- A schedule that stops itself (its creator lost the right to run reports,
-- its definition was retired, its cron no longer runs) kept only the reason in
-- English (last_error). It now also keeps the reason's code and facts, so the
-- Scheduled reports screen words it in the reader's language.

ALTER TABLE report_schedule ADD COLUMN IF NOT EXISTS last_error_code TEXT;
ALTER TABLE report_schedule ADD COLUMN IF NOT EXISTS last_error_details JSONB;

-- DOWN migration
-- DOWN
ALTER TABLE report_schedule DROP COLUMN IF EXISTS last_error_details;
ALTER TABLE report_schedule DROP COLUMN IF EXISTS last_error_code;
