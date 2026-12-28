-- Migration: Report schedules run
-- Version: 20261215180000
-- Created: 2026-12-15
--
-- A schedule's cron expression is read in its own time zone (IANA name, UTC
-- unless given), so "0 7 * * 1" means 7:00 on Mondays where the company is.
-- A schedule the worker had to stop (its creator may no longer run reports,
-- or its report definition is gone) records why in last_error.

-- UP migration
ALTER TABLE report_schedule
  ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  ADD COLUMN last_error TEXT,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- An active schedule always knows when it next runs.
UPDATE report_schedule SET is_active = false, last_error = 'Created before schedules ran: check it and switch it on again'
WHERE is_active AND next_run_at IS NULL;
ALTER TABLE report_schedule ADD CONSTRAINT report_schedule_active_has_next CHECK (NOT is_active OR next_run_at IS NOT NULL);

-- DOWN migration
-- DOWN
ALTER TABLE report_schedule DROP CONSTRAINT report_schedule_active_has_next;
ALTER TABLE report_schedule DROP COLUMN updated_at, DROP COLUMN last_error, DROP COLUMN timezone;
