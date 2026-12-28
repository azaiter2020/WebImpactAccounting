-- Migration: Configurable segregation-of-duties rules
-- Version: 20261216140000
-- Created: 2026-12-16
--
-- docs/phase-0/05_TENANCY_AND_SECURITY.md §3.5: a tenant names permissions that
-- one person (USER), one role (ROLE) or either (BOTH) must not hold all at once.
-- ERROR rules block; WARNING rules only report.
--
-- What "block" means here: once an ERROR rule is active, no grant may complete
-- the combination (a role assignment, or a permission added to one of the
-- tenant's own roles). People who already hold it when the rule is made keep
-- their roles and are reported, so a tenant can adopt a rule and then clear
-- the conflicts; otherwise no rule touching the tenant admin's permissions
-- could ever be made. System roles change only by migration and are not
-- checked here.
--
-- Holding counts any role assignment and any role permission that has not
-- expired, whatever its scope.
-- SQLSTATE SOD02 -> 409 (utils/database-refusal.ts).

-- UP migration
ALTER TABLE sod_rule
  ADD CONSTRAINT sod_rule_severity CHECK (severity IN ('ERROR', 'WARNING')),
  ADD CONSTRAINT sod_rule_applies_to CHECK (applies_to IN ('USER', 'ROLE', 'BOTH')),
  ADD CONSTRAINT sod_rule_permissions CHECK (
    jsonb_typeof(conflicting_permissions) = 'array' AND jsonb_array_length(conflicting_permissions) >= 2),
  ADD CONSTRAINT sod_rule_name_present CHECK (length(btrim(name)) > 0);
CREATE UNIQUE INDEX sod_rule_name_once ON sod_rule (tenant_id, lower(name));

/** Every permission ('module.action') the user holds in the tenant through unexpired grants. */
CREATE FUNCTION sod_user_permissions(p_tenant uuid, p_user uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT p.module || '.' || p.action), '{}')
    FROM role_assignment ra
    JOIN role_permission rp ON rp.role_id = ra.role_id AND (rp.expires_at IS NULL OR rp.expires_at > now())
    JOIN permission p ON p.id = rp.permission_id
   WHERE ra.tenant_id = p_tenant AND ra.user_id = p_user
     AND (ra.expires_at IS NULL OR ra.expires_at > now())
$$;

/** Every permission the role holds through unexpired grants. */
CREATE FUNCTION sod_role_permissions(p_role uuid) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT p.module || '.' || p.action), '{}')
    FROM role_permission rp JOIN permission p ON p.id = rp.permission_id
   WHERE rp.role_id = p_role AND (rp.expires_at IS NULL OR rp.expires_at > now())
$$;

CREATE FUNCTION sod_rule_list(p_rule jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT array(SELECT jsonb_array_elements_text(p_rule)) $$;

/** Refuses when the user now holds every permission of an active ERROR rule for people. */
CREATE FUNCTION sod_check_user(p_tenant uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  held text[] := sod_user_permissions(p_tenant, p_user);
  r record;
BEGIN
  FOR r IN SELECT name, conflicting_permissions FROM sod_rule
            WHERE tenant_id = p_tenant AND is_active AND severity = 'ERROR' AND applies_to IN ('USER', 'BOTH')
            ORDER BY name LOOP
    IF sod_rule_list(r.conflicting_permissions) <@ held THEN
      RAISE EXCEPTION USING ERRCODE = 'SOD02',
        MESSAGE = format('Segregation of duties rule "%s": one person cannot hold all of %s',
                         r.name, array_to_string(sod_rule_list(r.conflicting_permissions), ', '));
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION sod_role_assignment_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sod_check_user(NEW.tenant_id, NEW.user_id);
  RETURN NULL;
END $$;

CREATE TRIGGER sod_role_assignment_check AFTER INSERT OR UPDATE ON role_assignment
  FOR EACH ROW EXECUTE FUNCTION sod_role_assignment_check();

/** A permission added to one of the tenant's own roles: the role itself, then everyone holding it. */
CREATE FUNCTION sod_role_permission_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  role_tenant uuid;
  role_name text;
  held text[];
  r record;
  holder record;
BEGIN
  SELECT tenant_id, name INTO role_tenant, role_name FROM role WHERE id = NEW.role_id;
  IF role_tenant IS NULL THEN RETURN NULL; END IF;
  held := sod_role_permissions(NEW.role_id);
  FOR r IN SELECT name, conflicting_permissions FROM sod_rule
            WHERE tenant_id = role_tenant AND is_active AND severity = 'ERROR' AND applies_to IN ('ROLE', 'BOTH')
            ORDER BY name LOOP
    IF sod_rule_list(r.conflicting_permissions) <@ held THEN
      RAISE EXCEPTION USING ERRCODE = 'SOD02',
        MESSAGE = format('Segregation of duties rule "%s": one role cannot hold all of %s',
                         r.name, array_to_string(sod_rule_list(r.conflicting_permissions), ', '));
    END IF;
  END LOOP;
  FOR holder IN SELECT DISTINCT user_id FROM role_assignment WHERE role_id = NEW.role_id AND tenant_id = role_tenant LOOP
    PERFORM sod_check_user(role_tenant, holder.user_id);
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER sod_role_permission_check AFTER INSERT OR UPDATE ON role_permission
  FOR EACH ROW EXECUTE FUNCTION sod_role_permission_check();

-- Who may see and change the rules. Auditors read them (oversight), only the tenant admin changes them.
INSERT INTO permission (module, action, description) VALUES
  ('identity', 'sod_rule.read', 'See the segregation-of-duties rules and who conflicts with them'),
  ('identity', 'sod_rule.manage', 'Add, change and remove segregation-of-duties rules')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'identity' AND (
     (p.action = 'sod_rule.read' AND r.name IN ('tenant_admin', 'auditor', 'external_auditor'))
  OR (p.action = 'sod_rule.manage' AND r.name = 'tenant_admin'))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'identity' AND action LIKE 'sod_rule.%');
DELETE FROM permission WHERE module = 'identity' AND action LIKE 'sod_rule.%';
DROP TRIGGER IF EXISTS sod_role_permission_check ON role_permission;
DROP TRIGGER IF EXISTS sod_role_assignment_check ON role_assignment;
DROP FUNCTION IF EXISTS sod_role_permission_check();
DROP FUNCTION IF EXISTS sod_role_assignment_check();
DROP FUNCTION IF EXISTS sod_check_user(uuid, uuid);
DROP FUNCTION IF EXISTS sod_rule_list(jsonb);
DROP FUNCTION IF EXISTS sod_role_permissions(uuid);
DROP FUNCTION IF EXISTS sod_user_permissions(uuid, uuid);
DROP INDEX IF EXISTS sod_rule_name_once;
ALTER TABLE sod_rule DROP CONSTRAINT IF EXISTS sod_rule_name_present;
ALTER TABLE sod_rule DROP CONSTRAINT IF EXISTS sod_rule_permissions;
ALTER TABLE sod_rule DROP CONSTRAINT IF EXISTS sod_rule_applies_to;
ALTER TABLE sod_rule DROP CONSTRAINT IF EXISTS sod_rule_severity;
