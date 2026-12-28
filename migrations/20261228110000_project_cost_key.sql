-- UP
-- A project cost carries the key its form sent, so one sent again after a lost reply is recorded once.
-- Costs recorded before this, or sent without a key, have none.
ALTER TABLE project_cost ADD COLUMN idempotency_key VARCHAR(255);
CREATE UNIQUE INDEX project_cost_key ON project_cost (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS project_cost_key;
ALTER TABLE project_cost DROP COLUMN IF EXISTS idempotency_key;
