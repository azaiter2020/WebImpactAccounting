-- Migration: Create Document Tables
-- Version: 20261206100800
-- Created: 2026-12-06

-- UP migration
CREATE TABLE attachment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type VARCHAR(100) NOT NULL,
  owner_id UUID NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_size BIGINT NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  storage_key VARCHAR(500) NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  metadata JSONB DEFAULT '{}',
  uploaded_by UUID NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_attachment_owner ON attachment (owner_type, owner_id);

CREATE TABLE template (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  type VARCHAR(50) NOT NULL,
  locale VARCHAR(10) NOT NULL DEFAULT 'en-US',
  layout JSONB NOT NULL,
  variables JSONB DEFAULT '[]',
  version VARCHAR(20) NOT NULL DEFAULT '1.0.0',
  is_active BOOLEAN NOT NULL DEFAULT true,
  page_settings JSONB,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, name, type, locale)
);

CREATE TABLE generated_document (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID NOT NULL REFERENCES template(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  data JSONB NOT NULL,
  output_format VARCHAR(20) NOT NULL,
  output_storage_key VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  error_message TEXT,
  generated_by UUID,
  generated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS generated_document;
DROP TABLE IF EXISTS template;
DROP TABLE IF EXISTS attachment;