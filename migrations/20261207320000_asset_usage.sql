-- Migration: Units-of-production depreciation
-- Version: 20261207320000
-- Created: 2026-12-07
--
-- An asset in a UNITS_OF_PRODUCTION category has the units it is expected to
-- produce over its life (fixed_asset.total_units), and its usage is recorded
-- per period (asset_usage). A run charges (cost - residual) x units to date /
-- total units, less what has been charged. A period's usage can be changed
-- until that period has been depreciated.

-- UP migration
ALTER TABLE fixed_asset ADD COLUMN total_units NUMERIC(19,4);
ALTER TABLE fixed_asset ADD CONSTRAINT fixed_asset_total_units_check CHECK (total_units IS NULL OR total_units > 0);

CREATE TABLE asset_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_asset(id) ON DELETE CASCADE,
  period_id UUID NOT NULL REFERENCES period(id) ON DELETE CASCADE,
  units NUMERIC(19,4) NOT NULL CHECK (units >= 0),
  note TEXT,
  recorded_by UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (asset_id, period_id)
);

CREATE INDEX idx_asset_usage_entity ON asset_usage (legal_entity_id);

ALTER TABLE asset_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_usage
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON asset_usage TO impact_erp_app;
SELECT enable_audit('public.asset_usage'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('assets', 'usage.record', 'Record fixed asset usage (units of production)')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'assets' AND p.action = 'usage.record'
WHERE r.is_system = true AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'assets' AND action = 'usage.record');
DELETE FROM permission WHERE module = 'assets' AND action = 'usage.record';
DROP TABLE IF EXISTS asset_usage;
ALTER TABLE fixed_asset DROP CONSTRAINT IF EXISTS fixed_asset_total_units_check;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS total_units;
