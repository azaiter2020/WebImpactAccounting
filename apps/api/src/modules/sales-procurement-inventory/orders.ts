import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { salesOrderInvoiced } from '../ar-ap-cash/sales-order-invoicing.js';
import { DeliveryDateOut, OrderDetailOut, OrderListOut, OrderRefOut, OrderRefused } from './order-schemas.js';
import { ToDeliverOut, ToReceiveOut, ToReturnOut } from './order-schemas.js';
import { orderEmailState } from './order-email.js';

/**
 * Sales and purchase orders: drafts recording what was ordered, from or for
 * whom, at what price. They post nothing. An order names a customer or
 * supplier, items and warehouses of its own company, in a currency the
 * company uses, and its number is the company's once.
 */

/** Order totals in exact decimals; each line is rounded to storage precision first. */
export function orderTotals(lines: Array<{ quantity: MoneyInput; unitPrice: MoneyInput; discountAmount: MoneyInput; taxAmount: MoneyInput }>) {
  const lineAmounts = lines.map((line) => {
    const gross = Money.round(Money.mul(line.quantity, line.unitPrice));
    const net = Money.round(Money.sub(gross, line.discountAmount));
    const tax = Money.round(line.taxAmount);
    return { gross, net, tax, total: Money.add(net, tax) };
  });
  const subtotal = Money.sum(lineAmounts.map((l) => l.net));
  const taxAmount = Money.sum(lineAmounts.map((l) => l.tax));
  return { lineAmounts, subtotal, taxAmount, total: Money.add(subtotal, taxAmount) };
}

const dateSchema = isoDate;
// Decimal strings kept exact, or JSON numbers as before (gap G-14).
const amount = decimal;
export const OrderLineSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  quantity: amount('positive'),
  unitPrice: amount('nonnegative'),
  taxAmount: amount('nonnegative').default('0'),
  discountAmount: amount('nonnegative').default('0'),
});
const orderFields = {
  /** Empty: the next number of the company's series (an error without one); on a change, the number stays. */
  orderNumber: z.string().trim().max(100).default(''),
  orderDate: dateSchema,
  /** When the goods are expected (promised to the customer, or from the supplier); optional. */
  deliveryDate: dateSchema.nullable().optional(),
  currency: z.string().length(3).transform((c) => c.toUpperCase()),
  lines: z.array(OrderLineSchema).min(1).max(500),
  idempotencyKey: z.string().min(1).max(255),
};
const SalesOrderSchema = z.object({ customerId: z.string().uuid(), ...orderFields });
const PurchaseOrderSchema = z.object({ supplierId: z.string().uuid(), ...orderFields });

type Kind = 'sales' | 'purchase';
const KIND = {
  sales: { series: 'SALES_ORDER', table: 'sales_order', lineTable: 'sales_order_line', party: 'customer', partyColumn: 'customer_id', path: 'sales-orders', create: 'sales.order.create', read: 'sales.order.read', hasDiscount: true },
  purchase: { series: 'PURCHASE_ORDER', table: 'purchase_order', lineTable: 'purchase_order_line', party: 'supplier', partyColumn: 'supplier_id', path: 'purchase-orders', create: 'purchase.order.create', read: 'purchase.order.read', hasDiscount: false },
} as const;

const Params = z.object({ entityId: z.string().uuid() });
const OrderParams = z.object({ entityId: z.string().uuid(), orderId: z.string().uuid() });

/** What is wrong with the order's references, or null: party, items, warehouses and currency must be the company's own and usable. */
export async function referenceProblem(db: FastifyInstance['pg'], tenantId: string, entityId: string, kind: Kind, partyId: string | null,
  currency: string, lines: Array<{ itemId: string; warehouseId?: string | undefined }>): Promise<Refusal | null> {
  const k = KIND[kind];
  const notInUse = await currenciesNotInUse(db, tenantId, [currency]);
  if (notInUse.length > 0) {
    return new Refusal(400, refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
  }
  // No party (a requisition with no supplier in mind): only the items, warehouses and currency.
  const party = partyId === null ? { name: '', is_active: true }
    : (await db.query(`SELECT name, is_active${kind === 'sales' ? ', sales_hold, sales_hold_reason' : ''} FROM ${k.party} WHERE id = $1 AND legal_entity_id = $2`, [partyId, entityId])).rows[0];
  if (!party) return new Refusal(404, refusal(`${k.party}_not_found`, kind === 'sales' ? 'Customer not found' : 'Supplier not found'));
  if (!party.is_active) return new Refusal(400, refusal('party_inactive', `${party.name} is inactive`, { name: party.name }));
  if (kind === 'sales' && party.sales_hold) {
    return new Refusal(409, refusal('customer_sales_hold', `${party.name} is on sales hold: ${party.sales_hold_reason}`, { name: party.name, reason: party.sales_hold_reason }));
  }

  const itemIds = [...new Set(lines.map((l) => l.itemId))];
  const items = new Map((await db.query('SELECT id, code, is_active FROM item WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2', [itemIds, entityId]))
    .rows.map((r: { id: string; code: string; is_active: boolean }) => [r.id, r]));
  for (const id of itemIds) {
    const item = items.get(id);
    if (!item) return new Refusal(404, refusal('item_not_found', 'Item not found'));
    if (!item.is_active) return new Refusal(400, refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code }));
  }
  const warehouseIds = [...new Set(lines.map((l) => l.warehouseId).filter((w): w is string => Boolean(w)))];
  if (warehouseIds.length > 0) {
    const found = (await db.query('SELECT id FROM warehouse WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2', [warehouseIds, entityId])).rows.length;
    if (found !== warehouseIds.length) return new Refusal(404, refusal('warehouse_not_found', 'Warehouse not found'));
  }
  return null;
}

export async function orderRoutes(fastify: FastifyInstance) {
  /**
   * How far the order has gone: goods received on a purchase order; a sales
   * order invoiced or, if not, delivered. Null while nothing has happened on it.
   */
  const progressedFor = (kind: Kind) => async (client: PoolClient, orderId: string): Promise<'received' | 'invoiced' | 'delivered' | null> => {
    if (kind === 'purchase') {
      return (await client.query('SELECT COALESCE(SUM(received_quantity), 0) > 0 AS any FROM purchase_order_line WHERE order_id = $1', [orderId])).rows[0].any
        ? 'received' : null;
    }
    if (await salesOrderInvoiced(client, orderId)) return 'invoiced';
    return (await client.query('SELECT COALESCE(SUM(delivered_quantity), 0) > 0 AS any FROM sales_order_line WHERE order_id = $1', [orderId])).rows[0].any
      ? 'delivered' : null;
  };

  for (const kind of ['sales', 'purchase'] as const) {
    const k = KIND[kind];
    const schema = kind === 'sales' ? SalesOrderSchema : PurchaseOrderSchema;
    const progressed = progressedFor(kind);

    type Body = Omit<z.infer<typeof SalesOrderSchema> & z.infer<typeof PurchaseOrderSchema>, 'idempotencyKey'>;

    /** The order's totals, or why it cannot be taken: what create and edit both check before writing. */
    async function checkOrder(request: FastifyRequest, entityId: string, body: Body) {
      const { lineAmounts, subtotal, taxAmount, total } = orderTotals(body.lines);
      if (body.deliveryDate && body.deliveryDate < body.orderDate) {
        return { refused: new Refusal(400, refusal('order_delivery_before_order', `The delivery date ${body.deliveryDate} is before the order date ${body.orderDate}`,
          { date: body.deliveryDate, orderDate: body.orderDate })) };
      }
      // A purchase order line has nowhere to keep a discount: the price is the net price.
      const discounted = body.lines.findIndex((l) => Money.isPositive(l.discountAmount));
      if (!k.hasDiscount && discounted >= 0) {
        return { refused: new Refusal(400, refusal('purchase_order_discount', `Line ${discounted + 1}: a purchase order takes the net price, not a discount`,
          { line: discounted + 1 })) };
      }
      for (const [index, line] of lineAmounts.entries()) {
        if (Money.lt(line.net, 0)) {
          return { refused: new Refusal(400, refusal('order_discount_exceeds_line', `Line ${index + 1}: the discount is more than the line's amount`,
            { line: index + 1 })) };
        }
      }
      const partyId = kind === 'sales' ? body.customerId : body.supplierId;
      const problem = await referenceProblem(fastify.pg, request.tenantContext!.tenantId, entityId, kind, partyId, body.currency, body.lines);
      if (problem) return { refused: problem };
      return { partyId, lineAmounts, subtotal, taxAmount, total };
    }

    async function insertLines(client: PoolClient, orderId: string, body: Body, lineAmounts: ReturnType<typeof orderTotals>['lineAmounts']) {
      for (const [index, line] of body.lines.entries()) {
        const amounts = lineAmounts[index]!;
        const values = [orderId, index + 1, line.itemId, line.warehouseId ?? null, line.quantity, line.unitPrice,
          Money.toString(amounts.tax), Money.toString(amounts.total)];
        await client.query(
          k.hasDiscount
            ? `INSERT INTO ${k.lineTable} (order_id, line_number, item_id, warehouse_id, quantity, unit_price, tax_amount, line_total, discount_amount)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`
            : `INSERT INTO ${k.lineTable} (order_id, line_number, item_id, warehouse_id, quantity, unit_price, tax_amount, line_total)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          k.hasDiscount ? [...values, line.discountAmount] : values
        );
      }
    }

    const numberTaken = (error: unknown, number: string) => {
      const e = error as { code?: string; constraint?: string };
      return e.code === '23505' && e.constraint === `${k.table}_legal_entity_id_order_number_key`
        ? refusal('order_number_taken', `Order ${number} already exists`, { number }) : null;
    };

    // Change an open order: a sales order while it stands, a purchase order while nothing has been received
    // against it (a receipt locks the order, so the two cannot cross). Lines are replaced as a whole.
    const orderEditBody = kind === 'sales' ? SalesOrderSchema.omit({ idempotencyKey: true }) : PurchaseOrderSchema.omit({ idempotencyKey: true });
    fastify.put(`/entities/:entityId/${k.path}/:orderId`, {
      schema: { body: orderEditBody, response: { 200: OrderRefOut, ...OrderRefused } },
      preHandler: [requireEntityContext, requirePermission(k.create)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
      const body = (request.body as z.output<typeof orderEditBody>) as Body;
      const checked = await checkOrder(request, entityId, body);
      if ('refused' in checked) return reply.code(checked.refused!.status).send(checked.refused!.body);
      try {
        const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
          const order = (await client.query(`SELECT order_number, status FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
            [orderId, entityId])).rows[0] as { order_number: string; status: string } | undefined;
          if (!order) return { status: 404, body: refusal('order_not_found', 'Order not found') };
          if (order.status !== 'DRAFT') {
            return { status: 409, body: refusal('order_not_open', `Order ${order.order_number} is ${order.status.toLowerCase()} already`,
              { number: order.order_number, status: order.status }) };
          }
          const gone = await progressed(client, orderId);
          if (gone) {
            return { status: 409, body: gone === 'received'
              ? refusal('order_received_fixed', `Goods were received on order ${order.order_number}: it can no longer change`, { number: order.order_number })
              : gone === 'invoiced'
                ? refusal('order_invoiced_fixed', `Order ${order.order_number} is invoiced: it can no longer change`, { number: order.order_number })
                : refusal('order_delivered_fixed', `Goods were delivered on order ${order.order_number}: it can no longer change`, { number: order.order_number }) };
          }
          await client.query(
            `UPDATE ${k.table} SET ${k.partyColumn} = $2, order_number = COALESCE(NULLIF($3, ''), order_number), order_date = $4, currency = $5,
               subtotal = $6, tax_amount = $7, total_amount = $8, delivery_date = $9, updated_at = now() WHERE id = $1`,
            [orderId, checked.partyId, body.orderNumber, body.orderDate, body.currency,
              Money.toString(checked.subtotal), Money.toString(checked.taxAmount), Money.toString(checked.total), body.deliveryDate ?? null]
          );
          await client.query(`DELETE FROM ${k.lineTable} WHERE order_id = $1`, [orderId]);
          await insertLines(client, orderId, body, checked.lineAmounts);
          return { status: 200, body: { id: orderId, order_number: body.orderNumber || order.order_number, status: order.status } };
        });
        return reply.code(outcome.status).send(outcome.body);
      } catch (error) {
        const taken = numberTaken(error, body.orderNumber);
        if (taken) return reply.code(409).send(taken);
        throw error;
      }
    });

    fastify.post(`/entities/:entityId/${k.path}`, {
      schema: { body: schema, response: { 200: OrderRefOut, 201: OrderRefOut, ...OrderRefused } },
      preHandler: [requireEntityContext, requirePermission(k.create)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(Params, request.params, 'params');
      const body = (request.body as z.output<typeof schema>) as z.infer<typeof SalesOrderSchema> & z.infer<typeof PurchaseOrderSchema>;
      const checked = await checkOrder(request, entityId, body);
      if ('refused' in checked) return reply.code(checked.refused!.status).send(checked.refused!.body);
      const { partyId, lineAmounts, subtotal, taxAmount, total } = checked;
      const tenantId = request.tenantContext!.tenantId;

      try {
        const order = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, k.table, entityId, body.idempotencyKey);
          const existing = await client.query(`SELECT id, order_number, status FROM ${k.table} WHERE legal_entity_id = $1 AND idempotency_key = $2`,
            [entityId, body.idempotencyKey]);
          if (existing.rows.length > 0) return existing.rows[0];
          const number = body.orderNumber || await takeSeriesNumber(client, entityId, k.series, body.orderDate);
          if (!number) throw new Refusal(400, refusal('order_number_needed', 'Give the order a number: the company has no numbering series for it'));
          const header = await client.query(
            `INSERT INTO ${k.table} (tenant_id, legal_entity_id, ${k.partyColumn}, order_number, order_date,
               currency, subtotal, tax_amount, total_amount, status, idempotency_key, created_by, delivery_date)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'DRAFT',$10,$11,$12)
             RETURNING id, order_number, status`,
            [tenantId, entityId, partyId, number, body.orderDate, body.currency, Money.toString(subtotal),
              Money.toString(taxAmount), Money.toString(total), body.idempotencyKey, request.tenantContext!.userId, body.deliveryDate ?? null]
          );
          await insertLines(client, header.rows[0].id, body, lineAmounts);
          return header.rows[0];
        });
        return reply.code(201).send(order);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        const taken = numberTaken(error, body.orderNumber);
        if (taken) return reply.code(409).send(taken);
        throw error;
      }
    });

    // Change when the goods are expected on an open order (null: no date), even once some have moved.
    const deliveryDateBody = z.object({ deliveryDate: dateSchema.nullable() });
    fastify.post(`/entities/:entityId/${k.path}/:orderId/delivery-date`, {
      schema: { body: deliveryDateBody, response: { 200: DeliveryDateOut, ...OrderRefused } },
      preHandler: [requireEntityContext, requirePermission(k.create)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
      const { deliveryDate } = (request.body as z.output<typeof deliveryDateBody>);
      const order = (await fastify.pg.query(`SELECT order_number, order_date::text AS order_date, status FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2`,
        [orderId, entityId])).rows[0] as { order_number: string; order_date: string; status: string } | undefined;
      if (!order) return reply.code(404).send(refusal('order_not_found', 'Order not found'));
      if (order.status !== 'DRAFT') {
        return reply.code(409).send(refusal('order_not_open', `Order ${order.order_number} is ${order.status.toLowerCase()} already`,
          { number: order.order_number, status: order.status }));
      }
      if (deliveryDate && deliveryDate < order.order_date) {
        return reply.code(400).send(refusal('order_delivery_before_order', `The delivery date ${deliveryDate} is before the order date ${order.order_date}`,
          { date: deliveryDate, orderDate: order.order_date }));
      }
      await fastify.pg.query(`UPDATE ${k.table} SET delivery_date = $2, updated_at = now() WHERE id = $1`, [orderId, deliveryDate]);
      return { id: orderId, delivery_date: deliveryDate };
    });

    // The company's orders, newest first.
    fastify.get(`/entities/:entityId/${k.path}`, {
      schema: { response: { 200: OrderListOut } },
      preHandler: [requireEntityContext, requirePermission(k.read)],
    }, async (request: FastifyRequest) => {
      const { entityId } = parseRequest(Params, request.params, 'params');
      const result = await fastify.pg.query(
        `SELECT o.id, o.order_number, o.order_date::text AS order_date, o.delivery_date::text AS delivery_date, o.currency, o.subtotal, o.tax_amount, o.total_amount, o.status,
                o.${k.partyColumn} AS party_id, p.name AS party_name
           FROM ${k.table} o JOIN ${k.party} p ON p.id = o.${k.partyColumn}
          WHERE o.legal_entity_id = $1
          ORDER BY o.order_date DESC, o.created_at DESC
          LIMIT 500`,
        [entityId]
      );
      return { orders: result.rows };
    });

    // One order with its lines.
    fastify.get(`/entities/:entityId/${k.path}/:orderId`, {
      schema: { response: { 200: OrderDetailOut, ...OrderRefused } },
      preHandler: [requireEntityContext, requirePermission(k.read)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
      const header = await fastify.pg.query(
        `SELECT o.id, o.order_number, o.order_date::text AS order_date, o.delivery_date::text AS delivery_date, o.currency, o.subtotal, o.tax_amount, o.total_amount, o.status,
                o.${k.partyColumn} AS party_id, p.name AS party_name
           FROM ${k.table} o JOIN ${k.party} p ON p.id = o.${k.partyColumn}
          WHERE o.id = $1 AND o.legal_entity_id = $2`,
        [orderId, entityId]
      );
      if (header.rows.length === 0) return reply.code(404).send(refusal('order_not_found', 'Order not found'));
      const lines = await fastify.pg.query(
        `SELECT l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id, l.quantity, l.unit_price,
                ${k.hasDiscount ? 'l.discount_amount' : '0::numeric AS discount_amount'}, l.tax_amount, l.line_total
                ${kind === 'purchase' ? ', l.id, l.received_quantity' : `, l.id, i.sales_account_id, l.delivered_quantity, l.returned_quantity,
                  COALESCE((SELECT SUM(b.quantity) FROM ar_invoice_line b WHERE b.sales_order_line_id = l.id), 0)::numeric(19,6) AS invoiced_quantity`}
           FROM ${k.lineTable} l JOIN item i ON i.id = l.item_id
          WHERE l.order_id = $1 ORDER BY l.line_number`,
        [orderId]
      );
      // The order also carries its latest email to the supplier or customer (null: never emailed).
      return { ...header.rows[0], email: await orderEmailState(fastify.pg as never, kind, orderId), lines: lines.rows };
    });

    // Cancel a standing order no longer wanted (a purchase order only while nothing has been received against it);
    // close a purchase order partly received that expects nothing more. The reply goes out after the transaction.
    for (const action of ['cancel', 'close'] as const) {
      fastify.post(`/entities/:entityId/${k.path}/:orderId/${action}`, {
        schema: { response: { 200: OrderRefOut, ...OrderRefused } },
        preHandler: [requireEntityContext, requirePermission(k.create)],
      }, async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
        const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
          const order = (await client.query(`SELECT id, order_number, status FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
            [orderId, entityId])).rows[0] as { id: string; order_number: string; status: string } | undefined;
          if (!order) return { status: 404, body: refusal('order_not_found', 'Order not found') };
          const number = order.order_number;
          if (order.status !== 'DRAFT') {
            return { status: 409, body: refusal('order_not_open', `Order ${number} is ${order.status.toLowerCase()} already`, { number, status: order.status }) };
          }
          const started = await progressed(client, orderId);
          if (action === 'cancel' && started) {
            return { status: 409, body: started === 'received'
              ? refusal('order_partly_received', `Goods were received on order ${number}: close it instead of cancelling`, { number })
              : started === 'invoiced'
                ? refusal('order_partly_invoiced', `Order ${number} is invoiced: close it instead of cancelling`, { number })
                : refusal('order_partly_delivered', `Goods were delivered on order ${number}: close it instead of cancelling`, { number }) };
          }
          if (action === 'close' && !started) {
            return { status: 409, body: kind === 'purchase'
              ? refusal('order_nothing_received', `Nothing was received on order ${number}: cancel it instead of closing`, { number })
              : refusal('order_nothing_invoiced', `Nothing is invoiced or delivered on order ${number}: cancel it instead of closing`, { number }) };
          }
          const status = action === 'cancel' ? 'CANCELLED' : 'CLOSED';
          await client.query(`UPDATE ${k.table} SET status = $2, updated_at = now() WHERE id = $1`, [orderId, status]);
          return { status: 200, body: { id: orderId, order_number: number, status } };
        });
        return reply.code(outcome.status).send(outcome.body);
      });
    }
  }

  // Sales order lines with goods still to deliver: what an issue can be recorded against.
  fastify.get('/entities/:entityId/sales-order-lines/to-deliver', {
    schema: { response: { 200: ToDeliverOut } },
    preHandler: [requireEntityContext, requirePermission('sales.order.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const result = await fastify.pg.query(
      `SELECT l.id, o.id AS order_id, o.order_number, o.order_date::text AS order_date, c.name AS customer_name,
              l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id,
              l.quantity::text AS quantity, l.delivered_quantity::text AS delivered_quantity,
              (l.quantity - l.delivered_quantity)::text AS remaining
         FROM sales_order_line l
         JOIN sales_order o ON o.id = l.order_id
         JOIN customer c ON c.id = o.customer_id
         JOIN item i ON i.id = l.item_id
        WHERE o.legal_entity_id = $1 AND o.status = 'DRAFT' AND l.delivered_quantity < l.quantity AND i.item_type = 'STOCK'
        ORDER BY o.order_date, o.order_number, l.line_number
        LIMIT 500`,
      [entityId]
    );
    return { lines: result.rows };
  });

  // Sales order lines with goods delivered and not yet back, whatever the order's state, and invoice lines that sold from stock: what a customer return is recorded against.
  fastify.get('/entities/:entityId/sales-order-lines/to-return', {
    schema: { response: { 200: ToReturnOut } },
    preHandler: [requireEntityContext, requirePermission('sales.order.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const result = await fastify.pg.query(
      `SELECT l.id, o.id AS order_id, o.order_number, o.order_date::text AS order_date, c.name AS customer_name,
              l.line_number, l.item_id, i.code AS item_code, i.name AS item_name,
              -- The line's warehouse, or the one the goods last went out from.
              COALESCE(l.warehouse_id, (SELECT m.from_warehouse_id FROM inventory_movement m
                WHERE m.reference_type = 'sales_order_line' AND m.reference_id = l.id AND m.movement_type = 'ISSUE'
                ORDER BY m.movement_date DESC, m.created_at DESC LIMIT 1)) AS warehouse_id,
              l.delivered_quantity::text AS delivered_quantity, l.returned_quantity::text AS returned_quantity,
              (l.delivered_quantity - l.returned_quantity)::text AS returnable, 'sales_order_line' AS reference_type
         FROM sales_order_line l
         JOIN sales_order o ON o.id = l.order_id
         JOIN customer c ON c.id = o.customer_id
         JOIN item i ON i.id = l.item_id
        WHERE o.legal_entity_id = $1 AND l.delivered_quantity > l.returned_quantity AND i.item_type = 'STOCK'
       UNION ALL
       -- Goods sold straight from stock on a customer invoice: its number and date stand for the order's.
       SELECT l.id, v.id, v.invoice_number, v.invoice_date::text, c.name, l.line_number, l.item_id, i.code, i.name, l.warehouse_id,
              l.quantity::text, x.returned::text, (l.quantity - x.returned)::text, 'ar_invoice_line'
         FROM ar_invoice_line l
         JOIN ar_invoice v ON v.id = l.invoice_id
         JOIN customer c ON c.id = v.customer_id
         JOIN item i ON i.id = l.item_id
         CROSS JOIN LATERAL (SELECT COALESCE(SUM(m.quantity), 0)::numeric(19,6) AS returned FROM inventory_movement m
           WHERE m.reference_type = 'ar_invoice_line' AND m.reference_id = l.id AND m.movement_type = 'RETURN') x
        WHERE v.legal_entity_id = $1 AND v.status NOT IN ('DRAFT', 'CANCELLED') AND l.warehouse_id IS NOT NULL AND l.quantity > x.returned
        ORDER BY order_date DESC, order_number, line_number
        LIMIT 500`,
      [entityId]
    );
    return { lines: result.rows };
  });

  // Purchase order lines with goods still to come: what a receipt can be recorded against.
  fastify.get('/entities/:entityId/purchase-order-lines/to-receive', {
    schema: { response: { 200: ToReceiveOut } },
    preHandler: [requireEntityContext, requirePermission('purchase.order.read')],
  }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(Params, request.params, 'params');
    const result = await fastify.pg.query(
      `SELECT l.id, o.id AS order_id, o.order_number, o.order_date::text AS order_date, o.currency, s.name AS supplier_name,
              l.line_number, l.item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id,
              l.quantity::text AS quantity, l.received_quantity::text AS received_quantity,
              (l.quantity - l.received_quantity)::text AS remaining, l.unit_price::text AS unit_price
         FROM purchase_order_line l
         JOIN purchase_order o ON o.id = l.order_id
         JOIN supplier s ON s.id = o.supplier_id
         JOIN item i ON i.id = l.item_id
        WHERE o.legal_entity_id = $1 AND o.status = 'DRAFT' AND l.received_quantity < l.quantity
        ORDER BY o.order_date, o.order_number, l.line_number
        LIMIT 500`,
      [entityId]
    );
    return { lines: result.rows };
  });
}
