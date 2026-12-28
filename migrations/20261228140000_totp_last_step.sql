-- UP
-- The 30-second step of the last authenticator code this user used: each code works once.
ALTER TABLE "user" ADD COLUMN totp_last_step BIGINT;

-- DOWN
ALTER TABLE "user" DROP COLUMN IF EXISTS totp_last_step;
