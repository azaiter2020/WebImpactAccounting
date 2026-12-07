# 05_MIGRATION_REGISTER.md — Impact Erp Phase 1 Database Migration Register

**Status:** Phase 1 living document  
**Source:** Phase 0 ADR-003, ADR-008, ADR-009, ADR-011, domain model  
**Date:** 2026-12-06  
**Updated:** Per migration execution

---

## 1. Migration Strategy (Per ADR-012, ADR-001)

| Rule | Specification |
|------|---------------|
| **Tool** | golang-migrate (or Flyway) — versioned, reversible |
| **Naming** | `YYYYMMDDHHMMSS_description.sql` (e.g., `20261206143000_create_tenant_table.sql`) |
| **Transaction** | Each migration runs in single transaction |
| **Lock Timeout** | 30s for DDL |
| **Statement Timeout** | 10min |
| **Up/Down Required** | Every migration must have rollback |
| **Checksum** | SHA256 of up+down recorded |
| **Pre-Checks** | Disk space > 2x migration size; no long-running queries; replication lag < 10s |
| **Post-Checks** | Row counts match; indexes valid; RLS policies active; health checks pass |
| **Rollback Trigger** | Health check fail / data integrity fail / timeout |

---

## 2. Migration Inventory (MVP-0 Scope)

| # | Version | Name | Description | Tables | Est. Duration | Sprint | Status |
|---|---------|------|-------------|--------|---------------|--------|--------|
| 1 | 20261206100000 | `create_extensions` | Enable uuid-ossp, pgcrypto, citext | — | 30s | 0 | PLANNED |
| 2 | 20261206100100 | `create_platform_tables` | tenant, plan, entitlement, subscription | 4 | 1min | 1 | PLANNED |
| 3 | 20261206100200 | `create_organization_tables` | legal_entity, branch, department, cost_center, profit_center, project, fiscal_calendar, period | 8 | 2min | 1 | PLANNED |
| 4 | 20261206100300 | `create_identity_tables` | user, membership, role, permission, role_assignment, sod_rule | 6 | 2min | 1 | PLANNED |
| 5 | 20261206100400 | `create_masterdata_tables` | currency, exchange_rate, tax_code | 3 | 1min | 1 | PLANNED |
| 6 | 20261206100500 | `create_accounting_core_tables` | chart_of_accounts, account, journal_header, journal_line, posting_rule | 5 | 2min | 1 | PLANNED |
| 7 | 20261206100600 | `create_audit_tables` | audit_event (partitioned) | 1 | 1min | 2 | PLANNED |
| 8 | 20261206100700 | `create_outbox_table` | outbox_event | 1 | 30s | 1 | PLANNED |
| 9 | 20261206100800 | `create_document_tables` | attachment, template, generated_document | 3 | 1min | 4 | PLANNED |
| 10 | 20261206100900 | `create_rls_policies` | RLS policies on all tenant-scoped tables | — | 1min | 1 | PLANNED |
| 11 | 20261206101000 | `create_indexes_and_constraints` | FKs, unique constraints, performance indexes | — | 2min | 1 | PLANNED |
| 12 | 20261206101100 | `seed_reference_data` | ISO currencies, default plans, system roles | — | 30s | 1 | PLANNED |
| 13 | 20261206101200 | `create_reporting_tables` | report_definition, financial_statement_layout, account_mapping | 3 | 1min | 4 | PLANNED |
| 14 | 20261206101300 | `create_ar_ap_cash_tables` | customers, suppliers, AR/AP invoices and payments, cash accounts, statements | 14 | 2min | Phase 2 | IMPLEMENTED |
| 15 | 20261206101400 | `create_sales_procurement_inventory_tables` | items, warehouses, inventory movements, sales/purchase orders, goods receipts | 13 | 2min | Phase 3 | IMPLEMENTED |
| 16 | 20261206101500 | `create_phase4_assets_tax_payroll_projects_tables` | assets, depreciation, tax, payroll, projects, budgets | 13 | 2min | Phase 4 | IMPLEMENTED |
| 17 | 20261206101600 | `create_phase5_consolidation_reporting_integrations_tables` | consolidation, eliminations, reports, webhooks, imports and exports | 14 | 2min | Phase 5 | IMPLEMENTED |

---

## 3. Migration Details

### Migration 1: Extensions
```sql
-- 20261206100000_create_extensions.up.sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "citext";

-- 20261206100000_create_extensions.down.sql
DROP EXTENSION IF EXISTS "citext";
DROP EXTENSION IF EXISTS "pgcrypto";
DROP EXTENSION IF EXISTS "uuid-ossp";
```

### Migration 2: Platform Tables
```sql
-- 20261206100100_create_platform_tables.up.sql
CREATE TABLE tenant (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  legal_name VARCHAR(255),
  plan VARCHAR(50) NOT NULL DEFAULT 'STARTER',
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  settings JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE plan (
  id VARCHAR(50) PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  description TEXT,
  features JSONB DEFAULT '{}',
  limits JSONB DEFAULT '{}',
  price_monthly_cents INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE entitlement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  module VARCHAR(50) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  limits JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, module)
);

CREATE TABLE subscription (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  plan_id VARCHAR(50) NOT NULL REFERENCES plan(id),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  current_period_start TIMESTAMPTZ NOT NULL,
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  canceled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Migration 3: Organization Tables
```sql
-- 20261206100200_create_organization_tables.up.sql
CREATE TABLE legal_entity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  legal_name VARCHAR(255) NOT NULL,
  registration_number VARCHAR(100),
  tax_id VARCHAR(100),
  base_currency CHAR(3) NOT NULL REFERENCES currency(code),
  fiscal_year_start SMALLINT NOT NULL DEFAULT 1, -- 1=Jan
  coa_template VARCHAR(50),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  settings JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  updated_by UUID
);

CREATE TABLE branch (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  address JSONB,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE department (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES department(id),
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cost_center (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50) NOT NULL,
  department_id UUID REFERENCES department(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE profit_center (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE project (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  code VARCHAR(50),
  contract_id UUID,
  start_date DATE,
  end_date DATE,
  budget_amount NUMERIC(19,4),
  budget_currency CHAR(3) REFERENCES currency(code),
  revenue_recognition_method VARCHAR(50),
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fiscal_calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  year SMALLINT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, year)
);

CREATE TABLE period (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_calendar_id UUID NOT NULL REFERENCES fiscal_calendar(id) ON DELETE CASCADE,
  period_number SMALLINT NOT NULL, -- 1-12 or 1-13
  name VARCHAR(100),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  state VARCHAR(20) NOT NULL DEFAULT 'FUTURE', -- FUTURE, OPEN, SOFT_CLOSE, CLOSED, LOCKED
  closed_at TIMESTAMPTZ,
  closed_by UUID,
  locked_at TIMESTAMPTZ,
  locked_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (fiscal_calendar_id, period_number)
);
```

### Migration 4: Identity & Access Tables
```sql
-- 20261206100300_create_identity_tables.up.sql
CREATE TABLE "user" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  password_hash TEXT, -- Argon2id; null if SSO-only
  mfa_enabled BOOLEAN NOT NULL DEFAULT false,
  mfa_methods JSONB DEFAULT '[]', -- [{type: 'totp', secret: '...'}, {type: 'webauthn', credential_id: '...'}]
  recovery_codes TEXT[], -- Hashed
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING_VERIFICATION', -- ACTIVE, LOCKED, SUSPENDED, PENDING_VERIFICATION
  profile JSONB DEFAULT '{}', -- {firstName, lastName, firstNameAr, lastNameAr, language, timezone}
  last_login_at TIMESTAMPTZ,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE membership (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'INVITED', -- ACTIVE, INVITED, SUSPENDED, REVOKED
  invited_by UUID REFERENCES "user"(id),
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, tenant_id)
);

CREATE TABLE role (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenant(id) ON DELETE CASCADE, -- NULL = platform role
  name VARCHAR(100) NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE permission (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module VARCHAR(50) NOT NULL,
  action VARCHAR(50) NOT NULL, -- create, read, update, delete, approve, post, reverse, export, configure
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (module, action)
);

CREATE TABLE role_permission (
  role_id UUID NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permission(id) ON DELETE CASCADE,
  scope_type VARCHAR(20) NOT NULL, -- TENANT, LEGAL_ENTITY, BRANCH, DEPARTMENT, MODULE, RECORD_OWNER, GLOBAL
  scope_id UUID, -- NULL for TENANT/GLOBAL
  granted_by UUID,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  PRIMARY KEY (role_id, permission_id, scope_type, scope_id)
);

CREATE TABLE role_assignment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  scope_type VARCHAR(20) NOT NULL, -- TENANT, LEGAL_ENTITY, BRANCH, DEPARTMENT, MODULE, RECORD_OWNER
  scope_id UUID, -- entity/branch/dept ID
  granted_by UUID NOT NULL REFERENCES "user"(id),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  UNIQUE (user_id, tenant_id, role_id, scope_type, scope_id)
);

CREATE TABLE sod_rule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  conflicting_permissions JSONB NOT NULL, -- [{"module":"ap","action":"invoice.create"},{"module":"ap","action":"invoice.approve"}]
  severity VARCHAR(10) NOT NULL DEFAULT 'ERROR', -- ERROR, WARNING
  applies_to VARCHAR(10) NOT NULL DEFAULT 'BOTH', -- USER, ROLE, BOTH
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Migration 5: Master Data Tables
```sql
-- 20261206100400_create_masterdata_tables.up.sql
CREATE TABLE currency (
  code CHAR(3) PRIMARY KEY, -- ISO 4217
  name_en VARCHAR(100) NOT NULL,
  name_ar VARCHAR(100),
  symbol VARCHAR(10),
  minor_units SMALLINT NOT NULL DEFAULT 2, -- ISO 4217 minor units
  precision SMALLINT NOT NULL DEFAULT 4, -- Buffer digits for calculations
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_base BOOLEAN NOT NULL DEFAULT false, -- Only one per system
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE exchange_rate (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_currency CHAR(3) NOT NULL REFERENCES currency(code),
  to_currency CHAR(3) NOT NULL REFERENCES currency(code),
  rate_type VARCHAR(20) NOT NULL, -- SPOT, CLOSING, AVERAGE, AGREED, HISTORICAL
  rate NUMERIC(19,8) NOT NULL, -- 1 from_currency = X to_currency
  effective_at TIMESTAMPTZ NOT NULL,
  source VARCHAR(50) NOT NULL, -- CENTRAL_BANK, PROVIDER, MANUAL, CALCULATED
  source_reference TEXT, -- URL, file, agreement ID
  is_official BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_currency, to_currency, rate_type, effective_at)
);

CREATE TABLE tax_code (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE, -- NULL = tenant template
  code VARCHAR(50) NOT NULL,
  name_en VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  rate NUMERIC(19,4) NOT NULL, -- Percentage (e.g., 11.0000 for 11%)
  type VARCHAR(20) NOT NULL, -- VAT, WHT, INCOME, CUSTOM
  recoverability VARCHAR(20), -- FULL, PARTIAL, NONE
  calculation_basis VARCHAR(50), -- NET, GROSS, QUANTITY
  effective_from DATE NOT NULL,
  effective_to DATE,
  reporting_box VARCHAR(50), -- For tax return mapping
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code, effective_from)
);
```

### Migration 6: Accounting Core Tables
```sql
-- 20261206100500_create_accounting_core_tables.up.sql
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
  account_type VARCHAR(20) NOT NULL, -- ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE
  normal_balance VARCHAR(10) NOT NULL, -- DEBIT, CREDIT
  is_control_account BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  active_from DATE NOT NULL DEFAULT CURRENT_DATE,
  active_to DATE,
  blocked_for_posting BOOLEAN NOT NULL DEFAULT false,
  reconciliation_required BOOLEAN NOT NULL DEFAULT false,
  currency_restriction CHAR(3) REFERENCES currency(code),
  cash_flow_classification VARCHAR(20), -- OPERATING, INVESTING, FINANCING
  intercompany_designation BOOLEAN NOT NULL DEFAULT false,
  dimension_requirements JSONB DEFAULT '[]', -- [{"dimension":"cost_center","required":true}]
  tax_reporting_mappings JSONB DEFAULT '[]',
  opening_balance NUMERIC(19,4) DEFAULT 0,
  opening_balance_currency CHAR(3) REFERENCES currency(code),
  migration_metadata JSONB,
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
  source VARCHAR(50) NOT NULL, -- MANUAL, AR_INVOICE, AP_INVOICE, PAYROLL, DEPRECIATION, FX_REVAL, OPENING, ADJUSTMENT, REVERSAL, MIGRATION
  document_reference JSONB, -- {type, id, number}
  accounting_date DATE NOT NULL,
  document_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  transaction_currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  functional_currency CHAR(3) NOT NULL REFERENCES currency(code),
  description TEXT,
  description_ar TEXT,
  attachment_ids UUID[],
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT', -- DRAFT, SUBMITTED, APPROVED, POSTED, REJECTED, CANCELLED, REVERSED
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
  debit_txn NUMERIC(19,6), -- Transaction currency
  credit_txn NUMERIC(19,6),
  debit_func NUMERIC(19,4) NOT NULL DEFAULT 0, -- Functional currency
  credit_func NUMERIC(19,4) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  exchange_rate NUMERIC(19,8) NOT NULL,
  customer_id UUID REFERENCES customer(id),
  supplier_id UUID REFERENCES supplier(id),
  employee_id UUID REFERENCES employee(id),
  asset_id UUID REFERENCES asset(id),
  project_id UUID REFERENCES project(id),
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
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE, -- NULL = tenant template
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
```

### Migration 7: Audit Event Table (Partitioned)
```sql
-- 20261206100600_create_audit_tables.up.sql
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,
  actor_type VARCHAR(20) NOT NULL, -- USER, SYSTEM, API_KEY, PLATFORM_OP
  actor_id UUID,
  actor_ip INET,
  actor_user_agent TEXT,
  action VARCHAR(100) NOT NULL,
  subject_type VARCHAR(100) NOT NULL,
  subject_id UUID,
  tenant_id UUID NOT NULL,
  legal_entity_id UUID,
  before_state JSONB,
  after_state JSONB,
  result VARCHAR(20) NOT NULL, -- SUCCESS, FAILURE, DENIED
  error_code VARCHAR(50),
  metadata JSONB DEFAULT '{}',
  previous_hash BYTEA,
  row_hash BYTEA NOT NULL
) PARTITION BY RANGE (tenant_id, timestamp);

-- Monthly partitions (example for first year)
CREATE TABLE audit_event_2026_12 PARTITION OF audit_event
  FOR VALUES FROM ('00000000-0000-0000-0000-000000000000', '2026-12-01') TO ('ffffffff-ffff-ffff-ffff-ffffffffffff', '2027-01-01');

CREATE TABLE audit_event_2027_01 PARTITION OF audit_event
  FOR VALUES FROM ('00000000-0000-0000-0000-000000000000', '2027-01-01') TO ('ffffffff-ffff-ffff-ffff-ffffffffffff', '2027-02-01');
-- ... continue for each month

CREATE INDEX idx_audit_tenant_time ON audit_event (tenant_id, timestamp DESC);
CREATE INDEX idx_audit_entity_time ON audit_event (legal_entity_id, timestamp DESC);
CREATE INDEX idx_audit_actor_time ON audit_event (actor_id, timestamp DESC);
CREATE INDEX idx_audit_correlation ON audit_event (correlation_id);
CREATE INDEX idx_audit_action ON audit_event (action);
```

### Migration 8: Outbox Table
```sql
-- 20261206100700_create_outbox_table.up.sql
CREATE TABLE outbox_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type VARCHAR(100) NOT NULL,
  aggregate_id UUID NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX idx_outbox_unpublished ON outbox_event (created_at)
  WHERE published_at IS NULL;
```

### Migration 10: RLS Policies (Applied After All Tables Created)
```sql
-- 20261206100900_create_rls_policies.up.sql
-- Function to get current tenant/entity from session
CREATE OR REPLACE FUNCTION get_current_tenant_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_tenant_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_current_entity_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_entity_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- Apply to all tenant-scoped tables
-- Example for journal_header (repeat for all tables in section 4.2 of ADR-003)
ALTER TABLE journal_header ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON journal_header
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY entity_isolation ON journal_header
  USING (legal_entity_id = get_current_entity_id());

-- Repeat for: journal_line, account, chart_of_accounts, period, fiscal_calendar,
-- customer, supplier, item, employee, warehouse, cashbox, bank_account,
-- asset, project, budget, tax_code, posting_rule, audit_event, attachment, etc.

-- Application role (no BYPASSRLS)
CREATE ROLE impact_erp_app NOINHERIT NOBYPASSRLS;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;

-- Maintenance role (audited)
CREATE ROLE impact_erp_maintenance BYPASSRLS;
-- Granted only via break-glass procedure
```

### Migration 12: Seed Reference Data
```sql
-- 20261206101100_seed_reference_data.up.sql
-- Insert base currencies
INSERT INTO currency (code, name_en, name_ar, symbol, minor_units, precision, is_base) VALUES
  ('USD', 'US Dollar', 'دولار أمريكي', '$', 2, 4, false),
  ('LBP', 'Lebanese Pound', 'ليرة لبنانية', 'ل.ل.', 0, 4, false),
  ('EUR', 'Euro', 'يورو', '€', 2, 4, false),
  ('GBP', 'British Pound', 'جنيه إسترليني', '£', 2, 4, false);

-- Insert default plans
INSERT INTO plan (id, name, description, features, limits, price_monthly_cents) VALUES
  ('STARTER', 'Starter', 'Basic accounting for small businesses', '{"accounting":true,"ar":true,"ap":true}', '{"users":5,"entities":1}', 0),
  ('PROFESSIONAL', 'Professional', 'Full ERP for growing businesses', '{"accounting":true,"ar":true,"ap":true,"inventory":true,"assets":true,"projects":true}', '{"users":25,"entities":5}', 29900),
  ('ENTERPRISE', 'Enterprise', 'Complete ERP for large organizations', '{"all":true}', '{"users":-1,"entities":-1}', 99900);

-- Insert system roles
INSERT INTO role (id, name, description, is_system) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1', 'platform_operator', 'Platform operations', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2', 'tenant_admin', 'Tenant administration', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3', 'finance_director', 'Finance director/controller', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa4', 'chief_accountant', 'Chief accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa5', 'general_accountant', 'General accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa6', 'ap_clerk', 'AP clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa7', 'ar_clerk', 'AR clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa8', 'cashier', 'Cashier/treasury', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa9', 'procurement_officer', 'Procurement officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa10', 'sales_officer', 'Sales officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa11', 'warehouse_operator', 'Warehouse operator', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa12', 'payroll_officer', 'Payroll officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa13', 'auditor', 'Auditor/read-only', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaa14', 'executive', 'Executive', true);

-- Insert all permissions
INSERT INTO permission (module, action, description) VALUES
  -- Platform
  ('platform','tenant.configure','Manage tenant settings'),
  ('platform','tenant.lifecycle','Manage tenant lifecycle'),
  ('platform','user.manage','Manage platform users'),
  -- Organization
  ('organization','entity.create','Create legal entities'),
  ('organization','entity.read','Read legal entities'),
  ('organization','entity.update','Update legal entities'),
  ('organization','entity.delete','Delete legal entities'),
  ('organization','period.manage','Manage fiscal periods'),
  ('organization','period.close','Close fiscal periods'),
  ('organization','period.reopen','Reopen fiscal periods'),
  -- Identity
  ('identity','user.create','Create users'),
  ('identity','user.read','Read users'),
  ('identity','user.update','Update users'),
  ('identity','user.delete','Delete users'),
  ('identity','role.assign','Assign roles'),
  ('identity','permission.manage','Manage permissions'),
  -- Accounting
  ('accounting','coa.manage','Manage chart of accounts'),
  ('accounting','journal.create','Create journal entries'),
  ('accounting','journal.read','Read journal entries'),
  ('accounting','journal.update','Update journal entries'),
  ('accounting','journal.delete','Delete journal entries'),
  ('accounting','journal.submit','Submit journal for approval'),
  ('accounting','journal.approve','Approve journal entries'),
  ('accounting','journal.post','Post journal entries'),
  ('accounting','journal.reverse','Reverse journal entries'),
  ('accounting','period.close','Close accounting periods'),
  ('accounting','period.reopen','Reopen accounting periods'),
  ('accounting','report.view','View financial reports'),
  ('accounting','report.export','Export financial reports'),
  -- AR
  ('ar','customer.create','Create customers'),
  ('ar','customer.read','Read customers'),
  ('ar','customer.update','Update customers'),
  ('ar','invoice.create','Create invoices'),
  ('ar','invoice.read','Read invoices'),
  ('ar','invoice.approve','Approve invoices'),
  ('ar','receipt.create','Create receipts'),
  ('ar','receipt.allocate','Allocate receipts'),
  -- AP
  ('ap','supplier.create','Create suppliers'),
  ('ap','supplier.read','Read suppliers'),
  ('ap','supplier.update','Update suppliers'),
  ('ap','invoice.create','Create supplier invoices'),
  ('ap','invoice.read','Read supplier invoices'),
  ('ap','invoice.approve','Approve supplier invoices'),
  ('ap','payment.create','Create payments'),
  ('ap','payment.release','Release payments'),
  -- ... continue for all modules
;
```

---

## 4. Migration Execution Log

| Migration | Applied At | Applied By | Duration | Checksum | Status |
|-----------|------------|------------|----------|----------|--------|
| 20261206100000 | — | — | — | — | PENDING |
| 20261206100100 | — | — | — | — | PENDING |
| 20261206100200 | — | — | — | — | PENDING |
| 20261206100300 | — | — | — | — | PENDING |
| 20261206100400 | — | — | — | — | PENDING |
| 20261206100500 | — | — | — | — | PENDING |
| 20261206100600 | — | — | — | — | PENDING |
| 20261206100700 | — | — | — | — | PENDING |
| 20261206100800 | — | — | — | — | PENDING |
| 20261206100900 | — | — | — | — | PENDING |
| 20261206101000 | — | — | — | — | PENDING |
| 20261206101100 | — | — | — | — | PENDING |
| 20261206101200 | — | — | — | — | PENDING |

---

## 5. Migration Testing Protocol

| Test | Description | When |
|------|-------------|------|
| **Up Migration** | Apply all migrations to clean DB | Every PR |
| **Down Migration** | Rollback each migration in reverse | Every PR |
| **Data Integrity** | Verify row counts, FK constraints, checksums | Every PR |
| **RLS Verification** | Test tenant/entity isolation after migration | Every PR |
| **Seed Data** | Verify reference data inserted correctly | Every PR |
| **Performance** | Migration duration within timeout | Every PR |

---

*This register is updated each time a migration is created, tested, or applied. At Phase 1 closure, all 13 migrations must be tested up/down with data integrity verified.*