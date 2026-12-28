-- Migration: A company's payroll settings: the minimum monthly wage
-- Version: 20261226410000
-- Created: 2026-12-26
--
-- One row per company. minimum_monthly_wage, in the company's currency, is what
-- a payroll run compares each employee's basic pay with: a line below it is
-- flagged on the run, not refused (part-time work, unpaid leave). NULL: no
-- check. source says where a loaded value came from (the Lebanese pack, from
-- public sources, not reviewed by a CPA); a value the company types itself, or
-- accepts, has none.

-- UP migration
CREATE TABLE payroll_settings (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  minimum_monthly_wage NUMERIC(19,4) CHECK (minimum_monthly_wage IS NULL OR minimum_monthly_wage >= 0),
  source VARCHAR(500),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE payroll_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payroll_settings
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON payroll_settings USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.payroll_settings'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS payroll_settings;
