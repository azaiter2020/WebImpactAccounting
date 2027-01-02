import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { QUANTITY_SCALE } from './inventory-valuation.js';
import { isoDate } from '../../utils/request-validation.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Stock valuation for a window of dates, at moving weighted average cost, for
 * the whole company: each item's quantity and value at the start, what came in
 * and went out during the window, and what was left at the end, grouped by
 * inventory account.
 *
 * Built from what each posted movement did to the company's stock
 * (quantity_change, value_change), the figures the inventory reconciliation
 * sums, so the closing value of each account is the reconciliation's stock
 * value at the end date. A transfer between warehouses changes neither, so it
 * is not in or out. A movement that adds quantity (or, at no quantity, value)
 * counts as in; one that takes it away, as out.
 *
 * Not by warehouse: a transfer keeps only a rounded unit cost, so a
 * warehouse's past value can't be rebuilt exactly. Today's stock by warehouse
 * is GET /inventory-stock.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

type Figures = {
  openingQuantity: string; openingValue: string; inQuantity: string; inValue: string;
  outQuantity: string; outValue: string; closingQuantity: string; closingValue: string;
};
export type StockValuationItem = Figures & { itemId: string; code: string; name: string; nameAr: string | null; averageCost: string | null };
export type StockValuationAccount = { accountId: string | null; code: string | null; name: string | null; openingValue: string; inValue: string; outValue: string; closingValue: string; items: StockValuationItem[] };
export type StockValuation = { fromDate: string; toDate: string; currency: string; accounts: StockValuationAccount[]; totals: Pick<Figures, 'openingValue' | 'inValue' | 'outValue' | 'closingValue'> };

type Row = {
  item_id: string; code: string; name: string; name_ar: string | null; account_id: string | null; account_code: string | null; account_name: string | null;
  opening_quantity: string; opening_value: string; in_quantity: string; in_value: string; out_quantity: string; out_value: string;
};

export async function buildStockValuation(db: Queryable, entityId: string, fromDate: string, toDate: string): Promise<Omit<StockValuation, 'currency'>> {
  const rows = (await db.query(
    `WITH moved AS (
       SELECT m.item_id, m.movement_date, m.quantity_change AS q, m.value_change AS v,
              (m.quantity_change > 0 OR (m.quantity_change = 0 AND m.value_change > 0)) AS incoming
       FROM inventory_movement m
       WHERE m.legal_entity_id = $1 AND m.status = 'POSTED' AND m.movement_date <= $3::date
     )
     SELECT i.id AS item_id, i.code, i.name, i.name_ar, a.id AS account_id, a.code AS account_code, a.name_en AS account_name,
            COALESCE(SUM(mv.q) FILTER (WHERE mv.movement_date < $2::date), 0)::text AS opening_quantity,
            COALESCE(SUM(mv.v) FILTER (WHERE mv.movement_date < $2::date), 0)::text AS opening_value,
            COALESCE(SUM(mv.q) FILTER (WHERE mv.movement_date >= $2::date AND mv.incoming), 0)::text AS in_quantity,
            COALESCE(SUM(mv.v) FILTER (WHERE mv.movement_date >= $2::date AND mv.incoming), 0)::text AS in_value,
            COALESCE(-SUM(mv.q) FILTER (WHERE mv.movement_date >= $2::date AND NOT mv.incoming), 0)::text AS out_quantity,
            COALESCE(-SUM(mv.v) FILTER (WHERE mv.movement_date >= $2::date AND NOT mv.incoming), 0)::text AS out_value
     FROM moved mv
     JOIN item i ON i.id = mv.item_id
     LEFT JOIN account a ON a.id = i.inventory_account_id
     GROUP BY i.id, i.code, i.name, i.name_ar, a.id, a.code, a.name_en
     ORDER BY a.code NULLS LAST, i.code`,
    [entityId, fromDate, toDate]
  )).rows as Row[];

  const qty = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m, QUANTITY_SCALE);
  const val = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);
  const accounts = new Map<string, StockValuationAccount & { sums: Money[] }>();
  const totals = [Money.ZERO, Money.ZERO, Money.ZERO, Money.ZERO];
  for (const r of rows) {
    const closingQuantity = Money.sub(Money.add(r.opening_quantity, r.in_quantity), r.out_quantity);
    const closingValue = Money.sub(Money.add(r.opening_value, r.in_value), r.out_value);
    // An item nothing happened to and nothing is left of: leave it out.
    if ([r.opening_quantity, r.opening_value, r.in_quantity, r.in_value, r.out_quantity, r.out_value].every((x) => Money.isZero(Money.of(x)))) continue;
    const key = r.account_id ?? '';
    let account = accounts.get(key);
    if (!account) {
      account = { accountId: r.account_id, code: r.account_code, name: r.account_name, openingValue: '', inValue: '', outValue: '', closingValue: '', items: [], sums: [Money.ZERO, Money.ZERO, Money.ZERO, Money.ZERO] };
      accounts.set(key, account);
    }
    const values = [Money.of(r.opening_value), Money.of(r.in_value), Money.of(r.out_value), closingValue];
    values.forEach((v, i) => { account.sums[i] = Money.add(account.sums[i]!, v); totals[i] = Money.add(totals[i]!, v); });
    account.items.push({
      itemId: r.item_id, code: r.code, name: r.name, nameAr: r.name_ar,
      openingQuantity: qty(r.opening_quantity), openingValue: val(r.opening_value),
      inQuantity: qty(r.in_quantity), inValue: val(r.in_value),
      outQuantity: qty(r.out_quantity), outValue: val(r.out_value),
      closingQuantity: qty(closingQuantity), closingValue: val(closingValue),
      averageCost: Money.isZero(closingQuantity) ? null : val(Money.round(Money.div(closingValue, closingQuantity))),
    });
  }
  return {
    fromDate,
    toDate,
    accounts: [...accounts.values()].map(({ sums, ...a }) => ({
      ...a, openingValue: val(sums[0]!), inValue: val(sums[1]!), outValue: val(sums[2]!), closingValue: val(sums[3]!),
    })),
    totals: { openingValue: val(totals[0]!), inValue: val(totals[1]!), outValue: val(totals[2]!), closingValue: val(totals[3]!) },
  };
}

const dateSchema = isoDate;
const ValueShape = { openingValue: z.string(), inValue: z.string(), outValue: z.string(), closingValue: z.string() };
const ValuationSchema = z.object({
  fromDate: z.string(),
  toDate: z.string(),
  currency: z.string(),
  accounts: z.array(z.object({
    accountId: z.string().uuid().nullable(), code: z.string().nullable(), name: z.string().nullable(), ...ValueShape,
    items: z.array(z.object({
      itemId: z.string().uuid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(), averageCost: z.string().nullable(),
      openingQuantity: z.string(), inQuantity: z.string(), outQuantity: z.string(), closingQuantity: z.string(), ...ValueShape,
    })),
  })),
  totals: z.object(ValueShape),
});

export async function stockValuationRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/stock-valuation', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({ fromDate: dateSchema, toDate: dateSchema }),
      response: { 200: ValuationSchema, 400: RefusalSchema },
      tags: ['Inventory'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read'), requirePermission(SEES_COST)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fromDate, toDate } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({ ...(await buildStockValuation(fastify.pg, entityId, fromDate, toDate)), currency });
  });
}
