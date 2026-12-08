-- Migration: Configurable statement layouts
-- Version: 20261207220000
-- Created: 2026-12-07
--
-- A statement layout presents the balance sheet or the P&L in an entity's own
-- lines instead of the fixed IAS 1 structure: headings, lines that take the
-- balances of accounts (by code range or by account), and totals of other
-- lines. See docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2.
--
-- Layouts are versioned: a version is never changed. Saving a layout under a
-- code it already has adds the next version, so a report run on version 3
-- can always be produced again from version 3 (traceability, F-33).

-- UP migration
CREATE TABLE statement_layout (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  statement VARCHAR(20) NOT NULL CHECK (statement IN ('BALANCE_SHEET', 'PROFIT_AND_LOSS')),
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  framework VARCHAR(20) CHECK (framework IN ('IFRS', 'IFRS_SMES', 'LOCAL_GAAP')),
  -- The lines, in order (validated by the API): see StatementLayoutLine.
  lines JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code, version)
);

CREATE INDEX idx_statement_layout_entity ON statement_layout (legal_entity_id, code, version DESC);

-- A version is fixed once saved.
CREATE FUNCTION statement_layout_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'statement layout versions cannot be changed; save a new version instead'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER statement_layout_immutable BEFORE UPDATE ON statement_layout
  FOR EACH ROW EXECUTE FUNCTION statement_layout_immutable();

ALTER TABLE statement_layout ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON statement_layout
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON statement_layout TO impact_erp_app;
SELECT enable_audit('public.statement_layout'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS statement_layout;
DROP FUNCTION IF EXISTS statement_layout_immutable();
