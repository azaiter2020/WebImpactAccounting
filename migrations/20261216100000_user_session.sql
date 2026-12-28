-- UP migration
-- One row per signed-in device (identity/sessions.ts). Until now a user had a single
-- refresh token (user.refresh_token_hash), so signing in on a second device silently
-- signed the first one out, and there was no way to see or end other sessions.
--
-- A session holds the SHA-256 of its latest refresh token (each refresh rotates it) and
-- of the one before, so a refresh that raced another one from the same browser can be
-- told apart from a stolen token being replayed. Both tokens carry the session's id
-- (`sid`); the per-request access check refuses an access token whose session ended.
CREATE TABLE user_session (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  -- The company the session is signed in to now (switching company keeps the session).
  tenant_id UUID REFERENCES tenant(id) ON DELETE SET NULL,
  refresh_token_hash CHAR(64) NOT NULL,
  previous_token_hash CHAR(64),
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  mfa_verified BOOLEAN NOT NULL DEFAULT false,
  user_agent VARCHAR(300),
  ip INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  -- When it stopped working, and why.
  ended_at TIMESTAMPTZ,
  ended_reason VARCHAR(24) CHECK (ended_reason IN (
    'signed_out', 'ended_by_user', 'password_changed', 'password_reset', 'token_reused', 'too_many')),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE INDEX user_session_user ON user_session (user_id, created_at DESC);

-- Written only by the API's own connection. The tenant-scoped role may read whether a
-- session is still live (the per-request access check), nothing else.
REVOKE ALL ON user_session FROM impact_erp_app;
GRANT SELECT (id, user_id, expires_at, ended_at) ON user_session TO impact_erp_app;
SELECT enable_audit('public.user_session'::regclass);

-- Every refresh token issued before this migration stops working: sign in again.
ALTER TABLE "user" DROP COLUMN refresh_token_hash;

-- DOWN migration
-- DOWN
ALTER TABLE "user" ADD COLUMN refresh_token_hash TEXT;
DROP TABLE IF EXISTS user_session;
