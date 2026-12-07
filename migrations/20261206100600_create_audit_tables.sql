-- Migration: Create Audit Tables
-- Version: 20261206100600
-- Created: 2026-12-06

-- UP migration
CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id UUID,
  actor_type VARCHAR(20) NOT NULL,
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
  result VARCHAR(20) NOT NULL,
  error_code VARCHAR(50),
  metadata JSONB DEFAULT '{}',
  previous_hash BYTEA,
  row_hash BYTEA NOT NULL
);

CREATE INDEX idx_audit_tenant_time ON audit_event (tenant_id, timestamp DESC);
CREATE INDEX idx_audit_entity_time ON audit_event (legal_entity_id, timestamp DESC);
CREATE INDEX idx_audit_actor_time ON audit_event (actor_id, timestamp DESC);
CREATE INDEX idx_audit_correlation ON audit_event (correlation_id);
CREATE INDEX idx_audit_action ON audit_event (action);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS audit_event;
