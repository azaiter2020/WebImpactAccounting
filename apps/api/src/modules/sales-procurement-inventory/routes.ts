import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { parseRequest } from '../../utils/request-validation.js';
import { lockIdempotencyKey, withIdempotencyLock } from '../../services/idempotency.js';

/** Order totals in exact decimals; each line is rounded to storage precision first. */
function orderTotals(lines: Array<{ quantity: MoneyInput; unitPrice: MoneyInput; discountAmount: MoneyInput; taxAmount: MoneyInput }>) {
  const lineAmounts = lines.map((line) => {
    const net = Money.round(Money.sub(Money.mul(line.quantity, line.unitPrice), line.discountAmount));
    const tax = Money.round(line.taxAmount);
    return { net, tax, total: Money.add(net, tax) };
  });
  const subtotal = Money.sum(lineAmounts.map((l) => l.net));
  const taxAmount = Money.sum(lineAmounts.map((l) => l.tax));
  return { lineAmounts, subtotal, taxAmount, total: Money.add(subtotal, taxAmount) };
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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

const MovementSchema = z.object({
  movementNumber: z.string().min(1).max(100),
  movementDate: dateSchema,
  movementType: z.enum(['RECEIPT', 'ISSUE', 'TRANSFER', 'ADJUSTMENT', 'COUNT']),
  warehouseId: z.string().uuid(),
  toWarehouseId: z.string().uuid().optional(),
  itemId: z.string().uuid(),
  quantity: z.number().positive(),
  unitCost: z.number().min(0).default(0),
  referenceType: z.string().max(50).optional(),
  referenceId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const OrderLineSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  quantity: z.number().positive(),
  unitPrice: z.number().min(0),
  taxAmount: z.number().min(0).default(0),
  discountAmount: z.number().min(0).default(0),
});

const SalesOrderSchema = z.object({
  customerId: z.string().uuid(),
  orderNumber: z.string().min(1).max(100),
  orderDate: dateSchema,
  currency: z.string().length(3),
  lines: z.array(OrderLineSchema).min(1),
  idempotencyKey: z.string().min(1).max(255),
});

const PurchaseOrderSchema = z.object({
  supplierId: z.string().uuid(),
  orderNumber: z.string().min(1).max(100),
  orderDate: dateSchema,
  currency: z.string().length(3),
  lines: z.array(OrderLineSchema).min(1),
  idempotencyKey: z.string().min(1).max(255),
});

async function createPostedJournal(
  fastify: FastifyInstance,
  request: any,
  params: {
    entityId: string;
    accountingDate: string;
    transactionCurrency: string;
    description: string;
    idempotencyKey: string;
    source: string;
    documentReference: Record<string, unknown>;
    debitAccountId: string;
    creditAccountId: string;
    amount: number;
  }
) {
  const existing = await fastify.pg.query(
    'SELECT id, journal_number, status FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2',
    [params.entityId, params.idempotencyKey]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  const entity = await fastify.pg.query(
    'SELECT base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [params.entityId, request.tenantContext.tenantId]
  );
  if (entity.rows.length === 0) throw new Error('Legal entity not found');

  const period = await fastify.pg.query(
    `SELECT p.id FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     LIMIT 1`,
    [params.entityId, params.accountingDate]
  );
  if (period.rows.length === 0) throw new Error('No fiscal period covers the accounting date');

  return fastify.pg.transaction(async (client: any) => {
    const header = await client.query(
      `INSERT INTO journal_header (
        tenant_id, legal_entity_id, journal_number, source, document_reference,
        accounting_date, document_date, period_id, transaction_currency, exchange_rate,
        functional_currency, description, status, idempotency_key, created_by,
        posted_by, posted_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,1,$9,$10,'POSTED',$11,$12,$12,NOW())
      RETURNING id, journal_number, status`,
      [
        request.tenantContext.tenantId,
        params.entityId,
        `${params.source}-${Date.now()}`,
        params.source,
        JSON.stringify(params.documentReference),
        params.accountingDate,
        period.rows[0].id,
        params.transactionCurrency,
        entity.rows[0].base_currency,
        params.description,
        params.idempotencyKey,
        request.tenantContext.userId,
      ]
    );
    await client.query(
      `INSERT INTO journal_line (
        journal_id, line_number, account_id, debit_txn, credit_txn,
        debit_func, credit_func, currency, exchange_rate
      ) VALUES ($1,1,$2,$3,NULL,$3,0,$4,1),($1,2,$5,NULL,$6,0,$6,$4,1)`,
      [
        header.rows[0].id,
        params.debitAccountId,
        params.amount,
        params.transactionCurrency,
        params.creditAccountId,
        params.amount,
      ]
    );
    return header.rows[0];
  });
}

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
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/items',
    { preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT i.id, i.code, i.name, i.name_ar, i.item_type, i.valuation_method,
                i.standard_cost, i.is_active, u.code AS base_uom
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

  fastify.post(
    '/entities/:entityId/inventory-movements',
    { preHandler: [requireEntityContext, requirePermission('inventory.movement.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(MovementSchema, request.body);
      // The same request arriving twice at once: the second waits, then finds the first's record.
      return withIdempotencyLock(fastify.pg, 'inventory_movement', request.params.entityId, body.idempotencyKey, async () => {
        const existing = await fastify.pg.query(
          'SELECT id, movement_number, status, journal_id FROM inventory_movement WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) {
          return reply.code(200).send(existing.rows[0]);
        }

        const item = await fastify.pg.query(
          `SELECT id, inventory_account_id, cogs_account_id
           FROM item WHERE id = $1 AND legal_entity_id = $2`,
          [body.itemId, request.params.entityId]
        );
        if (item.rows.length === 0) return reply.code(404).send({ error: 'Item not found' });

        const movement = await fastify.pg.transaction(async (client: any) => {
          const result = await client.query(
            `INSERT INTO inventory_movement (
              tenant_id, legal_entity_id, movement_number, movement_date, movement_type,
              from_warehouse_id, to_warehouse_id, item_id, quantity, unit_cost,
              reference_type, reference_id, status, idempotency_key, created_by
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'POSTED',$13,$14)
            RETURNING id, movement_number, status`,
            [
              request.tenantContext.tenantId, request.params.entityId, body.movementNumber,
              body.movementDate, body.movementType,
              body.movementType === 'ISSUE' ? body.warehouseId : null,
              body.movementType === 'RECEIPT' ? body.warehouseId : body.toWarehouseId || null,
              body.itemId, body.quantity, body.unitCost,
              body.referenceType || null, body.referenceId || null,
              body.idempotencyKey, request.tenantContext.userId,
            ]
          );
          if (body.movementType === 'RECEIPT' || body.movementType === 'ADJUSTMENT') {
            const stock = await client.query(
              `SELECT id FROM inventory_stock
               WHERE warehouse_id = $1 AND item_id = $2 AND location_id IS NULL`,
              [body.warehouseId, body.itemId]
            );
            if (stock.rows.length > 0) {
              await client.query(
                `UPDATE inventory_stock
                 SET on_hand_quantity = on_hand_quantity + $1,
                     weighted_average_cost = CASE WHEN on_hand_quantity + $1 = 0 THEN 0 ELSE weighted_average_cost END,
                     updated_at = NOW()
                 WHERE id = $2`,
                [body.quantity, stock.rows[0].id]
              );
            } else {
              await client.query(
                `INSERT INTO inventory_stock (
                  tenant_id, legal_entity_id, warehouse_id, item_id, on_hand_quantity,
                  weighted_average_cost
                ) VALUES ($1,$2,$3,$4,$5,$6)`,
                [
                  request.tenantContext.tenantId, request.params.entityId, body.warehouseId,
                  body.itemId, body.quantity, body.unitCost,
                ]
              );
            }
          } else if (body.movementType === 'ISSUE') {
            await client.query(
              `UPDATE inventory_stock SET on_hand_quantity = on_hand_quantity - $1, updated_at = NOW()
               WHERE warehouse_id = $2 AND item_id = $3`,
              [body.quantity, body.warehouseId, body.itemId]
            );
          }
          return result.rows[0];
        });

        const inventoryAccountId = item.rows[0].inventory_account_id;
        const offsetAccountId = body.movementType === 'ISSUE'
          ? item.rows[0].cogs_account_id
          : item.rows[0].inventory_account_id;
        if (inventoryAccountId && offsetAccountId) {
          const amount = body.quantity * body.unitCost;
          const journal = await createPostedJournal(fastify, request, {
            entityId: request.params.entityId,
            accountingDate: body.movementDate,
            transactionCurrency: 'LBP',
            description: `Inventory ${body.movementType.toLowerCase()} ${body.movementNumber}`,
            idempotencyKey: `inventory-movement-post:${movement.id}`,
            source: 'INVENTORY',
            documentReference: { movementId: movement.id, movementNumber: body.movementNumber },
            debitAccountId: body.movementType === 'ISSUE' ? offsetAccountId : inventoryAccountId,
            creditAccountId: body.movementType === 'ISSUE' ? inventoryAccountId : offsetAccountId,
            amount,
          });
          await fastify.pg.query(
            'UPDATE inventory_movement SET journal_id = $1 WHERE id = $2',
            [journal.id, movement.id]
          );
          movement.journal_id = journal.id;
        }
        reply.code(201).send(movement);
      });
    }
  );

  fastify.post(
    '/entities/:entityId/sales-orders',
    { preHandler: [requireEntityContext, requirePermission('sales.order.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(SalesOrderSchema, request.body);
      const { lineAmounts, subtotal, taxAmount, total } = orderTotals(body.lines);
      const order = await fastify.pg.transaction(async (client: any) => {
        await lockIdempotencyKey(client, 'sales_order', request.params.entityId, body.idempotencyKey);
        const existing = await client.query(
          'SELECT id, order_number, status FROM sales_order WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];
        const header = await client.query(
          `INSERT INTO sales_order (
            tenant_id, legal_entity_id, customer_id, order_number, order_date,
            currency, subtotal, tax_amount, total_amount, status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11)
          RETURNING id, order_number, status`,
          [
            request.tenantContext.tenantId, request.params.entityId, body.customerId,
            body.orderNumber, body.orderDate, body.currency, Money.toString(subtotal), Money.toString(taxAmount),
            Money.toString(total), body.idempotencyKey, request.tenantContext.userId,
          ]
        );
        for (let index = 0; index < body.lines.length; index++) {
          const line = body.lines[index]!;
          await client.query(
            `INSERT INTO sales_order_line (
              order_id, line_number, item_id, warehouse_id, quantity, unit_price,
              discount_amount, tax_amount, line_total
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              header.rows[0].id, index + 1, line.itemId, line.warehouseId || null,
              line.quantity, line.unitPrice, line.discountAmount, Money.toString(lineAmounts[index]!.tax),
              Money.toString(lineAmounts[index]!.total),
            ]
          );
        }
        return header.rows[0];
      });
      reply.code(201).send(order);
    }
  );

  fastify.post(
    '/entities/:entityId/purchase-orders',
    { preHandler: [requireEntityContext, requirePermission('purchase.order.create')] },
    async (request: any, reply: any) => {
      const body = parseRequest(PurchaseOrderSchema, request.body);
      const { lineAmounts, subtotal, taxAmount, total } = orderTotals(body.lines);
      const order = await fastify.pg.transaction(async (client: any) => {
        await lockIdempotencyKey(client, 'purchase_order', request.params.entityId, body.idempotencyKey);
        const existing = await client.query(
          'SELECT id, order_number, status FROM purchase_order WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];
        const header = await client.query(
          `INSERT INTO purchase_order (
            tenant_id, legal_entity_id, supplier_id, order_number, order_date,
            currency, subtotal, tax_amount, total_amount, status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11)
          RETURNING id, order_number, status`,
          [
            request.tenantContext.tenantId, request.params.entityId, body.supplierId,
            body.orderNumber, body.orderDate, body.currency, Money.toString(subtotal), Money.toString(taxAmount),
            Money.toString(total), body.idempotencyKey, request.tenantContext.userId,
          ]
        );
        for (let index = 0; index < body.lines.length; index++) {
          const line = body.lines[index]!;
          await client.query(
            `INSERT INTO purchase_order_line (
              order_id, line_number, item_id, warehouse_id, quantity, unit_price,
              tax_amount, line_total
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
              header.rows[0].id, index + 1, line.itemId, line.warehouseId || null,
              line.quantity, line.unitPrice, Money.toString(lineAmounts[index]!.tax),
              Money.toString(lineAmounts[index]!.total),
            ]
          );
        }
        return header.rows[0];
      });
      reply.code(201).send(order);
    }
  );

  fastify.get(
    '/entities/:entityId/inventory-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('inventory.reconcile')] },
    async (request: any) => {
      const result = await fastify.pg.query(
        `SELECT COALESCE(SUM(on_hand_quantity * weighted_average_cost),0) AS stock_value,
                COALESCE(SUM(on_hand_quantity),0) AS on_hand_quantity
         FROM inventory_stock
         WHERE legal_entity_id = $1`,
        [request.params.entityId]
      );
      return {
        stockValue: result.rows[0].stock_value,
        onHandQuantity: result.rows[0].on_hand_quantity,
      };
    }
  );
}
