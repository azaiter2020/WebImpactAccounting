-- Migration: Exchange rates owned by a tenant, or shared
-- Version: 20261208200000
-- Created: 2026-12-08
--
-- Until now exchange_rate had no owner and its policy was USING (true), while
-- each tenant's chief accountant and finance director could create rates: one
-- company's typed rate reached every other company's FX revaluation and
-- journal rate suggestions.
--
-- tenant_id NULL: a shared rate (market data loaded for everyone, e.g. a
-- central bank feed); every tenant reads it, no tenant changes it.
-- tenant_id set: the tenant's own rate, read and used only by that tenant.
-- Rates are not edited (revaluation runs reference the row they used): a wrong
-- rate that nothing uses yet is deleted and entered again.

-- UP migration
ALTER TABLE exchange_rate ADD COLUMN tenant_id UUID REFERENCES tenant(id) ON DELETE CASCADE;

ALTER TABLE exchange_rate DROP CONSTRAINT exchange_rate_from_currency_to_currency_rate_type_effective_key;
ALTER TABLE exchange_rate ADD CONSTRAINT exchange_rate_unique_per_owner
  UNIQUE NULLS NOT DISTINCT (tenant_id, from_currency, to_currency, rate_type, effective_at);
ALTER TABLE exchange_rate ADD CONSTRAINT chk_exchange_rate_pair CHECK (from_currency <> to_currency);
ALTER TABLE exchange_rate ADD CONSTRAINT chk_exchange_rate_positive CHECK (rate > 0);
CREATE INDEX idx_exchange_rate_tenant ON exchange_rate (tenant_id, from_currency, to_currency, effective_at DESC);

DROP POLICY tenant_isolation ON exchange_rate;
-- Own rows: every command. Permissive policies are OR'd, so shared rows are added for SELECT only.
CREATE POLICY tenant_isolation ON exchange_rate
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY shared_rates_readable ON exchange_rate FOR SELECT
  USING (tenant_id IS NULL);

REVOKE UPDATE ON exchange_rate FROM impact_erp_app;

-- DOWN migration
-- DOWN
GRANT UPDATE ON exchange_rate TO impact_erp_app;
DROP POLICY IF EXISTS shared_rates_readable ON exchange_rate;
DROP POLICY IF EXISTS tenant_isolation ON exchange_rate;
CREATE POLICY tenant_isolation ON exchange_rate USING (true);
DROP INDEX IF EXISTS idx_exchange_rate_tenant;
ALTER TABLE exchange_rate DROP CONSTRAINT IF EXISTS chk_exchange_rate_positive;
ALTER TABLE exchange_rate DROP CONSTRAINT IF EXISTS chk_exchange_rate_pair;
ALTER TABLE exchange_rate DROP CONSTRAINT IF EXISTS exchange_rate_unique_per_owner;
-- Tenant rates would no longer be told apart from shared ones: they go.
DELETE FROM exchange_rate WHERE tenant_id IS NOT NULL
  AND id NOT IN (SELECT exchange_rate_id FROM fx_revaluation_line);
ALTER TABLE exchange_rate ADD CONSTRAINT exchange_rate_from_currency_to_currency_rate_type_effective_key
  UNIQUE (from_currency, to_currency, rate_type, effective_at);
ALTER TABLE exchange_rate DROP COLUMN tenant_id;
