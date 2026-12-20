import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requireAnyPermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';

/**
 * Cash forecast in one currency: the cash and bank accounts' ledger balance on a
 * date, then week by week what is expected in (open customer invoices by due
 * date) and out (open supplier invoices by due date; those in a draft payment
 * run on the run's date instead), with the running balance. Past-due amounts
 * come first, as expected now. Nothing is converted: other currencies have
 * their own forecast. A forecast from documents only: no orders, payroll or
 * recurring items.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');
const Query = z.object({
  asOf: day,
  weeks: z.coerce.number().int().min(1).max(52).default(13),
  currency: z.string().length(3).toUpperCase().optional(),
});
const EntityParams = z.object({ entityId: z.guid() });

const Bucket = z.object({
  /** 'overdue' (due before the date), 'week' or 'later' (after the last week). */
  kind: z.enum(['overdue', 'week', 'later']),
  from: z.string().nullable(), to: z.string().nullable(),
  receipts: z.string(), payments: z.string(),
  /** Of the payments, those in draft payment runs. */
  paymentRuns: z.string(),
  net: z.string(), closing: z.string(),
  receiptCount: z.number().int(), paymentCount: z.number().int(),
});

const ForecastSchema = z.object({
  asOf: z.string(), currency: z.string(), baseCurrency: z.string(), weeks: z.number().int(),
  /** Currencies with cash, open invoices or draft runs, for choosing another forecast. */
  currencies: z.array(z.string()),
  opening: z.object({
    total: z.string(),
    accounts: z.array(z.object({ codes: z.array(z.string()), names: z.array(z.string()), balance: z.string() })),
  }),
  buckets: z.array(Bucket),
  /** The lowest running balance and the first period it is reached in. */
  lowest: z.object({ closing: z.string(), from: z.string().nullable() }),
});

export type ForecastItem = { date: string; amount: string; direction: 'in' | 'out'; run?: boolean };
export type ForecastBucket = z.infer<typeof Bucket>;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Puts dated amounts into overdue, weekly and later buckets, with the running balance from the opening one. */
export function forecastBuckets(opening: string, asOf: string, weeks: number, items: ForecastItem[]): ForecastBucket[] {
  const ranges: Array<{ kind: ForecastBucket['kind']; from: string | null; to: string | null }> = [{ kind: 'overdue', from: null, to: addDays(asOf, -1) }];
  for (let w = 0; w < weeks; w++) ranges.push({ kind: 'week', from: addDays(asOf, 7 * w), to: addDays(asOf, 7 * w + 6) });
  ranges.push({ kind: 'later', from: addDays(asOf, 7 * weeks), to: null });
  let running = Money.fromString(opening);
  return ranges.map((range) => {
    const own = items.filter((i) => (range.from === null || i.date >= range.from) && (range.to === null || i.date <= range.to));
    const sum = (list: ForecastItem[]) => Money.sum(list.map((i) => Money.fromString(i.amount)));
    const receipts = sum(own.filter((i) => i.direction === 'in'));
    const payments = sum(own.filter((i) => i.direction === 'out'));
    const net = Money.sub(receipts, payments);
    running = Money.add(running, net);
    return {
      ...range,
      receipts: Money.toString(receipts), payments: Money.toString(payments), paymentRuns: Money.toString(sum(own.filter((i) => i.run))),
      net: Money.toString(net), closing: Money.toString(running),
      receiptCount: own.filter((i) => i.direction === 'in').length, paymentCount: own.filter((i) => i.direction === 'out').length,
    };
  });
}

/** The lowest running balance (the opening one included) and where it is first reached. */
export function lowestPoint(opening: string, buckets: ForecastBucket[]): { closing: string; from: string | null } {
  let lowest = { closing: Money.toString(Money.fromString(opening)), from: null as string | null };
  for (const b of buckets) if (Money.lt(b.closing, lowest.closing)) lowest = { closing: b.closing, from: b.from };
  return lowest;
}

export async function cashForecastRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  fastify.get('/entities/:entityId/reports/cash-forecast', {
    schema: {
      params: EntityParams, querystring: Query,
      response: { 200: ForecastSchema, 404: RefusalSchema }, tags: ['Cash'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requireAnyPermission('accounting.report.view', 'accounting.reconcile', 'cash.account.manage')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { asOf, weeks } = request.query;
    const entity = (await fastify.pg.query('SELECT trim(base_currency) AS base FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base: string } | undefined;
    if (!entity) return reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
    const currency = request.query.currency ?? entity.base;

    // Cash: each ledger account behind the company's cash and bank accounts in the currency, once
    // (two cash accounts may post to one), at its posted balance in that currency on the date (lines in
    // the company's own currency carry only the functional amounts).
    const accounts = (await fastify.pg.query(
      `SELECT array_agg(c.code ORDER BY c.code) AS codes, array_agg(c.name ORDER BY c.code) AS names,
              (SELECT COALESCE(SUM(COALESCE(l.debit_txn, l.debit_func) - COALESCE(l.credit_txn, l.credit_func)), 0) FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
               WHERE l.account_id = c.gl_account_id AND trim(l.currency) = $2 AND h.status = 'POSTED' AND h.accounting_date <= $3
                 AND h.legal_entity_id = $1)::text AS balance
       FROM cash_account c
       WHERE c.legal_entity_id = $1 AND trim(c.currency) = $2 AND c.is_active
       GROUP BY c.gl_account_id ORDER BY min(c.code)`,
      [entityId, currency, asOf]
    )).rows as Array<{ codes: string[]; names: string[]; balance: string }>;
    const opening = Money.toString(Money.sum(accounts.map((a) => Money.fromString(a.balance))));

    const items = (await fastify.pg.query(
      `SELECT due_date::text AS date, (total_amount - paid_amount)::text AS amount, 'in' AS direction, false AS run
       FROM ar_invoice WHERE legal_entity_id = $1 AND trim(currency) = $2 AND status = 'POSTED' AND total_amount > paid_amount
       UNION ALL
       SELECT i.due_date::text, (i.total_amount - i.paid_amount - COALESCE(q.amount, 0))::text, 'out', false
       FROM ap_invoice i
       LEFT JOIN (SELECT l.invoice_id, SUM(l.amount) AS amount FROM ap_payment_run_line l JOIN ap_payment_run r ON r.id = l.run_id
                  WHERE r.status = 'DRAFT' GROUP BY l.invoice_id) q ON q.invoice_id = i.id
       WHERE i.legal_entity_id = $1 AND trim(i.currency) = $2 AND i.status = 'POSTED'
         AND i.total_amount - i.paid_amount - COALESCE(q.amount, 0) > 0
       UNION ALL
       SELECT r.payment_date::text, SUM(l.amount)::text, 'out', true
       FROM ap_payment_run r JOIN ap_payment_run_line l ON l.run_id = r.id
       WHERE r.legal_entity_id = $1 AND trim(r.currency) = $2 AND r.status = 'DRAFT'
       GROUP BY r.id, r.payment_date`,
      [entityId, currency]
    )).rows as ForecastItem[];

    const buckets = forecastBuckets(opening, asOf, weeks, items);
    const currencies = (await fastify.pg.query(
      `SELECT DISTINCT trim(currency) AS c FROM (
         SELECT currency FROM cash_account WHERE legal_entity_id = $1 AND is_active
         UNION SELECT currency FROM ar_invoice WHERE legal_entity_id = $1 AND status = 'POSTED' AND total_amount > paid_amount
         UNION SELECT currency FROM ap_invoice WHERE legal_entity_id = $1 AND status = 'POSTED' AND total_amount > paid_amount
       ) x ORDER BY 1`,
      [entityId]
    )).rows.map((r: { c: string }) => r.c);
    return {
      asOf, currency, baseCurrency: entity.base, weeks,
      currencies: currencies.includes(currency) ? currencies : [...currencies, currency].sort(),
      opening: { total: opening, accounts: accounts.map((a) => ({ codes: a.codes, names: a.names, balance: Money.toString(a.balance) })) },
      buckets,
      lowest: lowestPoint(opening, buckets),
    };
  });
}
