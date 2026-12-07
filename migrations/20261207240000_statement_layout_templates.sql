-- Migration: Tenant-wide statement layout templates
-- Version: 20261207240000
-- Created: 2026-12-07
--
-- A statement layout with no legal entity is a template of its tenant
-- (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2: "Null = tenant template"):
-- every entity of the tenant can run it, and an entity's own layout under
-- the same code takes its place for that entity. Templates are versioned
-- like entity layouts, with their own version numbers per code. They pick
-- accounts by code range only, since account ids belong to one entity's
-- chart (checked by the API).

-- UP migration
ALTER TABLE statement_layout ALTER COLUMN legal_entity_id DROP NOT NULL;
ALTER TABLE statement_layout DROP CONSTRAINT statement_layout_legal_entity_id_code_version_key;
CREATE UNIQUE INDEX statement_layout_entity_version ON statement_layout (legal_entity_id, code, version)
  WHERE legal_entity_id IS NOT NULL;
CREATE UNIQUE INDEX statement_layout_template_version ON statement_layout (tenant_id, code, version)
  WHERE legal_entity_id IS NULL;

-- DOWN migration
-- DOWN
DELETE FROM statement_layout WHERE legal_entity_id IS NULL;
DROP INDEX IF EXISTS statement_layout_template_version;
DROP INDEX IF EXISTS statement_layout_entity_version;
ALTER TABLE statement_layout ADD CONSTRAINT statement_layout_legal_entity_id_code_version_key UNIQUE (legal_entity_id, code, version);
ALTER TABLE statement_layout ALTER COLUMN legal_entity_id SET NOT NULL;
