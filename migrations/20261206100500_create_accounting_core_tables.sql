-- Migration: Create Accounting Core Tables
-- Version: 20261206100500
-- Created: 2026-12-06

-- UP migration
CREATE TABLE chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  description TEXT,
  version VARCHAR(20) NOT NULL DEFAULT '1.0.0',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, name)
);

CREATE TABLE account (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chart_of_accounts_id UUID NOT NULL REFERENCES chart_of_accounts(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES account(id),
  code VARCHAR(50) NOT NULL,
  name_en VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255) NOT NULL,
  account_type VARCHAR(20) NOT NULL,
  normal_balance VARCHAR(10) NOT NULL,
  is_control_account BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  active_from DATE NOT NULL DEFAULT CURRENT_DATE,
  active_to DATE,
  blocked_for_posting BOOLEAN NOT NULL DEFAULT false,
  reconciliation_required BOOLEAN NOT NULL DEFAULT false,
  currency_restriction CHAR(3) REFERENCES currency(code),
  cash_flow_classification VARCHAR(20),
  intercompany_designation BOOLEAN NOT NULL DEFAULT false,
  dimension_requirements JSONB DEFAULT '[]',
  tax_reporting_mappings JSONB DEFAULT '[]',
  opening_balance NUMERIC(19,4) DEFAULT 0,
  opening_balance_currency CHAR(3) REFERENCES currency(code),
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  updated_by UUID,
  UNIQUE (chart_of_accounts_id, code)
);

CREATE TABLE journal_header (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  journal_number VARCHAR(100) NOT NULL,
  source VARCHAR(50) NOT NULL,
  document_reference JSONB,
  accounting_date DATE NOT NULL,
  document_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  transaction_currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  functional_currency CHAR(3) NOT NULL REFERENCES currency(code),
  description TEXT,
  description_ar TEXT,
  attachment_ids UUID[],
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  posting_rule_version VARCHAR(50),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by UUID,
  submitted_at TIMESTAMPTZ,
  approved_by UUID,
  approved_at TIMESTAMPTZ,
  posted_by UUID,
  posted_at TIMESTAMPTZ,
  reversed_by UUID,
  reversed_at TIMESTAMPTZ,
  reversal_journal_id UUID REFERENCES journal_header(id),
  reversal_reason TEXT,
  UNIQUE (legal_entity_id, journal_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE journal_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id UUID NOT NULL REFERENCES journal_header(id) ON DELETE CASCADE,
  line_number INT NOT NULL,
  account_id UUID NOT NULL REFERENCES account(id),
  debit_txn NUMERIC(19,6),
  credit_txn NUMERIC(19,6),
  debit_func NUMERIC(19,4) NOT NULL DEFAULT 0,
  credit_func NUMERIC(19,4) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  customer_id UUID,
  supplier_id UUID,
  employee_id UUID,
  asset_id UUID,
  project_id UUID,
  cost_center_id UUID REFERENCES cost_center(id),
  department_id UUID REFERENCES department(id),
  profit_center_id UUID REFERENCES profit_center(id),
  branch_id UUID REFERENCES branch(id),
  tax_code_id UUID REFERENCES tax_code(id),
  tax_amount_func NUMERIC(19,4),
  tax_classification VARCHAR(50),
  description TEXT,
  description_ar TEXT,
  source_line_reference VARCHAR(255),
  CHECK (
    (debit_func > 0 AND credit_func = 0) OR
    (debit_func = 0 AND credit_func > 0) OR
    (debit_func = 0 AND credit_func = 0)
  ),
  CHECK (debit_func >= 0 AND credit_func >= 0)
);

CREATE TABLE posting_rule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  version VARCHAR(20) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE,
  conditions JSONB NOT NULL DEFAULT '[]',
  account_resolution JSONB NOT NULL DEFAULT '[]',
  dimension_resolution JSONB NOT NULL DEFAULT '[]',
  tax_resolution JSONB NOT NULL DEFAULT '[]',
  fx_rate_selection JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, event_type, version)
);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS posting_rule;
DROP TABLE IF EXISTS journal_line;
DROP TABLE IF EXISTS journal_header;
DROP TABLE IF EXISTS account;
DROP TABLE IF EXISTS chart_of_accounts;