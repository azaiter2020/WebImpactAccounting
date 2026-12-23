/**
 * The prices an item was sold or bought at, newest first, from posted invoices:
 * - GET /entities/:entityId/items/:itemId/sales-prices     (who may read customer invoices)
 * - GET /entities/:entityId/items/:itemId/purchase-prices  (who may read supplier invoices)
 * Each line: date, invoice, customer or supplier, quantity, unit price in the invoice's currency and
 * in the company's (at the invoice's rate). With the lowest, highest and quantity-weighted average
 * unit price in the company's currency over the lines given. Credit notes are left out: they say
 * what was given back, not a price. Read only.
 *
 * And per supplier, the last price paid for each item in one currency, for a purchase order's lines
 * to start at: GET /entities/:entityId/suppliers/:supplierId/last-prices?currency= (who may read
 * supplier invoices). The newest posted invoice line naming the item, in that currency.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';

const Params = z.object({ entityId: z.guid(), itemId: z.guid() });
const Query = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const LineSchema = z.object({
  invoiceId: z.guid(), invoiceNumber: z.string(), date: z.string(),
  partyId: z.guid(), partyCode: z.string(), partyName: z.string(), partyNameAr: z.string().nullable(),
  quantity: z.string(), unitPrice: z.string(), currency: z.string(), unitPriceFunctional: z.string(),
});
const ReplySchema = z.object({
  item: z.object({ id: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable() }),
  currency: z.string().nullable(),
  lines: z.array(LineSchema),
  /** Over the lines given, in the company's currency; null without lines. */
  summary: z.object({ lowest: z.string(), highest: z.string(), average: z.string(), quantity: z.string() }).nullable(),
});

const SIDES = [
  { route: 'sales-prices', invoice: 'ar_invoice', party: 'customer', partyColumn: 'customer_id', read: 'ar.invoice.read', tag: 'Accounts receivable' },
  { route: 'purchase-prices', invoice: 'ap_invoice', party: 'supplier', partyColumn: 'supplier_id', read: 'ap.invoice.read', tag: 'Accounts payable' },
] as const;

const LastPricesReply = z.object({
  currency: z.string(),
  prices: z.array(z.object({ itemId: z.guid(), unitPrice: z.string(), date: z.string(), invoiceNumber: z.string() })),
});

export async function itemPriceRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/suppliers/:supplierId/last-prices', {
    schema: {
      params: z.object({ entityId: z.guid(), supplierId: z.guid() }),
      querystring: z.object({ currency: z.string().length(3).toUpperCase() }),
      response: { 200: LastPricesReply, 404: RefusalSchema }, tags: ['Accounts payable'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('ap.invoice.read')],
  }, async (request, reply) => {
    const { entityId, supplierId } = request.params;
    const { currency } = request.query;
    const supplier = (await fastify.pg.query('SELECT id FROM supplier WHERE id = $1 AND legal_entity_id = $2', [supplierId, entityId])).rows[0];
    if (!supplier) return reply.code(404).send(refusal('supplier_not_found', 'Supplier not found'));
    const rows = (await fastify.pg.query(
      `SELECT DISTINCT ON (l.item_id) l.item_id, l.unit_price::text AS unit_price, i.invoice_date::text AS date, i.invoice_number
         FROM ap_invoice_line l JOIN ap_invoice i ON i.id = l.invoice_id
        WHERE i.legal_entity_id = $1 AND i.supplier_id = $2 AND i.journal_id IS NOT NULL AND l.item_id IS NOT NULL AND TRIM(i.currency) = $3
        ORDER BY l.item_id, i.invoice_date DESC, i.created_at DESC, l.line_number DESC`,
      [entityId, supplierId, currency]
    )).rows as Array<{ item_id: string; unit_price: string; date: string; invoice_number: string }>;
    return {
      currency,
      prices: rows.map((r) => ({ itemId: r.item_id, unitPrice: Money.toString(Money.fromString(r.unit_price)), date: r.date, invoiceNumber: r.invoice_number })),
    };
  });

  for (const s of SIDES) {
    fastify.get(`/entities/:entityId/items/:itemId/${s.route}`, {
      schema: { params: Params, querystring: Query, response: { 200: ReplySchema, 404: RefusalSchema }, tags: [s.tag], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request, reply) => {
      const { entityId, itemId } = request.params;
      const item = (await fastify.pg.query(
        'SELECT id, code, name, name_ar FROM item WHERE id = $1 AND legal_entity_id = $2', [itemId, entityId]
      )).rows[0] as { id: string; code: string; name: string; name_ar: string | null } | undefined;
      if (!item) return reply.code(404).send(refusal('item_not_found', 'Item not found'));
      const rows = (await fastify.pg.query(
        `SELECT i.id AS invoice_id, i.invoice_number, i.invoice_date::text AS date, p.id AS party_id, p.code AS party_code, p.name AS party_name,
                p.name_ar AS party_name_ar, l.quantity::text AS quantity, l.unit_price::text AS unit_price, TRIM(i.currency) AS currency,
                ROUND(l.unit_price * COALESCE(i.exchange_rate, 1), 4)::text AS unit_price_functional
           FROM ${s.invoice}_line l
           JOIN ${s.invoice} i ON i.id = l.invoice_id
           JOIN ${s.party} p ON p.id = i.${s.partyColumn}
          WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND l.item_id = $2
          ORDER BY i.invoice_date DESC, i.invoice_number DESC, l.line_number
          LIMIT $3`,
        [entityId, itemId, request.query.limit]
      )).rows as Array<{
        invoice_id: string; invoice_number: string; date: string; party_id: string; party_code: string; party_name: string; party_name_ar: string | null;
        quantity: string; unit_price: string; currency: string; unit_price_functional: string;
      }>;
      const money = (v: string) => Money.toString(Money.fromString(v));
      const lines = rows.map((r) => ({
        invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, date: r.date, partyId: r.party_id, partyCode: r.party_code, partyName: r.party_name,
        partyNameAr: r.party_name_ar, quantity: money(r.quantity), unitPrice: money(r.unit_price), currency: r.currency, unitPriceFunctional: money(r.unit_price_functional),
      }));
      let summary: z.infer<typeof ReplySchema>['summary'] = null;
      if (lines.length > 0) {
        const prices = lines.map((l) => l.unitPriceFunctional);
        const quantity = Money.sum(lines.map((l) => l.quantity));
        const value = Money.sum(lines.map((l) => Money.mul(l.quantity, l.unitPriceFunctional)));
        summary = {
          lowest: prices.reduce((a, b) => (Money.cmp(a, b) <= 0 ? a : b)),
          highest: prices.reduce((a, b) => (Money.cmp(a, b) >= 0 ? a : b)),
          average: Money.toString(Money.round(Money.div(value, quantity))),
          quantity: Money.toString(quantity),
        };
      }
      const currency = (await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0]?.base_currency as string | null | undefined;
      return {
        item: { id: item.id, code: item.code, name: item.name, nameAr: item.name_ar },
        currency: currency ? String(currency).trim() : null,
        lines, summary,
      };
    });
  }
}
