-- Migration: Attachments on journals and documents
-- Version: 20261215120000
-- Created: 2026-12-15
--
-- The attachment table had no tenant or company, and its row-level policies let a row be seen
-- only when its owner_id was a legal entity or a user: an attachment on a journal or invoice
-- would have been invisible to everyone. The table has never been used (no code wrote to it).
--
-- * tenant_id and legal_entity_id, with the usual isolation policies.
-- * owner_type: the record it supports (journal, customer or supplier invoice, receipt,
--   payment, fixed asset); owner_id is that record's id (checked by the API).
-- * Permissions: document.attachment.read / create / delete. Deleting is allowed only while
--   the record is not yet posted (checked by the API): after that the file is evidence.

-- UP migration
DROP POLICY IF EXISTS tenant_isolation ON attachment;
DROP POLICY IF EXISTS entity_isolation ON attachment;

ALTER TABLE attachment ADD COLUMN tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE;
ALTER TABLE attachment ADD COLUMN legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset'));
ALTER TABLE attachment ADD CONSTRAINT attachment_size_positive CHECK (file_size > 0);
ALTER TABLE attachment ADD CONSTRAINT attachment_checksum_sha256 CHECK (checksum ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX attachment_storage_key_once ON attachment (storage_key);
CREATE INDEX idx_attachment_entity_owner ON attachment (legal_entity_id, owner_type, owner_id);

CREATE POLICY tenant_isolation ON attachment
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON attachment TO impact_erp_app;

INSERT INTO permission (module, action, description) VALUES
  ('document', 'attachment.read', 'See and download the files attached to journals and documents'),
  ('document', 'attachment.create', 'Attach files to journals and documents'),
  ('document', 'attachment.delete', 'Remove a file from a journal or document that is not yet posted')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'document' AND (
     (p.action = 'attachment.read' AND r.name IN ('tenant_admin', 'finance_director', 'chief_accountant', 'general_accountant',
        'ap_clerk', 'ar_clerk', 'cashier', 'payroll_officer', 'procurement_officer', 'sales_officer', 'executive', 'auditor', 'external_auditor'))
  OR (p.action IN ('attachment.create', 'attachment.delete') AND r.name IN ('tenant_admin', 'finance_director', 'chief_accountant',
        'general_accountant', 'ap_clerk', 'ar_clerk', 'cashier', 'payroll_officer', 'procurement_officer', 'sales_officer')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'document' AND action LIKE 'attachment.%');
DELETE FROM permission WHERE module = 'document' AND action LIKE 'attachment.%';
DROP POLICY IF EXISTS tenant_isolation ON attachment;
DROP INDEX IF EXISTS idx_attachment_entity_owner;
DROP INDEX IF EXISTS attachment_storage_key_once;
ALTER TABLE attachment DROP CONSTRAINT IF EXISTS attachment_checksum_sha256;
ALTER TABLE attachment DROP CONSTRAINT IF EXISTS attachment_size_positive;
ALTER TABLE attachment DROP CONSTRAINT IF EXISTS attachment_owner_type_known;
ALTER TABLE attachment DROP COLUMN IF EXISTS legal_entity_id;
ALTER TABLE attachment DROP COLUMN IF EXISTS tenant_id;
CREATE POLICY tenant_isolation ON attachment
  USING (owner_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()) OR owner_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id())));
CREATE POLICY entity_isolation ON attachment
  USING (owner_id IN (SELECT id FROM legal_entity WHERE id = get_current_entity_id()) OR owner_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id() AND tenant_id IN (SELECT tenant_id FROM legal_entity WHERE id = get_current_entity_id()))));
