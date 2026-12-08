-- Migration: Statement layouts copied from a template
-- Version: 20261207260000
-- Created: 2026-12-07
--
-- An entity can copy a tenant template into its own layout (to adapt it:
-- add accounts by id, change lines). The copy records the template version
-- it came from. No ON DELETE action: a layout version never changes (its
-- immutability trigger refuses updates), and templates go only with their
-- tenant, whose cascade removes the copies in the same statement.

-- UP migration
ALTER TABLE statement_layout ADD COLUMN copied_from_template_id UUID REFERENCES statement_layout(id);

-- DOWN migration
-- DOWN
ALTER TABLE statement_layout DROP COLUMN IF EXISTS copied_from_template_id;
