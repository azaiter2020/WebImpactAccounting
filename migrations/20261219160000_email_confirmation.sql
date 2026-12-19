-- UP migration
-- Confirming an email address (identity/email-confirmation.ts): a signed-in person asks
-- for a link to their address; opening it marks the address confirmed (user.email_verified).
-- Choosing a password from an invitation or reset link confirms it too: that link also
-- went to the address. Only the token's SHA-256 is kept; a link works once, for a day,
-- and only while the address is still the one it was sent to. Kept apart from
-- password_reset_request so a confirmation link can never set a password.
-- Read and written only by the API's own connection, never the tenant-scoped app role.
CREATE TABLE email_confirmation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  email VARCHAR(255) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  ended_reason VARCHAR(16) CHECK (ended_reason IN ('used', 'superseded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE INDEX email_confirmation_user ON email_confirmation (user_id, created_at DESC);
REVOKE ALL ON email_confirmation FROM impact_erp_app;
SELECT enable_audit('public.email_confirmation'::regclass);

-- The confirmation email's text holds the link: keep it out of the audit trail.
CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' IN ('password_reset', 'user_invitation', 'email_confirmation'))
           OR (key = 'attachments' AND state ? 'to_address' AND value <> 'null'::jsonb)
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;

-- DOWN migration
-- DOWN
CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' IN ('password_reset', 'user_invitation'))
           OR (key = 'attachments' AND state ? 'to_address' AND value <> 'null'::jsonb)
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;
DROP TABLE IF EXISTS email_confirmation;
