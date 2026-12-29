/**
 * Sales by customer and purchases by supplier over a period, in the company's currency:
 * - GET /entities/:entityId/customers/sales?from=&to=
 * - GET /entities/:entityId/suppliers/purchases?from=&to=
 * Per party: posted invoices dated in the period (count, amount before tax), posted credit notes
 * dated in it (before tax), what that leaves, and the same for the period of equal length just
 * before, to compare. Customer write-offs (credit notes marking a bad debt) are not sales returns
 * and are left out. Document amounts are turned into the company's currency at each document's
 * own rate, as when it posted. Read only.
 *
 * By item, from the lines of the same documents:
 * - GET /entities/:entityId/customers/sales-by-item?from=&to=
 * - GET /entities/:entityId/suppliers/purchases-by-item?from=&to=
 * Per item: quantity and amount before tax invoiced, credited, what that leaves, and the period
 * before; lines naming no item are one row without an item. Each line is turned into the
 * company's currency on its own, so totals may differ from the by-party report in the last digit.
 * One item by party (GET .../customers/sales-by-item/:itemId, .../suppliers/purchases-by-item/:itemId,
 * :itemId 'none' for lines without an item): the same line figures per customer or supplier.
 * Sales by item also give each item's cost of goods delivered in the period (stock issued, less
 * customers' returns, at the cost the stock records booked) and so the gross margin. Cost follows
 * the delivery date and sales the invoice date, so goods delivered in one period and invoiced in
 * another move margin between the two.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { isoDate } from '../../utils/request-validation.js';

const day = isoDate;
const Params = z.object({ entityId: z.guid() });
const Query = z.object({ from: day, to: day });
const ItemParams = z.object({ entityId: z.guid(), itemId: z.union([z.guid(), z.literal('none')]) });
const ItemPartyRowSchema = z.object({
  partyId: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(),
  invoices: z.number().int(), quantity: z.string(), invoiced: z.string(), creditedQuantity: z.string(), credited: z.string(), net: z.string(), previousNet: z.string(),
});
const ItemPartiesReplySchema = z.object({
  from: z.string(), to: z.string(), previousFrom: z.string(), previousTo: z.string(), currency: z.string().nullable(),
  item: z.object({ id: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable() }).nullable(),
  rows: z.array(ItemPartyRowSchema),
  totals: z.object({ quantity: z.string(), invoiced: z.string(), credited: z.string(), net: z.string(), previousNet: z.string() }),
});
const RowSchema = z.object({
  partyId: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(),
  invoices: z.number().int(), invoiced: z.string(), credits: z.number().int(), credited: z.string(), net: z.string(), tax: z.string(),
  previousNet: z.string(), lastInvoice: z.string().nullable(),
});
const ReplySchema = z.object({
  from: z.string(), to: z.string(), previousFrom: z.string(), previousTo: z.string(), currency: z.string().nullable(),
  rows: z.array(RowSchema),
  totals: z.object({ invoices: z.number().int(), invoiced: z.string(), credited: z.string(), net: z.string(), tax: z.string(), previousNet: z.string() }),
});

const ItemRowSchema = z.object({
  itemId: z.guid().nullable(), code: z.string().nullable(), name: z.string().nullable(), nameAr: z.string().nullable(),
  /** The item's category, if it has one. */
  category: z.object({ code: z.string(), name: z.string(), nameAr: z.string().nullable() }).nullable(),
  invoices: z.number().int(), quantity: z.string(), invoiced: z.string(), creditedQuantity: z.string(), credited: z.string(), net: z.string(), previousNet: z.string(),
  /** Sales only: cost of goods delivered, in the period and the one before (null for purchases). */
  cost: z.string().nullable(), previousCost: z.string().nullable(),
});
const ItemReplySchema = z.object({
  from: z.string(), to: z.string(), previousFrom: z.string(), previousTo: z.string(), currency: z.string().nullable(),
  rows: z.array(ItemRowSchema),
  totals: z.object({ invoiced: z.string(), credited: z.string(), net: z.string(), previousNet: z.string(), cost: z.string().nullable(), previousCost: z.string().nullable() }),
});

const SIDES = {
  customers: { route: 'sales', party: 'customer', partyColumn: 'customer_id', invoice: 'ar_invoice', credit: 'ar_credit_note', notWriteOff: 'AND NOT c.write_off', read: 'ar.invoice.read', tag: 'Accounts receivable', cost: true },
  suppliers: { route: 'purchases', party: 'supplier', partyColumn: 'supplier_id', invoice: 'ap_invoice', credit: 'ap_credit_note', notWriteOff: '', read: 'ap.invoice.read', tag: 'Accounts payable', cost: false },
} as const;

const shift = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const isDay = (v: string) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
/** The period of the same number of days ending the day before `from`. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return { from: shift(from, -days), to: shift(from, -1) };
}

/** At most this many days per report (about 5 years). */
const MAX_DAYS = 1830;

/** The refusal for a period that is not one or is too long, or null. */
function periodProblem(from: string, to: string) {
  if (!isDay(from) || !isDay(to) || from > to) {
    return refusal('report_period_invalid', `The period ${from} to ${to} is not a period: the start must be on or before the end`, { from, to });
  }
  if (Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1 > MAX_DAYS) {
    return refusal('report_period_too_long', `At most ${MAX_DAYS} days per report`, { max: MAX_DAYS });
  }
  return null;
}

const money = (v: string) => Money.toString(Money.fromString(v));
const baseCurrency = async (db: { query: (sql: string, params: unknown[]) => Promise<{ rows: Array<{ base_currency?: string | null }> }> }, entityId: string) => {
  const currency = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0]?.base_currency ?? null;
  return currency ? String(currency).trim() : null;
};

export async function partySalesRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  for (const [path, s] of Object.entries(SIDES)) {
    fastify.get(`/entities/:entityId/${path}/${s.route}`, {
      schema: { params: Params, querystring: Query, response: { 200: ReplySchema, 400: RefusalSchema }, tags: [s.tag], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request, reply) => {
      const { entityId } = request.params;
      const { from, to } = request.query;
      const problem = periodProblem(from, to);
      if (problem) return reply.code(400).send(problem);
      const before = previousPeriod(from, to);
      // $2..$3 the period, $4..$5 the one before; amounts before tax, at each document's rate.
      const rows = (await fastify.pg.query(
        `WITH docs AS (
           SELECT i.${s.partyColumn} AS party_id, i.invoice_date AS day, 1 AS invoice, 0 AS credit,
                  ROUND(i.subtotal * COALESCE(i.exchange_rate, 1), 4) AS amount, ROUND(i.tax_amount * COALESCE(i.exchange_rate, 1), 4) AS tax
             FROM ${s.invoice} i
            WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND i.original_date IS NULL AND i.invoice_date BETWEEN $4::date AND $3::date
           UNION ALL
           SELECT c.${s.partyColumn}, c.credit_date, 0, 1,
                  -ROUND(c.subtotal * COALESCE(c.exchange_rate, 1), 4), -ROUND(c.tax_amount * COALESCE(c.exchange_rate, 1), 4)
             FROM ${s.credit} c
            WHERE c.legal_entity_id = $1 AND c.status = 'POSTED' ${s.notWriteOff} AND c.credit_date BETWEEN $4::date AND $3::date
         )
         SELECT p.id AS party_id, p.code, p.name, p.name_ar,
                COUNT(*) FILTER (WHERE d.invoice = 1 AND d.day >= $2::date)::int AS invoices,
                COALESCE(SUM(d.amount) FILTER (WHERE d.invoice = 1 AND d.day >= $2::date), 0)::text AS invoiced,
                COUNT(*) FILTER (WHERE d.credit = 1 AND d.day >= $2::date)::int AS credits,
                COALESCE(-SUM(d.amount) FILTER (WHERE d.credit = 1 AND d.day >= $2::date), 0)::text AS credited,
                COALESCE(SUM(d.amount) FILTER (WHERE d.day >= $2::date), 0)::text AS net,
                COALESCE(SUM(d.tax) FILTER (WHERE d.day >= $2::date), 0)::text AS tax,
                COALESCE(SUM(d.amount) FILTER (WHERE d.day <= $5::date), 0)::text AS previous_net,
                (MAX(d.day) FILTER (WHERE d.invoice = 1 AND d.day >= $2::date))::text AS last_invoice
           FROM docs d JOIN ${s.party} p ON p.id = d.party_id
          GROUP BY p.id, p.code, p.name, p.name_ar`,
        [entityId, from, to, before.from, before.to]
      )).rows as Array<{
        party_id: string; code: string; name: string; name_ar: string | null; invoices: number; invoiced: string; credits: number; credited: string;
        net: string; tax: string; previous_net: string; last_invoice: string | null;
      }>;
      const list = rows
        .map((r) => ({
          partyId: r.party_id, code: r.code, name: r.name, nameAr: r.name_ar, invoices: r.invoices, invoiced: money(r.invoiced), credits: r.credits,
          credited: money(r.credited), net: money(r.net), tax: money(r.tax), previousNet: money(r.previous_net), lastInvoice: r.last_invoice,
        }))
        // Biggest in the period first; parties with only earlier documents after, by what they had then.
        .sort((a, b) => Money.cmp(b.net, a.net) || Money.cmp(b.previousNet, a.previousNet) || a.code.localeCompare(b.code));
      const sum = (pick: (r: (typeof list)[number]) => string) => Money.toString(Money.sum(list.map(pick)));
      return {
        from, to, previousFrom: before.from, previousTo: before.to, currency: await baseCurrency(fastify.pg, entityId),
        rows: list,
        totals: {
          invoices: list.reduce((n, r) => n + r.invoices, 0), invoiced: sum((r) => r.invoiced), credited: sum((r) => r.credited),
          net: sum((r) => r.net), tax: sum((r) => r.tax), previousNet: sum((r) => r.previousNet),
        },
      };
    });

    fastify.get(`/entities/:entityId/${path}/${s.route}-by-item`, {
      schema: { params: Params, querystring: Query, response: { 200: ItemReplySchema, 400: RefusalSchema }, tags: [s.tag], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request, reply) => {
      const { entityId } = request.params;
      const { from, to } = request.query;
      const problem = periodProblem(from, to);
      if (problem) return reply.code(400).send(problem);
      const before = previousPeriod(from, to);
      // Line amounts before tax (line total less its tax), at the document's rate.
      const rows = (await fastify.pg.query(
        `WITH lines AS (
           SELECT l.item_id, i.id AS doc_id, i.invoice_date AS day, 1 AS invoice, l.quantity,
                  ROUND((l.line_total - l.tax_amount) * COALESCE(i.exchange_rate, 1), 4) AS amount, 0::numeric AS cost
             FROM ${s.invoice}_line l JOIN ${s.invoice} i ON i.id = l.invoice_id
            WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND i.original_date IS NULL AND i.invoice_date BETWEEN $4::date AND $3::date
           UNION ALL
           SELECT l.item_id, c.id, c.credit_date, 0, l.quantity,
                  -ROUND((l.line_total - l.tax_amount) * COALESCE(c.exchange_rate, 1), 4), 0::numeric
             FROM ${s.credit}_line l JOIN ${s.credit} c ON c.id = l.credit_note_id
            WHERE c.legal_entity_id = $1 AND c.status = 'POSTED' ${s.notWriteOff} AND c.credit_date BETWEEN $4::date AND $3::date
           ${s.cost ? `UNION ALL
           -- Goods out to customers and back from them, at the value the stock records booked.
           SELECT m.item_id, NULL::uuid, m.movement_date, 2, 0, 0, -m.value_change
             FROM inventory_movement m
            WHERE m.legal_entity_id = $1 AND m.status = 'POSTED' AND m.movement_type IN ('ISSUE', 'RETURN') AND m.movement_date BETWEEN $4::date AND $3::date` : ''}
         )
         SELECT x.item_id, it.code, it.name, it.name_ar, ic.code AS category_code, ic.name AS category_name, ic.name_ar AS category_name_ar,
                COUNT(DISTINCT x.doc_id) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date)::int AS invoices,
                COALESCE(SUM(x.quantity) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date), 0)::text AS quantity,
                COALESCE(SUM(x.amount) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date), 0)::text AS invoiced,
                COALESCE(SUM(x.quantity) FILTER (WHERE x.invoice = 0 AND x.day >= $2::date), 0)::text AS credited_quantity,
                COALESCE(-SUM(x.amount) FILTER (WHERE x.invoice = 0 AND x.day >= $2::date), 0)::text AS credited,
                COALESCE(SUM(x.amount) FILTER (WHERE x.day >= $2::date), 0)::text AS net,
                COALESCE(SUM(x.amount) FILTER (WHERE x.day <= $5::date), 0)::text AS previous_net,
                COALESCE(SUM(x.cost) FILTER (WHERE x.day >= $2::date), 0)::text AS cost,
                COALESCE(SUM(x.cost) FILTER (WHERE x.day <= $5::date), 0)::text AS previous_cost
           FROM lines x LEFT JOIN item it ON it.id = x.item_id LEFT JOIN item_category ic ON ic.id = it.category_id
          GROUP BY x.item_id, it.code, it.name, it.name_ar, ic.code, ic.name, ic.name_ar`,
        [entityId, from, to, before.from, before.to]
      )).rows as Array<{
        item_id: string | null; code: string | null; name: string | null; name_ar: string | null; invoices: number; quantity: string; invoiced: string;
        credited_quantity: string; credited: string; net: string; previous_net: string; cost: string; previous_cost: string;
        category_code: string | null; category_name: string | null; category_name_ar: string | null;
      }>;
      const quantity = (v: string) => Money.toString(Money.fromString(v));
      const list = rows
        .map((r) => ({
          itemId: r.item_id, code: r.code, name: r.name, nameAr: r.name_ar,
          category: r.category_code ? { code: r.category_code, name: r.category_name!, nameAr: r.category_name_ar } : null,
          invoices: r.invoices, quantity: quantity(r.quantity), invoiced: money(r.invoiced),
          creditedQuantity: quantity(r.credited_quantity), credited: money(r.credited), net: money(r.net), previousNet: money(r.previous_net),
          cost: s.cost ? money(r.cost) : null, previousCost: s.cost ? money(r.previous_cost) : null,
        }))
        // Biggest first; lines without an item last.
        .sort((a, b) => Number(a.itemId === null) - Number(b.itemId === null) || Money.cmp(b.net, a.net) || Money.cmp(b.previousNet, a.previousNet) || (a.code ?? '').localeCompare(b.code ?? ''));
      const sum = (pick: (r: (typeof list)[number]) => string) => Money.toString(Money.sum(list.map(pick)));
      return {
        from, to, previousFrom: before.from, previousTo: before.to, currency: await baseCurrency(fastify.pg, entityId),
        rows: list,
        totals: {
          invoiced: sum((r) => r.invoiced), credited: sum((r) => r.credited), net: sum((r) => r.net), previousNet: sum((r) => r.previousNet),
          cost: s.cost ? sum((r) => r.cost ?? '0') : null, previousCost: s.cost ? sum((r) => r.previousCost ?? '0') : null,
        },
      };
    });

    fastify.get(`/entities/:entityId/${path}/${s.route}-by-item/:itemId`, {
      schema: {
        params: ItemParams, querystring: Query, response: { 200: ItemPartiesReplySchema, 400: RefusalSchema, 404: RefusalSchema },
        tags: [s.tag], security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request, reply) => {
      const { entityId, itemId } = request.params;
      const { from, to } = request.query;
      const problem = periodProblem(from, to);
      if (problem) return reply.code(400).send(problem);
      const item = itemId === 'none' ? null : (await fastify.pg.query(
        'SELECT id, code, name, name_ar FROM item WHERE id = $1 AND legal_entity_id = $2', [itemId, entityId]
      )).rows[0] as { id: string; code: string; name: string; name_ar: string | null } | undefined;
      if (item === undefined) return reply.code(404).send(refusal('item_not_found', 'Item not found'));
      const before = previousPeriod(from, to);
      // $6: the item, or NULL for lines naming none.
      const rows = (await fastify.pg.query(
        `WITH lines AS (
           SELECT i.${s.partyColumn} AS party_id, i.id AS doc_id, i.invoice_date AS day, 1 AS invoice, l.quantity,
                  ROUND((l.line_total - l.tax_amount) * COALESCE(i.exchange_rate, 1), 4) AS amount
             FROM ${s.invoice}_line l JOIN ${s.invoice} i ON i.id = l.invoice_id
            WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND i.original_date IS NULL AND i.invoice_date BETWEEN $4::date AND $3::date
              AND l.item_id IS NOT DISTINCT FROM $6::uuid
           UNION ALL
           SELECT c.${s.partyColumn}, c.id, c.credit_date, 0, l.quantity,
                  -ROUND((l.line_total - l.tax_amount) * COALESCE(c.exchange_rate, 1), 4)
             FROM ${s.credit}_line l JOIN ${s.credit} c ON c.id = l.credit_note_id
            WHERE c.legal_entity_id = $1 AND c.status = 'POSTED' ${s.notWriteOff} AND c.credit_date BETWEEN $4::date AND $3::date
              AND l.item_id IS NOT DISTINCT FROM $6::uuid
         )
         SELECT p.id AS party_id, p.code, p.name, p.name_ar,
                COUNT(DISTINCT x.doc_id) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date)::int AS invoices,
                COALESCE(SUM(x.quantity) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date), 0)::text AS quantity,
                COALESCE(SUM(x.amount) FILTER (WHERE x.invoice = 1 AND x.day >= $2::date), 0)::text AS invoiced,
                COALESCE(SUM(x.quantity) FILTER (WHERE x.invoice = 0 AND x.day >= $2::date), 0)::text AS credited_quantity,
                COALESCE(-SUM(x.amount) FILTER (WHERE x.invoice = 0 AND x.day >= $2::date), 0)::text AS credited,
                COALESCE(SUM(x.amount) FILTER (WHERE x.day >= $2::date), 0)::text AS net,
                COALESCE(SUM(x.amount) FILTER (WHERE x.day <= $5::date), 0)::text AS previous_net
           FROM lines x JOIN ${s.party} p ON p.id = x.party_id
          GROUP BY p.id, p.code, p.name, p.name_ar`,
        [entityId, from, to, before.from, before.to, item?.id ?? null]
      )).rows as Array<{
        party_id: string; code: string; name: string; name_ar: string | null; invoices: number; quantity: string; invoiced: string;
        credited_quantity: string; credited: string; net: string; previous_net: string;
      }>;
      const list = rows
        .map((r) => ({
          partyId: r.party_id, code: r.code, name: r.name, nameAr: r.name_ar, invoices: r.invoices, quantity: money(r.quantity), invoiced: money(r.invoiced),
          creditedQuantity: money(r.credited_quantity), credited: money(r.credited), net: money(r.net), previousNet: money(r.previous_net),
        }))
        .sort((a, b) => Money.cmp(b.net, a.net) || Money.cmp(b.previousNet, a.previousNet) || a.code.localeCompare(b.code));
      const sum = (pick: (r: (typeof list)[number]) => string) => Money.toString(Money.sum(list.map(pick)));
      return {
        from, to, previousFrom: before.from, previousTo: before.to, currency: await baseCurrency(fastify.pg, entityId),
        item: item ? { id: item.id, code: item.code, name: item.name, nameAr: item.name_ar } : null,
        rows: list,
        totals: { quantity: sum((r) => r.quantity), invoiced: sum((r) => r.invoiced), credited: sum((r) => r.credited), net: sum((r) => r.net), previousNet: sum((r) => r.previousNet) },
      };
    });
  }
}
