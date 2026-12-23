/**
 * Delivery notes for a sales order: the goods that went out against it (posted ISSUE movements on its
 * lines), one note per delivery date. Goods for one order line from one
 * warehouse that day make one line, which says how much was ordered, how much went out that day,
 * from which warehouse, and how much is still to come after that day.
 * - GET /entities/:entityId/sales-orders/:orderId/deliveries
 * Read only: the movements are recorded on the inventory screen, which posts them.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';

const Params = z.object({ entityId: z.guid(), orderId: z.guid() });
const LineSchema = z.object({
  movementNumbers: z.array(z.string()), lineNumber: z.number().int(), itemCode: z.string(), itemName: z.string(), itemNameAr: z.string().nullable(),
  unit: z.string(), ordered: z.string(), quantity: z.string(), toCome: z.string(), warehouseCode: z.string().nullable(), warehouseName: z.string().nullable(),
});
const ReplySchema = z.object({
  order: z.object({ id: z.guid(), orderNumber: z.string(), orderDate: z.string(), status: z.string(), customerId: z.guid() }),
  deliveries: z.array(z.object({ date: z.string(), lines: z.array(LineSchema) })),
});

type Row = {
  movement_numbers: string[]; movement_date: string; line_id: string; line_number: number; item_code: string; item_name: string; item_name_ar: string | null;
  unit: string; ordered: string; quantity: string; delivered_through: string; returned_through: string; warehouse_code: string | null; warehouse_name: string | null;
};

/** a - b - c for decimal strings of up to 6 decimals, exactly (numeric(19,6)). */
const SCALE = 6;
const toUnits = (v: string) => {
  const negative = v.startsWith('-');
  const [w, f = ''] = v.replace('-', '').split('.');
  const units = BigInt(w || '0') * BigInt(10 ** SCALE) + BigInt((f + '0'.repeat(SCALE)).slice(0, SCALE) || '0');
  return negative ? -units : units;
};
const fromUnits = (u: bigint) => {
  const negative = u < BigInt(0);
  const abs = negative ? -u : u;
  const base = BigInt(10 ** SCALE);
  const frac = (abs % base).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${abs / base}${frac ? `.${frac}` : ''}`;
};
const plain = (v: string) => fromUnits(toUnits(v));
export const leftAfter = (ordered: string, delivered: string, returned: string) => {
  const left = toUnits(ordered) - toUnits(delivered) + toUnits(returned);
  return fromUnits(left < BigInt(0) ? BigInt(0) : left);
};

export async function deliveryNoteRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  fastify.get('/entities/:entityId/sales-orders/:orderId/deliveries', {
    schema: { params: Params, response: { 200: ReplySchema, 404: RefusalSchema }, tags: ['Sales'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('sales.order.read')],
  }, async (request, reply) => {
    const { entityId, orderId } = request.params;
    const order = (await fastify.pg.query(
      `SELECT id, order_number, order_date::text AS order_date, status, customer_id FROM sales_order WHERE id = $1 AND legal_entity_id = $2`,
      [orderId, entityId]
    )).rows[0];
    if (!order) return reply.code(404).send(refusal('order_not_found', 'Order not found'));
    // What is still to come after a day counts every delivery up to that day, less goods that came back by then.
    const rows = (await fastify.pg.query(
      `SELECT array_agg(m.movement_number ORDER BY m.movement_number) AS movement_numbers, m.movement_date::text AS movement_date, l.id AS line_id, l.line_number,
              i.code AS item_code, i.name AS item_name, i.name_ar AS item_name_ar, u.code AS unit,
              l.quantity::text AS ordered, SUM(m.quantity)::text AS quantity,
              (SELECT COALESCE(SUM(d.quantity), 0) FROM inventory_movement d
                WHERE d.reference_type = 'sales_order_line' AND d.reference_id = l.id AND d.movement_type = 'ISSUE'
                  AND d.status = 'POSTED' AND d.movement_date <= m.movement_date)::text AS delivered_through,
              (SELECT COALESCE(SUM(r.quantity), 0) FROM inventory_movement r
                WHERE r.reference_type = 'sales_order_line' AND r.reference_id = l.id AND r.movement_type = 'RETURN'
                  AND r.status = 'POSTED' AND r.movement_date <= m.movement_date)::text AS returned_through,
              w.code AS warehouse_code, w.name AS warehouse_name
         FROM inventory_movement m
         JOIN sales_order_line l ON l.id = m.reference_id
         JOIN item i ON i.id = l.item_id
         JOIN uom u ON u.id = i.base_uom_id
         LEFT JOIN warehouse w ON w.id = m.from_warehouse_id
        WHERE m.reference_type = 'sales_order_line' AND m.movement_type = 'ISSUE' AND m.status = 'POSTED'
          AND l.order_id = $1 AND m.legal_entity_id = $2
        GROUP BY m.movement_date, l.id, l.line_number, l.quantity, i.code, i.name, i.name_ar, u.code, w.code, w.name
        ORDER BY m.movement_date, l.line_number, w.code`,
      [orderId, entityId]
    )).rows as Row[];

    const deliveries: Array<{ date: string; lines: Array<z.infer<typeof LineSchema>> }> = [];
    for (const r of rows) {
      let day = deliveries[deliveries.length - 1];
      if (!day || day.date !== r.movement_date) { day = { date: r.movement_date, lines: [] }; deliveries.push(day); }
      day.lines.push({
        movementNumbers: r.movement_numbers, lineNumber: r.line_number, itemCode: r.item_code, itemName: r.item_name, itemNameAr: r.item_name_ar,
        unit: r.unit, ordered: plain(r.ordered), quantity: plain(r.quantity), toCome: leftAfter(r.ordered, r.delivered_through, r.returned_through),
        warehouseCode: r.warehouse_code, warehouseName: r.warehouse_name,
      });
    }
    return {
      order: { id: order.id, orderNumber: order.order_number, orderDate: order.order_date, status: order.status, customerId: order.customer_id },
      deliveries,
    };
  });
}
