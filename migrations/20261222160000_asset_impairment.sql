-- Migration: Fixed asset impairment
-- Version: 20261222160000
-- Created: 2026-12-22
--
-- An asset whose recoverable amount has fallen below its book value is written
-- down (IAS 36): one posted journal, Dr the category's impairment loss account
-- (its depreciation expense account when it has none), Cr its accumulated
-- depreciation account. Each impairment is kept in asset_impairment.
--
-- fixed_asset.accumulated_impairment is the total written down; the book value
-- is cost less accumulated depreciation less accumulated impairment. After an
-- impairment the asset's remaining book value (less its residual) is spread
-- over what is left of its life: the asset keeps where its depreciation was
-- rebased (rebase_accumulated: accumulated depreciation then; rebase_months:
-- months in service then; rebase_units: units used then), and later runs
-- depreciate from there.
--
-- Permission assets.asset.impair for the roles that dispose of assets.

-- UP migration
-- UP

ALTER TABLE asset_category ADD COLUMN impairment_account_id UUID REFERENCES account(id);

ALTER TABLE fixed_asset
  ADD COLUMN accumulated_impairment NUMERIC(19,4) NOT NULL DEFAULT 0 CONSTRAINT fixed_asset_impairment_not_negative CHECK (accumulated_impairment >= 0),
  ADD COLUMN rebase_accumulated NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN rebase_months INTEGER NOT NULL DEFAULT 0 CONSTRAINT fixed_asset_rebase_months CHECK (rebase_months >= 0),
  ADD COLUMN rebase_units NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN disposal_accumulated_impairment NUMERIC(19,4);

CREATE TABLE asset_impairment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_asset(id),
  impairment_date DATE NOT NULL,
  period_id UUID NOT NULL REFERENCES period(id),
  amount NUMERIC(19,4) NOT NULL CONSTRAINT asset_impairment_positive CHECK (amount > 0),
  book_value_before NUMERIC(19,4) NOT NULL,
  book_value_after NUMERIC(19,4) NOT NULL CONSTRAINT asset_impairment_not_below_zero CHECK (book_value_after >= 0),
  reason TEXT NOT NULL CONSTRAINT asset_impairment_reason CHECK (length(btrim(reason)) > 0),
  journal_id UUID REFERENCES journal_header(id),
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL REFERENCES "user"(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT asset_impairment_key UNIQUE (legal_entity_id, idempotency_key)
);
CREATE INDEX idx_asset_impairment_asset ON asset_impairment (asset_id, impairment_date);
ALTER TABLE asset_impairment ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_impairment
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON asset_impairment USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.asset_impairment'::regclass);

INSERT INTO permission (module, action, description) VALUES
  ('assets', 'asset.impair', 'Write a fixed asset down to its recoverable amount (impairment)')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT rp.role_id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', rp.role_id, NOW()
FROM role_permission rp
JOIN role r ON r.id = rp.role_id AND r.is_system AND r.tenant_id IS NULL
JOIN permission d ON d.id = rp.permission_id AND d.module = 'assets' AND d.action = 'asset.dispose'
JOIN permission p ON p.module = 'assets' AND p.action = 'asset.impair'
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'assets' AND action = 'asset.impair');
DELETE FROM permission WHERE module = 'assets' AND action = 'asset.impair';
DROP TABLE IF EXISTS asset_impairment;
ALTER TABLE fixed_asset
  DROP COLUMN IF EXISTS disposal_accumulated_impairment,
  DROP COLUMN IF EXISTS rebase_units,
  DROP COLUMN IF EXISTS rebase_months,
  DROP COLUMN IF EXISTS rebase_accumulated,
  DROP COLUMN IF EXISTS accumulated_impairment;
ALTER TABLE asset_category DROP COLUMN IF EXISTS impairment_account_id;
