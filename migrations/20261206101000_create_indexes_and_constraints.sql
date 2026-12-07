-- Migration: Create Indexes and Constraints
-- Version: 20261206101000
-- Created: 2026-12-06

-- UP migration
CREATE INDEX IF NOT EXISTS idx_tenant_plan ON tenant (plan);
CREATE INDEX IF NOT EXISTS idx_tenant_status ON tenant (status);
CREATE INDEX IF NOT EXISTS idx_subscription_tenant ON subscription (tenant_id);
CREATE INDEX IF NOT EXISTS idx_entitlement_tenant ON entitlement (tenant_id);

CREATE INDEX IF NOT EXISTS idx_legal_entity_tenant ON legal_entity (tenant_id);
CREATE INDEX IF NOT EXISTS idx_legal_entity_status ON legal_entity (status);
CREATE INDEX IF NOT EXISTS idx_branch_legal_entity ON branch (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_department_legal_entity ON department (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_cost_center_legal_entity ON cost_center (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_profit_center_legal_entity ON profit_center (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_project_legal_entity ON project (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_fiscal_calendar_legal_entity ON fiscal_calendar (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_period_fiscal_calendar ON period (fiscal_calendar_id);
CREATE INDEX IF NOT EXISTS idx_period_state ON period (state);
CREATE INDEX IF NOT EXISTS idx_period_dates ON period (start_date, end_date);

CREATE INDEX IF NOT EXISTS idx_user_email ON "user" (email);
CREATE INDEX IF NOT EXISTS idx_user_status ON "user" (status);
CREATE INDEX IF NOT EXISTS idx_membership_user ON membership (user_id);
CREATE INDEX IF NOT EXISTS idx_membership_tenant ON membership (tenant_id);
CREATE INDEX IF NOT EXISTS idx_role_tenant ON role (tenant_id);
CREATE INDEX IF NOT EXISTS idx_role_assignment_user ON role_assignment (user_id);
CREATE INDEX IF NOT EXISTS idx_role_assignment_tenant ON role_assignment (tenant_id);
CREATE INDEX IF NOT EXISTS idx_sod_rule_tenant ON sod_rule (tenant_id);

CREATE INDEX IF NOT EXISTS idx_exchange_rate_currencies ON exchange_rate (from_currency, to_currency);
CREATE INDEX IF NOT EXISTS idx_tax_code_legal_entity ON tax_code (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_tax_code_type ON tax_code (type);
CREATE INDEX IF NOT EXISTS idx_tax_code_dates ON tax_code (effective_from, effective_to);

CREATE INDEX IF NOT EXISTS idx_account_chart_of_accounts ON account (chart_of_accounts_id);
CREATE INDEX IF NOT EXISTS idx_account_parent ON account (parent_id);
CREATE INDEX IF NOT EXISTS idx_account_code ON account (code);
CREATE INDEX IF NOT EXISTS idx_account_type ON account (account_type);
CREATE INDEX IF NOT EXISTS idx_account_control ON account (is_control_account) WHERE is_control_account = true;
CREATE INDEX IF NOT EXISTS idx_journal_header_tenant ON journal_header (tenant_id);
CREATE INDEX IF NOT EXISTS idx_journal_header_legal_entity ON journal_header (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_journal_header_status ON journal_header (status);
CREATE INDEX IF NOT EXISTS idx_journal_header_accounting_date ON journal_header (accounting_date);
CREATE INDEX IF NOT EXISTS idx_journal_header_period ON journal_header (period_id);
CREATE INDEX IF NOT EXISTS idx_journal_header_number ON journal_header (journal_number);
CREATE INDEX IF NOT EXISTS idx_journal_header_idempotency ON journal_header (idempotency_key);
CREATE INDEX IF NOT EXISTS idx_journal_line_journal ON journal_line (journal_id);
CREATE INDEX IF NOT EXISTS idx_journal_line_account ON journal_line (account_id);
CREATE INDEX IF NOT EXISTS idx_posting_rule_legal_entity ON posting_rule (legal_entity_id);
CREATE INDEX IF NOT EXISTS idx_posting_rule_event_type ON posting_rule (event_type);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_period_state') THEN
    ALTER TABLE period ADD CONSTRAINT chk_period_state CHECK (state IN ('FUTURE', 'OPEN', 'SOFT_CLOSE', 'CLOSED', 'LOCKED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_journal_status') THEN
    ALTER TABLE journal_header ADD CONSTRAINT chk_journal_status CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_account_type') THEN
    ALTER TABLE account ADD CONSTRAINT chk_account_type CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_account_normal_balance') THEN
    ALTER TABLE account ADD CONSTRAINT chk_account_normal_balance CHECK (normal_balance IN ('DEBIT', 'CREDIT'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_exchange_rate_type') THEN
    ALTER TABLE exchange_rate ADD CONSTRAINT chk_exchange_rate_type CHECK (rate_type IN ('SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tax_code_type') THEN
    ALTER TABLE tax_code ADD CONSTRAINT chk_tax_code_type CHECK (type IN ('VAT', 'WHT', 'INCOME', 'CUSTOM'));
  END IF;
END $$;

-- DOWN migration
-- DOWN
ALTER TABLE IF EXISTS period DROP CONSTRAINT IF EXISTS chk_period_state;
ALTER TABLE IF EXISTS journal_header DROP CONSTRAINT IF EXISTS chk_journal_status;
ALTER TABLE IF EXISTS account DROP CONSTRAINT IF EXISTS chk_account_type;
ALTER TABLE IF EXISTS account DROP CONSTRAINT IF EXISTS chk_account_normal_balance;
ALTER TABLE IF EXISTS exchange_rate DROP CONSTRAINT IF EXISTS chk_exchange_rate_type;
ALTER TABLE IF EXISTS tax_code DROP CONSTRAINT IF EXISTS chk_tax_code_type;
DROP INDEX IF EXISTS idx_posting_rule_event_type;
DROP INDEX IF EXISTS idx_posting_rule_legal_entity;
DROP INDEX IF EXISTS idx_journal_line_account;
DROP INDEX IF EXISTS idx_journal_line_journal;
DROP INDEX IF EXISTS idx_journal_header_idempotency;
DROP INDEX IF EXISTS idx_journal_header_number;
DROP INDEX IF EXISTS idx_journal_header_period;
DROP INDEX IF EXISTS idx_journal_header_accounting_date;
DROP INDEX IF EXISTS idx_journal_header_status;
DROP INDEX IF EXISTS idx_journal_header_legal_entity;
DROP INDEX IF EXISTS idx_journal_header_tenant;
DROP INDEX IF EXISTS idx_account_control;
DROP INDEX IF EXISTS idx_account_type;
DROP INDEX IF EXISTS idx_account_code;
DROP INDEX IF EXISTS idx_account_parent;
DROP INDEX IF EXISTS idx_account_chart_of_accounts;
DROP INDEX IF EXISTS idx_tax_code_dates;
DROP INDEX IF EXISTS idx_tax_code_type;
DROP INDEX IF EXISTS idx_tax_code_legal_entity;
DROP INDEX IF EXISTS idx_exchange_rate_currencies;
DROP INDEX IF EXISTS idx_sod_rule_tenant;
DROP INDEX IF EXISTS idx_role_assignment_tenant;
DROP INDEX IF EXISTS idx_role_assignment_user;
DROP INDEX IF EXISTS idx_role_tenant;
DROP INDEX IF EXISTS idx_membership_tenant;
DROP INDEX IF EXISTS idx_membership_user;
DROP INDEX IF EXISTS idx_user_status;
DROP INDEX IF EXISTS idx_user_email;
DROP INDEX IF EXISTS idx_period_dates;
DROP INDEX IF EXISTS idx_period_state;
DROP INDEX IF EXISTS idx_period_fiscal_calendar;
DROP INDEX IF EXISTS idx_fiscal_calendar_legal_entity;
DROP INDEX IF EXISTS idx_project_legal_entity;
DROP INDEX IF EXISTS idx_profit_center_legal_entity;
DROP INDEX IF EXISTS idx_cost_center_legal_entity;
DROP INDEX IF EXISTS idx_department_legal_entity;
DROP INDEX IF EXISTS idx_branch_legal_entity;
DROP INDEX IF EXISTS idx_legal_entity_status;
DROP INDEX IF EXISTS idx_legal_entity_tenant;
DROP INDEX IF EXISTS idx_entitlement_tenant;
DROP INDEX IF EXISTS idx_subscription_tenant;
DROP INDEX IF EXISTS idx_tenant_status;
DROP INDEX IF EXISTS idx_tenant_plan;
