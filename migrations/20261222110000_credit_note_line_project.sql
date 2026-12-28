-- Migration: Customer and supplier credit note lines tagged with a project
-- Version: 20261222110000
-- Created: 2026-12-22
--
-- A credit note line may name the company's project whose income or cost it
-- takes back, as its invoice's lines may (20261222100000). Posting carries the
-- project onto the line's journal line, so a profit and loss narrowed to the
-- project nets its credits against its sales and purchases. The API checks the
-- project is the company's; the journal line trigger is the backstop.

ALTER TABLE ar_credit_note_line ADD COLUMN project_id UUID REFERENCES project(id);
ALTER TABLE ap_credit_note_line ADD COLUMN project_id UUID REFERENCES project(id);
CREATE INDEX idx_ar_credit_note_line_project ON ar_credit_note_line (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_ap_credit_note_line_project ON ap_credit_note_line (project_id) WHERE project_id IS NOT NULL;

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_ap_credit_note_line_project;
DROP INDEX IF EXISTS idx_ar_credit_note_line_project;
ALTER TABLE ap_credit_note_line DROP COLUMN IF EXISTS project_id;
ALTER TABLE ar_credit_note_line DROP COLUMN IF EXISTS project_id;
