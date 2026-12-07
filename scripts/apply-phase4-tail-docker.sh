#!/usr/bin/env bash
set -eu

psql -v ON_ERROR_STOP=1 -U impact -d impact_erp <<'SQL'
CREATE TABLE IF NOT EXISTS project_task (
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

CREATE TABLE IF NOT EXISTS project_cost (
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

CREATE TABLE IF NOT EXISTS budget (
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

CREATE TABLE IF NOT EXISTS budget_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_id UUID NOT NULL REFERENCES budget(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES account(id),
  cost_center_id UUID REFERENCES cost_center(id),
  department_id UUID REFERENCES department(id),
  period_id UUID REFERENCES period(id),
  amount NUMERIC(19,4) NOT NULL,
  CHECK (amount >= 0)
);

ALTER TABLE project_task ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_cost ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_line ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON project_task;
DROP POLICY IF EXISTS entity_isolation ON project_task;
DROP POLICY IF EXISTS tenant_isolation ON project_cost;
DROP POLICY IF EXISTS entity_isolation ON project_cost;
DROP POLICY IF EXISTS tenant_isolation ON budget;
DROP POLICY IF EXISTS entity_isolation ON budget;
DROP POLICY IF EXISTS tenant_isolation ON budget_line;
DROP POLICY IF EXISTS entity_isolation ON budget_line;

CREATE POLICY tenant_isolation ON project_task USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON project_task USING (project_id IN (SELECT id FROM project WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY tenant_isolation ON project_cost USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON project_cost USING (project_id IN (SELECT id FROM project WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY tenant_isolation ON budget USING (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON budget USING (legal_entity_id = get_current_entity_id());
CREATE POLICY tenant_isolation ON budget_line USING (budget_id IN (SELECT id FROM budget WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY entity_isolation ON budget_line USING (budget_id IN (SELECT id FROM budget WHERE legal_entity_id = get_current_entity_id()));

CREATE INDEX IF NOT EXISTS idx_project_cost_project_date ON project_cost (project_id, cost_date);
CREATE INDEX IF NOT EXISTS idx_budget_entity_year ON budget (legal_entity_id, fiscal_year);
SQL
