-- UP migration
-- A user added without a password is emailed an invitation: a link to choose one
-- (identity/password-reset-link.ts), kept with the reset links and working the same
-- way, but for seven days. `purpose` tells them apart.
ALTER TABLE password_reset_request
  ADD COLUMN purpose VARCHAR(10) NOT NULL DEFAULT 'reset' CHECK (purpose IN ('reset', 'invite'));

-- The invitation's text holds the link too: keep it out of the audit trail.
CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' IN ('password_reset', 'user_invitation'))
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
           OR (key = 'body_text' AND state ->> 'kind' = 'password_reset')
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;
ALTER TABLE password_reset_request DROP COLUMN IF EXISTS purpose;
