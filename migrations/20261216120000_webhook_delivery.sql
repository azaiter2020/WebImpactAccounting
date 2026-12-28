-- UP migration
-- Webhooks that actually deliver (modules/consolidation-reporting-integrations/webhooks.ts).
-- Until now a subscription could be saved, but nothing turned outbox events into
-- deliveries, and the worker would have posted to any address, unsigned.
--
-- A subscription gets its own signing secret, made by the server and shown once (kept
-- here like an authenticator secret; the audit trail redacts it by name). Each outbox
-- event becomes at most one delivery per matching subscription. A subscription that
-- keeps failing is switched off, with the reason.
ALTER TABLE webhook_subscription
  ALTER COLUMN secret_reference DROP NOT NULL,
  ADD COLUMN signing_secret TEXT,
  ADD COLUMN description VARCHAR(200),
  ADD COLUMN created_by UUID REFERENCES "user"(id) ON DELETE SET NULL,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN disabled_reason TEXT;
-- Subscriptions saved before had no secret: they stay off until one is made for them.
UPDATE webhook_subscription SET is_active = false, status = 'DISABLED',
  disabled_reason = 'Saved before webhooks were signed: make a signing secret, then switch it on'
  WHERE signing_secret IS NULL;
ALTER TABLE webhook_subscription
  ADD CONSTRAINT webhook_subscription_active_signed CHECK (NOT is_active OR signing_secret IS NOT NULL);

ALTER TABLE webhook_delivery
  ADD COLUMN outbox_event_id UUID REFERENCES outbox_event(id) ON DELETE SET NULL,
  ADD COLUMN response_ms INTEGER,
  ADD COLUMN claimed_until TIMESTAMPTZ;
ALTER TABLE webhook_delivery ALTER COLUMN next_attempt_at SET DEFAULT now();
UPDATE webhook_delivery SET next_attempt_at = created_at WHERE next_attempt_at IS NULL;
ALTER TABLE webhook_delivery ALTER COLUMN next_attempt_at SET NOT NULL;
ALTER TABLE webhook_delivery ADD CONSTRAINT webhook_delivery_status
  CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED', 'CANCELLED'));
CREATE UNIQUE INDEX webhook_delivery_once ON webhook_delivery (subscription_id, outbox_event_id) WHERE outbox_event_id IS NOT NULL;
CREATE INDEX webhook_delivery_subscription ON webhook_delivery (subscription_id, created_at DESC);

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS webhook_delivery_subscription;
DROP INDEX IF EXISTS webhook_delivery_once;
ALTER TABLE webhook_delivery DROP CONSTRAINT IF EXISTS webhook_delivery_status;
ALTER TABLE webhook_delivery ALTER COLUMN next_attempt_at DROP NOT NULL;
ALTER TABLE webhook_delivery ALTER COLUMN next_attempt_at DROP DEFAULT;
ALTER TABLE webhook_delivery DROP COLUMN IF EXISTS claimed_until, DROP COLUMN IF EXISTS response_ms, DROP COLUMN IF EXISTS outbox_event_id;
ALTER TABLE webhook_subscription DROP CONSTRAINT IF EXISTS webhook_subscription_active_signed;
UPDATE webhook_subscription SET secret_reference = COALESCE(secret_reference, 'none');
ALTER TABLE webhook_subscription
  DROP COLUMN IF EXISTS disabled_reason, DROP COLUMN IF EXISTS consecutive_failures, DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS created_by, DROP COLUMN IF EXISTS description, DROP COLUMN IF EXISTS signing_secret,
  ALTER COLUMN secret_reference SET NOT NULL;
