-- Migration: Recurring customer invoices
-- Version: 20261221090000
-- Created: 2026-12-21
--
-- A recurring invoice is a template of a customer invoice (customer, currency,
-- lines, receivable and tax accounts, days until due) with a schedule: every
-- month, quarter or year on a day of the month, from a first date, optionally
-- until a last one. On each date a DRAFT customer invoice is made from it,
-- numbered <code>-<date>, prepared by the template's owner (the person who last
-- saved it); someone else posts it, as any invoice. It passes the checks of an
-- invoice typed in. A foreign-currency invoice is made without a rate: the
-- approver states it when posting (no rate is looked up, PD-005). If it cannot
-- be made (customer inactive, account or tax code no longer usable, number
-- taken), the template is paused with the reason until someone resumes it.
--
-- * recurring_invoice: the template, its schedule and the next date due.
-- * recurring_invoice_occurrence: each date it was due, and the invoice made
--   then or why not (once per date).
-- * Permission ar.recurring.manage (create, change, pause, resume, make the next
--   invoice now) for the roles that prepare customer invoices; reading templates
--   needs ar.invoice.read.

-- UP migration

CREATE TABLE recurring_invoice (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  customer_id UUID NOT NULL REFERENCES customer(id),
  frequency VARCHAR(20) NOT NULL CONSTRAINT recurring_invoice_frequency_known CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'YEARLY')),
  -- 1-31; a month without that day uses its last day.
  day_of_month SMALLINT NOT NULL CONSTRAINT recurring_invoice_day_known CHECK (day_of_month BETWEEN 1 AND 31),
  -- The invoice is due this many days after its date.
  due_days SMALLINT NOT NULL DEFAULT 0 CONSTRAINT recurring_invoice_due_days CHECK (due_days BETWEEN 0 AND 3650),
  start_date DATE NOT NULL,
  end_date DATE,
  next_date DATE,
  -- The invoice as the invoice form sends it, less the customer, number, dates, rate and idempotency key.
  template JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CONSTRAINT recurring_invoice_status_known CHECK (status IN ('ACTIVE', 'PAUSED', 'ENDED')),
  last_error JSONB,
  owner_id UUID NOT NULL REFERENCES "user"(id),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT recurring_invoice_code_unique UNIQUE (legal_entity_id, code),
  CONSTRAINT recurring_invoice_dates CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT recurring_invoice_next CHECK ((status = 'ENDED') = (next_date IS NULL))
);
CREATE INDEX idx_recurring_invoice_due ON recurring_invoice (next_date) WHERE status = 'ACTIVE';
CREATE INDEX idx_recurring_invoice_customer ON recurring_invoice (customer_id);
ALTER TABLE recurring_invoice ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_invoice
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON recurring_invoice USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.recurring_invoice'::regclass);

CREATE TABLE recurring_invoice_occurrence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  recurring_invoice_id UUID NOT NULL REFERENCES recurring_invoice(id) ON DELETE CASCADE,
  occurrence_date DATE NOT NULL,
  -- No foreign key: a draft invoice may be deleted; the occurrence still says it was made.
  invoice_id UUID,
  invoice_number VARCHAR(100),
  outcome VARCHAR(20) NOT NULL CONSTRAINT recurring_invoice_occurrence_outcome_known CHECK (outcome IN ('CREATED', 'FAILED')),
  error JSONB,
  made_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT recurring_invoice_occurrence_invoice CHECK ((outcome = 'CREATED') = (invoice_id IS NOT NULL))
);
-- One invoice per template and date; failed attempts may be tried again.
CREATE UNIQUE INDEX recurring_invoice_occurrence_once ON recurring_invoice_occurrence (recurring_invoice_id, occurrence_date) WHERE outcome = 'CREATED';
CREATE INDEX idx_recurring_invoice_occurrence_template ON recurring_invoice_occurrence (recurring_invoice_id, occurrence_date DESC);
ALTER TABLE recurring_invoice_occurrence ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_invoice_occurrence
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.recurring_invoice_occurrence'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'recurring.manage', 'Create, change, pause and resume recurring customer invoices, and make the next invoice now')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ar' AND p.action = 'recurring.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'ar_clerk')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'recurring.manage');
DELETE FROM permission WHERE module = 'ar' AND action = 'recurring.manage';
DROP TABLE IF EXISTS recurring_invoice_occurrence;
DROP TABLE IF EXISTS recurring_invoice;
