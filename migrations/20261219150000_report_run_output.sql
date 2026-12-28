-- Migration: Report runs keep what a KPI report produced
-- Version: 20261219150000
-- Created: 2026-12-19
--
-- A STATEMENT run saves its statement as a statement_run, which the report run
-- links to. A KPI run produces ratios, not a statement: the report run keeps
-- them itself (output), with the SHA-256 of that output so a later
-- reproduction can be compared with it.

ALTER TABLE report_run
  ADD COLUMN output JSONB,
  ADD COLUMN output_hash VARCHAR(64);

-- DOWN migration
-- DOWN
ALTER TABLE report_run
  DROP COLUMN output_hash,
  DROP COLUMN output;
