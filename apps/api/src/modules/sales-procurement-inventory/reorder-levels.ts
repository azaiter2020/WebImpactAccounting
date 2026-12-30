import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { InventoryRefused, ReorderLevelListOut, ReorderLevelOut } from './inventory-schemas.js';
import { StockToReorderOut } from './inventory-schemas.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import type { Queryable } from '../../plugins/queryable.js';

/**
 * Reorder levels (migration 20261222220000): for an item in a warehouse, the
 * level at which to buy more (reorder point) and how much to buy at a time
 * (reorder quantity), with the supplier usually bought from.
 *
 * The stock-to-reorder list sets each level against what is expected:
 *
 *   expected = on hand + still to come on open purchase orders
 *                      - still to go on open sales orders
 *
 * counting only order lines for that warehouse (a line naming no warehouse is
 * not counted anywhere). At or below the reorder point, it suggests enough
 * reorder quantities to bring the expected stock above the point. The last
 * price paid (on a purchase order, from the level's supplier when it has one)
 * is given to help draft the order. Nothing here posts or orders.
 */

/** Whole reorder quantities that take `expected` above `point`; 0 while it is above already. */
export function reorderSuggestion(point: MoneyInput, quantity: MoneyInput, expected: MoneyInput): string {
  if (Money.gt(expected, point)) return Money.toString(Money.ZERO, QUANTITY_SCALE);
  const short = Money.sub(point, expected);
  // One more lot than fits in the shortfall: exactly at the point is not above it.
  const lots = Money.toDecimal(Money.div(short, quantity)).floor().plus(1);
  return Money.toString(Money.mul(lots, quantity), QUANTITY_SCALE);
}

const LevelSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  reorderPoint: decimal('nonnegative'),
  reorderQuantity: decimal('positive', 6),
  supplierId: z.string().uuid().nullable().optional(),
});

const LEVEL_SELECT = `
  SELECT l.id, l.item_id, i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar,
         l.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, w.name_ar AS warehouse_name_ar,
         l.reorder_point::text AS reorder_point, l.reorder_quantity::text AS reorder_quantity,
         s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name, s.name_ar AS supplier_name_ar, s.currency AS supplier_currency,
         l.updated_at
  FROM item_reorder_level l JOIN item i ON i.id = l.item_id JOIN warehouse w ON w.id = l.warehouse_id LEFT JOIN supplier s ON s.id = l.supplier_id`;

/** A row of LEVEL_SELECT; the supplier's columns are null when the level has none. */
type LevelRow = {
  id: string; item_id: string; item_code: string; item_name: string; item_name_ar: string | null;
  warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_name_ar: string | null;
  reorder_point: string; reorder_quantity: string; updated_at: string;
  supplier_id: string | null; supplier_code: string | null; supplier_name: string | null; supplier_name_ar: string | null; supplier_currency: string | null;
};

function levelOut(r: LevelRow) {
  return {
    id: r.id as string,
    itemId: r.item_id as string, itemCode: r.item_code as string, itemName: r.item_name as string, itemNameAr: (r.item_name_ar as string | null) ?? null,
    warehouseId: r.warehouse_id as string, warehouseCode: r.warehouse_code as string, warehouseName: r.warehouse_name as string,
    warehouseNameAr: (r.warehouse_name_ar as string | null) ?? null,
    reorderPoint: Money.toString(r.reorder_point, QUANTITY_SCALE), reorderQuantity: Money.toString(r.reorder_quantity, QUANTITY_SCALE),
    supplier: r.supplier_id ? { id: r.supplier_id as string, code: r.supplier_code as string, name: r.supplier_name as string, nameAr: (r.supplier_name_ar as string | null) ?? null,
      currency: r.supplier_currency ? String(r.supplier_currency).trim() : null } : null,
    updatedAt: r.updated_at as string,
  };
}

export async function reorderLevelRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  const Params = z.object({ entityId: z.string().uuid() });

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/reorder-levels',
    { schema: { response: { 200: ReorderLevelListOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const { entityId } = parseRequest(Params, request.params);
      const rows = (await pg.query(`${LEVEL_SELECT} WHERE l.legal_entity_id = $1 ORDER BY i.code, w.code`, [entityId])).rows;
      return { levels: rows.map(levelOut) };
    }
  );

  // Set (or change) the level for an item in a warehouse.
  fastify.put<{ Params: { entityId: string } }>(
    '/entities/:entityId/reorder-levels',
    { schema: { body: LevelSchema, response: { 200: ReorderLevelOut, 201: ReorderLevelOut, ...InventoryRefused } }, preHandler: [requireEntityContext, requirePermission('inventory.reorder.manage')] },
    async (request, reply) => {
      const { entityId } = parseRequest(Params, request.params);
      const body = (request.body as z.output<typeof LevelSchema>);
      const { tenantId, userId } = request.tenantContext!;
      const item = (await pg.query('SELECT code, is_active, item_type FROM item WHERE id = $1 AND legal_entity_id = $2', [body.itemId, entityId])).rows[0];
      if (!item) return reply.code(404).send(refusal('item_not_found', 'Item not found'));
      if (!item.is_active) return reply.code(400).send(refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code }));
      if (item.item_type !== 'STOCK') {
        return reply.code(400).send(refusal('item_not_stock', `Item ${item.code} is not a stock item: it has no stock to reorder`, { item: item.code }));
      }
      const warehouse = (await pg.query('SELECT code, is_active FROM warehouse WHERE id = $1 AND legal_entity_id = $2', [body.warehouseId, entityId])).rows[0];
      if (!warehouse) return reply.code(404).send(refusal('warehouse_not_found', 'Warehouse not found'));
      if (!warehouse.is_active) return reply.code(400).send(refusal('warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code }));
      if (body.supplierId) {
        const supplier = (await pg.query('SELECT name, is_active FROM supplier WHERE id = $1 AND legal_entity_id = $2', [body.supplierId, entityId])).rows[0];
        if (!supplier) return reply.code(404).send(refusal('supplier_not_found', 'Supplier not found'));
        if (!supplier.is_active) return reply.code(400).send(refusal('party_inactive', `${supplier.name} is inactive`, { name: supplier.name }));
      }
      const saved = (await pg.query(
        `INSERT INTO item_reorder_level (tenant_id, legal_entity_id, item_id, warehouse_id, reorder_point, reorder_quantity, supplier_id, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (item_id, warehouse_id) DO UPDATE SET reorder_point = EXCLUDED.reorder_point, reorder_quantity = EXCLUDED.reorder_quantity,
           supplier_id = EXCLUDED.supplier_id, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING id, (xmax = 0) AS created`,
        [tenantId, entityId, body.itemId, body.warehouseId, body.reorderPoint, body.reorderQuantity, body.supplierId ?? null, userId]
      )).rows[0] as { id: string; created: boolean };
      const level = (await pg.query(`${LEVEL_SELECT} WHERE l.id = $1`, [saved.id])).rows[0];
      return reply.code(saved.created ? 201 : 200).send(levelOut(level));
    }
  );

  fastify.delete<{ Params: { entityId: string; levelId: string } }>(
    '/entities/:entityId/reorder-levels/:levelId',
    { preHandler: [requireEntityContext, requirePermission('inventory.reorder.manage')] },
    async (request, reply) => {
      const { entityId, levelId } = parseRequest(z.object({ entityId: z.string().uuid(), levelId: z.string().uuid() }), request.params);
      const gone = (await pg.query('DELETE FROM item_reorder_level WHERE id = $1 AND legal_entity_id = $2 RETURNING id', [levelId, entityId])).rows[0];
      if (!gone) return reply.code(404).send(refusal('reorder_level_not_found', 'Reorder level not found'));
      return reply.code(204).send();
    }
  );

  // Each level against the stock expected: what to buy, and the last price paid.
  const stockToReorderQuery = z.object({ all: z.enum(['true', 'false']).optional() });
  fastify.get<{ Params: { entityId: string }; Querystring: Record<string, string> }>(
    '/entities/:entityId/stock-to-reorder',
    { schema: { querystring: stockToReorderQuery, response: { 200: StockToReorderOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request) => {
      const { entityId } = parseRequest(Params, request.params);
      const { all } = parseRequest(stockToReorderQuery, request.query ?? {});
      const rows = (await pg.query(
        `${LEVEL_SELECT.replace('l.updated_at', `l.updated_at,
           COALESCE((SELECT on_hand_quantity FROM inventory_stock st WHERE st.item_id = l.item_id AND st.warehouse_id = l.warehouse_id AND st.location_id IS NULL), 0)::text AS on_hand,
           COALESCE((SELECT SUM(pl.quantity - pl.received_quantity) FROM purchase_order_line pl JOIN purchase_order po ON po.id = pl.order_id
                      WHERE po.status = 'DRAFT' AND pl.item_id = l.item_id AND pl.warehouse_id = l.warehouse_id), 0)::text AS on_order,
           COALESCE((SELECT SUM(GREATEST(sl.quantity - sl.delivered_quantity, 0)) FROM sales_order_line sl JOIN sales_order so ON so.id = sl.order_id
                      WHERE so.status = 'DRAFT' AND sl.item_id = l.item_id AND sl.warehouse_id = l.warehouse_id), 0)::text AS committed,
           (SELECT json_build_object('price', pl.unit_price::text, 'currency', po.currency, 'date', po.order_date::text, 'order', po.order_number)
              FROM purchase_order_line pl JOIN purchase_order po ON po.id = pl.order_id
             WHERE pl.item_id = l.item_id AND po.legal_entity_id = l.legal_entity_id AND po.status <> 'CANCELLED'
               AND (l.supplier_id IS NULL OR po.supplier_id = l.supplier_id)
             ORDER BY po.order_date DESC, po.created_at DESC LIMIT 1) AS last_price`)}
         WHERE l.legal_entity_id = $1 ORDER BY s.code NULLS LAST, i.code, w.code`,
        [entityId]
      )).rows;
      const lines = rows.map((r) => {
        const expected = Money.sub(Money.add(r.on_hand, r.on_order), r.committed);
        const suggested = reorderSuggestion(r.reorder_point, r.reorder_quantity, expected);
        const last = r.last_price as { price: string; currency: string; date: string; order: string } | null;
        return {
          ...levelOut(r),
          onHand: Money.toString(r.on_hand, QUANTITY_SCALE), onOrder: Money.toString(r.on_order, QUANTITY_SCALE),
          committed: Money.toString(r.committed, QUANTITY_SCALE), expected: Money.toString(expected, QUANTITY_SCALE),
          suggested,
          lastPrice: last ? { unitPrice: Money.toString(last.price), currency: last.currency.trim(), orderDate: last.date, orderNumber: last.order } : null,
        };
      });
      return { lines: all === 'true' ? lines : lines.filter((l) => Money.isPositive(l.suggested)) };
    }
  );
}
