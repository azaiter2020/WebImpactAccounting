-- Migration: Email delivery for notifications (period close reminders first)
-- Version: 20261208180000
-- Created: 2026-12-08
--
-- email_message is an outbox: the reminder job adds a row per email in the same
-- transaction as the in-app notification, and the email_delivery worker sends
-- the pending ones (services/email.ts), retrying with back-off and giving up
-- after a few attempts. An email whose notification is gone by then (the period
-- was closed) is cancelled instead of sent.
--
-- notification.emailed_at: when the notification was last emailed. A reminder is
-- emailed when it is created, then again at most weekly while it stays unread.

-- UP migration
ALTER TABLE notification ADD COLUMN emailed_at TIMESTAMPTZ;

CREATE TABLE email_message (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  -- SET NULL: the email is cancelled when its notification no longer exists.
  notification_id UUID REFERENCES notification(id) ON DELETE SET NULL,
  kind VARCHAR(50) NOT NULL,
  to_address VARCHAR(255) NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'CANCELLED')),
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  -- How it went out: 'smtp', or 'log' in development (written to the log, not sent).
  delivered_via VARCHAR(20),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_message_due ON email_message (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX idx_email_message_tenant ON email_message (tenant_id, created_at DESC);

ALTER TABLE email_message ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON email_message
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON email_message TO impact_erp_app;
SELECT enable_audit('public.email_message'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS email_message;
ALTER TABLE notification DROP COLUMN IF EXISTS emailed_at;
