-- Migration: Report run failure codes
-- Version: 20261222140000
-- Created: 2026-12-22
--
-- A failed management report run kept only its reason in English
-- (error_message). It now also keeps the reason's code and facts, as API
-- refusals carry them, so the screen and a scheduled run's email can word the
-- reason in the reader's language. error_message stays as the English words.

ALTER TABLE report_run ADD COLUMN IF NOT EXISTS error_code TEXT;
ALTER TABLE report_run ADD COLUMN IF NOT EXISTS error_details JSONB;

-- DOWN migration
-- DOWN
ALTER TABLE report_run DROP COLUMN IF EXISTS error_details;
ALTER TABLE report_run DROP COLUMN IF EXISTS error_code;
