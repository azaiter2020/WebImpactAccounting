import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema } from '../../utils/refusal.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import { isoDate } from '../../utils/request-validation.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Slow-moving stock: what is on hand today in each warehouse and has not gone
 * out of it for at least `days` days before `asOfDate`. Where to look for stock
 * that may be worth less than it cost (a write-down to net realisable value,
 * IAS 2.28).
 *
 * "Gone out" is any posted movement that took the item out of that warehouse
 * (an issue, a transfer away, a return to the supplier, a decrease, a count
 * that found less, material issued to production). Stock that never went out
 * counts from the first day it came in. A write-down or its reversal moves no
 * goods, so it is neither. The figures are today's stock (GET /inventory-stock),
 * with the write-down still standing on it.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type SlowStockLine = {
  warehouseId: string; warehouseCode: string; warehouseName: string; warehouseNameAr: string | null;
  itemId: string; code: string; name: string; nameAr: string | null;
  quantity: string; value: string; averageCost: string; writtenDown: string;
  lastOut: string | null; firstIn: string | null; idleDays: number;
};
export type SlowStock = { asOfDate: string; days: number; currency: string; lines: SlowStockLine[]; totalValue: string; totalWrittenDown: string };

type Row = {
  warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_name_ar: string | null;
  item_id: string; code: string; name: string; name_ar: string | null;
  quantity: string; value: string; written_down: string; last_out: string | null; first_in: string | null; idle_days: number;
};

export async function buildSlowStock(db: Queryable, entityId: string, asOfDate: string, days: number): Promise<Omit<SlowStock, 'currency'>> {
  const rows = (await db.query(
    `WITH dated AS (
       SELECT s.warehouse_id, s.item_id, s.on_hand_quantity, s.stock_value, s.written_down,
              (SELECT MAX(m.movement_date) FROM inventory_movement m
                WHERE m.item_id = s.item_id AND m.from_warehouse_id = s.warehouse_id AND m.status = 'POSTED' AND m.movement_date <= $2::date) AS last_out,
              (SELECT MIN(m.movement_date) FROM inventory_movement m
                WHERE m.item_id = s.item_id AND m.to_warehouse_id = s.warehouse_id AND m.status = 'POSTED' AND m.quantity_change >= 0
                  AND m.movement_type NOT IN ('WRITE_DOWN', 'WRITE_DOWN_REVERSAL', 'LANDED_COST') AND m.movement_date <= $2::date) AS first_in
       FROM inventory_stock s
       WHERE s.legal_entity_id = $1 AND s.location_id IS NULL AND s.on_hand_quantity > 0
     )
     SELECT d.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, w.name_ar AS warehouse_name_ar,
            d.item_id, i.code, i.name, i.name_ar,
            d.on_hand_quantity::text AS quantity, d.stock_value::text AS value, d.written_down::text AS written_down,
            d.last_out::text AS last_out, d.first_in::text AS first_in,
            ($2::date - COALESCE(d.last_out, d.first_in, $2::date))::int AS idle_days
     FROM dated d
     JOIN warehouse w ON w.id = d.warehouse_id
     JOIN item i ON i.id = d.item_id
     WHERE ($2::date - COALESCE(d.last_out, d.first_in, $2::date)) >= $3
     ORDER BY idle_days DESC, d.stock_value DESC, i.code, w.code`,
    [entityId, asOfDate, days]
  )).rows as Row[];

  let totalValue = Money.ZERO;
  let totalWrittenDown = Money.ZERO;
  const lines = rows.map((r): SlowStockLine => {
    totalValue = Money.add(totalValue, r.value);
    totalWrittenDown = Money.add(totalWrittenDown, r.written_down);
    return {
      warehouseId: r.warehouse_id, warehouseCode: r.warehouse_code, warehouseName: r.warehouse_name, warehouseNameAr: r.warehouse_name_ar,
      itemId: r.item_id, code: r.code, name: r.name, nameAr: r.name_ar,
      quantity: Money.toString(r.quantity, QUANTITY_SCALE), value: Money.toString(r.value),
      averageCost: Money.toString(Money.round(Money.div(r.value, r.quantity))), writtenDown: Money.toString(r.written_down),
      lastOut: r.last_out, firstIn: r.first_in, idleDays: r.idle_days,
    };
  });
  return { asOfDate, days, lines, totalValue: Money.toString(totalValue), totalWrittenDown: Money.toString(totalWrittenDown) };
}

const SlowStockSchema = z.object({
  asOfDate: z.string(),
  days: z.number().int(),
  currency: z.string(),
  lines: z.array(z.object({
    warehouseId: z.string().uuid(), warehouseCode: z.string(), warehouseName: z.string(), warehouseNameAr: z.string().nullable(),
    itemId: z.string().uuid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(),
    quantity: z.string(), value: z.string(), averageCost: z.string(), writtenDown: z.string(),
    lastOut: z.string().nullable(), firstIn: z.string().nullable(), idleDays: z.number().int(),
  })),
  totalValue: z.string(),
  totalWrittenDown: z.string(),
});

export async function slowStockRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/slow-moving-stock', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({
        asOfDate: isoDate,
        days: z.coerce.number().int().min(0).max(3650).default(90),
      }),
      response: { 200: SlowStockSchema, 400: RefusalSchema },
      tags: ['Inventory'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read'), requirePermission(SEES_COST)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { asOfDate, days } = request.query;
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({ ...(await buildSlowStock(fastify.pg, entityId, asOfDate, days)), currency });
  });
}
