-- UP
-- Numbering series for the documents a company issues to customers: a prefix, the next number and how
-- many digits it is written with. A customer invoice or credit note saved without a number takes the
-- next free one of its series (numbers already used are skipped). Typed numbers still work.
CREATE TABLE document_series (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  document_type VARCHAR(30) NOT NULL,
  prefix VARCHAR(30) NOT NULL DEFAULT '',
  next_number BIGINT NOT NULL,
  digits SMALLINT NOT NULL DEFAULT 6,
  updated_by UUID NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT document_series_one UNIQUE (legal_entity_id, document_type),
  CONSTRAINT document_series_type CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE')),
  CONSTRAINT document_series_next CHECK (next_number >= 1 AND next_number < 1000000000000),
  CONSTRAINT document_series_digits CHECK (digits BETWEEN 1 AND 12)
);
ALTER TABLE document_series ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_series
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON document_series USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.document_series'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('ar', 'series.manage', 'Set how customer invoices and credit notes are numbered')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'ar' AND p.action = 'series.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant')
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'ar' AND action = 'series.manage');
DELETE FROM permission WHERE module = 'ar' AND action = 'series.manage';
DROP TABLE IF EXISTS document_series;
