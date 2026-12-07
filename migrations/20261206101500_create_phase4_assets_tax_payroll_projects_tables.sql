-- Migration: Create Phase 4 Assets, Tax, Payroll, and Project tables
-- Version: 20261206101500
-- Created: 2026-12-06

-- UP migration

CREATE TABLE asset_category (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  depreciation_method VARCHAR(20) NOT NULL DEFAULT 'STRAIGHT_LINE',
  useful_life_months INTEGER NOT NULL,
  residual_value_method VARCHAR(20) NOT NULL DEFAULT 'NONE',
  asset_account_id UUID REFERENCES account(id),
  accumulated_depreciation_account_id UUID REFERENCES account(id),
  depreciation_expense_account_id UUID REFERENCES account(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code),
  CHECK (useful_life_months > 0)
);

CREATE TABLE fixed_asset (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES asset_category(id),
  asset_number VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  acquisition_date DATE NOT NULL,
  in_service_date DATE NOT NULL,
  acquisition_cost NUMERIC(19,4) NOT NULL,
  accumulated_depreciation NUMERIC(19,4) NOT NULL DEFAULT 0,
  residual_value NUMERIC(19,4) NOT NULL DEFAULT 0,
  current_book_value NUMERIC(19,4) NOT NULL,
  location_id UUID,
  custodian_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, asset_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (acquisition_cost >= 0),
  CHECK (current_book_value >= 0)
);

CREATE TABLE depreciation_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  period_id UUID REFERENCES period(id),
  run_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  total_depreciation NUMERIC(19,4) NOT NULL DEFAULT 0,
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE depreciation_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES depreciation_run(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_asset(id),
  amount NUMERIC(19,4) NOT NULL CHECK (amount >= 0),
  opening_book_value NUMERIC(19,4) NOT NULL,
  closing_book_value NUMERIC(19,4) NOT NULL,
  UNIQUE (run_id, asset_id)
);

CREATE TABLE tax_transaction (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  tax_code_id UUID NOT NULL REFERENCES tax_code(id),
  transaction_date DATE NOT NULL,
  document_type VARCHAR(20) NOT NULL,
  document_id UUID,
  document_number VARCHAR(100),
  taxable_amount NUMERIC(19,4) NOT NULL,
  tax_amount NUMERIC(19,4) NOT NULL,
  direction VARCHAR(10) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'RECORDED',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE payroll_employee (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  employee_number VARCHAR(100) NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  employment_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  contract_start_date DATE NOT NULL,
  contract_end_date DATE,
  gross_salary NUMERIC(19,4) NOT NULL DEFAULT 0,
  social_security_number VARCHAR(100),
  bank_account_ref VARCHAR(100),
  sensitive_fields_encrypted BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, employee_number)
);

CREATE TABLE payroll_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  period_id UUID REFERENCES period(id),
  run_number VARCHAR(100) NOT NULL,
  payroll_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  gross_total NUMERIC(19,4) NOT NULL DEFAULT 0,
  deduction_total NUMERIC(19,4) NOT NULL DEFAULT 0,
  net_total NUMERIC(19,4) NOT NULL DEFAULT 0,
  employer_cost_total NUMERIC(19,4) NOT NULL DEFAULT 0,
  payroll_expense_account_id UUID REFERENCES account(id),
  payroll_liability_account_id UUID REFERENCES account(id),
  payroll_cash_account_id UUID REFERENCES account(id),
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, run_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE payroll_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES payroll_run(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES payroll_employee(id),
  gross_pay NUMERIC(19,4) NOT NULL DEFAULT 0,
  employee_deductions NUMERIC(19,4) NOT NULL DEFAULT 0,
  employer_contributions NUMERIC(19,4) NOT NULL DEFAULT 0,
  net_pay NUMERIC(19,4) NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}',
  UNIQUE (run_id, employee_id)
);

CREATE TABLE project_task (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  budget_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, code)
);

CREATE TABLE project_cost (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  task_id UUID REFERENCES project_task(id),
  cost_date DATE NOT NULL,
  cost_type VARCHAR(20) NOT NULL,
  amount NUMERIC(19,4) NOT NULL,
  journal_id UUID REFERENCES journal_header(id),
  document_reference VARCHAR(255),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (amount >= 0)
);

CREATE TABLE budget (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  fiscal_year INTEGER NOT NULL,
  version VARCHAR(50) NOT NULL DEFAULT '1',
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, name, fiscal_year, version)
);

CREATE TABLE budget_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_id UUID NOT NULL REFERENCES budget(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES account(id),
  cost_center_id UUID REFERENCES cost_center(id),
  department_id UUID REFERENCES department(id),
  period_id UUID REFERENCES period(id),
  amount NUMERIC(19,4) NOT NULL,
  CHECK (amount >= 0)
);

ALTER TABLE asset_category ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixed_asset ENABLE ROW LEVEL SECURITY;
ALTER TABLE depreciation_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE depreciation_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_transaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_employee ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_cost ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_line ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON asset_category USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON fixed_asset USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON depreciation_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON depreciation_line USING (run_id IN (SELECT id FROM depreciation_run WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON tax_transaction USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON payroll_employee USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON payroll_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON payroll_line USING (run_id IN (SELECT id FROM payroll_run WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON project_task USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON project_cost USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON budget USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON budget_line USING (budget_id IN (SELECT id FROM budget WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY entity_isolation ON asset_category USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON fixed_asset USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON depreciation_run USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON depreciation_line USING (run_id IN (SELECT id FROM depreciation_run WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON tax_transaction USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON payroll_employee USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON payroll_run USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON payroll_line USING (run_id IN (SELECT id FROM payroll_run WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON project_task USING (project_id IN (SELECT id FROM project WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON project_cost USING (project_id IN (SELECT id FROM project WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON budget USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON budget_line USING (budget_id IN (SELECT id FROM budget WHERE legal_entity_id = get_current_entity_id()));

CREATE INDEX idx_fixed_asset_entity_category ON fixed_asset (legal_entity_id, category_id);
CREATE INDEX idx_fixed_asset_status ON fixed_asset (status);
CREATE INDEX idx_depreciation_run_entity_date ON depreciation_run (legal_entity_id, run_date);
CREATE INDEX idx_tax_transaction_entity_date ON tax_transaction (legal_entity_id, transaction_date);
CREATE INDEX idx_tax_transaction_code ON tax_transaction (tax_code_id);
CREATE INDEX idx_payroll_employee_entity_status ON payroll_employee (legal_entity_id, employment_status);
CREATE INDEX idx_payroll_run_entity_date ON payroll_run (legal_entity_id, payroll_date);
CREATE INDEX idx_project_entity_status ON project (legal_entity_id, status);
CREATE INDEX idx_project_cost_project_date ON project_cost (project_id, cost_date);
CREATE INDEX idx_budget_entity_year ON budget (legal_entity_id, fiscal_year);

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS idx_project_entity_status;
DROP TABLE IF EXISTS budget_line;
DROP TABLE IF EXISTS budget;
DROP TABLE IF EXISTS project_cost;
DROP TABLE IF EXISTS project_task;
DROP TABLE IF EXISTS payroll_line;
DROP TABLE IF EXISTS payroll_run;
DROP TABLE IF EXISTS payroll_employee;
DROP TABLE IF EXISTS tax_transaction;
DROP TABLE IF EXISTS depreciation_line;
DROP TABLE IF EXISTS depreciation_run;
DROP TABLE IF EXISTS fixed_asset;
DROP TABLE IF EXISTS asset_category;
