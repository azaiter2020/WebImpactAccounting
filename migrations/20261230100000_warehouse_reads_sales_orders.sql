-- UP
-- The warehouse operator delivers and takes back goods, but could not see the sales orders they are for:
-- the lists of lines to deliver and to return need sales.order.read. They already read purchase orders.
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'sales' AND p.action = 'order.read'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name = 'warehouse_operator'
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission
WHERE permission_id IN (SELECT id FROM permission WHERE module = 'sales' AND action = 'order.read')
  AND role_id IN (SELECT id FROM role WHERE is_system AND tenant_id IS NULL AND name = 'warehouse_operator');
