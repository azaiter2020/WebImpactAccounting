-- Migration: Create RLS Policies
-- Version: 20261206100900
-- Created: 2026-12-06

-- UP migration

-- Function to get current tenant/entity from session variables
CREATE OR REPLACE FUNCTION get_current_tenant_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_tenant_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_current_entity_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_entity_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- Enable RLS on all tenant-scoped tables

-- Platform
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;

-- Organization
ALTER TABLE legal_entity ENABLE ROW LEVEL SECURITY;
ALTER TABLE branch ENABLE ROW LEVEL SECURITY;
ALTER TABLE department ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_center ENABLE ROW LEVEL SECURITY;
ALTER TABLE profit_center ENABLE ROW LEVEL SECURITY;
ALTER TABLE project ENABLE ROW LEVEL SECURITY;
ALTER TABLE fiscal_calendar ENABLE ROW LEVEL SECURITY;
ALTER TABLE period ENABLE ROW LEVEL SECURITY;

-- Identity
ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE role ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE sod_rule ENABLE ROW LEVEL SECURITY;

-- Master Data
ALTER TABLE currency ENABLE ROW LEVEL SECURITY;
ALTER TABLE exchange_rate ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_code ENABLE ROW LEVEL SECURITY;

-- Accounting
ALTER TABLE chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE account ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_header ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE posting_rule ENABLE ROW LEVEL SECURITY;

-- Documents
ALTER TABLE attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE template ENABLE ROW LEVEL SECURITY;
ALTER TABLE generated_document ENABLE ROW LEVEL SECURITY;

-- Audit
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;

-- Outbox
ALTER TABLE outbox_event ENABLE ROW LEVEL SECURITY;

-- Tenant isolation policies (all tables have tenant_id)
DO $$
DECLARE policy_record RECORD;
BEGIN
  FOR policy_record IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND policyname IN ('tenant_isolation', 'entity_isolation')
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON %I.%I',
      policy_record.policyname,
      policy_record.schemaname,
      policy_record.tablename
    );
  END LOOP;
END $$;

CREATE POLICY tenant_isolation ON tenant
  USING (id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON legal_entity
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON branch
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON department
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON cost_center
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON profit_center
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON project
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON fiscal_calendar
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON period
  USING (fiscal_calendar_id IN (SELECT id FROM fiscal_calendar WHERE legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id())));

CREATE POLICY tenant_isolation ON "user"
  USING (id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON membership
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON role
  USING (tenant_id = get_current_tenant_id() OR tenant_id IS NULL);

CREATE POLICY tenant_isolation ON role_assignment
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON sod_rule
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON currency
  USING (true); -- Currency is global

CREATE POLICY tenant_isolation ON exchange_rate
  USING (true); -- Exchange rates are global

CREATE POLICY tenant_isolation ON tax_code
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON chart_of_accounts
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON account
  USING (chart_of_accounts_id IN (SELECT id FROM chart_of_accounts WHERE legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id())));

CREATE POLICY tenant_isolation ON journal_header
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON journal_line
  USING (journal_id IN (SELECT id FROM journal_header WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON posting_rule
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()) OR legal_entity_id IS NULL);

CREATE POLICY tenant_isolation ON attachment
  USING (owner_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()) OR owner_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id())));

CREATE POLICY tenant_isolation ON template
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON generated_document
  USING (legal_entity_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY tenant_isolation ON audit_event
  USING (tenant_id = get_current_tenant_id());

CREATE POLICY tenant_isolation ON outbox_event
  USING (aggregate_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()) OR aggregate_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id())));

-- Legal entity isolation policies (for tables with legal_entity_id)
CREATE POLICY entity_isolation ON legal_entity
  USING (id = get_current_entity_id());

CREATE POLICY entity_isolation ON branch
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON department
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON cost_center
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON profit_center
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON project
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON fiscal_calendar
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON period
  USING (fiscal_calendar_id IN (SELECT id FROM fiscal_calendar WHERE legal_entity_id = get_current_entity_id()));

CREATE POLICY entity_isolation ON tax_code
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON chart_of_accounts
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON account
  USING (chart_of_accounts_id IN (SELECT id FROM chart_of_accounts WHERE legal_entity_id = get_current_entity_id()));

CREATE POLICY entity_isolation ON journal_header
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON journal_line
  USING (journal_id IN (SELECT id FROM journal_header WHERE legal_entity_id = get_current_entity_id()));

CREATE POLICY entity_isolation ON posting_rule
  USING (legal_entity_id = get_current_entity_id() OR legal_entity_id IS NULL);

CREATE POLICY entity_isolation ON attachment
  USING (owner_id IN (SELECT id FROM legal_entity WHERE id = get_current_entity_id()) OR owner_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id() AND tenant_id IN (SELECT tenant_id FROM legal_entity WHERE id = get_current_entity_id()))));

CREATE POLICY entity_isolation ON template
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON generated_document
  USING (legal_entity_id = get_current_entity_id());

CREATE POLICY entity_isolation ON audit_event
  USING (legal_entity_id = get_current_entity_id());

-- Application role (no BYPASSRLS)
-- Roles are cluster-wide: create only if missing, so other databases on the
-- same server (tests, scratch copies) can run this migration too.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'impact_erp_app') THEN
    CREATE ROLE impact_erp_app NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO impact_erp_app;

-- Maintenance role (audited, time-limited break-glass)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'impact_erp_maintenance') THEN
    CREATE ROLE impact_erp_maintenance BYPASSRLS;
  END IF;
END $$;
GRANT ALL ON ALL TABLES IN SCHEMA public TO impact_erp_maintenance;

-- DOWN migration
-- DOWN
-- Drop policies (RLS will be disabled when table is dropped in down migrations)
DROP POLICY IF EXISTS tenant_isolation ON tenant;
DROP POLICY IF EXISTS tenant_isolation ON legal_entity;
DROP POLICY IF EXISTS tenant_isolation ON branch;
DROP POLICY IF EXISTS tenant_isolation ON department;
DROP POLICY IF EXISTS tenant_isolation ON cost_center;
DROP POLICY IF EXISTS tenant_isolation ON profit_center;
DROP POLICY IF EXISTS tenant_isolation ON project;
DROP POLICY IF EXISTS tenant_isolation ON fiscal_calendar;
DROP POLICY IF EXISTS tenant_isolation ON period;
DROP POLICY IF EXISTS tenant_isolation ON "user";
DROP POLICY IF EXISTS tenant_isolation ON membership;
DROP POLICY IF EXISTS tenant_isolation ON role;
DROP POLICY IF EXISTS tenant_isolation ON role_assignment;
DROP POLICY IF EXISTS tenant_isolation ON sod_rule;
DROP POLICY IF EXISTS tenant_isolation ON currency;
DROP POLICY IF EXISTS tenant_isolation ON exchange_rate;
DROP POLICY IF EXISTS tenant_isolation ON tax_code;
DROP POLICY IF EXISTS tenant_isolation ON chart_of_accounts;
DROP POLICY IF EXISTS tenant_isolation ON account;
DROP POLICY IF EXISTS tenant_isolation ON journal_header;
DROP POLICY IF EXISTS tenant_isolation ON journal_line;
DROP POLICY IF EXISTS tenant_isolation ON posting_rule;
DROP POLICY IF EXISTS tenant_isolation ON attachment;
DROP POLICY IF EXISTS tenant_isolation ON template;
DROP POLICY IF EXISTS tenant_isolation ON generated_document;
DROP POLICY IF EXISTS tenant_isolation ON audit_event;
DROP POLICY IF EXISTS tenant_isolation ON outbox_event;

DROP POLICY IF EXISTS entity_isolation ON legal_entity;
DROP POLICY IF EXISTS entity_isolation ON branch;
DROP POLICY IF EXISTS entity_isolation ON department;
DROP POLICY IF EXISTS entity_isolation ON cost_center;
DROP POLICY IF EXISTS entity_isolation ON profit_center;
DROP POLICY IF EXISTS entity_isolation ON project;
DROP POLICY IF EXISTS entity_isolation ON fiscal_calendar;
DROP POLICY IF EXISTS entity_isolation ON period;
DROP POLICY IF EXISTS entity_isolation ON tax_code;
DROP POLICY IF EXISTS entity_isolation ON chart_of_accounts;
DROP POLICY IF EXISTS entity_isolation ON account;
DROP POLICY IF EXISTS entity_isolation ON journal_header;
DROP POLICY IF EXISTS entity_isolation ON journal_line;
DROP POLICY IF EXISTS entity_isolation ON posting_rule;
DROP POLICY IF EXISTS entity_isolation ON attachment;
DROP POLICY IF EXISTS entity_isolation ON template;
DROP POLICY IF EXISTS entity_isolation ON generated_document;
DROP POLICY IF EXISTS entity_isolation ON audit_event;

-- Roles are cluster-wide and may be used by other databases: revoke this
-- database's grants instead of dropping them.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM impact_erp_app, impact_erp_maintenance;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM impact_erp_app;

DROP FUNCTION IF EXISTS get_current_tenant_id();
DROP FUNCTION IF EXISTS get_current_entity_id();