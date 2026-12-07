-- Migration: Create Phase 5 Consolidation, Reporting, and Integration tables
-- Version: 20261206101600
-- Created: 2026-12-06

-- UP migration

CREATE TABLE consolidation_group (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  parent_entity_id UUID NOT NULL REFERENCES legal_entity(id),
  name VARCHAR(255) NOT NULL,
  functional_currency CHAR(3) NOT NULL REFERENCES currency(code),
  consolidation_method VARCHAR(20) NOT NULL DEFAULT 'FULL',
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE consolidation_member (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES consolidation_group(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id),
  ownership_percentage NUMERIC(9,6) NOT NULL DEFAULT 100,
  control_percentage NUMERIC(9,6) NOT NULL DEFAULT 100,
  consolidation_method VARCHAR(20) NOT NULL DEFAULT 'FULL',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, legal_entity_id),
  CHECK (ownership_percentage >= 0 AND ownership_percentage <= 100),
  CHECK (control_percentage >= 0 AND control_percentage <= 100)
);

CREATE TABLE consolidation_account_mapping (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES consolidation_group(id) ON DELETE CASCADE,
  member_entity_id UUID NOT NULL REFERENCES legal_entity(id),
  source_account_id UUID NOT NULL REFERENCES account(id),
  target_account_code VARCHAR(50) NOT NULL,
  currency_translation_method VARCHAR(20) NOT NULL DEFAULT 'CLOSING',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, member_entity_id, source_account_id)
);

CREATE TABLE consolidation_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES consolidation_group(id),
  run_number VARCHAR(100) NOT NULL,
  consolidation_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  source_journal_count INTEGER NOT NULL DEFAULT 0,
  elimination_journal_count INTEGER NOT NULL DEFAULT 0,
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, run_number),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE intercompany_transaction (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES consolidation_group(id),
  source_entity_id UUID NOT NULL REFERENCES legal_entity(id),
  counterparty_entity_id UUID NOT NULL REFERENCES legal_entity(id),
  transaction_date DATE NOT NULL,
  transaction_type VARCHAR(20) NOT NULL,
  amount NUMERIC(19,4) NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  source_document_reference VARCHAR(255),
  status VARCHAR(20) NOT NULL DEFAULT 'UNMATCHED',
  matched_pair_id UUID,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (amount >= 0)
);

CREATE TABLE elimination_entry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  consolidation_run_id UUID NOT NULL REFERENCES consolidation_run(id) ON DELETE CASCADE,
  intercompany_transaction_id UUID REFERENCES intercompany_transaction(id),
  debit_account_code VARCHAR(50) NOT NULL,
  credit_account_code VARCHAR(50) NOT NULL,
  amount NUMERIC(19,4) NOT NULL,
  description TEXT,
  journal_id UUID REFERENCES journal_header(id),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (amount > 0)
);

CREATE TABLE management_report_definition (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID REFERENCES legal_entity(id),
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  report_type VARCHAR(30) NOT NULL,
  parameters_schema JSONB NOT NULL DEFAULT '{}',
  layout JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE report_schedule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  report_definition_id UUID NOT NULL REFERENCES management_report_definition(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  cron_expression VARCHAR(100) NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}',
  delivery_format VARCHAR(20) NOT NULL DEFAULT 'PDF',
  recipients JSONB NOT NULL DEFAULT '[]',
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE report_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  report_definition_id UUID REFERENCES management_report_definition(id),
  schedule_id UUID REFERENCES report_schedule(id),
  parameters JSONB NOT NULL DEFAULT '{}',
  status VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  output_attachment_id UUID,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE integration_endpoint (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  endpoint_type VARCHAR(30) NOT NULL,
  base_url TEXT,
  auth_reference VARCHAR(255),
  configuration JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE webhook_subscription (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  endpoint_url TEXT NOT NULL,
  event_types TEXT[] NOT NULL,
  secret_reference VARCHAR(255) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE webhook_delivery (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES webhook_subscription(id) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_http_status INTEGER,
  last_error TEXT,
  next_attempt_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE data_import (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID REFERENCES legal_entity(id),
  import_type VARCHAR(50) NOT NULL,
  source_format VARCHAR(20) NOT NULL,
  source_attachment_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  summary JSONB NOT NULL DEFAULT '{}',
  error_details JSONB NOT NULL DEFAULT '[]',
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE data_export (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID REFERENCES legal_entity(id),
  export_type VARCHAR(50) NOT NULL,
  destination_format VARCHAR(20) NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}',
  status VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  output_attachment_id UUID,
  error_message TEXT,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE consolidation_group ENABLE ROW LEVEL SECURITY;
ALTER TABLE consolidation_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE consolidation_account_mapping ENABLE ROW LEVEL SECURITY;
ALTER TABLE consolidation_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE intercompany_transaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE elimination_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE management_report_definition ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_endpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON consolidation_group USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON consolidation_member USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON consolidation_account_mapping USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON consolidation_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON intercompany_transaction USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON elimination_entry USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON management_report_definition USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON report_schedule USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON report_run USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON integration_endpoint USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON webhook_subscription USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON webhook_delivery USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON data_import USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON data_export USING (tenant_id = get_current_tenant_id());

CREATE INDEX idx_consolidation_member_group ON consolidation_member (group_id);
CREATE INDEX idx_consolidation_run_group_date ON consolidation_run (group_id, consolidation_date);
CREATE INDEX idx_intercompany_group_status ON intercompany_transaction (group_id, status);
CREATE INDEX idx_elimination_run ON elimination_entry (consolidation_run_id);
CREATE INDEX idx_report_schedule_active ON report_schedule (is_active, next_run_at);
CREATE INDEX idx_report_run_status ON report_run (status);
CREATE INDEX idx_webhook_delivery_status ON webhook_delivery (status, next_attempt_at);
CREATE INDEX idx_data_import_status ON data_import (status);
CREATE INDEX idx_data_export_status ON data_export (status);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS data_export;
DROP TABLE IF EXISTS data_import;
DROP TABLE IF EXISTS webhook_delivery;
DROP TABLE IF EXISTS webhook_subscription;
DROP TABLE IF EXISTS integration_endpoint;
DROP TABLE IF EXISTS report_run;
DROP TABLE IF EXISTS report_schedule;
DROP TABLE IF EXISTS management_report_definition;
DROP TABLE IF EXISTS elimination_entry;
DROP TABLE IF EXISTS intercompany_transaction;
DROP TABLE IF EXISTS consolidation_run;
DROP TABLE IF EXISTS consolidation_account_mapping;
DROP TABLE IF EXISTS consolidation_member;
DROP TABLE IF EXISTS consolidation_group;
