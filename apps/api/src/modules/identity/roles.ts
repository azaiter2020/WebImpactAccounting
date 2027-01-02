import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { refusal, RefusalSchema, type Refusal as RefusalBody } from '../../utils/refusal.js';

/**
 * Roles: the system's, the same for every company and changed only by migration, and a company's own
 * (docs/phase-0/05_TENANCY_AND_SECURITY.md §3.3), made of any permissions it may hand out.
 *
 * What a company's own role cannot hold: the platform's permissions; changing users, roles and the duty
 * separation rules, which stay with the tenant administrator (whoever could do one of those could make
 * themselves administrator); and approving as the external auditor, who is engaged with an end date.
 * Changes reach the people who hold the role at their next request: permissions are read each time.
 * Duty separation rules are checked by the database (SQLSTATE SOD02 -> 409).
 */

const KEPT_BY_ADMINISTRATOR = ['identity.user.read', 'identity.role.read', 'identity.sod_rule.read'];

/** Whether a company may put the permission in a role of its own. */
export function grantable(permission: string): boolean {
  if (permission.startsWith('platform.') || permission === 'organization.period.reopen_approve_external_auditor') return false;
  return !permission.startsWith('identity.') || KEPT_BY_ADMINISTRATOR.includes(permission);
}

/** Changing a sensitive field needs seeing it: [change, see]. */
export const FIELD_PAIRS: ReadonlyArray<readonly [change: string, see: string]> = [
  ['ar.customer.credit_update', 'ar.customer.credit_read'],
  ['ap.supplier.bank_update', 'ap.supplier.bank_read'],
  ['payroll.employee.pay_update', 'payroll.employee.pay_read'],
  ['payroll.employee.personal_update', 'payroll.employee.personal_read'],
];

const PermissionName = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_.]+$/, { message: 'A permission is written module.action' });
const RoleIn = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  permissions: z.array(PermissionName).max(500),
});
/** Left out of a new role, permissions are none: it can be filled in later. */
const RoleCreate = RoleIn.extend({ permissions: z.array(PermissionName).max(500).default([]) });
const RoleSummary = z.object({
  id: z.guid(), name: z.string(), description: z.string().nullable(), isSystem: z.boolean(),
  /** How many people hold it in this company, and how many permissions it gives. */
  users: z.number().int(), permissionCount: z.number().int(),
});
const RoleOut = RoleSummary.extend({ permissions: z.array(z.string()) });
const Params = z.object({ id: z.guid() });
const Refused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;
const security = [{ bearerAuth: [] }];
const tags = ['Roles'];

const SELECT = `
  SELECT r.id, r.name, r.description, r.is_system,
         (SELECT count(DISTINCT ra.user_id)::int FROM role_assignment ra
           WHERE ra.role_id = r.id AND ra.tenant_id = $1 AND (ra.expires_at IS NULL OR ra.expires_at > now())) AS users,
         COALESCE((SELECT array_agg(DISTINCT p.module || '.' || p.action ORDER BY p.module || '.' || p.action)
            FROM role_permission rp JOIN permission p ON p.id = rp.permission_id
           WHERE rp.role_id = r.id AND rp.scope_type IN ('GLOBAL', 'TENANT') AND (rp.expires_at IS NULL OR rp.expires_at > now())), '{}') AS permissions
    FROM role r WHERE (r.tenant_id = $1 OR r.tenant_id IS NULL)`;
type Row = { id: string; name: string; description: string | null; is_system: boolean; users: number; permissions: string[] };
const summary = (r: Row) => ({
  id: r.id, name: r.name, description: r.description, isSystem: r.is_system, users: r.users, permissionCount: r.permissions.length,
});

class RoleRefused extends Error {
  constructor(readonly status: 400 | 404 | 409, readonly body: RefusalBody) { super(body.error); }
}

export async function roleRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const pg = fastify.pg;

  const find = async (tenantId: string, id: string): Promise<Row | undefined> =>
    (await pg.query(`${SELECT} AND r.id = $2`, [tenantId, id])).rows[0] as Row | undefined;

  /** The company's own role, locked; refuses one that is not there or is the system's. */
  const ownRole = async (tenantId: string, id: string): Promise<void> => {
    const role = (await pg.query('SELECT tenant_id, is_system FROM role WHERE id = $1 AND (tenant_id = $2 OR tenant_id IS NULL)', [id, tenantId])).rows[0];
    if (!role) throw new RoleRefused(404, refusal('role_not_found', 'Role not found'));
    if (role.tenant_id === null || role.is_system) throw new RoleRefused(409, refusal('role_system', 'The system\'s own roles cannot be changed: copy it and change the copy'));
    await pg.query('SELECT 1 FROM role WHERE id = $1 FOR UPDATE', [id]);
  };

  /** Checks the name: not one of the system's (programs tell those roles by name), nor another role's of the company. */
  const checkName = async (tenantId: string, name: string, id: string | null): Promise<void> => {
    const taken = (await pg.query(
      'SELECT 1 FROM role WHERE (tenant_id = $1 OR tenant_id IS NULL) AND lower(name) = lower($2) AND id IS DISTINCT FROM $3::uuid LIMIT 1', [tenantId, name, id]
    )).rows.length > 0;
    if (taken) throw new RoleRefused(409, refusal('role_name_used', `There is already a role called ${name}`, { name }));
  };

  /** The distinct permissions, each known and one a company may hand out. */
  const checkPermissions = async (given: string[]): Promise<string[]> => {
    const wanted = [...new Set(given)].sort();
    const known = new Set((await pg.query(
      `SELECT module || '.' || action AS name FROM permission WHERE module || '.' || action = ANY($1::text[])`, [wanted]
    )).rows.map((r) => r.name as string));
    for (const permission of wanted) {
      if (!known.has(permission)) throw new RoleRefused(400, refusal('role_permission_unknown', `Unknown permission ${permission}`, { permission }));
      if (!grantable(permission)) throw new RoleRefused(400, refusal('role_permission_reserved', `${permission} cannot be put in a company's own role`, { permission }));
    }
    for (const [change, see] of FIELD_PAIRS) {
      if (wanted.includes(change) && !wanted.includes(see)) {
        throw new RoleRefused(400, refusal('role_permission_needs', `${change} needs ${see} too`, { permission: change, neededPermission: see }));
      }
    }
    return wanted;
  };

  /** Gives the role exactly these permissions. Taken away first, so that a duty separation rule sees only what stays. */
  const setPermissions = async (id: string, permissions: string[], grantedBy: string): Promise<void> => {
    await pg.query(
      `DELETE FROM role_permission WHERE role_id = $1
         AND permission_id NOT IN (SELECT id FROM permission WHERE module || '.' || action = ANY($2::text[]))`, [id, permissions]);
    await pg.query(
      `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
       SELECT $1, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', $3, now() FROM permission p
        WHERE p.module || '.' || p.action = ANY($2::text[])
          AND NOT EXISTS (SELECT 1 FROM role_permission rp WHERE rp.role_id = $1 AND rp.permission_id = p.id)`, [id, permissions, grantedBy]);
  };

  fastify.get('/roles', {
    schema: { response: { 200: z.object({ roles: z.array(RoleSummary) }) }, tags, security },
    preHandler: [requirePermission('identity.role.read')],
  }, async (request) => {
    const { rows } = await pg.query(`${SELECT} ORDER BY r.is_system DESC, r.name`, [request.tenantContext!.tenantId]);
    return { roles: (rows as Row[]).map(summary) };
  });

  fastify.get('/roles/:id', {
    schema: { params: Params, response: { 200: RoleOut, ...Refused }, tags, security },
    preHandler: [requirePermission('identity.role.read')],
  }, async (request, reply) => {
    const role = await find(request.tenantContext!.tenantId, request.params.id);
    if (!role) return reply.code(404).send(refusal('role_not_found', 'Role not found'));
    return { ...summary(role), permissions: role.permissions };
  });

  const answer = async (tenantId: string, id: string) => {
    const role = (await find(tenantId, id))!;
    return { ...summary(role), permissions: role.permissions };
  };

  fastify.post('/roles', {
    schema: { body: RoleCreate, response: { 201: RoleOut, ...Refused }, tags, security },
    preHandler: [requirePermission('identity.role.create')],
  }, async (request, reply) => {
    const { tenantId, userId } = request.tenantContext!;
    const { name, description, permissions } = request.body;
    try {
      const id = await pg.transaction(async () => {
        await checkName(tenantId, name, null);
        const wanted = await checkPermissions(permissions);
        const made = (await pg.query(
          'INSERT INTO role (tenant_id, name, description, is_system) VALUES ($1, $2, $3, false) RETURNING id', [tenantId, name, description || null]
        )).rows[0].id as string;
        await setPermissions(made, wanted, userId);
        return made;
      });
      return reply.code(201).send(await answer(tenantId, id));
    } catch (error) {
      if (error instanceof RoleRefused) return reply.code(error.status).send(error.body);
      throw error;
    }
  });

  fastify.put('/roles/:id', {
    schema: { params: Params, body: RoleIn, response: { 200: RoleOut, ...Refused }, tags, security },
    preHandler: [requirePermission('identity.role.update')],
  }, async (request, reply) => {
    const { tenantId, userId } = request.tenantContext!;
    const { id } = request.params;
    const { name, description, permissions } = request.body;
    try {
      await pg.transaction(async () => {
        await ownRole(tenantId, id);
        await checkName(tenantId, name, id);
        const wanted = await checkPermissions(permissions);
        await pg.query('UPDATE role SET name = $2, description = $3, updated_at = now() WHERE id = $1', [id, name, description || null]);
        await setPermissions(id, wanted, userId);
      });
      return await answer(tenantId, id);
    } catch (error) {
      if (error instanceof RoleRefused) return reply.code(error.status).send(error.body);
      throw error;
    }
  });

  fastify.delete('/roles/:id', {
    schema: { params: Params, response: { 204: z.null(), ...Refused }, tags, security },
    preHandler: [requirePermission('identity.role.delete')],
  }, async (request, reply) => {
    const { tenantId } = request.tenantContext!;
    const { id } = request.params;
    try {
      await pg.transaction(async () => {
        await ownRole(tenantId, id);
        const held = (await pg.query('SELECT count(DISTINCT user_id)::int AS n FROM role_assignment WHERE role_id = $1 AND (expires_at IS NULL OR expires_at > now())', [id])).rows[0].n as number;
        if (held > 0) throw new RoleRefused(409, refusal('role_in_use', `${held} people hold this role: give them another one first`, { count: held }));
        await pg.query('DELETE FROM role WHERE id = $1', [id]);
      });
      return reply.code(204).send(null);
    } catch (error) {
      if (error instanceof RoleRefused) return reply.code(error.status).send(error.body);
      throw error;
    }
  });

  /** Every permission there is; `grantable`: whether a company may put it in a role of its own. */
  fastify.get('/permissions', {
    schema: {
      response: {
        200: z.object({
          permissions: z.array(z.object({
            id: z.guid(), module: z.string(), action: z.string(), description: z.string().nullable(), grantable: z.boolean(),
          })),
        }),
      },
      tags: ['Permissions'], security,
    },
  }, async () => {
    const { rows } = await pg.query('SELECT id, module, action, description FROM permission ORDER BY module, action');
    return { permissions: rows.map((p) => ({ id: p.id, module: p.module, action: p.action, description: p.description, grantable: grantable(`${p.module}.${p.action}`) })) };
  });
}
