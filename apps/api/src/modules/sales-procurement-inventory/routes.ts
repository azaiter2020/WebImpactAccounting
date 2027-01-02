import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requireAnyPermission, requireModuleOn, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { inventoryRoutes, itemAccountsProblem } from './inventory-routes.js';
import { itemImportRoutes } from './item-import-routes.js';
import { productionRoutes } from './production-routes.js';
import { stockValuationRoutes } from './stock-valuation.js';
import { stockCardRoutes } from './stock-card.js';
import { slowStockRoutes } from './slow-moving-stock.js';
import { landedCostRoutes } from './landed-costs.js';
import { reorderLevelRoutes } from './reorder-levels.js';
import { stockCountRoutes } from './stock-counts.js';
import { orderRoutes } from './orders.js';
import { salesQuotationRoutes } from './sales-quotations.js';
import { purchaseRequisitionRoutes } from './purchase-requisitions.js';
import { orderEmailRoutes } from './order-email.js';
import { orderPdfRoutes } from './order-pdf-routes.js';
import { deliveryNoteRoutes } from './delivery-notes.js';
import { orderBookRoutes } from './order-book.js';
import { priceListRoutes } from './price-lists.js';
import { priceListImportRoutes } from './price-list-import-routes.js';
import { InventoryRefused, ItemChangedOut, ItemCreatedOut, ItemListOut, WarehouseListOut, WarehouseOut } from './inventory-schemas.js';
import { categoryProblem, itemCategoryRoutes } from './item-categories.js';
import { defaultAccountRoutes, newStockItemAccounts } from './default-accounts.js';



const ItemSchema = z.object({
  /** Empty: the next code of the company's item series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  barcode: z.string().max(100).optional(),
  itemType: z.enum(['STOCK', 'SERVICE', 'NON_STOCK']).default('STOCK'),
  valuationMethod: z.enum(['FIFO', 'WEIGHTED_AVERAGE', 'STANDARD', 'LOT']).default('WEIGHTED_AVERAGE'),
  baseUomCode: z.string().min(1).max(20),
  salesAccountId: z.string().uuid().optional(),
  cogsAccountId: z.string().uuid().optional(),
  inventoryAccountId: z.string().uuid().optional(),
  salesTaxAccountId: z.string().uuid().optional(),
  salesTaxCodeId: z.string().uuid().optional(),
  purchaseAccountId: z.string().uuid().optional(),
  purchaseTaxAccountId: z.string().uuid().optional(),
  purchaseTaxCodeId: z.string().uuid().optional(),
  standardCost: decimal('nonnegative').default('0'),
  /** Manufacturing: a raw material, or a finished good made from a bill of materials (stock items only). */
  productionRole: z.enum(['RAW_MATERIAL', 'FINISHED_GOOD']).nullable().optional(),
  /** The item's category (item-categories.ts), active and the company's. */
  categoryId: z.string().uuid().optional(),
});

const WarehouseSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  nameAr: z.string().trim().max(255).optional(),
  branchId: z.string().uuid().optional(),
  /** Stock never goes below zero (weighted average needs it): only false is taken. */
  allowNegativeStock: z.boolean().default(false),
});

const ItemChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().trim().max(255).nullable().optional(),
  barcode: z.string().trim().max(100).nullable().optional(),
  isActive: z.boolean().optional(),
  productionRole: z.enum(['RAW_MATERIAL', 'FINISHED_GOOD']).nullable().optional(),
  /** Another active category of the company, or null for none. */
  categoryId: z.string().uuid().nullable().optional(),
});
const ItemParams = z.object({ entityId: z.string().uuid(), itemId: z.string().uuid() });

const WarehouseParams = z.object({ entityId: z.string().uuid(), warehouseId: z.string().uuid() });

const WarehouseChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: z.string().trim().max(255).nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});

export async function salesProcurementInventoryRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/items',
    { schema: { body: ItemSchema, response: { 201: ItemCreatedOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.create')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof ItemSchema>);
      const accountProblem = await itemAccountsProblem(fastify.pg, request.params.entityId, body);
      if (accountProblem) return reply.code(400).send(accountProblem);
      if (body.categoryId) {
        const problem = await categoryProblem(fastify.pg, request.params.entityId, body.categoryId);
        if (problem) return reply.code(problem.status).send(problem.body);
      }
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
          [request.tenantContext!.tenantId, request.params.entityId, body.baseUomCode]
        );
        uomId = created.rows[0].id;
      }
      const taken = (code: string) => reply.code(409).send(refusal('item_code_taken', `An item with code ${code} already exists`, { code }));
      // The code and the item are saved together; the reply is sent after the transaction.
      const made = await fastify.pg.transaction(async () => {
        const code = body.code || await takeSeriesNumber(fastify.pg as never, request.params.entityId, 'ITEM') || '';
        if (!code) return { needed: true as const };
        const existing = await fastify.pg.query('SELECT 1 FROM item WHERE legal_entity_id = $1 AND code = $2', [request.params.entityId, code]);
        if (existing.rows.length > 0) return { taken: code };
        // A stock item without its own takes the company's inventory and cost of sales accounts, and keeps them.
        const usual = body.itemType === 'STOCK' ? await newStockItemAccounts(fastify.pg as never, request.params.entityId) : null;
        const result = await fastify.pg.query(
          `INSERT INTO item (
            tenant_id, legal_entity_id, code, name, name_ar, barcode, item_type,
            valuation_method, base_uom_id, sales_account_id, cogs_account_id,
            inventory_account_id, standard_cost, is_active, production_role, category_id,
            sales_tax_account_id, sales_tax_code_id, purchase_account_id, purchase_tax_account_id, purchase_tax_code_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true,$14,$15,$16,$17,$18,$19,$20)
          RETURNING id, code, name, item_type, valuation_method, is_active, production_role, category_id, created_at`,
          [
            request.tenantContext!.tenantId, request.params.entityId, code, body.name,
            body.nameAr || null, body.barcode || null, body.itemType, body.valuationMethod,
            uomId, body.salesAccountId || null, body.cogsAccountId || usual?.cogsAccountId || null,
            body.inventoryAccountId || usual?.inventoryAccountId || null, body.standardCost,
            body.itemType === 'STOCK' ? body.productionRole ?? null : null, body.categoryId ?? null,
            body.salesTaxAccountId ?? null, body.salesTaxCodeId ?? null, body.purchaseAccountId ?? null, body.purchaseTaxAccountId ?? null, body.purchaseTaxCodeId ?? null,
          ]
        );
        return { item: result.rows[0] };
      }).catch((error: { code?: string; constraint?: string }) => {
        // Two requests with the same code at once: the second meets the constraint (and its transaction is rolled back).
        if (error.code === '23505' && error.constraint === 'item_legal_entity_id_code_key') return { taken: body.code };
        throw error;
      });
      if ('needed' in made) return reply.code(400).send(refusal('item_code_needed', 'Give the item a code: the company has no numbering series for items'));
      if ('taken' in made) return taken(made.taken);
      reply.code(201).send(made.item);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/items',
    { schema: { response: { 200: ItemListOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        `SELECT i.id, i.code, i.name, i.name_ar, i.barcode, i.item_type, i.valuation_method,
                i.standard_cost, i.is_active, i.production_role, u.code AS base_uom,
                i.inventory_account_id, i.cogs_account_id, i.sales_account_id, i.category_id,
                i.sales_tax_account_id, i.sales_tax_code_id, i.purchase_account_id, i.purchase_tax_account_id, i.purchase_tax_code_id,
                EXISTS (SELECT 1 FROM inventory_movement m WHERE m.item_id = i.id) AS has_movements
         FROM item i JOIN uom u ON u.id = i.base_uom_id
         WHERE i.legal_entity_id = $1 ORDER BY i.name`,
        [request.params.entityId]
      );
      return { items: result.rows };
    }
  );

  fastify.post<{ Params: { entityId: string } }>(
    '/entities/:entityId/warehouses',
    { schema: { body: WarehouseSchema, response: { 201: WarehouseOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.warehouse.manage')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof WarehouseSchema>);
      if (body.allowNegativeStock) {
        return reply.code(400).send(refusal('negative_stock_unsupported', 'Stock cannot go below zero in any warehouse: issues are costed at the average of what is on hand'));
      }
      const foreign = await foreignRecordProblem(fastify.pg, request.params.entityId, [['branch', body.branchId]]);
      if (foreign) return reply.code(400).send(foreign);
      const taken = () => reply.code(409).send(refusal('warehouse_code_taken', `A warehouse with code ${body.code} already exists`, { code: body.code }));
      if ((await fastify.pg.query('SELECT 1 FROM warehouse WHERE legal_entity_id = $1 AND code = $2', [request.params.entityId, body.code])).rows.length > 0) {
        return taken();
      }
      const result = await fastify.pg.transaction(async (client) => {
        const code = body.code || await takeSeriesNumber(client, request.params.entityId, 'WAREHOUSE');
        return code ? client.query(
        `INSERT INTO warehouse (
          tenant_id, legal_entity_id, code, name, name_ar, branch_id,
          allow_negative_stock, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
        RETURNING id, code, name, name_ar, branch_id, allow_negative_stock, is_active, created_at`,
        [
          request.tenantContext!.tenantId, request.params.entityId, code, body.name,
          body.nameAr || null, body.branchId || null, body.allowNegativeStock,
        ]
        ) : 'needed' as const;
      }).catch((error: { code?: string; constraint?: string }) => {
        // Two requests with the same code at once: the second meets the constraint.
        if (error.code === '23505' && error.constraint === 'warehouse_legal_entity_id_code_key') return null;
        throw error;
      });
      if (!result) return taken();
      if (result === 'needed') return reply.code(400).send(refusal('warehouse_code_needed', 'Give the warehouse a code: its numbering series is stopped'));
      reply.code(201).send(result.rows[0]);
    }
  );

  // Rename an item, change its barcode, or retire it. Its code, type, unit and costing stay: its movements depend on them.
  // An item is not retired while it is in stock or an open order still expects it: nothing could then move or bill it.
  fastify.patch(
    '/entities/:entityId/items/:itemId',
    { schema: { body: ItemChangeSchema, response: { 200: ItemChangedOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.item.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, itemId } = parseRequest(ItemParams, request.params, 'params');
      const body = (request.body as z.output<typeof ItemChangeSchema>);
      // The answer is sent after the transaction ends.
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const item = (await client.query('SELECT code FROM item WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [itemId, entityId])).rows[0];
        if (!item) return { status: 404, body: refusal('item_not_found', 'Item not found') };
        if (body.isActive === false) {
          const stocked = (await client.query(
            'SELECT COUNT(*)::int AS places FROM inventory_stock WHERE item_id = $1 AND (on_hand_quantity <> 0 OR stock_value <> 0)', [itemId]
          )).rows[0].places as number;
          if (stocked > 0) {
            return { status: 409, body: refusal('item_has_stock', `Item ${item.code} is still in stock in ${stocked} warehouse(s): issue or count it out first`,
              { item: item.code, count: stocked }) };
          }
          const open = (await client.query(
            `SELECT o.order_number FROM purchase_order_line l JOIN purchase_order o ON o.id = l.order_id
              WHERE l.item_id = $1 AND o.status = 'DRAFT' AND l.received_quantity < l.quantity
             UNION ALL
             SELECT o.order_number FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id
              WHERE l.item_id = $1 AND o.status = 'DRAFT'
             LIMIT 1`, [itemId]
          )).rows[0];
          if (open) {
            return { status: 409, body: refusal('item_on_open_order', `Item ${item.code} is on open order ${open.order_number}: close or cancel it first`,
              { item: item.code, order: open.order_number }) };
          }
        }
        const sets: string[] = [];
        const values: unknown[] = [];
        const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
        if (body.name !== undefined) set('name', body.name);
        if (body.nameAr !== undefined) set('name_ar', body.nameAr || null);
        if (body.barcode !== undefined) set('barcode', body.barcode || null);
        if (body.isActive !== undefined) set('is_active', body.isActive);
        if (body.categoryId !== undefined) {
          if (body.categoryId) {
            const problem = await categoryProblem(client, entityId, body.categoryId);
            if (problem) return problem;
          }
          set('category_id', body.categoryId);
        }
        if (body.productionRole !== undefined) {
          const kind = (await client.query('SELECT item_type FROM item WHERE id = $1', [itemId])).rows[0].item_type;
          if (kind !== 'STOCK' && body.productionRole) {
            return { status: 400, body: refusal('item_not_stock', `Item ${item.code} is not a stock item: only stock is made or used in production`, { item: item.code }) };
          }
          set('production_role', body.productionRole);
        }
        values.push(itemId);
        const updated = await client.query(
          `UPDATE item SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $${values.length}
           RETURNING id, code, name, name_ar, barcode, is_active, production_role, category_id`, values
        );
        return { status: 200, body: updated.rows[0] };
      });
      return reply.code(outcome.status).send(outcome.body);
    }
  );

  // Rename a warehouse, move it to another branch, or retire it. Its code stays: movements show it.
  // A warehouse holding stock stays active, so what is on hand is never stranded where nothing can move it.
  fastify.patch(
    '/entities/:entityId/warehouses/:warehouseId',
    { schema: { body: WarehouseChangeSchema, response: { 200: WarehouseOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.warehouse.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, warehouseId } = parseRequest(WarehouseParams, request.params, 'params');
      const body = (request.body as z.output<typeof WarehouseChangeSchema>);
      const foreign = await foreignRecordProblem(fastify.pg, entityId, [['branch', body.branchId ?? undefined]]);
      if (foreign) return reply.code(400).send(foreign);
      // The answer is sent after the transaction ends.
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const warehouse = (await client.query('SELECT code FROM warehouse WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [warehouseId, entityId])).rows[0];
        if (!warehouse) return { status: 404, body: refusal('warehouse_not_found', 'Warehouse not found') };
        if (body.isActive === false) {
          const held = (await client.query(
            'SELECT COUNT(*)::int AS items FROM inventory_stock WHERE warehouse_id = $1 AND (on_hand_quantity <> 0 OR stock_value <> 0)', [warehouseId]
          )).rows[0].items as number;
          if (held > 0) {
            return { status: 409, body: refusal('warehouse_has_stock', `Warehouse ${warehouse.code} still holds stock of ${held} item(s): move or count it out first`,
              { warehouse: warehouse.code, count: held }) };
          }
        }
        const sets: string[] = [];
        const values: unknown[] = [];
        const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
        if (body.name !== undefined) set('name', body.name);
        if (body.nameAr !== undefined) set('name_ar', body.nameAr || null);
        if (body.branchId !== undefined) set('branch_id', body.branchId);
        if (body.isActive !== undefined) set('is_active', body.isActive);
        values.push(warehouseId);
        const updated = await client.query(
          `UPDATE warehouse SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $${values.length}
           RETURNING id, code, name, name_ar, branch_id, allow_negative_stock, is_active`, values
        );
        return { status: 200, body: updated.rows[0] };
      });
      return reply.code(outcome.status).send(outcome.body);
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/warehouses',
    // Whoever reads the items sees the warehouses in the stock list too, and chooses one on an invoice line.
    { schema: { response: { 200: WarehouseListOut } }, preHandler: [requireEntityContext, requireAnyPermission('inventory.warehouse.read', 'inventory.item.read'), requireModuleOn('inventory')] },
    async (request) => {
      const result = await fastify.pg.query(
        `SELECT id, code, name, name_ar, branch_id, allow_negative_stock, is_active
         FROM warehouse WHERE legal_entity_id = $1 ORDER BY is_active DESC, code`,
        [request.params.entityId]
      );
      return { warehouses: result.rows };
    }
  );

  await orderRoutes(fastify);
  await salesQuotationRoutes(fastify);
  await purchaseRequisitionRoutes(fastify);
  await orderEmailRoutes(fastify);
  await orderPdfRoutes(fastify);
  await deliveryNoteRoutes(fastify);
  await orderBookRoutes(fastify);
  await priceListRoutes(fastify);
  await priceListImportRoutes(fastify);
  await inventoryRoutes(fastify);
  await defaultAccountRoutes(fastify);
  await itemImportRoutes(fastify);
  await productionRoutes(fastify);
  await stockValuationRoutes(fastify);
  await stockCardRoutes(fastify);
  await itemCategoryRoutes(fastify);
  await slowStockRoutes(fastify);
  await landedCostRoutes(fastify);
  await reorderLevelRoutes(fastify);
  await stockCountRoutes(fastify);
}
