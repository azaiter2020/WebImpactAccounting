-- UP
-- Each has a twin on the same columns that stays: item_legal_entity_id_code_key and
-- user_email_key (both unique) and idx_project_cost_project_date.
DROP INDEX IF EXISTS idx_item_code;
DROP INDEX IF EXISTS idx_user_email;
DROP INDEX IF EXISTS idx_project_cost_project;

-- DOWN
CREATE INDEX IF NOT EXISTS idx_item_code ON item (legal_entity_id, code);
CREATE INDEX IF NOT EXISTS idx_user_email ON "user" (email);
CREATE INDEX IF NOT EXISTS idx_project_cost_project ON project_cost (project_id, cost_date);
