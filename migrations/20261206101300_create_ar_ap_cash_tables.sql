-- Migration: Create AR, AP, and Cash tables
-- Version: 20261206101300
-- Created: 2026-12-06

-- UP migration

CREATE TABLE customer (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  tax_id VARCHAR(100),
  email VARCHAR(254),
  phone VARCHAR(50),
  currency CHAR(3) REFERENCES currency(code),
  payment_term_days INTEGER NOT NULL DEFAULT 0,
  credit_limit NUMERIC(19,4) NOT NULL DEFAULT 0,
  account_id UUID REFERENCES account(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  settings JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE supplier (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  name_ar VARCHAR(255),
  tax_id VARCHAR(100),
  email VARCHAR(254),
  phone VARCHAR(50),
  currency CHAR(3) REFERENCES currency(code),
  payment_term_days INTEGER NOT NULL DEFAULT 0,
  withholding_tax_rate NUMERIC(19,4) NOT NULL DEFAULT 0,
  account_id UUID REFERENCES account(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  settings JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE ar_invoice (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  invoice_number VARCHAR(100) NOT NULL,
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL,
  paid_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  journal_id UUID REFERENCES journal_header(id),
  tax_account_id UUID REFERENCES account(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, invoice_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (total_amount >= 0),
  CHECK (paid_amount >= 0),
  CHECK (paid_amount <= total_amount)
);

CREATE TABLE ar_invoice_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES ar_invoice(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  description TEXT,
  quantity NUMERIC(19,6) NOT NULL DEFAULT 1,
  unit_price NUMERIC(19,4) NOT NULL,
  tax_code_id UUID REFERENCES tax_code(id),
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  line_total NUMERIC(19,4) NOT NULL,
  revenue_account_id UUID NOT NULL REFERENCES account(id),
  UNIQUE (invoice_id, line_number)
);

CREATE TABLE ar_receipt (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  receipt_number VARCHAR(100) NOT NULL,
  receipt_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  amount NUMERIC(19,4) NOT NULL,
  unapplied_amount NUMERIC(19,4) NOT NULL,
  payment_method VARCHAR(50) NOT NULL,
  reference VARCHAR(255),
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, receipt_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (amount > 0),
  CHECK (unapplied_amount >= 0),
  CHECK (unapplied_amount <= amount)
);

CREATE TABLE ar_receipt_allocation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES ar_receipt(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES ar_invoice(id),
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  allocated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL,
  UNIQUE (receipt_id, invoice_id)
);

CREATE TABLE ap_invoice (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES supplier(id),
  invoice_number VARCHAR(100) NOT NULL,
  supplier_reference VARCHAR(255),
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  subtotal NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_amount NUMERIC(19,4) NOT NULL,
  paid_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  journal_id UUID REFERENCES journal_header(id),
  tax_account_id UUID REFERENCES account(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, supplier_id, invoice_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (total_amount >= 0),
  CHECK (paid_amount >= 0),
  CHECK (paid_amount <= total_amount)
);

CREATE TABLE ap_invoice_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES ap_invoice(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  description TEXT,
  quantity NUMERIC(19,6) NOT NULL DEFAULT 1,
  unit_price NUMERIC(19,4) NOT NULL,
  tax_code_id UUID REFERENCES tax_code(id),
  tax_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  line_total NUMERIC(19,4) NOT NULL,
  expense_account_id UUID NOT NULL REFERENCES account(id),
  UNIQUE (invoice_id, line_number)
);

CREATE TABLE ap_payment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES supplier(id),
  payment_number VARCHAR(100) NOT NULL,
  payment_date DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  amount NUMERIC(19,4) NOT NULL,
  unapplied_amount NUMERIC(19,4) NOT NULL,
  payment_method VARCHAR(50) NOT NULL,
  reference VARCHAR(255),
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, payment_number),
  UNIQUE (legal_entity_id, idempotency_key),
  CHECK (amount > 0),
  CHECK (unapplied_amount >= 0),
  CHECK (unapplied_amount <= amount)
);

CREATE TABLE ap_payment_allocation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES ap_payment(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES ap_invoice(id),
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  allocated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL,
  UNIQUE (payment_id, invoice_id)
);

CREATE TABLE cash_account (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(255) NOT NULL,
  account_type VARCHAR(20) NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  gl_account_id UUID NOT NULL REFERENCES account(id),
  bank_name VARCHAR(255),
  iban VARCHAR(100),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, code)
);

CREATE TABLE cash_transaction (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  cash_account_id UUID NOT NULL REFERENCES cash_account(id),
  transaction_number VARCHAR(100) NOT NULL,
  transaction_date DATE NOT NULL,
  transaction_type VARCHAR(20) NOT NULL,
  amount NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  description TEXT,
  reference VARCHAR(255),
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, transaction_number),
  UNIQUE (legal_entity_id, idempotency_key)
);

CREATE TABLE bank_statement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  cash_account_id UUID NOT NULL REFERENCES cash_account(id),
  statement_date DATE NOT NULL,
  opening_balance NUMERIC(19,4) NOT NULL,
  closing_balance NUMERIC(19,4) NOT NULL,
  import_format VARCHAR(20) NOT NULL,
  source_reference VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, cash_account_id, statement_date, source_reference)
);

CREATE TABLE bank_statement_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_id UUID NOT NULL REFERENCES bank_statement(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  transaction_date DATE NOT NULL,
  description TEXT,
  reference VARCHAR(255),
  amount NUMERIC(19,4) NOT NULL,
  matched_cash_transaction_id UUID REFERENCES cash_transaction(id),
  status VARCHAR(20) NOT NULL DEFAULT 'UNMATCHED',
  UNIQUE (statement_id, line_number)
);

ALTER TABLE customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_invoice ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_invoice_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE ar_receipt_allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_invoice ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_invoice_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE ap_payment_allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_transaction ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_statement ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_statement_line ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON customer USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON supplier USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON ar_invoice USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON ar_invoice_line USING (invoice_id IN (SELECT id FROM ar_invoice WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON ar_receipt USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON ar_receipt_allocation USING (receipt_id IN (SELECT id FROM ar_receipt WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON ap_invoice USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON ap_invoice_line USING (invoice_id IN (SELECT id FROM ap_invoice WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON ap_payment USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON ap_payment_allocation USING (payment_id IN (SELECT id FROM ap_payment WHERE tenant_id = get_current_tenant_id()));
CREATE POLICY tenant_isolation ON cash_account USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON cash_transaction USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON bank_statement USING (tenant_id = get_current_tenant_id());
CREATE POLICY tenant_isolation ON bank_statement_line USING (statement_id IN (SELECT id FROM bank_statement WHERE tenant_id = get_current_tenant_id()));

CREATE POLICY entity_isolation ON customer USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON supplier USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON ar_invoice USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON ar_invoice_line USING (invoice_id IN (SELECT id FROM ar_invoice WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON ar_receipt USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON ar_receipt_allocation USING (receipt_id IN (SELECT id FROM ar_receipt WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON ap_invoice USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON ap_invoice_line USING (invoice_id IN (SELECT id FROM ap_invoice WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON ap_payment USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON ap_payment_allocation USING (payment_id IN (SELECT id FROM ap_payment WHERE legal_entity_id = get_current_entity_id()));
CREATE POLICY entity_isolation ON cash_account USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON cash_transaction USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON bank_statement USING (legal_entity_id = get_current_entity_id());
CREATE POLICY entity_isolation ON bank_statement_line USING (statement_id IN (SELECT id FROM bank_statement WHERE legal_entity_id = get_current_entity_id()));

CREATE INDEX idx_customer_entity ON customer (legal_entity_id);
CREATE INDEX idx_supplier_entity ON supplier (legal_entity_id);
CREATE INDEX idx_ar_invoice_entity_customer ON ar_invoice (legal_entity_id, customer_id);
CREATE INDEX idx_ar_invoice_status_due ON ar_invoice (status, due_date);
CREATE INDEX idx_ar_receipt_entity_customer ON ar_receipt (legal_entity_id, customer_id);
CREATE INDEX idx_ap_invoice_entity_supplier ON ap_invoice (legal_entity_id, supplier_id);
CREATE INDEX idx_ap_invoice_status_due ON ap_invoice (status, due_date);
CREATE INDEX idx_ap_payment_entity_supplier ON ap_payment (legal_entity_id, supplier_id);
CREATE INDEX idx_cash_account_entity ON cash_account (legal_entity_id);
CREATE INDEX idx_cash_transaction_account_date ON cash_transaction (cash_account_id, transaction_date);
CREATE INDEX idx_bank_statement_account ON bank_statement (cash_account_id);
CREATE INDEX idx_bank_statement_line_status ON bank_statement_line (status);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS bank_statement_line;
DROP TABLE IF EXISTS bank_statement;
DROP TABLE IF EXISTS cash_transaction;
DROP TABLE IF EXISTS cash_account;
DROP TABLE IF EXISTS ap_payment_allocation;
DROP TABLE IF EXISTS ap_payment;
DROP TABLE IF EXISTS ap_invoice_line;
DROP TABLE IF EXISTS ap_invoice;
DROP TABLE IF EXISTS ar_receipt_allocation;
DROP TABLE IF EXISTS ar_receipt;
DROP TABLE IF EXISTS ar_invoice_line;
DROP TABLE IF EXISTS ar_invoice;
DROP TABLE IF EXISTS supplier;
DROP TABLE IF EXISTS customer;
