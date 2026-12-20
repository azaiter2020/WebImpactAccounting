-- Migration: Payment reminders for overdue customer invoices
-- Version: 20261221130000
-- Created: 2026-12-21
--
-- A payment reminder is a letter asking a customer to pay invoices past due.
-- Recording one keeps what it said: the date, its level and the overdue
-- invoices with what was open on each then, so it prints the same later.
--
-- * Level 1 is a first reminder, 2 a second, 3 a final notice. The next level
--   is one above the customer's last reminder while any invoice in that
--   reminder is still open; otherwise it starts again at 1 (API decides).
-- * One reminder per customer per day.
-- * Permission ar.reminder.send (record a reminder) for tenant_admin and
--   ar_clerk; seeing reminders needs ar.invoice.read.

-- UP migration

CREATE TABLE ar_payment_reminder (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customer(id),
  reminder_date DATE NOT NULL,
  level SMALLINT NOT NULL CONSTRAINT ar_payment_reminder_level CHECK (level BETWEEN 1 AND 3),
  -- [{ invoiceId, invoiceNumber, invoiceDate, dueDate, currency, total, open, daysOverdue }]
  invoices JSONB NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ar_payment_reminder_once_a_day UNIQUE (customer_id, reminder_date),
  CONSTRAINT ar_payment_reminder_has_invoices CHECK (jsonb_typeof(invoices) = 'array' AND jsonb_array_length(invoices) > 0)
);
CREATE INDEX idx_ar_payment_reminder_entity ON ar_payment_reminder (legal_entity_id, reminder_date DESC);
ALTER TABLE ar_payment_reminder ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ar_payment_reminder
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON ar_payment_reminder USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.ar_payment_reminder'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'reminder.send', 'Record payment reminders to customers with overdue invoices')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ar' AND p.action = 'reminder.send'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'ar_clerk')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'reminder.send');
DELETE FROM permission WHERE module = 'ar' AND action = 'reminder.send';
DROP TABLE IF EXISTS ar_payment_reminder;
