-- Migration: Period opening and reopening
-- Version: 20261208110000
-- Created: 2026-12-08
--
-- A period moves FUTURE -> OPEN -> SOFT_CLOSE -> CLOSED; SOFT_CLOSE and CLOSED
-- can be reopened to OPEN, which needs a reason (docs/phase-0/04 §7.3). The
-- last opening and reopening are kept on the period; every change is also in
-- the audit trail.

-- UP migration
ALTER TABLE period
  ADD COLUMN opened_at TIMESTAMPTZ,
  ADD COLUMN opened_by UUID,
  ADD COLUMN reopened_at TIMESTAMPTZ,
  ADD COLUMN reopened_by UUID,
  ADD COLUMN reopen_reason TEXT;

-- DOWN migration
-- DOWN
ALTER TABLE period
  DROP COLUMN IF EXISTS reopen_reason,
  DROP COLUMN IF EXISTS reopened_by,
  DROP COLUMN IF EXISTS reopened_at,
  DROP COLUMN IF EXISTS opened_by,
  DROP COLUMN IF EXISTS opened_at;
