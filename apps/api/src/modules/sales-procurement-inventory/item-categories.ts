/**
 * Item categories: groups of items, one level under another if wished, for finding items and for
 * sales and purchases by item.
 * - GET   /entities/:entityId/item-categories               (inventory.item.read)
 * - POST  /entities/:entityId/item-categories               (inventory.item.create)
 * - PATCH /entities/:entityId/item-categories/:categoryId   (inventory.item.create): rename, move under
 *   another (never under itself or one of its own), retire (not while it has active ones under it).
 * Items take a category when made or changed (routes.ts); a retired category takes no more items.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

const Params = z.object({ entityId: z.guid() });
const CategoryParams = z.object({ entityId: z.guid(), categoryId: z.guid() });
const CategorySchema = z.object({
  id: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(), parentId: z.guid().nullable(),
  isActive: z.boolean(), items: z.number().int(),
});
const CreateSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  nameAr: z.string().trim().max(255).optional(),
  parentId: z.guid().optional(),
});
const ChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().trim().max(255).nullable().optional(),
  parentId: z.guid().nullable().optional(),
  isActive: z.boolean().optional(),
});

/** The refusal when a category can't take items or sub-categories: not the company's (404) or retired (400). */
export async function categoryProblem(db: Queryable, entityId: string, categoryId: string): Promise<{ status: 400 | 404; body: ReturnType<typeof refusal> } | null> {
  const row = (await db.query('SELECT code, is_active FROM item_category WHERE id = $1 AND legal_entity_id = $2', [categoryId, entityId])).rows[0] as { code: string; is_active: boolean } | undefined;
  if (!row) return { status: 404, body: refusal('item_category_not_found', 'Item category not found') };
  if (!row.is_active) return { status: 400, body: refusal('item_category_inactive', `Item category ${row.code} is retired`, { category: row.code }) };
  return null;
}

const out = (r: { id: string; code: string; name: string; name_ar: string | null; parent_id: string | null; is_active: boolean; items: number }) => ({
  id: r.id, code: r.code, name: r.name, nameAr: r.name_ar, parentId: r.parent_id, isActive: r.is_active, items: r.items,
});
const SELECT = `SELECT c.id, c.code, c.name, c.name_ar, c.parent_id, c.is_active,
                       (SELECT COUNT(*)::int FROM item i WHERE i.category_id = c.id) AS items
                  FROM item_category c`;

export async function itemCategoryRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  fastify.get('/entities/:entityId/item-categories', {
    schema: { params: Params, response: { 200: z.object({ categories: z.array(CategorySchema) }) }, tags: ['Inventory'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read')],
  }, async (request) => {
    const rows = (await fastify.pg.query(`${SELECT} WHERE c.legal_entity_id = $1 ORDER BY c.code`, [request.params.entityId])).rows;
    return { categories: rows.map(out) };
  });

  fastify.post('/entities/:entityId/item-categories', {
    schema: {
      params: Params, body: CreateSchema,
      response: { 201: CategorySchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags: ['Inventory'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body;
    if (body.parentId) {
      const problem = await categoryProblem(fastify.pg, entityId, body.parentId);
      if (problem) return reply.code(problem.status).send(problem.body);
    }
    const taken = () => reply.code(409).send(refusal('item_category_code_taken', `An item category with code ${body.code} already exists`, { code: body.code }));
    const created = await fastify.pg.transaction(async (client) => {
      const code = body.code || await takeSeriesNumber(client, entityId, 'ITEM_CATEGORY');
      return code ? client.query(
        `INSERT INTO item_category (tenant_id, legal_entity_id, code, name, name_ar, parent_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [request.tenantContext!.tenantId, entityId, code, body.name, body.nameAr || null, body.parentId ?? null]
      ) : 'needed' as const;
    }).catch((error: { code?: string; constraint?: string }) => {
      if (error.code === '23505' && error.constraint === 'item_category_legal_entity_id_code_key') return null;
      throw error;
    });
    if (!created) return taken();
    if (created === 'needed') return reply.code(400).send(refusal('item_category_code_needed', 'Give the category a code: its numbering series is stopped'));
    const row = (await fastify.pg.query(`${SELECT} WHERE c.id = $1`, [created.rows[0].id])).rows[0];
    return reply.code(201).send(out(row));
  });

  fastify.patch('/entities/:entityId/item-categories/:categoryId', {
    schema: {
      params: CategoryParams, body: ChangeSchema,
      response: { 200: CategorySchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags: ['Inventory'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.create')],
  }, async (request, reply) => {
    const { entityId, categoryId } = request.params;
    const body = request.body;
    const outcome = await fastify.pg.transaction(async (client) => {
      const category = (await client.query('SELECT code FROM item_category WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [categoryId, entityId])).rows[0];
      if (!category) return { status: 404, body: refusal('item_category_not_found', 'Item category not found') };
      if (body.parentId) {
        const problem = await categoryProblem(client, entityId, body.parentId);
        if (problem) return problem;
        // Not under itself or anything under it.
        const loop = (await client.query(
          `WITH RECURSIVE up AS (
             SELECT id, parent_id FROM item_category WHERE id = $1
             UNION ALL SELECT c.id, c.parent_id FROM item_category c JOIN up ON c.id = up.parent_id
           ) SELECT 1 FROM up WHERE id = $2 LIMIT 1`, [body.parentId, categoryId]
        )).rows.length > 0;
        if (loop) return { status: 400, body: refusal('item_category_cycle', `Item category ${category.code} cannot go under itself or a category under it`, { category: category.code }) };
      }
      if (body.isActive === false) {
        const under = (await client.query('SELECT code FROM item_category WHERE parent_id = $1 AND is_active ORDER BY code LIMIT 1', [categoryId])).rows[0];
        if (under) {
          return { status: 409, body: refusal('item_category_has_children', `Item category ${category.code} still has ${under.code} under it: retire or move that first`,
            { category: category.code, child: under.code }) };
        }
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (body.name !== undefined) set('name', body.name);
      if (body.nameAr !== undefined) set('name_ar', body.nameAr || null);
      if (body.parentId !== undefined) set('parent_id', body.parentId);
      if (body.isActive !== undefined) set('is_active', body.isActive);
      values.push(categoryId);
      await client.query(`UPDATE item_category SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $${values.length}`, values);
      return { status: 200 as const, body: out((await client.query(`${SELECT} WHERE c.id = $1`, [categoryId])).rows[0]) };
    });
    return reply.code(outcome.status as 200 | 400 | 404 | 409).send(outcome.body as never);
  });
}
