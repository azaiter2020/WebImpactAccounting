import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { closeChecklistRoutes } from './close-checklist.js';
import { fiscalYearRoutes } from './fiscal-years.js';
import { periodRoutes } from './periods.js';
import { reopenRequestRoutes } from './reopen-requests.js';

const CreateEntitySchema = z.object({
  name: z.string().min(1).max(255),
  legalName: z.string().min(1).max(255),
  registrationNumber: z.string().max(100).optional(),
  taxId: z.string().max(100).optional(),
  baseCurrency: z.string().length(3),
  fiscalYearStart: z.number().int().min(1).max(12).default(1),
  coaTemplate: z.string().max(50).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const UpdateEntitySchema = z.object({
  name: z.string().min(1).max(255).optional(),
  legalName: z.string().min(1).max(255).optional(),
  registrationNumber: z.string().max(100).optional().nullable(),
  taxId: z.string().max(100).optional().nullable(),
  baseCurrency: z.string().length(3).optional(),
  fiscalYearStart: z.number().int().min(1).max(12).optional(),
  coaTemplate: z.string().max(50).optional().nullable(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const EntityParamsSchema = z.object({
  id: z.string().uuid(),
});

// For /entities/:entityId/... routes (guid: seeded ids aren't RFC 4122 UUIDs).
const EntityIdParamsSchema = z.object({
  entityId: z.guid(),
});

const CreateBranchSchema = z.object({
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  address: z.record(z.string(), z.unknown()).optional(),
});

const BranchParamsSchema = z.object({
  entityId: z.string().uuid(),
  id: z.string().uuid(),
});

const CreateDimensionSchema = z.object({
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  code: z.string().max(50).optional(),
  departmentId: z.string().uuid().optional().nullable(),
});

const DimensionParamsSchema = z.object({
  entityId: z.string().uuid(),
  id: z.string().uuid(),
});

export async function organizationRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // ==================== LEGAL ENTITIES ====================

  // Create legal entity
  fastify.post('/entities', {
    schema: {
      body: CreateEntitySchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          name: z.string(),
          legalName: z.string(),
          baseCurrency: z.string(),
          status: z.string(),
          createdAt: z.string(),
        }),
      },
      tags: ['Legal Entities'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.entity.create')],
  }, async (request, reply) => {
    const { name, legalName, registrationNumber, taxId, baseCurrency, fiscalYearStart, coaTemplate, settings } = request.body;
    const tenantId = request.tenantContext!.tenantId;

    const entity = await fastify.pg.transaction(async (client) => {
      const result = await client.query(
        `INSERT INTO legal_entity (tenant_id, name, legal_name, registration_number, tax_id, base_currency, fiscal_year_start, coa_template, status, settings, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ACTIVE', $9, NOW(), NOW())
         RETURNING id, name, legal_name, base_currency, status, created_at`,
        [tenantId, name, legalName, registrationNumber || null, taxId || null, baseCurrency, fiscalYearStart, coaTemplate || null, JSON.stringify(settings || {})]
      );
      return result.rows[0];
    });

    reply.code(201).send({
      id: entity.id,
      name: entity.name,
      legalName: entity.legal_name,
      baseCurrency: entity.base_currency,
      status: entity.status,
      createdAt: entity.created_at,
    });
  });

  // List legal entities
  fastify.get('/entities', {
    schema: {
      querystring: z.object({
        limit: z.coerce.number().min(1).max(100).default(50),
        cursor: z.string().uuid().optional(),
        status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
      }),
      response: {
        200: z.object({
          entities: z.array(z.object({
            id: z.string().uuid(),
            name: z.string(),
            legalName: z.string(),
            baseCurrency: z.string(),
            status: z.string(),
            createdAt: z.string(),
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Legal Entities'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.entity.read')],
  }, async (request, reply) => {
    const { limit, cursor, status } = request.query;
    const tenantId = request.tenantContext!.tenantId;

    let query = 'SELECT id, name, legal_name, base_currency, status, created_at FROM legal_entity WHERE tenant_id = $1';
    const params: unknown[] = [tenantId];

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

    const result = await fastify.pg.query(query, params);
    const entities = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? entities[entities.length - 1].id : null;

    reply.send({
      entities: entities.map(e => ({
        id: e.id,
        name: e.name,
        legalName: e.legal_name,
        baseCurrency: e.base_currency,
        status: e.status,
        createdAt: e.created_at,
      })),
      nextCursor,
    });
  });

  // Get legal entity
  fastify.get('/entities/:id', {
    schema: {
      params: EntityParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          name: z.string(),
          legalName: z.string(),
          registrationNumber: z.string().nullable(),
          taxId: z.string().nullable(),
          baseCurrency: z.string(),
          fiscalYearStart: z.number(),
          coaTemplate: z.string().nullable(),
          status: z.string(),
          settings: z.record(z.string(), z.unknown()),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Legal Entities'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.entity.read')],
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, name, legal_name, registration_number, tax_id, base_currency, fiscal_year_start, coa_template, status, settings, created_at, updated_at FROM legal_entity WHERE id = $1 AND tenant_id = $2',
      [id, request.tenantContext!.tenantId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Legal entity not found' });
      return;
    }

    const entity = result.rows[0];
    reply.send({
      id: entity.id,
      name: entity.name,
      legalName: entity.legal_name,
      registrationNumber: entity.registration_number,
      taxId: entity.tax_id,
      baseCurrency: entity.base_currency,
      fiscalYearStart: entity.fiscal_year_start,
      coaTemplate: entity.coa_template,
      status: entity.status,
      settings: entity.settings,
      createdAt: entity.created_at,
      updatedAt: entity.updated_at,
    });
  });

  // Update legal entity
  fastify.patch('/entities/:id', {
    schema: {
      params: EntityParamsSchema,
      body: UpdateEntitySchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          name: z.string(),
          legalName: z.string(),
          baseCurrency: z.string(),
          status: z.string(),
          settings: z.record(z.string(), z.unknown()),
          updatedAt: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Legal Entities'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.entity.update')],
  }, async (request, reply) => {
    const { id } = request.params;
    const updates = request.body;
    const tenantId = request.tenantContext!.tenantId;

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
    if (updates.registrationNumber !== undefined) {
      setParts.push(`registration_number = $${paramIndex++}`);
      params.push(updates.registrationNumber);
    }
    if (updates.taxId !== undefined) {
      setParts.push(`tax_id = $${paramIndex++}`);
      params.push(updates.taxId);
    }
    if (updates.baseCurrency !== undefined) {
      setParts.push(`base_currency = $${paramIndex++}`);
      params.push(updates.baseCurrency);
    }
    if (updates.fiscalYearStart !== undefined) {
      setParts.push(`fiscal_year_start = $${paramIndex++}`);
      params.push(updates.fiscalYearStart);
    }
    if (updates.coaTemplate !== undefined) {
      setParts.push(`coa_template = $${paramIndex++}`);
      params.push(updates.coaTemplate);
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
      reply.code(400).send({ error: 'No valid fields to update' });
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push(id);
    params.push(tenantId);

    const query = `UPDATE legal_entity SET ${setParts.join(', ')} WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1} RETURNING id, name, legal_name, base_currency, status, settings, updated_at`;
    const result = await fastify.pg.query(query, params);

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Legal entity not found' });
      return;
    }

    const entity = result.rows[0];
    reply.send({
      id: entity.id,
      name: entity.name,
      legalName: entity.legal_name,
      baseCurrency: entity.base_currency,
      status: entity.status,
      settings: entity.settings,
      updatedAt: entity.updated_at,
    });
  });

  // ==================== BRANCHES ====================

  fastify.post('/entities/:entityId/branches', {
    schema: {
      params: EntityIdParamsSchema,
      body: CreateBranchSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          name: z.string(),
          nameAr: z.string().nullable(),
          isActive: z.boolean(),
          createdAt: z.string(),
        }),
      },
      tags: ['Branches'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.branch.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { name, nameAr, address } = request.body;

    // Verify entity belongs to tenant
    const entityCheck = await fastify.pg.query(
      'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
      [entityId, request.tenantContext!.tenantId]
    );
    if (entityCheck.rows.length === 0) {
      reply.code(404).send({ error: 'Legal entity not found' });
      return;
    }

    const result = await fastify.pg.query(
      `INSERT INTO branch (legal_entity_id, name, name_ar, address, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, true, NOW(), NOW())
       RETURNING id, name, name_ar, is_active, created_at`,
      [entityId, name, nameAr || null, JSON.stringify(address || {})]
    );

    const branch = result.rows[0];
    reply.code(201).send({
      id: branch.id,
      name: branch.name,
      nameAr: branch.name_ar,
      isActive: branch.is_active,
      createdAt: branch.created_at,
    });
  });

  fastify.get('/entities/:entityId/branches', {
    schema: {
      params: EntityIdParamsSchema,
      response: {
        200: z.object({
          branches: z.array(z.object({
            id: z.string().uuid(),
            name: z.string(),
            nameAr: z.string().nullable(),
            isActive: z.boolean(),
            createdAt: z.string(),
          })),
        }),
      },
      tags: ['Branches'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.branch.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, name, name_ar, is_active, created_at FROM branch WHERE legal_entity_id = $1 ORDER BY created_at',
      [entityId]
    );

    reply.send({
      branches: result.rows.map(b => ({
        id: b.id,
        name: b.name,
        nameAr: b.name_ar,
        isActive: b.is_active,
        createdAt: b.created_at,
      })),
    });
  });

  fastify.get('/entities/:entityId/branches/:id', {
    schema: {
      params: BranchParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          name: z.string(),
          nameAr: z.string().nullable(),
          address: z.record(z.string(), z.unknown()),
          isActive: z.boolean(),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Branches'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.branch.read')],
  }, async (request, reply) => {
    const { entityId, id } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, name, name_ar, address, is_active, created_at, updated_at FROM branch WHERE id = $1 AND legal_entity_id = $2',
      [id, entityId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Branch not found' });
      return;
    }

    const branch = result.rows[0];
    reply.send({
      id: branch.id,
      name: branch.name,
      nameAr: branch.name_ar,
      address: branch.address,
      isActive: branch.is_active,
      createdAt: branch.created_at,
      updatedAt: branch.updated_at,
    });
  });

  // ==================== DEPARTMENTS / COST CENTERS / PROFIT CENTERS ====================

  // Generic dimension CRUD - using a factory function
  const dimensionTypes = [
    { table: 'department', permPrefix: 'organization.department' },
    { table: 'cost_center', permPrefix: 'organization.cost_center' },
    { table: 'profit_center', permPrefix: 'organization.profit_center' },
  ];

  for (const dim of dimensionTypes) {
    // Create
    fastify.post(`/entities/:entityId/${dim.table}s`, {
      schema: {
        params: EntityIdParamsSchema,
        body: CreateDimensionSchema,
        response: {
          201: z.object({
            id: z.string().uuid(),
            name: z.string(),
            nameAr: z.string().nullable(),
            code: z.string().nullable(),
            createdAt: z.string(),
          }),
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(`${dim.permPrefix}.create`)],
    }, async (request, reply) => {
      const { entityId } = request.params;
      const { name, nameAr, code, departmentId } = request.body;

      // Every value is bound as a parameter; only fixed column names are interpolated.
      const columns = ['legal_entity_id', 'name', 'name_ar'];
      const params: unknown[] = [entityId, name, nameAr || null];

      if (code !== undefined) {
        columns.push('code');
        params.push(code);
      }
      if (departmentId !== undefined && dim.table === 'department') {
        // For sub-departments
        columns.push('parent_id');
        params.push(departmentId);
      } else if (departmentId !== undefined && dim.table === 'cost_center') {
        columns.push('department_id');
        params.push(departmentId);
      }

      const placeholders = params.map((_, i) => `$${i + 1}`);
      const query = `INSERT INTO ${dim.table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING id, name, name_ar, code, created_at`;
      const result = await fastify.pg.query(query, params);

      const row = result.rows[0];
      reply.code(201).send({
        id: row.id,
        name: row.name,
        nameAr: row.name_ar,
        code: row.code,
        createdAt: row.created_at,
      });
    });

    // List
    fastify.get(`/entities/:entityId/${dim.table}s`, {
      schema: {
        params: EntityIdParamsSchema,
        response: {
          200: z.object({
            items: z.array(z.object({
              id: z.string().uuid(),
              name: z.string(),
              nameAr: z.string().nullable(),
              code: z.string().nullable(),
              isActive: z.boolean(),
              createdAt: z.string(),
            })),
          }),
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(`${dim.permPrefix}.read`)],
    }, async (request, reply) => {
      const { entityId } = request.params;

      const result = await fastify.pg.query(
        `SELECT id, name, name_ar, code, is_active, created_at FROM ${dim.table} WHERE legal_entity_id = $1 ORDER BY created_at`,
        [entityId]
      );

      reply.send({
        items: result.rows.map(r => ({
          id: r.id,
          name: r.name,
          nameAr: r.name_ar,
          code: r.code,
          isActive: r.is_active,
          createdAt: r.created_at,
        })),
      });
    });

    // Get
    fastify.get(`/entities/:entityId/${dim.table}s/:id`, {
      schema: {
        params: DimensionParamsSchema,
        response: {
          200: z.object({
            id: z.string().uuid(),
            name: z.string(),
            nameAr: z.string().nullable(),
            code: z.string().nullable(),
            departmentId: z.string().uuid().nullable(),
            isActive: z.boolean(),
            createdAt: z.string(),
            updatedAt: z.string(),
          }),
          404: z.object({ error: z.string() }),
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(`${dim.permPrefix}.read`)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;

      const result = await fastify.pg.query(
        `SELECT id, name, name_ar, code, department_id, is_active, created_at, updated_at FROM ${dim.table} WHERE id = $1 AND legal_entity_id = $2`,
        [id, entityId]
      );

      if (result.rows.length === 0) {
        reply.code(404).send({ error: `${dim.table} not found` });
        return;
      }

      const row = result.rows[0];
      reply.send({
        id: row.id,
        name: row.name,
        nameAr: row.name_ar,
        code: row.code,
        departmentId: row.department_id,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    });
  }

  // ==================== FISCAL YEARS AND PERIODS ====================
  await fiscalYearRoutes(fastify);
  await periodRoutes(fastify);
  await closeChecklistRoutes(fastify);
  await reopenRequestRoutes(fastify);
}
