-- Migration: Customer and supplier invoice lines tagged with a project
-- Version: 20261222100000
-- Created: 2026-12-22
--
-- An invoice line may name the company's project it is income or cost of.
-- Posting carries the project onto the line's journal line, so a profit and
-- loss narrowed to the project takes in its sales and purchases, not only
-- manual journals. The API checks the project is the company's; the journal
-- line trigger (JLC01) is the backstop when the invoice posts.

ALTER TABLE ar_invoice_line ADD COLUMN project_id UUID REFERENCES project(id);
ALTER TABLE ap_invoice_line ADD COLUMN project_id UUID REFERENCES project(id);
CREATE INDEX idx_ar_invoice_line_project ON ar_invoice_line (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_ap_invoice_line_project ON ap_invoice_line (project_id) WHERE project_id IS NOT NULL;

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_ap_invoice_line_project;
DROP INDEX IF EXISTS idx_ar_invoice_line_project;
ALTER TABLE ap_invoice_line DROP COLUMN IF EXISTS project_id;
ALTER TABLE ar_invoice_line DROP COLUMN IF EXISTS project_id;
