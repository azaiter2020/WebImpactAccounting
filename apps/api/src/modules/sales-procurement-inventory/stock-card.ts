import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * The stock card of one item over a window of dates: what it held before the
 * window, every posted movement in it in the order it was recorded, with the
 * running balance after each, and what it held at the end.
 *
 * For the whole company the card follows each movement's effect on the
 * company's stock (quantity_change, value_change), the figures the stock
 * valuation and the inventory reconciliation sum, so its closing value is the
 * valuation's. A transfer between warehouses is listed but changes nothing.
 *
 * For one warehouse the card counts quantities only: a movement that is not a
 * transfer touches exactly one warehouse and carries its own quantity change,
 * and a transfer takes its quantity out of one and into the other. A transfer
 * keeps only a rounded unit cost, so a warehouse's past value can't be rebuilt
 * exactly, and the card does not pretend to.
 */

export const STOCK_CARD_MAX_LINES = 5000;

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type StockCardLine = {
  movementId: string; date: string; number: string; type: string;
  fromWarehouse: string | null; toWarehouse: string | null; orderNumber: string | null; invoiceNumber: string | null; journalNumber: string | null;
  quantityIn: string; quantityOut: string; valueChange: string | null; unitCost: string | null;
  balanceQuantity: string; balanceValue: string | null;
};
export type StockCard = {
  item: { id: string; code: string; name: string; nameAr: string | null; unit: string | null };
  warehouse: { id: string; code: string; name: string; nameAr: string | null } | null;
  fromDate: string; toDate: string; currency: string;
  opening: { quantity: string; value: string | null };
  lines: StockCardLine[];
  totals: { quantityIn: string; quantityOut: string; valueIn: string | null; valueOut: string | null };
  closing: { quantity: string; value: string | null; averageCost: string | null };
};

export type CardRow = {
  id: string; movement_date: string; movement_number: string; movement_type: string;
  from_warehouse: string | null; to_warehouse: string | null; order_number: string | null; invoice_number?: string | null; journal_number: string | null;
  unit_cost: string | null; q: string; v: string | null;
};

/** Running balances from the opening through each row; values only when `withValues`. */
export function runCard(opening: { quantity: string; value: string }, rows: CardRow[], withValues: boolean) {
  const qty = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m, QUANTITY_SCALE);
  const val = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);
  let quantity = Money.of(opening.quantity);
  let value = Money.of(opening.value);
  let [quantityIn, quantityOut, valueIn, valueOut] = [Money.ZERO, Money.ZERO, Money.ZERO, Money.ZERO];
  const lines: StockCardLine[] = rows.map((r) => {
    const q = Money.of(r.q);
    const v = Money.of(r.v ?? '0');
    quantity = Money.add(quantity, q);
    value = Money.add(value, v);
    if (Money.isPositive(q)) quantityIn = Money.add(quantityIn, q); else quantityOut = Money.sub(quantityOut, q);
    if (Money.isPositive(v)) valueIn = Money.add(valueIn, v); else valueOut = Money.sub(valueOut, v);
    return {
      movementId: r.id, date: r.movement_date, number: r.movement_number, type: r.movement_type,
      fromWarehouse: r.from_warehouse, toWarehouse: r.to_warehouse, orderNumber: r.order_number, invoiceNumber: r.invoice_number ?? null, journalNumber: r.journal_number,
      quantityIn: qty(Money.isPositive(q) ? q : Money.ZERO), quantityOut: qty(Money.isNegative(q) ? Money.neg(q) : Money.ZERO),
      valueChange: withValues ? val(v) : null, unitCost: r.unit_cost,
      balanceQuantity: qty(quantity), balanceValue: withValues ? val(value) : null,
    };
  });
  return {
    opening: { quantity: qty(opening.quantity), value: withValues ? val(opening.value) : null },
    lines,
    totals: { quantityIn: qty(quantityIn), quantityOut: qty(quantityOut), valueIn: withValues ? val(valueIn) : null, valueOut: withValues ? val(valueOut) : null },
    closing: {
      quantity: qty(quantity), value: withValues ? val(value) : null,
      averageCost: withValues && !Money.isZero(quantity) ? val(Money.round(Money.div(value, quantity))) : null,
    },
  };
}

/**
 * The tail of a select over one item's movements the card counts: what each did
 * to the stock the card follows (q), then FROM and WHERE.
 * Parameters: $1 entity, $2 item, $3 warehouse or null.
 */
function cardSource(warehouseId: string | null) {
  if (!warehouseId) {
    return `, m.quantity_change AS q FROM inventory_movement m
            WHERE m.legal_entity_id = $1 AND m.item_id = $2 AND m.status = 'POSTED' AND $3::uuid IS NULL`;
  }
  return `, CASE WHEN m.movement_type <> 'TRANSFER' THEN m.quantity_change
                 WHEN m.to_warehouse_id = $3 THEN m.quantity ELSE -m.quantity END AS q
          FROM inventory_movement m
          WHERE m.legal_entity_id = $1 AND m.item_id = $2 AND m.status = 'POSTED'
            AND (m.from_warehouse_id = $3 OR m.to_warehouse_id = $3)`;
}

export async function buildStockCard(db: Queryable, entityId: string, itemId: string, warehouseId: string | null, fromDate: string, toDate: string) {
  const source = cardSource(warehouseId);
  const params = [entityId, itemId, warehouseId];
  const opening = (await db.query(
    `SELECT COALESCE(SUM(q), 0)::text AS quantity, COALESCE(SUM(v), 0)::text AS value
     FROM (SELECT m.value_change AS v ${source} AND m.movement_date < $4::date) x`,
    [...params, fromDate]
  )).rows[0] as { quantity: string; value: string };
  const count = (await db.query(
    `SELECT COUNT(*)::int AS n FROM (SELECT 1 AS one ${source} AND m.movement_date BETWEEN $4::date AND $5::date) x`,
    [...params, fromDate, toDate]
  )).rows[0] as { n: number };
  if (count.n > STOCK_CARD_MAX_LINES) return { tooMany: count.n } as const;
  const rows = (await db.query(
    `SELECT x.*, fw.code AS from_warehouse, tw.code AS to_warehouse, j.journal_number,
            COALESCE(po.order_number, so.order_number) AS order_number, COALESCE(inv.invoice_number, bill.invoice_number) AS invoice_number
     FROM (SELECT m.id, m.movement_date::text AS movement_date, m.movement_number, m.movement_type, m.created_at,
                  m.from_warehouse_id, m.to_warehouse_id, m.journal_id, m.reference_type, m.reference_id,
                  m.unit_cost::text AS unit_cost, m.value_change AS v ${source} AND m.movement_date BETWEEN $4::date AND $5::date) x
     LEFT JOIN warehouse fw ON fw.id = x.from_warehouse_id
     LEFT JOIN warehouse tw ON tw.id = x.to_warehouse_id
     LEFT JOIN journal_header j ON j.id = x.journal_id
     LEFT JOIN purchase_order_line pl ON x.reference_type = 'purchase_order_line' AND pl.id = x.reference_id
     LEFT JOIN purchase_order po ON po.id = pl.order_id
     LEFT JOIN sales_order_line sl ON x.reference_type = 'sales_order_line' AND sl.id = x.reference_id
     LEFT JOIN sales_order so ON so.id = sl.order_id
     LEFT JOIN ar_invoice_line il ON x.reference_type = 'ar_invoice_line' AND il.id = x.reference_id
     LEFT JOIN ar_invoice inv ON inv.id = il.invoice_id
     LEFT JOIN ap_invoice_line bl ON x.reference_type = 'ap_invoice_line' AND bl.id = x.reference_id
     LEFT JOIN ap_invoice bill ON bill.id = bl.invoice_id
     ORDER BY x.movement_date, x.created_at, x.movement_number`,
    [...params, fromDate, toDate]
  )).rows as Array<CardRow & { v: string }>;
  return { card: runCard(opening, rows.map((r) => ({ ...r, q: String(r.q), v: String(r.v) })), warehouseId === null) } as const;
}

const dateSchema = isoDate;
const n = z.string().nullable();
const StockCardSchema = z.object({
  item: z.object({ id: z.string().uuid(), code: z.string(), name: z.string(), nameAr: n, unit: n }),
  warehouse: z.object({ id: z.string().uuid(), code: z.string(), name: z.string(), nameAr: n }).nullable(),
  fromDate: z.string(), toDate: z.string(), currency: z.string(),
  opening: z.object({ quantity: z.string(), value: n }),
  lines: z.array(z.object({
    movementId: z.string().uuid(), date: z.string(), number: z.string(), type: z.string(),
    fromWarehouse: n, toWarehouse: n, orderNumber: n, invoiceNumber: n, journalNumber: n,
    quantityIn: z.string(), quantityOut: z.string(), valueChange: n, unitCost: n,
    balanceQuantity: z.string(), balanceValue: n,
  })),
  totals: z.object({ quantityIn: z.string(), quantityOut: z.string(), valueIn: n, valueOut: n }),
  closing: z.object({ quantity: z.string(), value: n, averageCost: n }),
});

export async function stockCardRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/items/:itemId/stock-card', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), itemId: z.string().uuid() }),
      querystring: z.object({ fromDate: dateSchema, toDate: dateSchema, warehouseId: z.string().uuid().optional() }),
      response: { 200: StockCardSchema, 400: RefusalSchema, 404: RefusalSchema, 422: RefusalSchema },
      tags: ['Inventory'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read')],
  }, async (request, reply) => {
    const { entityId, itemId } = request.params;
    const { fromDate, toDate, warehouseId } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const item = (await fastify.pg.query(
      `SELECT i.id, i.code, i.name, i.name_ar, u.code AS base_uom_code FROM item i LEFT JOIN uom u ON u.id = i.base_uom_id WHERE i.id = $1 AND i.legal_entity_id = $2`, [itemId, entityId]
    )).rows[0] as { id: string; code: string; name: string; name_ar: string | null; base_uom_code: string | null } | undefined;
    if (!item) return reply.code(404).send(refusal('item_not_found', 'Item not found'));
    let warehouse: StockCard['warehouse'] = null;
    if (warehouseId) {
      const w = (await fastify.pg.query(
        'SELECT id, code, name, name_ar FROM warehouse WHERE id = $1 AND legal_entity_id = $2', [warehouseId, entityId]
      )).rows[0] as { id: string; code: string; name: string; name_ar: string | null } | undefined;
      if (!w) return reply.code(404).send(refusal('warehouse_not_found', 'Warehouse not found'));
      warehouse = { id: w.id, code: w.code, name: w.name, nameAr: w.name_ar };
    }
    const built = await buildStockCard(fastify.pg, entityId, itemId, warehouseId ?? null, fromDate, toDate);
    if ('tooMany' in built) {
      return reply.code(422).send(refusal('stock_card_too_large',
        `The item has ${built.tooMany} movements in these dates, more than ${STOCK_CARD_MAX_LINES} on one card; choose a shorter window`,
        { count: built.tooMany, max: STOCK_CARD_MAX_LINES }));
    }
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({
      item: { id: item.id, code: item.code, name: item.name, nameAr: item.name_ar, unit: item.base_uom_code },
      warehouse, fromDate, toDate, currency, ...built.card,
    });
  });
}
