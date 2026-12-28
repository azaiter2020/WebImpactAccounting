/**
 * The order book: open order lines with goods still to move, the soonest expected first.
 * - GET /entities/:entityId/sales-orders/open-lines?asOf=: still to deliver to customers. Each line
 *   says how many days late it is (after the order's delivery date), and whether the stock on hand
 *   covers it once the lines due before it in the same warehouse have taken theirs.
 * - GET /entities/:entityId/purchase-orders/open-lines?asOf=: still to come from suppliers, with lateness.
 * Only stock items: they are the ones delivered and received by stock movements. Read only.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { isoDate } from '../../utils/request-validation.js';

const Params = z.object({ entityId: z.guid() });
const Query = z.object({ asOf: isoDate });
const LineSchema = z.object({
  orderId: z.guid(), orderNumber: z.string(), orderDate: z.string(), deliveryDate: z.string().nullable(), partyName: z.string(),
  lineNumber: z.number().int(), itemCode: z.string(), itemName: z.string(), warehouseCode: z.string().nullable(),
  ordered: z.string(), moved: z.string(), remaining: z.string(), currency: z.string(), remainingValue: z.string(),
  /** Days past the delivery date on asOf (0 when not yet due), null when the order has no date. */
  daysLate: z.number().int().nullable(),
  /** Sales only: stock on hand where the line goes out from, less what the lines due before it need; and whether that covers this line. */
  available: z.string().nullable(), covered: z.boolean().nullable(),
});
const ReplySchema = z.object({ asOf: z.string(), lines: z.array(LineSchema), truncated: z.boolean() });

const LIMIT = 1000;
const KINDS = {
  sales: { path: 'sales-orders', table: 'sales_order', lineTable: 'sales_order_line', party: 'customer', partyColumn: 'customer_id', moved: 'delivered_quantity', permission: 'sales.order.read', tag: 'Sales' },
  purchase: { path: 'purchase-orders', table: 'purchase_order', lineTable: 'purchase_order_line', party: 'supplier', partyColumn: 'supplier_id', moved: 'received_quantity', permission: 'purchase.order.read', tag: 'Purchasing' },
} as const;

/** numeric(19,6) quantities as exact integers of millionths. */
const SCALE = BigInt(1_000_000);
const units = (v: string) => {
  const [w, f = ''] = v.split('.');
  return BigInt(w || '0') * SCALE + BigInt((f + '000000').slice(0, 6));
};
const text = (u: bigint) => {
  const frac = (u % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `${u / SCALE}${frac ? `.${frac}` : ''}`;
};

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

type Row = {
  order_id: string; order_number: string; order_date: string; delivery_date: string | null; party_name: string; line_number: number;
  item_id: string; item_code: string; item_name: string; warehouse_id: string | null; warehouse_code: string | null;
  ordered: string; moved: string; remaining: string; currency: string; remaining_value: string;
};

export async function orderBookRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  for (const [kind, k] of Object.entries(KINDS)) {
    fastify.get(`/entities/:entityId/${k.path}/open-lines`, {
      schema: { params: Params, querystring: Query, response: { 200: ReplySchema }, tags: [k.tag], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(k.permission)],
    }, async (request) => {
      const { entityId } = request.params;
      const { asOf } = request.query;
      const rows = (await fastify.pg.query(
        `SELECT o.id AS order_id, o.order_number, o.order_date::text AS order_date, o.delivery_date::text AS delivery_date, p.name AS party_name,
                l.line_number, i.id AS item_id, i.code AS item_code, i.name AS item_name, l.warehouse_id, w.code AS warehouse_code,
                l.quantity::text AS ordered, l.${k.moved}::text AS moved, (l.quantity - l.${k.moved})::text AS remaining, trim(o.currency) AS currency,
                round((l.line_total - l.tax_amount) / l.quantity * (l.quantity - l.${k.moved}), 4)::text AS remaining_value
           FROM ${k.lineTable} l
           JOIN ${k.table} o ON o.id = l.order_id
           JOIN ${k.party} p ON p.id = o.${k.partyColumn}
           JOIN item i ON i.id = l.item_id
           LEFT JOIN warehouse w ON w.id = l.warehouse_id
          WHERE o.legal_entity_id = $1 AND o.status = 'DRAFT' AND o.order_date <= $2::date
            AND l.${k.moved} < l.quantity AND i.item_type = 'STOCK'
          ORDER BY o.delivery_date NULLS LAST, o.order_date, o.order_number, l.line_number
          LIMIT ${LIMIT + 1}`,
        [entityId, asOf]
      )).rows as Row[];
      const truncated = rows.length > LIMIT;
      const shown = rows.slice(0, LIMIT);

      // Sales: what is on hand now, per item and warehouse (and per item across warehouses, for lines naming none).
      const left = new Map<string, bigint>();
      if (kind === 'sales' && shown.length > 0) {
        const stock = (await fastify.pg.query(
          `SELECT item_id, warehouse_id, on_hand_quantity::text AS quantity FROM inventory_stock
            WHERE legal_entity_id = $1 AND item_id = ANY($2::uuid[])`,
          [entityId, [...new Set(shown.map((r) => r.item_id))]]
        )).rows as Array<{ item_id: string; warehouse_id: string; quantity: string }>;
        for (const s of stock) {
          left.set(`${s.item_id}|${s.warehouse_id}`, units(s.quantity));
          left.set(`${s.item_id}|*`, (left.get(`${s.item_id}|*`) ?? BigInt(0)) + units(s.quantity));
        }
      }

      const lines = shown.map((r) => {
        let available: string | null = null;
        let covered: boolean | null = null;
        if (kind === 'sales') {
          // Lines come soonest-due first, so each takes from what the earlier ones left.
          const key = `${r.item_id}|${r.warehouse_id ?? '*'}`;
          const free = left.get(key) ?? BigInt(0);
          const need = units(r.remaining);
          available = text(free > BigInt(0) ? free : BigInt(0));
          covered = free >= need;
          left.set(key, free - need);
          if (r.warehouse_id) left.set(`${r.item_id}|*`, (left.get(`${r.item_id}|*`) ?? BigInt(0)) - need);
        }
        return {
          orderId: r.order_id, orderNumber: r.order_number, orderDate: r.order_date, deliveryDate: r.delivery_date, partyName: r.party_name,
          lineNumber: r.line_number, itemCode: r.item_code, itemName: r.item_name, warehouseCode: r.warehouse_code,
          ordered: text(units(r.ordered)), moved: text(units(r.moved)), remaining: text(units(r.remaining)), currency: r.currency, remainingValue: r.remaining_value,
          daysLate: r.delivery_date ? Math.max(0, daysBetween(r.delivery_date, asOf)) : null,
          available, covered,
        };
      });
      return { asOf, lines, truncated };
    });
  }
}
