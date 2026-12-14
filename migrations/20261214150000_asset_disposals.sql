-- Migration: Disposing of a fixed asset
-- Version: 20261214150000
-- Created: 2026-12-14
--
-- An asset is disposed of (sold, scrapped) with one journal:
--
--   Dr accumulated depreciation      what has been charged on it
--   Dr the account the proceeds go to (bank, a receivable), if any
--     Cr the category's asset account  its cost
--   and the difference to the category's gain or loss on disposal account
--   (a credit is a gain, a debit a loss).
--
-- A disposed asset is no longer depreciated, and the asset reconciliation
-- leaves it out of the register from its disposal date.
--
-- * asset_category.disposal_account_id: gain or loss on disposal (a revenue
--   or expense account), needed before an asset of the category is disposed.
-- * fixed_asset: the disposal's date, proceeds, the account they went to,
--   the gain or loss (negative for a loss), the depreciation it removed and
--   its journal.
-- * New permission assets.asset.dispose (tenant_admin, chief_accountant).

-- UP migration
ALTER TABLE asset_category ADD COLUMN disposal_account_id UUID REFERENCES account(id);

ALTER TABLE fixed_asset ADD COLUMN disposal_date DATE;
ALTER TABLE fixed_asset ADD COLUMN disposal_proceeds NUMERIC(19,4);
ALTER TABLE fixed_asset ADD COLUMN disposal_proceeds_account_id UUID REFERENCES account(id);
ALTER TABLE fixed_asset ADD COLUMN disposal_gain_loss NUMERIC(19,4);
ALTER TABLE fixed_asset ADD COLUMN disposal_accumulated_depreciation NUMERIC(19,4);
ALTER TABLE fixed_asset ADD COLUMN disposal_journal_id UUID REFERENCES journal_header(id);
ALTER TABLE fixed_asset ADD CONSTRAINT fixed_asset_disposal_complete CHECK (
  (status = 'DISPOSED') = (disposal_date IS NOT NULL)
  AND (disposal_date IS NULL OR (disposal_proceeds IS NOT NULL AND disposal_proceeds >= 0
       AND disposal_gain_loss IS NOT NULL AND disposal_accumulated_depreciation IS NOT NULL
       AND disposal_date >= acquisition_date))
);

INSERT INTO permission (module, action, description) VALUES
  ('assets', 'asset.dispose', 'Dispose of a fixed asset (sale or write-off)')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'assets' AND p.action = 'asset.dispose'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('tenant_admin', 'chief_accountant')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'assets' AND action = 'asset.dispose');
DELETE FROM permission WHERE module = 'assets' AND action = 'asset.dispose';
ALTER TABLE fixed_asset DROP CONSTRAINT IF EXISTS fixed_asset_disposal_complete;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_journal_id;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_accumulated_depreciation;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_gain_loss;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_proceeds_account_id;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_proceeds;
ALTER TABLE fixed_asset DROP COLUMN IF EXISTS disposal_date;
ALTER TABLE asset_category DROP COLUMN IF EXISTS disposal_account_id;
