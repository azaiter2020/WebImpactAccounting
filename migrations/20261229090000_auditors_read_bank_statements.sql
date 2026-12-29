-- UP
-- Auditors can open the bank statements and the files on them, but not enter, match, book or remove
-- anything. Opening one needed accounting.reconcile, which also allows all of that.
INSERT INTO permission (module, action, description) VALUES
  ('cash', 'statement.read', 'Open bank statements and their reconciliation, without changing them')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'cash' AND p.action = 'statement.read'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('auditor', 'external_auditor')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'cash' AND action = 'statement.read');
DELETE FROM permission WHERE module = 'cash' AND action = 'statement.read';
