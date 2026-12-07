-- Migration: Create Master Data Tables
-- Version: 20261206100400
-- Created: 2026-12-06

-- UP migration
CREATE TABLE currency (
  code CHAR(3) PRIMARY KEY,
  name_en VARCHAR(100) NOT NULL,
  name_ar VARCHAR(100),
  symbol VARCHAR(10),
  minor_units SMALLINT NOT NULL DEFAULT 2,
  precision SMALLINT NOT NULL DEFAULT 4,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_base BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE exchange_rate (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_currency CHAR(3) NOT NULL REFERENCES currency(code),
  to_currency CHAR(3) NOT NULL REFERENCES currency(code),
  rate_type VARCHAR(20) NOT NULL,
  rate NUMERIC(19,8) NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  source VARCHAR(50) NOT NULL,
  source_reference TEXT,
  is_official BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_currency, to_currency, rate_type, effective_at)
);

CREATE TABLE tax_code (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name_en VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  rate NUMERIC(19,4) NOT NULL,
  type VARCHAR(20) NOT NULL,
  recoverability VARCHAR(20),
  calculation_basis VARCHAR(50),
  effective_from DATE NOT NULL,
  effective_to DATE,
  reporting_box VARCHAR(50),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code, effective_from)
);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS tax_code;
DROP TABLE IF EXISTS exchange_rate;
DROP TABLE IF EXISTS currency;