-- Migration: A department code is used once per company
-- Version: 20261215090000
-- Created: 2026-12-15
--
-- Cost and profit centres already have a unique (legal_entity_id, code); departments had
-- none, so two departments of a company could share a code. Codes stay optional (NULLs are
-- not equal, so any number of departments may have none).

-- UP migration
CREATE UNIQUE INDEX department_legal_entity_id_code_key ON department (legal_entity_id, code);

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS department_legal_entity_id_code_key;
