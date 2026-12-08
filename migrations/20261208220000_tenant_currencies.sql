-- Migration: Currencies a company uses; the catalogue is the platform's
-- Version: 20261208220000
-- Created: 2026-12-08
--
-- currency is one catalogue (ISO codes are the same for everyone, and many
-- tables reference the code), but its policy was USING (true) and the tenant
-- routes wrote to it: one company's administrator could add, rename or
-- deactivate a currency, or move the global is_base flag, for every company.
--
-- Now the catalogue is read-only to companies and maintained by platform
-- operators (/api/v1/platform/currencies, on the owner connection). Each
-- company chooses the currencies it uses (tenant_currency: a row = in use);
-- the base currency of each of its legal entities is always in use. Existing
-- companies start with every active currency, as they had before.

-- UP migration
CREATE TABLE tenant_currency (
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  currency_code CHAR(3) NOT NULL REFERENCES currency(code),
  enabled_by UUID,
  enabled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, currency_code)
);

ALTER TABLE tenant_currency ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_currency
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, DELETE ON tenant_currency TO impact_erp_app;
SELECT enable_audit('public.tenant_currency'::regclass);

INSERT INTO tenant_currency (tenant_id, currency_code)
SELECT t.id, c.code FROM tenant t CROSS JOIN currency c WHERE c.is_active
ON CONFLICT DO NOTHING;

-- The catalogue: read-only to companies.
REVOKE INSERT, UPDATE, DELETE ON currency FROM impact_erp_app;

-- masterdata.currency.create / .delete: no company route changes the catalogue any more.
-- masterdata.currency.update: now choosing the currencies the company uses.
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'masterdata' AND action IN ('currency.create', 'currency.delete'));
DELETE FROM permission WHERE module = 'masterdata' AND action IN ('currency.create', 'currency.delete');
UPDATE permission SET description = 'Choose the currencies the company uses'
WHERE module = 'masterdata' AND action = 'currency.update';

INSERT INTO permission (module, action, description) VALUES
  ('platform', 'currency.manage', 'Maintain the currency catalogue')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'platform' AND p.action = 'currency.manage'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name = 'platform_operator'
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'platform' AND action = 'currency.manage');
DELETE FROM permission WHERE module = 'platform' AND action = 'currency.manage';
UPDATE permission SET description = 'Update currencies' WHERE module = 'masterdata' AND action = 'currency.update';
INSERT INTO permission (module, action, description) VALUES
  ('masterdata', 'currency.create', 'Create currencies'),
  ('masterdata', 'currency.delete', 'Delete currencies')
ON CONFLICT (module, action) DO NOTHING;
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'masterdata' AND p.action IN ('currency.create', 'currency.delete')
WHERE r.is_system AND r.tenant_id IS NULL AND r.name = 'tenant_admin'
ON CONFLICT DO NOTHING;
GRANT INSERT, UPDATE, DELETE ON currency TO impact_erp_app;
DROP TABLE IF EXISTS tenant_currency;
