-- UP migration
-- WebAuthn (security keys, passkeys) as a second sign-in factor: each registration
-- or sign-in asks the authenticator to sign a fresh random challenge. The server
-- keeps the challenges it issued here, for five minutes, and deletes each one
-- when it is used, so a signed answer can't be replayed. The keys themselves are
-- kept with the user's other methods in "user".mfa_methods (public keys only).
-- Read and written only by the API's own connection (identity module), never by
-- the tenant-scoped app role, so no grant to impact_erp_app.
CREATE TABLE webauthn_challenge (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  purpose VARCHAR(16) NOT NULL CHECK (purpose IN ('register', 'login')),
  challenge VARCHAR(128) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webauthn_challenge_user ON webauthn_challenge (user_id, purpose, challenge);
REVOKE ALL ON webauthn_challenge FROM impact_erp_app;
-- Like every table it is in the audit trail (sign-ins with a key show as a challenge issued and taken).
SELECT enable_audit('public.webauthn_challenge'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS webauthn_challenge;
