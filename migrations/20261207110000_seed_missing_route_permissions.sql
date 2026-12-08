-- Migration: Seed permissions that API routes require but the seed never created
-- Version: 20261207110000
-- Created: 2026-12-07
--
-- Without these rows only platform_operator (which bypasses permission checks)
-- could list accounts or periods, read the audit log, or read tenants.
-- They are granted to the system roles the same way 20261206101100 grants the
-- rest of the catalogue.

-- UP migration
INSERT INTO permission (module, action, description) VALUES
  ('accounting', 'coa.read', 'Read chart of accounts'),
  ('audit', 'read', 'Read audit events'),
  ('audit', 'export', 'Export audit events'),
  ('organization', 'period.read', 'Read fiscal periods'),
  ('platform', 'tenant.read', 'Read tenants')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON (p.module, p.action) IN (
  ('accounting', 'coa.read'),
  ('audit', 'read'),
  ('audit', 'export'),
  ('organization', 'period.read'),
  ('platform', 'tenant.read')
)
WHERE r.is_system = true
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission
WHERE permission_id IN (
  SELECT id FROM permission WHERE (module, action) IN (
    ('accounting', 'coa.read'),
    ('audit', 'read'),
    ('audit', 'export'),
    ('organization', 'period.read'),
    ('platform', 'tenant.read')
  )
);
DELETE FROM permission WHERE (module, action) IN (
  ('accounting', 'coa.read'),
  ('audit', 'read'),
  ('audit', 'export'),
  ('organization', 'period.read'),
  ('platform', 'tenant.read')
);
