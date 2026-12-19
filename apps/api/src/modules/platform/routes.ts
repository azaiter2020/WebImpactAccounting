import { RequestAnswered } from '../../middleware/answered.js';
import { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';
import { recordAuthEvent } from '../../services/audit.js';
import { sendInvitation } from '../identity/password-reset-link.js';

/** The system tenant_admin role (migration seed). */
const TENANT_ADMIN_ROLE_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0002';

const FirstAdministratorSchema = z.object({
  email: z.string().email().max(255),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  language: z.enum(['en', 'ar']).default('en'),
});

const CreateTenantSchema = z.object({
  name: z.string().min(1).max(255),
  legalName: z.string().max(255).optional(),
  plan: z.enum(['STARTER', 'PROFESSIONAL', 'ENTERPRISE']).default('STARTER'),
});

const UpdateTenantSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  legalName: z.string().max(255).optional().nullable(),
  plan: z.enum(['STARTER', 'PROFESSIONAL', 'ENTERPRISE']).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'CANCELLED']).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const TenantParamsSchema = z.object({
  id: z.guid(),
});

export async function platformRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // All platform routes require the platform_operator role, as held now (not the token's copy).
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await requireCurrentAccess(request, reply);
    const user = (request as any).user;
    if (!user.roles.includes('platform_operator')) {
      reply.code(403).send(refusal('platform_operator_required', 'Platform operator access required'));
      throw new RequestAnswered('Forbidden');
    }
  });

  // Create tenant
  fastify.post<{
    Body: z.infer<typeof CreateTenantSchema>;
  }>('/', {
    schema: {
      body: CreateTenantSchema,
      response: {
        201: z.object({
          id: z.guid(),
          name: z.string(),
          legalName: z.string().nullable(),
          plan: z.string(),
          status: z.string(),
          createdAt: z.string(),
        }),
      },
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.tenant.lifecycle')],
  }, async (request, reply) => {
    const { name, legalName, plan } = request.body;

    const tenant = await fastify.pg.system.transaction(async (client) => {
      const result = await client.query(
        `INSERT INTO tenant (name, legal_name, plan, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', NOW(), NOW())
         RETURNING id, name, legal_name, plan, status, created_at`,
        [name, legalName || null, plan]
      );
      return result.rows[0];
    });

    reply.code(201).send({
      id: tenant.id,
      name: tenant.name,
      legalName: tenant.legal_name,
      plan: tenant.plan,
      status: tenant.status,
      createdAt: tenant.created_at,
    });
  });

  // List tenants
  fastify.get('/', {
    schema: {
      querystring: z.object({
        limit: z.coerce.number().min(1).max(100).default(50),
        cursor: z.guid().optional(),
        status: z.enum(['ACTIVE', 'SUSPENDED', 'CANCELLED']).optional(),
      }),
      response: {
        200: z.object({
          tenants: z.array(z.object({
            id: z.guid(),
            name: z.string(),
            legalName: z.string().nullable(),
            plan: z.string(),
            status: z.string(),
            createdAt: z.string(),
            /** Active members: none means it still needs its first administrator. */
            members: z.number(),
            /** Its only member was invited and has not chosen a password yet (the invitation can be sent again). */
            awaitingFirstAdministrator: z.boolean(),
          })),
          nextCursor: z.guid().nullable(),
        }),
      },
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.tenant.read')],
  }, async (request, reply) => {
    const { limit, cursor, status } = request.query;

    let query = `SELECT id, name, legal_name, plan, status, created_at,
      (SELECT count(*)::int FROM membership m WHERE m.tenant_id = tenant.id AND m.status = 'ACTIVE') AS members,
      (SELECT count(*) = 1 AND bool_and(u.password_hash IS NULL) FROM membership m JOIN "user" u ON u.id = m.user_id
        WHERE m.tenant_id = tenant.id AND m.status = 'ACTIVE') AS awaiting_first_administrator
      FROM tenant WHERE 1=1`;
    const params: unknown[] = [];

    if (status) {
      params.push(status);
      query += ` AND status = $${params.length}`;
    }

    if (cursor) {
      params.push(cursor);
      query += ` AND id > $${params.length}`;
    }

    query += ` ORDER BY id LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.system.query(query, params);
    const tenants = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? tenants[tenants.length - 1].id : null;

    reply.send({
      tenants: tenants.map(t => ({
        id: t.id,
        name: t.name,
        legalName: t.legal_name,
        plan: t.plan,
        status: t.status,
        createdAt: t.created_at,
        members: t.members,
        awaitingFirstAdministrator: Boolean(t.awaiting_first_administrator),
      })),
      nextCursor,
    });
  });

  // Get tenant
  fastify.get<{
    Params: z.infer<typeof TenantParamsSchema>;
  }>('/:id', {
    schema: {
      params: TenantParamsSchema,
      response: {
        200: z.object({
          id: z.guid(),
          name: z.string(),
          legalName: z.string().nullable(),
          plan: z.string(),
          status: z.string(),
          settings: z.record(z.string(), z.unknown()),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
        404: RefusalSchema,
      },
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.tenant.read')],
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.system.query(
      'SELECT id, name, legal_name, plan, status, settings, created_at, updated_at FROM tenant WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      reply.code(404).send(refusal('tenant_not_found', 'Tenant not found'));
      return;
    }

    const tenant = result.rows[0];
    reply.send({
      id: tenant.id,
      name: tenant.name,
      legalName: tenant.legal_name,
      plan: tenant.plan,
      status: tenant.status,
      settings: tenant.settings ?? {},
      createdAt: tenant.created_at,
      updatedAt: tenant.updated_at,
    });
  });

  // Update tenant
  fastify.patch<{
    Params: z.infer<typeof TenantParamsSchema>;
    Body: z.infer<typeof UpdateTenantSchema>;
  }>('/:id', {
    schema: {
      params: TenantParamsSchema,
      body: UpdateTenantSchema,
      response: {
        200: z.object({
          id: z.guid(),
          name: z.string(),
          legalName: z.string().nullable(),
          plan: z.string(),
          status: z.string(),
          settings: z.record(z.string(), z.unknown()),
          updatedAt: z.string(),
        }),
        400: RefusalSchema,
        403: RefusalSchema,
        404: RefusalSchema,
        409: RefusalSchema,
      },
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.tenant.configure')],
  }, async (request, reply) => {
    const { id } = request.params;
    const updates = request.body;
    const operator = (request as unknown as { user: { tenantId: string; permissions: string[] } }).user;

    const current = await fastify.pg.system.query('SELECT status FROM tenant WHERE id = $1', [id]);
    if (current.rows.length === 0) {
      reply.code(404).send(refusal('tenant_not_found', 'Tenant not found'));
      return;
    }
    const before: string = current.rows[0].status;
    if (before === 'CANCELLED') {
      reply.code(409).send(refusal('tenant_cancelled', 'The tenant is cancelled; a cancelled tenant does not change'));
      return;
    }
    if (updates.status !== undefined && updates.status !== before) {
      // Suspending, cancelling and reactivating are lifecycle changes, not configuration.
      if (!operator.permissions.includes('platform.tenant.lifecycle')) {
        reply.code(403).send(refusal('permission_denied', 'Insufficient permissions'));
        return;
      }
      // Every request checks that the tenant is ACTIVE: the operator would lock themselves out.
      if (id === operator.tenantId && updates.status !== 'ACTIVE') {
        reply.code(409).send(refusal('tenant_own', 'You cannot suspend or cancel the tenant you are signed in to'));
        return;
      }
    }

    const setParts: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (updates.name !== undefined) {
      setParts.push(`name = $${paramIndex++}`);
      params.push(updates.name);
    }
    if (updates.legalName !== undefined) {
      setParts.push(`legal_name = $${paramIndex++}`);
      params.push(updates.legalName);
    }
    if (updates.plan !== undefined) {
      setParts.push(`plan = $${paramIndex++}`);
      params.push(updates.plan);
    }
    if (updates.status !== undefined) {
      setParts.push(`status = $${paramIndex++}`);
      params.push(updates.status);
    }
    if (updates.settings !== undefined) {
      setParts.push(`settings = $${paramIndex++}`);
      params.push(JSON.stringify(updates.settings));
    }

    if (setParts.length === 0) {
      reply.code(400).send(refusal('no_fields_to_update', 'No valid fields to update'));
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push(id);

    const query = `UPDATE tenant SET ${setParts.join(', ')} WHERE id = $${paramIndex} RETURNING id, name, legal_name, plan, status, settings, updated_at`;
    const result = await fastify.pg.system.query(query, params);

    if (result.rows.length === 0) {
      reply.code(404).send(refusal('tenant_not_found', 'Tenant not found'));
      return;
    }

    const tenant = result.rows[0];
    reply.send({
      id: tenant.id,
      name: tenant.name,
      legalName: tenant.legal_name,
      plan: tenant.plan,
      status: tenant.status,
      settings: tenant.settings ?? {},
      updatedAt: tenant.updated_at,
    });
  });

  /**
   * Onboarding: invites the first administrator of a tenant that has no members yet
   * (emailed a link to choose a password, as an invited user). Operators do not
   * otherwise touch a tenant's users, so this is refused once anyone is a member;
   * the one exception is sending the invitation again to that same person while they
   * have not chosen a password yet (the old link stops working).
   */
  fastify.post<{
    Params: z.infer<typeof TenantParamsSchema>;
    Body: z.infer<typeof FirstAdministratorSchema>;
  }>('/:id/first-administrator', {
    schema: {
      params: TenantParamsSchema,
      body: FirstAdministratorSchema,
      response: {
        201: z.object({ userId: z.guid(), email: z.string(), resent: z.boolean() }),
        404: RefusalSchema,
        409: RefusalSchema,
      },
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.tenant.lifecycle')],
  }, async (request, reply) => {
    const { id } = request.params;
    const email = request.body.email.trim().toLowerCase();
    const { firstName, lastName, language } = request.body;
    const operatorId = (request as unknown as { user: { userId: string } }).user.userId;

    const tenant = (await fastify.pg.system.query('SELECT status FROM tenant WHERE id = $1', [id])).rows[0];
    if (!tenant) {
      reply.code(404).send(refusal('tenant_not_found', 'Tenant not found'));
      return;
    }
    if (tenant.status !== 'ACTIVE') {
      reply.code(409).send(refusal('tenant_not_active', 'Only an active tenant can be given an administrator', { status: tenant.status }));
      return;
    }

    const members = (await fastify.pg.system.query(
      `SELECT u.id, u.email, u.password_hash IS NOT NULL AS has_password FROM membership m JOIN "user" u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.status = 'ACTIVE'`,
      [id]
    )).rows as Array<{ id: string; email: string; has_password: boolean }>;

    let userId: string;
    let resent = false;
    if (members.length === 1 && !members[0]!.has_password && members[0]!.email === email) {
      userId = members[0]!.id;
      resent = true;
    } else if (members.length > 0) {
      reply.code(409).send(refusal('tenant_has_members', 'This tenant already has members: its administrators add users themselves'));
      return;
    } else {
      const taken = await fastify.pg.system.query('SELECT 1 FROM "user" WHERE email = $1', [email]);
      if (taken.rows.length > 0) {
        reply.code(409).send(refusal('email_registered', 'Email already registered'));
        return;
      }
      userId = await fastify.pg.system.transaction(async (client) => {
        // Two operators at once: only one first administrator.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('first_administrator:' || $1))`, [id]);
        const again = await client.query(`SELECT 1 FROM membership WHERE tenant_id = $1 AND status = 'ACTIVE'`, [id]);
        if (again.rows.length > 0) return '';
        const user = await client.query(
          `INSERT INTO "user" (email, email_verified, password_hash, profile, status, created_at, updated_at)
           VALUES ($1, false, NULL, $2, 'ACTIVE', NOW(), NOW()) RETURNING id`,
          [email, JSON.stringify({ firstName: firstName.trim(), lastName: lastName.trim(), language })]
        );
        const newId = user.rows[0].id as string;
        await client.query(
          `INSERT INTO membership (user_id, tenant_id, status, invited_by, accepted_at) VALUES ($1, $2, 'ACTIVE', $3, NOW())`,
          [newId, id, operatorId]
        );
        await client.query(
          `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by, granted_at)
           VALUES ($1, $2, $3, 'TENANT', $4, NOW())`,
          [newId, id, TENANT_ADMIN_ROLE_ID, operatorId]
        );
        return newId;
      });
      if (!userId) {
        reply.code(409).send(refusal('tenant_has_members', 'This tenant already has members: its administrators add users themselves'));
        return;
      }
    }

    await sendInvitation(fastify.pg.system, userId, id, operatorId);
    await recordAuthEvent(fastify, request, { action: 'auth.invitation_sent', userId, actorId: operatorId, tenantId: id, result: 'SUCCESS' });
    if (fastify.queue) await fastify.queue.send('email_delivery', {});
    reply.code(201).send({ userId, email, resent });
  });
}
