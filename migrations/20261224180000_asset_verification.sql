-- UP
-- Asset counts (physical verification): a sheet for a day, for one branch or the whole company,
-- listing every asset not disposed of that should be there (placed at the branch that day, or
-- any) with where it was placed and who held it. The counter marks each FOUND, MISSING or
-- DAMAGED, with a note; someone who neither made nor last filled in the sheet completes it.
-- Nothing is posted: missing or damaged assets are followed up by disposal or impairment.
--
-- Permissions: assets.verification.manage (make, fill in, cancel a sheet): tenant_admin,
-- general_accountant. assets.verification.complete: tenant_admin, chief_accountant.

CREATE TABLE asset_verification (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  verification_number VARCHAR(50) NOT NULL,
  verification_date DATE NOT NULL,
  branch_id UUID REFERENCES branch(id),
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT' CONSTRAINT asset_verification_status CHECK (status IN ('DRAFT', 'COMPLETED', 'CANCELLED')),
  note TEXT,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  counted_by UUID REFERENCES "user"(id),
  counted_at TIMESTAMPTZ,
  completed_by UUID REFERENCES "user"(id),
  completed_at TIMESTAMPTZ,
  CONSTRAINT asset_verification_number_key UNIQUE (legal_entity_id, verification_number),
  CONSTRAINT asset_verification_key UNIQUE (legal_entity_id, idempotency_key),
  CONSTRAINT asset_verification_completed CHECK ((status = 'COMPLETED') = (completed_by IS NOT NULL)),
  CONSTRAINT asset_verification_by_other CHECK (completed_by IS NULL OR (completed_by <> created_by AND completed_by IS DISTINCT FROM counted_by))
);
CREATE INDEX idx_asset_verification_entity ON asset_verification (legal_entity_id, verification_date DESC);
ALTER TABLE asset_verification ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_verification
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON asset_verification USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.asset_verification'::regclass);

CREATE TABLE asset_verification_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  verification_id UUID NOT NULL REFERENCES asset_verification(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  asset_id UUID NOT NULL REFERENCES fixed_asset(id) ON DELETE CASCADE,
  expected_branch_id UUID REFERENCES branch(id),
  expected_custodian_id UUID REFERENCES payroll_employee(id),
  result VARCHAR(10) CONSTRAINT asset_verification_line_result CHECK (result IN ('FOUND', 'MISSING', 'DAMAGED')),
  note VARCHAR(500),
  CONSTRAINT asset_verification_line_asset UNIQUE (verification_id, asset_id),
  CONSTRAINT asset_verification_line_number UNIQUE (verification_id, line_number)
);
ALTER TABLE asset_verification_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_verification_line
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON asset_verification_line USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.asset_verification_line'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('assets', 'verification.manage', 'Make asset count sheets and mark each asset found, missing or damaged'),
  ('assets', 'verification.complete', 'Complete asset count sheets someone else made and filled in')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
JOIN permission p ON p.module = 'assets' AND (
  (p.action = 'verification.manage' AND r.name IN ('tenant_admin', 'general_accountant')) OR
  (p.action = 'verification.complete' AND r.name IN ('tenant_admin', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'assets' AND action IN ('verification.manage', 'verification.complete'));
DELETE FROM permission WHERE module = 'assets' AND action IN ('verification.manage', 'verification.complete');
DROP TABLE IF EXISTS asset_verification_line;
DROP TABLE IF EXISTS asset_verification;
