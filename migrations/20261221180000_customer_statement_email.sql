-- Migration: Customer statements emailed to the customer
-- Version: 20261221180000
-- Created: 2026-12-21
--
-- A customer's statement of account for a period, in one currency, may be
-- emailed to the customer's address in English or Arabic, through the
-- email_message outbox as kind 'customer_statement', by someone who sends
-- payment reminders (ar.reminder.send). Each statement emailed is recorded:
-- the period, currency, closing balance it showed, to whom, by whom, when and
-- in which language.

-- UP migration
-- UP

CREATE TABLE ar_statement_email (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  closing_balance NUMERIC(19,4) NOT NULL,
  language CHAR(2) NOT NULL CONSTRAINT ar_statement_email_language CHECK (language IN ('en', 'ar')),
  email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  emailed_to VARCHAR(254) NOT NULL,
  emailed_by UUID NOT NULL REFERENCES "user"(id),
  emailed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ar_statement_email_period CHECK (period_from <= period_to)
);
CREATE INDEX idx_ar_statement_email_customer ON ar_statement_email (customer_id, emailed_at DESC);
ALTER TABLE ar_statement_email ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ar_statement_email
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON ar_statement_email USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.ar_statement_email'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS ar_statement_email;
