-- Migration: Platform operators load the shared exchange rates
-- Version: 20261208210000
-- Created: 2026-12-08
--
-- Shared rates (exchange_rate.tenant_id NULL, migration 20261208200000) are
-- market data every company reads and none can change. They are loaded by
-- platform operators through /api/v1/platform/exchange-rates, which writes on
-- the owner connection: the app role cannot insert a row without a tenant.

-- UP migration
INSERT INTO permission (module, action, description) VALUES
  ('platform', 'exchangerate.manage', 'Load and delete the shared exchange rates')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'platform' AND p.action = 'exchangerate.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name = 'platform_operator'
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'platform' AND action = 'exchangerate.manage');
DELETE FROM permission WHERE module = 'platform' AND action = 'exchangerate.manage';
