-- UP migration
-- "Forgot your password?": a person asks for a reset link by email and chooses a new
-- password with it (identity/password-reset-link.ts). The link carries a random token;
-- only its SHA-256 is kept here. A token works once, for 30 minutes, and asking again
-- supersedes the earlier ones. Read and written only by the API's own connection
-- (the person is not signed in), never by the tenant-scoped app role.
CREATE TABLE password_reset_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  -- When it stopped working, and why: used, or superseded by a newer request.
  ended_at TIMESTAMPTZ,
  ended_reason VARCHAR(16) CHECK (ended_reason IN ('used', 'superseded')),
  requested_ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE INDEX password_reset_request_user ON password_reset_request (user_id, created_at DESC);
REVOKE ALL ON password_reset_request FROM impact_erp_app;
SELECT enable_audit('public.password_reset_request'::regclass);

-- The reset email's text holds the link: keep it out of the audit trail, like other secrets.
CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' = 'password_reset')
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
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;
DROP TABLE IF EXISTS password_reset_request;
