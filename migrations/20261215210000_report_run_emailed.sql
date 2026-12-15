-- Migration: Scheduled report runs are emailed to their recipients
-- Version: 20261215210000
-- Created: 2026-12-15
--
-- When a scheduled run finishes, its schedule's recipients get an email (the
-- email_message outbox) saying it is ready, with a link, or why it failed.
-- emailed_at is set when that is done, so a job delivered twice sends once.

-- UP migration
ALTER TABLE report_run ADD COLUMN emailed_at TIMESTAMPTZ;

-- DOWN migration
-- DOWN
ALTER TABLE report_run DROP COLUMN emailed_at;
