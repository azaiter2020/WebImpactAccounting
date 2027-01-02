import { alwaysOnSql, moduleSwitchValuesSql } from './modules.js';

/**
 * A user's tenant-wide roles and permissions, as one SQL select list. Used both when
 * tokens are issued (resolveSessionClaims) and on every request (tenant-context.ts),
 * so the two always agree.
 *
 * Only tenant-wide grants count: role assignments with scope TENANT or GLOBAL, and role
 * permissions with scope GLOBAL or TENANT, none expired. Narrower (e.g. entity-scoped)
 * grants can't be expressed in a flat permission list, so they are left out rather
 * than widened to the whole tenant.
 *
 * Permissions of a module the tenant has switched off (entitlement.enabled = false,
 * services/modules.ts) are left out too, so no route of that module answers and the web
 * app does not offer it.
 *
 * `user` and `tenant` are SQL parameter references such as '$1'. Columns: roles
 * (sorted names), permissions (sorted 'module.action') and modules_off (sorted switch
 * keys), all text[].
 */
export function grantColumns(user: string, tenant: string): string {
  const assignments = `
    FROM role_assignment ra JOIN role r ON r.id = ra.role_id
    WHERE ra.user_id = ${user}::uuid AND ra.tenant_id = ${tenant}::uuid
      AND ra.scope_type IN ('TENANT', 'GLOBAL')
      AND (ra.expires_at IS NULL OR ra.expires_at > NOW())`;
  const switchedOff = `
    SELECT e.module AS module_key FROM entitlement e
     WHERE e.tenant_id = ${tenant}::uuid AND e.enabled = false AND e.module IN (SELECT sw.module_key FROM ${moduleSwitchValuesSql()} AS sw(module_key, start))`;
  const name = "(p.module || '.' || p.action)";
  // Covered by a switch, and every switch that covers it is off.
  const gone = `
    SELECT 1 FROM ${moduleSwitchValuesSql()} AS sw(module_key, start)
     WHERE ${name} = sw.start OR starts_with(${name}, sw.start || '.')
    HAVING count(*) > 0 AND bool_and(sw.module_key IN (SELECT off.module_key FROM (${switchedOff}) off))`;
  return `
    COALESCE((SELECT array_agg(DISTINCT r.name ORDER BY r.name) ${assignments}), '{}') AS roles,
    COALESCE((SELECT array_agg(DISTINCT p.module || '.' || p.action ORDER BY p.module || '.' || p.action)
      ${assignments.replace('JOIN role r ON r.id = ra.role_id', `JOIN role r ON r.id = ra.role_id
      JOIN role_permission rp ON rp.role_id = r.id
        AND rp.scope_type IN ('GLOBAL', 'TENANT')
        AND (rp.expires_at IS NULL OR rp.expires_at > NOW())
      JOIN permission p ON p.id = rp.permission_id`)}
        AND (${alwaysOnSql(name)} OR NOT EXISTS (${gone}))), '{}') AS permissions,
    COALESCE((SELECT array_agg(DISTINCT off.module_key ORDER BY off.module_key) FROM (${switchedOff}) off), '{}') AS modules_off`;
}

export interface Grants {
  roles: string[];
  permissions: string[];
  /** Modules switched off for the tenant (services/modules.ts). */
  modulesOff: string[];
}
