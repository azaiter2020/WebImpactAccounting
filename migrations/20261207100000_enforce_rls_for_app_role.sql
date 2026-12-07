-- Migration: Enforce RLS for the application role
-- Version: 20261207100000
-- Created: 2026-12-07
--
-- The API now runs tenant requests as a login role that is a member of
-- impact_erp_app (no BYPASSRLS), with app.current_tenant_id /
-- app.current_entity_id set per request. This migration makes the policies
-- safe and complete for that role.

-- UP migration

-- 1. Fail closed: with no tenant/entity set, return NULL (matches no rows)
--    instead of raising, so a missing context can never widen access and
--    unrelated permissive policies don't error.
CREATE OR REPLACE FUNCTION get_current_tenant_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::UUID;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION get_current_entity_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_entity_id', true), '')::UUID;
$$ LANGUAGE sql STABLE;

-- 2. System roles (tenant_id IS NULL) are readable by every tenant but must
--    not be writable by any tenant. The old single policy allowed ALL.
DROP POLICY IF EXISTS tenant_isolation ON role;
CREATE POLICY tenant_read ON role FOR SELECT
  USING (tenant_id = get_current_tenant_id() OR tenant_id IS NULL);
CREATE POLICY tenant_write ON role FOR ALL
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

-- 3. role_permission had no RLS: any tenant could change any role's
--    permissions, including system roles shared by all tenants.
ALTER TABLE role_permission ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON role_permission FOR SELECT
  USING (role_id IN (SELECT id FROM role WHERE tenant_id = get_current_tenant_id() OR tenant_id IS NULL));
CREATE POLICY tenant_write ON role_permission FOR ALL
  USING (role_id IN (SELECT id FROM role WHERE tenant_id = get_current_tenant_id()))
  WITH CHECK (role_id IN (SELECT id FROM role WHERE tenant_id = get_current_tenant_id()));

-- 4. Outbox events are keyed by arbitrary aggregates (e.g. journals), which
--    the old policy (aggregate must be a legal entity or user) rejected. Carry
--    the tenant explicitly; it defaults to the session's tenant.
ALTER TABLE outbox_event ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenant(id) ON DELETE CASCADE;
ALTER TABLE outbox_event ALTER COLUMN tenant_id SET DEFAULT get_current_tenant_id();
DROP POLICY IF EXISTS tenant_isolation ON outbox_event;
CREATE POLICY tenant_isolation ON outbox_event
  USING (tenant_id = get_current_tenant_id())
  WITH CHECK (tenant_id = get_current_tenant_id());

-- 5. Tenant-owned platform tables that had no RLS.
ALTER TABLE subscription ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON subscription USING (tenant_id = get_current_tenant_id());
ALTER TABLE entitlement ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON entitlement USING (tenant_id = get_current_tenant_id());

-- 6. Grants. The original grant only covered tables that existed at the time
--    (32 of them); later modules' tables were never granted.
GRANT USAGE ON SCHEMA public TO impact_erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO impact_erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO impact_erp_app;
GRANT EXECUTE ON FUNCTION get_current_tenant_id(), get_current_entity_id() TO impact_erp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO impact_erp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO impact_erp_app;

-- Global reference data and migration state: read-only for the app.
REVOKE INSERT, UPDATE, DELETE ON permission, plan, schema_migrations FROM impact_erp_app;

-- DOWN migration
-- DOWN
REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM impact_erp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM impact_erp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM impact_erp_app;

DROP POLICY IF EXISTS tenant_isolation ON entitlement;
ALTER TABLE entitlement DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON subscription;
ALTER TABLE subscription DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON outbox_event;
ALTER TABLE outbox_event DROP COLUMN IF EXISTS tenant_id;
CREATE POLICY tenant_isolation ON outbox_event
  USING (aggregate_id IN (SELECT id FROM legal_entity WHERE tenant_id = get_current_tenant_id()) OR aggregate_id IN (SELECT id FROM "user" WHERE id IN (SELECT user_id FROM membership WHERE tenant_id = get_current_tenant_id())));

DROP POLICY IF EXISTS tenant_read ON role_permission;
DROP POLICY IF EXISTS tenant_write ON role_permission;
ALTER TABLE role_permission DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_read ON role;
DROP POLICY IF EXISTS tenant_write ON role;
CREATE POLICY tenant_isolation ON role USING (tenant_id = get_current_tenant_id() OR tenant_id IS NULL);

CREATE OR REPLACE FUNCTION get_current_tenant_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_tenant_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_current_entity_id() RETURNS UUID AS $$
  SELECT current_setting('app.current_entity_id')::UUID;
$$ LANGUAGE sql STABLE SECURITY DEFINER;
