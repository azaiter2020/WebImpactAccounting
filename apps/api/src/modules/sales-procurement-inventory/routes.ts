import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { inventoryRoutes, itemAccountsProblem } from './inventory-routes.js';
import { orderRoutes } from './orders.js';



const ItemSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  barcode: z.string().max(100).optional(),
  itemType: z.enum(['STOCK', 'SERVICE', 'NON_STOCK']).default('STOCK'),
  valuationMethod: z.enum(['FIFO', 'WEIGHTED_AVERAGE', 'STANDARD', 'LOT']).default('WEIGHTED_AVERAGE'),
  baseUomCode: z.string().min(1).max(20),
  salesAccountId: z.string().uuid().optional(),
  cogsAccountId: z.string().uuid().optional(),
  inventoryAccountId: z.string().uuid().optional(),
  standardCost: z.number().min(0).default(0),
});

const WarehouseSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  branchId: z.string().uuid().optional(),
  allowNegativeStock: z.boolean().default(false),
});

export async function salesProcurementInventoryRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', async (request: any, reply: any) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post(
    '/entities/:entityId/items',
    { preHandler: [requireEntityContext, requirePermission('inventory.item.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(ItemSchema, request.body);
      const accountProblem = await itemAccountsProblem(fastify.pg, request.params.entityId, body);
      if (accountProblem) return reply.code(400).send(accountProblem);
      const uom = await fastify.pg.query(
        `SELECT id FROM uom
         WHERE code = $1 AND (legal_entity_id = $2 OR legal_entity_id IS NULL)
         ORDER BY legal_entity_id NULLS LAST LIMIT 1`,
        [body.baseUomCode, request.params.entityId]
      );
      let uomId: string;
      if (uom.rows.length > 0) {
        uomId = uom.rows[0].id;
      } else {
        const created = await fastify.pg.query(
          `INSERT INTO uom (tenant_id, legal_entity_id, code, name)
           VALUES ($1,$2,$3,$3) RETURNING id`,
          [request.tenantContext.tenantId, request.params.entityId, body.baseUomCode]
        );
        uomId = created.rows[0].id;
      }
      const taken = () => reply.code(409).send(refusal('item_code_taken', `An item with code ${body.code} already exists`, { code: body.code }));
      const existing = await fastify.pg.query('SELECT 1 FROM item WHERE legal_entity_id = $1 AND code = $2', [request.params.entityId, body.code]);
      if (existing.rows.length > 0) return taken();
      const result = await fastify.pg.query(
        `INSERT INTO item (
          tenant_id, legal_entity_id, code, name, name_ar, barcode, item_type,
          valuation_method, base_uom_id, sales_account_id, cogs_account_id,
          inventory_account_id, standard_cost, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true)
        RETURNING id, code, name, item_type, valuation_method, is_active, created_at`,
        [
          request.tenantContext.tenantId, request.params.entityId, body.code, body.name,
          body.nameAr || null, body.barcode || null, body.itemType, body.valuationMethod,
          uomId, body.salesAccountId || null, body.cogsAccountId || null,
          body.inventoryAccountId || null, body.standardCost,
        ]
      ).catch((error: { code?: string; constraint?: string }) => {
        // Two requests with the same code at once: the second meets the constraint.
        if (error.code === '23505' && error.constraint === 'item_legal_entity_id_code_key') return null;
        throw error;
      });
      if (!result) return taken();
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/items',
    { preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT i.id, i.code, i.name, i.name_ar, i.item_type, i.valuation_method,
                i.standard_cost, i.is_active, u.code AS base_uom,
                i.inventory_account_id, i.cogs_account_id, i.sales_account_id,
                EXISTS (SELECT 1 FROM inventory_movement m WHERE m.item_id = i.id) AS has_movements
         FROM item i JOIN uom u ON u.id = i.base_uom_id
         WHERE i.legal_entity_id = $1 ORDER BY i.name`,
        [request.params.entityId]
      );
      return { items: result.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/warehouses',
    { preHandler: [requireEntityContext, requirePermission('inventory.warehouse.manage')] },
    async (request: any, reply: any) => {
      const body = parseRequest(WarehouseSchema, request.body);
      const result = await fastify.pg.query(
        `INSERT INTO warehouse (
          tenant_id, legal_entity_id, code, name, name_ar, branch_id,
          allow_negative_stock, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
        RETURNING id, code, name, allow_negative_stock, is_active, created_at`,
        [
          request.tenantContext.tenantId, request.params.entityId, body.code, body.name,
          body.nameAr || null, body.branchId || null, body.allowNegativeStock,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/warehouses',
    { preHandler: [requireEntityContext, requirePermission('inventory.warehouse.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT id, code, name, name_ar, branch_id, allow_negative_stock, is_active
         FROM warehouse WHERE legal_entity_id = $1 ORDER BY name`,
        [request.params.entityId]
      );
      return { warehouses: result.rows };
    }
  );

  await orderRoutes(fastify);
  await inventoryRoutes(fastify);
}
