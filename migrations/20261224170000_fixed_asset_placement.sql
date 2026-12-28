-- UP
-- Where a fixed asset sits and who looks after it: its branch, department and cost centre, and the
-- employee holding it (custodian). Each move is a row from its effective date; the latest row on or
-- before a day is where the asset was that day. Depreciation tags its journal lines with the
-- placement in force on the run date, so the charge lands on that branch, department and cost centre.
-- An asset with no row posts untagged, as before. Moves are never backdated past the last move or
-- past depreciation already charged for the asset.
CREATE TABLE fixed_asset_placement (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_asset(id) ON DELETE CASCADE,
  effective_date DATE NOT NULL,
  branch_id UUID REFERENCES branch(id),
  department_id UUID REFERENCES department(id),
  cost_center_id UUID REFERENCES cost_center(id),
  custodian_id UUID REFERENCES payroll_employee(id),
  note VARCHAR(500),
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fixed_asset_placement_one_a_day UNIQUE (asset_id, effective_date)
);
CREATE INDEX idx_fixed_asset_placement_asset ON fixed_asset_placement (asset_id, effective_date DESC);
ALTER TABLE fixed_asset_placement ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fixed_asset_placement
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON fixed_asset_placement USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.fixed_asset_placement'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('assets', 'asset.transfer', 'Place a fixed asset in a branch, department or cost centre, or with a custodian')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT rp.role_id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', rp.role_id, NOW()
FROM role_permission rp
JOIN role r ON r.id = rp.role_id AND r.is_system AND r.tenant_id IS NULL
JOIN permission c ON c.id = rp.permission_id AND c.module = 'assets' AND c.action = 'asset.create'
JOIN permission p ON p.module = 'assets' AND p.action = 'asset.transfer'
ON CONFLICT DO NOTHING;

-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'assets' AND action = 'asset.transfer');
DELETE FROM permission WHERE module = 'assets' AND action = 'asset.transfer';
DROP TABLE IF EXISTS fixed_asset_placement;
