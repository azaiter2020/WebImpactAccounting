import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal, refusalOf, type Refusal as RefusalBody } from '../../utils/refusal.js';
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

// guid, not uuid: seeded ids aren't RFC 4122 UUIDs.
const EntityParamsSchema = z.object({
  id: z.guid(),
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
  entityId: z.guid(),
  id: z.guid(),
});

const CreateDimensionSchema = z.object({
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  code: z.string().max(50).optional(),
  /** A cost centre's department, or a department's parent department; profit centres take none. */
  departmentId: z.guid().optional().nullable(),
});

const UpdateBranchSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().max(255).nullable().optional(),
  address: z.record(z.string(), z.unknown()).optional(),
  /** false retires the branch: no new postings name it (journal lines keep it). */
  isActive: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });

const UpdateDimensionSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().max(255).nullable().optional(),
  code: z.string().trim().max(50).nullable().optional(),
  departmentId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });

const DimensionParamsSchema = z.object({
  entityId: z.guid(),
  id: z.guid(),
});

/** Why the currency can't be a company's base currency, or null: it must be in the catalogue and active. */
type Queryable = { query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

async function baseCurrencyProblem(db: Queryable, code: string): Promise<RefusalBody | null> {
  const { rows } = await db.query('SELECT is_active FROM currency WHERE code = $1', [code]);
  if (rows.length === 0) return refusal('currency_not_in_catalogue', `Currency ${code} is not in the currency catalogue`, { currency: code });
  if (!rows[0]!['is_active']) return refusal('currency_inactive', `Currency ${code} is not active`, { currency: code });
  return null;
}

/** What the company has recorded in its base currency; once any exists the base currency is fixed. */
const RECORDS_IN_BASE_CURRENCY = ['journal_header', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'cash_transaction'] as const;

/** A company as its change returns it. */
type EntityRow = { id: string; name: string; legal_name: string; base_currency: string; status: string; settings: Record<string, unknown>; updated_at: string };

export async function organizationRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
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
        400: RefusalSchema,
      },
      tags: ['Legal Entities'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.entity.create')],
  }, async (request, reply) => {
    const { name, legalName, registrationNumber, taxId, fiscalYearStart, coaTemplate, settings } = request.body;
    const baseCurrency = request.body.baseCurrency.toUpperCase();
    const tenantId = request.tenantContext!.tenantId;

    const currencyProblem = await baseCurrencyProblem(fastify.pg, baseCurrency);
    if (currencyProblem) {
      reply.code(400).send(currencyProblem);
      return;
    }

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
        404: RefusalSchema,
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
      reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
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
        400: RefusalSchema,
        404: RefusalSchema,
        409: RefusalSchema,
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
      updates.baseCurrency = updates.baseCurrency.toUpperCase();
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
      reply.code(400).send(refusal('no_fields_to_update', 'No valid fields to update'));
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push(id);
    params.push(tenantId);

    const query = `UPDATE legal_entity SET ${setParts.join(', ')} WHERE id = $${paramIndex} AND tenant_id = $${paramIndex + 1} RETURNING id, name, legal_name, base_currency, status, settings, updated_at`;
    // One transaction with the company row locked, so a journal can't arrive between the checks
    // and the change.
    const outcome = await fastify.pg.transaction(async (client: Queryable) => {
      const current = await client.query(
        'SELECT base_currency, fiscal_year_start FROM legal_entity WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, tenantId]
      );
      if (current.rows.length === 0) return { status: 404, error: 'Legal entity not found', code: 'entity_not_found' };
      const before = current.rows[0] as { base_currency: string; fiscal_year_start: number };

      if (updates.baseCurrency !== undefined && updates.baseCurrency !== before.base_currency) {
        const problem = await baseCurrencyProblem(client, updates.baseCurrency);
        if (problem) return { status: 400, ...problem };
        const recorded = await client.query(
          `SELECT ${RECORDS_IN_BASE_CURRENCY.map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE legal_entity_id = $1)`).join(' OR ')} AS used`,
          [id]
        );
        if (recorded.rows[0]!['used']) {
          return { status: 409, ...refusal('base_currency_locked', `The base currency stays ${before.base_currency}: the company already has journals or documents in it`, { currency: before.base_currency }) };
        }
      }
      if (updates.fiscalYearStart !== undefined && updates.fiscalYearStart !== before.fiscal_year_start) {
        const years = await client.query('SELECT 1 FROM fiscal_calendar WHERE legal_entity_id = $1 LIMIT 1', [id]);
        if (years.rows.length > 0) {
          return { status: 409, ...refusal('fiscal_year_start_locked', 'The fiscal year start month stays as it is: the company already has fiscal years') };
        }
      }
      return { status: 200, row: (await client.query(query, params)).rows[0] };
    });

    if (outcome.status !== 200) {
      reply.code(outcome.status as 400 | 404 | 409).send(refusalOf(outcome));
      return;
    }

    const entity = outcome.row as EntityRow;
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
        404: RefusalSchema,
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
      reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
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
        404: RefusalSchema,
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
      reply.code(404).send(refusal('branch_not_found', 'Branch not found'));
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

  // Rename, re-address, retire (isActive false) or bring back a branch.
  fastify.patch('/entities/:entityId/branches/:id', {
    schema: {
      params: BranchParamsSchema,
      body: UpdateBranchSchema,
      response: {
        200: z.object({ id: z.string().uuid(), name: z.string(), nameAr: z.string().nullable(), isActive: z.boolean() }),
        404: RefusalSchema,
      },
      tags: ['Branches'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.branch.update')],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const body = request.body;
    const sets: string[] = [];
    const params: unknown[] = [id, entityId];
    const set = (column: string, value: unknown) => { params.push(value); sets.push(`${column} = $${params.length}`); };
    if (body.name !== undefined) set('name', body.name);
    if (body.nameAr !== undefined) set('name_ar', body.nameAr || null);
    if (body.address !== undefined) set('address', JSON.stringify(body.address));
    if (body.isActive !== undefined) set('is_active', body.isActive);
    const result = await fastify.pg.query(
      `UPDATE branch SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND legal_entity_id = $2 RETURNING id, name, name_ar, is_active`,
      params
    );
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('branch_not_found', 'Branch not found'));
      return;
    }
    const row = result.rows[0];
    reply.send({ id: row.id, name: row.name, nameAr: row.name_ar, isActive: row.is_active });
  });

  // ==================== DEPARTMENTS / COST CENTERS / PROFIT CENTERS ====================

  // Generic dimension CRUD - using a factory function
  // All three share the organization.dimension permissions. departmentColumn: where a dimension
  // records its department (a department's parent; a profit centre has none).
  const dimensionTypes = [
    { table: 'department', label: 'Department', departmentColumn: 'parent_id', codeRequired: false },
    { table: 'cost_center', label: 'Cost centre', departmentColumn: 'department_id', codeRequired: true },
    { table: 'profit_center', label: 'Profit centre', departmentColumn: null, codeRequired: true },
  ] as const;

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
          400: RefusalSchema,
          409: RefusalSchema,
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission('organization.dimension.create')],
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
      if (dim.codeRequired && !code?.trim()) {
        reply.code(400).send(refusal('dimension_code_needed', `A ${dim.label.toLowerCase()} needs a code`, { record: dim.table }));
        return;
      }
      if (departmentId) {
        if (!dim.departmentColumn) {
          reply.code(400).send(refusal('dimension_no_department', `${dim.label}s have no department`, { record: dim.table }));
          return;
        }
        // Only a department of the same company (RLS does not keep a tenant's companies apart).
        const department = await fastify.pg.query('SELECT 1 FROM department WHERE id = $1 AND legal_entity_id = $2', [departmentId, entityId]);
        if (department.rows.length === 0) {
          reply.code(400).send(refusal('department_other', "The department is not one of this company's departments"));
          return;
        }
        columns.push(dim.departmentColumn);
        params.push(departmentId);
      }
      if (code) {
        const taken = await fastify.pg.query(`SELECT 1 FROM ${dim.table} WHERE legal_entity_id = $1 AND code = $2`, [entityId, code]);
        if (taken.rows.length > 0) {
          reply.code(409).send(refusal('dimension_code_used', `${dim.label} code ${code} is already used`, { record: dim.table, code: code! }));
          return;
        }
      }

      const placeholders = params.map((_, i) => `$${i + 1}`);
      const query = `INSERT INTO ${dim.table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING id, name, name_ar, code, created_at`;
      let result;
      try {
        result = await fastify.pg.query(query, params);
      } catch (error) {
        // Two requests with the same code at once: the unique index refuses the second.
        if ((error as { code?: string } | null)?.code !== '23505') throw error;
        reply.code(409).send(refusal('dimension_code_used', `${dim.label} code ${code} is already used`, { record: dim.table, code: code! }));
        return;
      }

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
              departmentId: z.string().uuid().nullable(),
              isActive: z.boolean(),
              createdAt: z.string(),
            })),
          }),
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission('organization.dimension.read')],
    }, async (request, reply) => {
      const { entityId } = request.params;

      const result = await fastify.pg.query(
        `SELECT id, name, name_ar, code, ${dim.departmentColumn ?? 'NULL::uuid'} AS department_id, is_active, created_at FROM ${dim.table} WHERE legal_entity_id = $1 ORDER BY created_at`,
        [entityId]
      );

      reply.send({
        items: result.rows.map(r => ({
          id: r.id,
          name: r.name,
          nameAr: r.name_ar,
          code: r.code,
          departmentId: r.department_id,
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
          404: RefusalSchema,
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission('organization.dimension.read')],
    }, async (request, reply) => {
      const { entityId, id } = request.params;

      const result = await fastify.pg.query(
        `SELECT id, name, name_ar, code, ${dim.departmentColumn ?? 'NULL::uuid'} AS department_id, is_active, created_at, updated_at FROM ${dim.table} WHERE id = $1 AND legal_entity_id = $2`,
        [id, entityId]
      );

      if (result.rows.length === 0) {
        reply.code(404).send(refusal('dimension_not_found', `${dim.label} not found`, { record: dim.table }));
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

    // Update: rename, recode, move to another department, retire (isActive false) or bring back.
    fastify.patch(`/entities/:entityId/${dim.table}s/:id`, {
      schema: {
        params: DimensionParamsSchema,
        body: UpdateDimensionSchema,
        response: {
          200: z.object({
            id: z.string().uuid(), name: z.string(), nameAr: z.string().nullable(), code: z.string().nullable(),
            departmentId: z.string().uuid().nullable(), isActive: z.boolean(),
          }),
          400: RefusalSchema,
          404: RefusalSchema,
          409: RefusalSchema,
        },
        tags: [dim.table.charAt(0).toUpperCase() + dim.table.slice(1) + 's'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission('organization.dimension.update')],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const body = request.body;
      if (body.code !== undefined && dim.codeRequired && !body.code) {
        reply.code(400).send(refusal('dimension_code_needed', `A ${dim.label.toLowerCase()} needs a code`, { record: dim.table }));
        return;
      }
      if (body.departmentId !== undefined && body.departmentId !== null && !dim.departmentColumn) {
        reply.code(400).send(refusal('dimension_no_department', `${dim.label}s have no department`, { record: dim.table }));
        return;
      }
      type Outcome = { status: number; body: Record<string, unknown> };
      const outcome: Outcome = await fastify.pg.transaction(async (client: Queryable) => {
        const found = await client.query(`SELECT id FROM ${dim.table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [id, entityId]);
        if (found.rows.length === 0) return { status: 404, body: refusal('dimension_not_found', `${dim.label} not found`, { record: dim.table }) };
        if (body.departmentId && dim.departmentColumn) {
          const department = await client.query('SELECT 1 FROM department WHERE id = $1 AND legal_entity_id = $2', [body.departmentId, entityId]);
          if (department.rows.length === 0) return { status: 400, body: refusal('department_other', "The department is not one of this company's departments") };
          if (dim.table === 'department') {
            // Not under itself or one of its own sub-departments.
            const below = await client.query(
              `WITH RECURSIVE tree AS (SELECT id FROM department WHERE id = $1
                 UNION SELECT d.id FROM department d JOIN tree t ON d.parent_id = t.id)
               SELECT 1 FROM tree WHERE id = $2`,
              [id, body.departmentId]
            );
            if (below.rows.length > 0) return { status: 400, body: refusal('department_cycle', 'A department cannot sit under itself or one of its own sub-departments') };
          }
        }
        if (body.code) {
          const taken = await client.query(`SELECT 1 FROM ${dim.table} WHERE legal_entity_id = $1 AND code = $2 AND id <> $3`, [entityId, body.code, id]);
          if (taken.rows.length > 0) return { status: 409, body: refusal('dimension_code_used', `${dim.label} code ${body.code} is already used`, { record: dim.table, code: body.code! }) };
        }
        const sets: string[] = [];
        const params: unknown[] = [id];
        const set = (column: string, value: unknown) => { params.push(value); sets.push(`${column} = $${params.length}`); };
        if (body.name !== undefined) set('name', body.name);
        if (body.nameAr !== undefined) set('name_ar', body.nameAr || null);
        if (body.code !== undefined) set('code', body.code || null);
        if (body.departmentId !== undefined && dim.departmentColumn) set(dim.departmentColumn, body.departmentId);
        if (body.isActive !== undefined) set('is_active', body.isActive);
        if (sets.length === 0) return { status: 400, body: refusal('no_fields_to_update', 'Nothing to change') };
        const row = (await client.query(
          `UPDATE ${dim.table} SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1
           RETURNING id, name, name_ar, code, ${dim.departmentColumn ?? 'NULL::uuid'} AS department_id, is_active`,
          params
        )).rows[0]!;
        return {
          status: 200,
          body: { id: row['id'], name: row['name'], nameAr: row['name_ar'], code: row['code'], departmentId: row['department_id'], isActive: row['is_active'] },
        };
      }).catch((error: unknown) => {
        // Two changes to the same code at once: the unique index refuses the second.
        if ((error as { code?: string } | null)?.code === '23505') return { status: 409, body: refusal('dimension_code_used', `${dim.label} code ${body.code} is already used`, { record: dim.table, code: body.code! }) };
        throw error;
      });
      reply.code(outcome.status as 400 | 404 | 409).send(outcome.body as RefusalBody);
    });
  }

  // ==================== FISCAL YEARS AND PERIODS ====================
  await fiscalYearRoutes(fastify);
  await periodRoutes(fastify);
  await closeChecklistRoutes(fastify);
  await reopenRequestRoutes(fastify);
}
