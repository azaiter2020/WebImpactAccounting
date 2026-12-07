#!/usr/bin/env bash
set -eu

psql -v ON_ERROR_STOP=1 -U impact -d impact_erp <<'SQL'
ALTER TABLE asset_category ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixed_asset ENABLE ROW LEVEL SECURITY;
ALTER TABLE depreciation_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE depreciation_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_transaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_employee ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_line ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON asset_category;
DROP POLICY IF EXISTS entity_isolation ON asset_category;
DROP POLICY IF EXISTS tenant_isolation ON fixed_asset;
DROP POLICY IF EXISTS entity_isolation ON fixed_asset;
DROP POLICY IF EXISTS tenant_isolation ON depreciation_run;
DROP POLICY IF EXISTS entity_isolation ON depreciation_run;
DROP POLICY IF EXISTS tenant_isolation ON depreciation_line;
DROP POLICY IF EXISTS entity_isolation ON depreciation_line;
DROP POLICY IF EXISTS tenant_isolation ON tax_transaction;
DROP POLICY IF EXISTS entity_isolation ON tax_transaction;
DROP POLICY IF EXISTS tenant_isolation ON payroll_employee;
DROP POLICY IF EXISTS entity_isolation ON payroll_employee;
DROP POLICY IF EXISTS tenant_isolation ON payroll_run;
DROP POLICY IF EXISTS entity_isolation ON payroll_run;
DROP POLICY IF EXISTS tenant_isolation ON payroll_line;
DROP POLICY IF EXISTS entity_isolation ON payroll_line;

CREATE POLICY tenant_isolation ON asset_category USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON asset_category USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON fixed_asset USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON fixed_asset USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON depreciation_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON depreciation_run USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON depreciation_line USING (run_id IN (SELECT id FROM depreciation_run WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY entity_isolation ON depreciation_line USING (run_id IN (SELECT id FROM depreciation_run WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY tenant_isolation ON tax_transaction USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON tax_transaction USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON payroll_employee USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON payroll_employee USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON payroll_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON payroll_run USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON payroll_line USING (run_id IN (SELECT id FROM payroll_run WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY entity_isolation ON payroll_line USING (run_id IN (SELECT id FROM payroll_run WHERE legal_entity_id = get_current_entity_id()));
SQL
