import { RequestAnswered } from '../../middleware/answered.js';
import { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';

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

    let query = 'SELECT id, name, legal_name, plan, status, created_at FROM tenant WHERE 1=1';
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
}