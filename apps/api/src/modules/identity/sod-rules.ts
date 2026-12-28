import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { refusal, RefusalSchema } from '../../utils/refusal.js';

/**
 * Configurable segregation-of-duties rules (docs/phase-0/05_TENANCY_AND_SECURITY.md §3.5):
 * permissions that one person (USER), one role (ROLE) or either (BOTH) must not hold all
 * at once. An active ERROR rule is enforced by the database (migration 20261216140000,
 * SQLSTATE SOD02 -> 409): no role assignment or role permission may complete the
 * combination. People and roles that already hold it are listed here as conflicts, for
 * ERROR and WARNING rules alike, so the tenant can clear them.
 */

const Severity = z.enum(['ERROR', 'WARNING']);
const AppliesTo = z.enum(['USER', 'ROLE', 'BOTH']);
const PermissionName = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_.]+$/, { message: 'A permission is written module.action' });

const RuleSchema = z.object({
  id: z.guid(),
  name: z.string(),
  description: z.string().nullable(),
  permissions: z.array(z.string()),
  severity: Severity,
  appliesTo: AppliesTo,
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  conflicts: z.object({
    users: z.array(z.object({ id: z.guid(), email: z.string(), firstName: z.string(), lastName: z.string() })),
    roles: z.array(z.object({ id: z.guid(), name: z.string(), isSystem: z.boolean() })),
  }),
});

const CreateSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(2000).nullable().optional(),
  permissions: z.array(PermissionName).min(2).max(20),
  severity: Severity.default('ERROR'),
  appliesTo: AppliesTo.default('USER'),
  isActive: z.boolean().default(true),
});
const UpdateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  permissions: z.array(PermissionName).min(2).max(20).optional(),
  severity: Severity.optional(),
  appliesTo: AppliesTo.optional(),
  isActive: z.boolean().optional(),
});
const ParamsSchema = z.object({ id: z.guid() });
const CheckSchema = z.object({ roleIds: z.array(z.guid()).max(50) });
const CheckReplySchema = z.object({
  conflicts: z.array(z.object({ id: z.guid(), name: z.string(), severity: Severity, permissions: z.array(z.string()) })),
});
const security = [{ bearerAuth: [] }];
const tags = ['Roles'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- database rows
type Row = any;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };
type Req<P = unknown, B = unknown> = { tenantContext?: { tenantId: string }; params: P; body: B };
type Rep = { code: (status: number) => { send: (body?: unknown) => unknown } };
type IdParams = z.infer<typeof ParamsSchema>;

/** Members of the tenant who hold every permission of the rule now. */
async function conflictingUsers(db: Queryable, tenantId: string, permissions: string[]) {
  const result = await db.query(
    `SELECT u.id, u.email, u.profile
       FROM membership m JOIN "user" u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.status = 'ACTIVE'
        AND $2::text[] <@ sod_user_permissions($1, u.id)
      ORDER BY lower(u.email)`,
    [tenantId, permissions]
  );
  return result.rows.map((r) => ({
    id: r.id, email: r.email, firstName: r.profile?.firstName ?? '', lastName: r.profile?.lastName ?? '',
  }));
}

/** Roles of the tenant (its own and the system ones) that hold every permission of the rule. */
async function conflictingRoles(db: Queryable, tenantId: string, permissions: string[]) {
  const result = await db.query(
    `SELECT r.id, r.name, r.is_system FROM role r
      WHERE (r.tenant_id = $1 OR r.tenant_id IS NULL) AND r.name <> 'platform_operator'
        AND $2::text[] <@ sod_role_permissions(r.id)
      ORDER BY r.is_system DESC, r.name`,
    [tenantId, permissions]
  );
  return result.rows.map((r) => ({ id: r.id, name: r.name, isSystem: r.is_system }));
}

async function toRule(db: Queryable, tenantId: string, row: Row) {
  const permissions: string[] = row.conflicting_permissions;
  const forUsers = row.applies_to !== 'ROLE';
  const forRoles = row.applies_to !== 'USER';
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    permissions,
    severity: row.severity,
    appliesTo: row.applies_to,
    isActive: row.is_active,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    conflicts: {
      users: forUsers ? await conflictingUsers(db, tenantId, permissions) : [],
      roles: forRoles ? await conflictingRoles(db, tenantId, permissions) : [],
    },
  };
}

/** The distinct, known permissions of a rule, or why not. */
async function checkPermissions(db: Queryable, permissions: string[]) {
  const distinct = [...new Set(permissions)].sort();
  if (distinct.length < 2) {
    return { problem: refusal('sod_permissions_too_few', 'A rule names at least two different permissions') };
  }
  const known = await db.query(
    `SELECT module || '.' || action AS name FROM permission WHERE module || '.' || action = ANY($1::text[])`,
    [distinct]
  );
  const names = new Set(known.rows.map((r) => r.name));
  const unknown = distinct.find((p) => !names.has(p));
  if (unknown) return { problem: refusal('sod_permission_unknown', `Unknown permission ${unknown}`, { permission: unknown }) };
  return { permissions: distinct };
}

const isNameTaken = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505'
  && String((e as { constraint?: string }).constraint) === 'sod_rule_name_once';

export async function sodRuleRoutes(fastify: FastifyInstance) {
  const app = fastify as unknown as { pg: Queryable } & Record<'get' | 'post' | 'patch' | 'delete', (path: string, options: object, handler: (request: never, reply: never) => unknown) => void>;
  const rows = (tenantId: string, id?: string) =>
    app.pg.query(
      `SELECT id, name, description, conflicting_permissions, severity, applies_to, is_active, created_at, updated_at
         FROM sod_rule WHERE tenant_id = $1 ${id ? 'AND id = $2' : ''} ORDER BY lower(name)`,
      id ? [tenantId, id] : [tenantId]
    );

  app.get('/sod-rules', {
    schema: { response: { 200: z.object({ rules: z.array(RuleSchema) }) }, tags, security },
    preHandler: [requirePermission('identity.sod_rule.read')],
  }, async (request: Req) => {
    const tenantId = request.tenantContext!.tenantId;
    const result = await rows(tenantId);
    const rules: Awaited<ReturnType<typeof toRule>>[] = [];
    for (const row of result.rows) rules.push(await toRule(app.pg, tenantId, row));
    return { rules };
  });

  app.post('/sod-rules', {
    schema: { body: CreateSchema, response: { 201: RuleSchema, 400: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requirePermission('identity.sod_rule.manage')],
  }, async (request: Req<unknown, z.infer<typeof CreateSchema>>, reply: Rep) => {
    const tenantId = request.tenantContext!.tenantId;
    const body = request.body;
    const checked = await checkPermissions(app.pg, body.permissions);
    if ('problem' in checked) return reply.code(400).send(checked.problem);
    try {
      const inserted = await app.pg.query(
        `INSERT INTO sod_rule (tenant_id, name, description, conflicting_permissions, severity, applies_to, is_active)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7) RETURNING id`,
        [tenantId, body.name, body.description || null, JSON.stringify(checked.permissions), body.severity, body.appliesTo, body.isActive]
      );
      const row = (await rows(tenantId, inserted.rows[0].id)).rows[0];
      return reply.code(201).send(await toRule(app.pg, tenantId, row));
    } catch (e) {
      if (isNameTaken(e)) return reply.code(409).send(refusal('sod_rule_name_taken', 'A rule with this name already exists'));
      throw e;
    }
  });

  app.patch('/sod-rules/:id', {
    schema: { params: ParamsSchema, body: UpdateSchema, response: { 200: RuleSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requirePermission('identity.sod_rule.manage')],
  }, async (request: Req<IdParams, z.infer<typeof UpdateSchema>>, reply: Rep) => {
    const tenantId = request.tenantContext!.tenantId;
    const body = request.body;
    let permissions: string[] | null = null;
    if (body.permissions) {
      const checked = await checkPermissions(app.pg, body.permissions);
      if ('problem' in checked) return reply.code(400).send(checked.problem);
      permissions = checked.permissions;
    }
    try {
      const updated = await app.pg.query(
        `UPDATE sod_rule SET
           name = COALESCE($3, name),
           description = CASE WHEN $4::boolean THEN $5 ELSE description END,
           conflicting_permissions = COALESCE($6::jsonb, conflicting_permissions),
           severity = COALESCE($7, severity),
           applies_to = COALESCE($8, applies_to),
           is_active = COALESCE($9, is_active),
           updated_at = now()
         WHERE tenant_id = $1 AND id = $2 RETURNING id`,
        [tenantId, request.params.id, body.name ?? null, body.description !== undefined, body.description || null,
          permissions ? JSON.stringify(permissions) : null, body.severity ?? null, body.appliesTo ?? null, body.isActive ?? null]
      );
      if (updated.rows.length === 0) return reply.code(404).send(refusal('sod_rule_not_found', 'Rule not found'));
    } catch (e) {
      if (isNameTaken(e)) return reply.code(409).send(refusal('sod_rule_name_taken', 'A rule with this name already exists'));
      throw e;
    }
    const row = (await rows(tenantId, request.params.id)).rows[0];
    return toRule(app.pg, tenantId, row);
  });

  /**
   * The active rules for people that one person holding all these roles would break: blocking
   * ones (the change would be refused) and warnings (to flag before saving). For the Users screen.
   */
  app.post('/sod-rules/check', {
    schema: { body: CheckSchema, response: { 200: CheckReplySchema, 400: RefusalSchema }, tags, security },
    preHandler: [requirePermission('identity.role.assign')],
  }, async (request: Req<unknown, z.infer<typeof CheckSchema>>, reply: Rep) => {
    const tenantId = request.tenantContext!.tenantId;
    const roleIds = [...new Set(request.body.roleIds)];
    const known = await app.pg.query(
      'SELECT id FROM role WHERE id = ANY($1::uuid[]) AND (tenant_id = $2 OR tenant_id IS NULL)', [roleIds, tenantId]
    );
    if (known.rows.length !== roleIds.length) return reply.code(400).send(refusal('role_unknown', 'Unknown role'));
    const result = await app.pg.query(
      `SELECT r.id, r.name, r.severity, r.conflicting_permissions
         FROM sod_rule r
        WHERE r.tenant_id = $1 AND r.is_active AND r.applies_to IN ('USER', 'BOTH')
          AND sod_rule_list(r.conflicting_permissions) <@ COALESCE((
            SELECT array_agg(DISTINCT p) FROM unnest($2::uuid[]) AS role_id, unnest(sod_role_permissions(role_id)) AS p), '{}')
        ORDER BY r.severity, lower(r.name)`,
      [tenantId, roleIds]
    );
    return {
      conflicts: result.rows.map((r) => ({ id: r.id, name: r.name, severity: r.severity, permissions: r.conflicting_permissions })),
    };
  });

  app.delete('/sod-rules/:id', {
    schema: { params: ParamsSchema, response: { 404: RefusalSchema }, tags, security },
    preHandler: [requirePermission('identity.sod_rule.manage')],
  }, async (request: Req<IdParams>, reply: Rep) => {
    const result = await app.pg.query('DELETE FROM sod_rule WHERE tenant_id = $1 AND id = $2 RETURNING id',
      [request.tenantContext!.tenantId, request.params.id]);
    if (result.rows.length === 0) return reply.code(404).send(refusal('sod_rule_not_found', 'Rule not found'));
    return reply.code(204).send();
  });
}
