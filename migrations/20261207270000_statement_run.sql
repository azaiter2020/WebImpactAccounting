-- Migration: Saved statement runs
-- Version: 20261207270000
-- Created: 2026-12-07
--
-- A saved run of a statement on a layout (F-33, accounting engine spec
-- §8.3): the layout version it ran on, the options it was given and the
-- dates they came to (the report's and the comparison's), and the output
-- with a SHA-256 hash of its canonical JSON. Running it again on the same
-- version and dates shows whether the ledger still gives the same report.
-- A run never changes.

-- UP migration
CREATE TABLE statement_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  -- No ON DELETE action: layout versions are kept (and go only with their tenant).
  layout_id UUID NOT NULL REFERENCES statement_layout(id),
  layout_code VARCHAR(50) NOT NULL,
  layout_version INTEGER NOT NULL,
  statement VARCHAR(20) NOT NULL,
  parameters JSONB NOT NULL,
  currency CHAR(3) NOT NULL,
  output JSONB NOT NULL,
  output_hash CHAR(64) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_statement_run_entity ON statement_run (legal_entity_id, created_at DESC);

CREATE FUNCTION statement_run_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'saved statement runs cannot be changed'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER statement_run_immutable BEFORE UPDATE ON statement_run
  FOR EACH ROW EXECUTE FUNCTION statement_run_immutable();

ALTER TABLE statement_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON statement_run
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON statement_run TO impact_erp_app;
SELECT enable_audit('public.statement_run'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS statement_run;
DROP FUNCTION IF EXISTS statement_run_immutable();
