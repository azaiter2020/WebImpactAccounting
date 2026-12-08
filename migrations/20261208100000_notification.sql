-- Migration: In-app notifications
-- Version: 20261208100000
-- Created: 2026-12-08
--
-- A notification is a message to one user in one tenant, shown in the app.
-- dedupe_key makes producers idempotent: a job that runs again updates the
-- user's existing notification for the same thing instead of adding another.
-- The first producer is the period close reminder (dedupe_key
-- 'period-close:<periodId>'). Email delivery is not part of this table yet.
-- Like every business table it is in the audit trail.

-- UP migration
CREATE TABLE notification (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  legal_entity_id UUID REFERENCES legal_entity(id) ON DELETE CASCADE,
  kind VARCHAR(50) NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',
  dedupe_key VARCHAR(255) NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, dedupe_key)
);

CREATE INDEX idx_notification_user ON notification (tenant_id, user_id, updated_at DESC);

ALTER TABLE notification ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON notification TO impact_erp_app;
SELECT enable_audit('public.notification'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS notification;
