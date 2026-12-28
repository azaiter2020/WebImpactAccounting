-- Migration: Permissions to see the company's sent emails and retry failed ones
-- Version: 20261221200000
-- Created: 2026-12-21
--
-- The email outbox (email_message) holds every email the system sends for a
-- company: invoices, statements, receipts, reminders, payment advice,
-- invitations, notifications. An administrator can now see what went, what is
-- waiting and what failed, and send a failed one again.
--
-- * notification.email.read: the list (who, to whom, subject, status, error),
--   never the text. tenant_admin and the auditors.
-- * notification.email.retry: send a failed email again. tenant_admin only.

-- UP migration
-- UP
INSERT INTO permission (module, action, description) VALUES
  ('notification', 'email.read', 'See the emails sent for the company and whether they arrived'),
  ('notification', 'email.retry', 'Send a failed email again')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'notification' AND p.action = 'email.read'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'auditor', 'external_auditor')
ON CONFLICT DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'notification' AND p.action = 'email.retry'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name = 'tenant_admin'
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'notification' AND action IN ('email.read', 'email.retry'));
DELETE FROM permission WHERE module = 'notification' AND action IN ('email.read', 'email.retry');
