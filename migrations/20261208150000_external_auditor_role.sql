-- Migration: External auditor system role
-- Version: 20261208150000
-- Created: 2026-12-08
--
-- Unlocking a LOCKED period needs the approval of the CFO and of the external
-- auditor (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7.3). 20261208140000 gave
-- the external-auditor capacity to no role: the auditor role must stay
-- read-only, and a tenant admin must not stand in for the external auditor.
--
-- external_auditor holds exactly what the auditor role holds (reads and
-- evidence export) plus that one approval. It is assigned only through
-- /external-auditors, which requires an end date and keeps the external
-- auditor independent (no other role in the tenant).

-- UP migration
INSERT INTO role (id, tenant_id, name, description, is_system) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015', NULL, 'external_auditor',
   'External auditor: read-only, may approve unlocking a locked period', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015'::uuid, rp.permission_id, 'GLOBAL', '00000000-0000-0000-0000-000000000000'::uuid,
       'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015'::uuid, NOW()
FROM role_permission rp JOIN role r ON r.id = rp.role_id
WHERE r.name = 'auditor' AND r.is_system AND r.tenant_id IS NULL
UNION
SELECT 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015'::uuid, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000'::uuid,
       'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015'::uuid, NOW()
FROM permission p WHERE p.module = 'organization' AND p.action = 'period.reopen_approve_external_auditor'
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_assignment WHERE role_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015';
DELETE FROM role_permission WHERE role_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015';
DELETE FROM role WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015';
