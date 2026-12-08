-- Migration: Password reset by a tenant administrator
-- Version: 20261208170000
-- Created: 2026-12-08
--
-- POST /users/:id/password-reset sets a temporary password (given, or generated
-- and shown once). The user must then choose their own: while
-- password_change_required is set, their access token carries pwd_change and
-- the API answers only /me, /me/password and /logout (middleware/auth.ts).
-- Permission identity.user.reset_password: tenant admins only.

-- UP migration
ALTER TABLE "user" ADD COLUMN password_change_required BOOLEAN NOT NULL DEFAULT false;

INSERT INTO permission (module, action, description) VALUES
  ('identity', 'user.reset_password', 'Reset another user''s password to a temporary one')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'identity' AND p.action = 'user.reset_password'
WHERE r.name = 'tenant_admin' AND r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'identity' AND action = 'user.reset_password');
DELETE FROM permission WHERE module = 'identity' AND action = 'user.reset_password';
ALTER TABLE "user" DROP COLUMN IF EXISTS password_change_required;
