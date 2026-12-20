-- Migration: Recurring journals
-- Version: 20261220190000
-- Created: 2026-12-20
--
-- A recurring journal is a template of a manual journal (its lines, currency and
-- description) with a schedule: every month, quarter or year on a day of the
-- month, from a first date, optionally until a last one. On each date a DRAFT
-- manual journal is made from it, prepared by the template's owner (the person
-- who last saved it), and goes through submit, approve and post like any other:
-- someone else approves it. It passes the same checks as a journal typed in; if
-- it cannot be made (a closed period, an account blocked), the template is
-- paused with the reason until someone fixes it and resumes it.
--
-- * recurring_journal: the template, its schedule and the next date due.
-- * recurring_journal_occurrence: each date it was due, and the journal made
--   then or why not (once per date).
-- * journal_header.document_reference names the template on journals made from it.
-- * Permission accounting.recurring.manage (create, change, pause, resume, make
--   the next journal now) for the roles that prepare journals; reading templates
--   needs accounting.journal.read.

-- UP migration

CREATE TABLE recurring_journal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  frequency VARCHAR(20) NOT NULL CONSTRAINT recurring_journal_frequency_known CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'YEARLY')),
  -- 1-31; a month without that day uses its last day.
  day_of_month SMALLINT NOT NULL CONSTRAINT recurring_journal_day_known CHECK (day_of_month BETWEEN 1 AND 31),
  start_date DATE NOT NULL,
  end_date DATE,
  next_date DATE,
  -- The journal as the journal form sends it, less the dates and idempotency key.
  template JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CONSTRAINT recurring_journal_status_known CHECK (status IN ('ACTIVE', 'PAUSED', 'ENDED')),
  last_error JSONB,
  owner_id UUID NOT NULL REFERENCES "user"(id),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT recurring_journal_code_unique UNIQUE (legal_entity_id, code),
  CONSTRAINT recurring_journal_dates CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT recurring_journal_next CHECK ((status = 'ENDED') = (next_date IS NULL))
);
CREATE INDEX idx_recurring_journal_due ON recurring_journal (next_date) WHERE status = 'ACTIVE';
ALTER TABLE recurring_journal ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_journal
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON recurring_journal USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.recurring_journal'::regclass);

CREATE TABLE recurring_journal_occurrence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  recurring_journal_id UUID NOT NULL REFERENCES recurring_journal(id) ON DELETE CASCADE,
  occurrence_date DATE NOT NULL,
  journal_id UUID REFERENCES journal_header(id),
  outcome VARCHAR(20) NOT NULL CONSTRAINT recurring_occurrence_outcome_known CHECK (outcome IN ('CREATED', 'FAILED')),
  error JSONB,
  made_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT recurring_occurrence_journal CHECK ((outcome = 'CREATED') = (journal_id IS NOT NULL))
);
-- One journal per template and date; failed attempts may be tried again.
CREATE UNIQUE INDEX recurring_occurrence_once ON recurring_journal_occurrence (recurring_journal_id, occurrence_date) WHERE outcome = 'CREATED';
CREATE INDEX idx_recurring_occurrence_template ON recurring_journal_occurrence (recurring_journal_id, occurrence_date DESC);
ALTER TABLE recurring_journal_occurrence ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recurring_journal_occurrence
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
SELECT enable_audit('public.recurring_journal_occurrence'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('accounting', 'recurring.manage', 'Create, change, pause and resume recurring journals, and make the next journal now')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'accounting' AND p.action = 'recurring.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'general_accountant')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'accounting' AND action = 'recurring.manage');
DELETE FROM permission WHERE module = 'accounting' AND action = 'recurring.manage';
DROP TABLE IF EXISTS recurring_journal_occurrence;
DROP TABLE IF EXISTS recurring_journal;
