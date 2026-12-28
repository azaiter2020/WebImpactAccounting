import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requireAnyPermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { upcoming, type Frequency } from '../accounting/recurring-journals.js';
import { invoiceTotals, type InvoiceLine } from './invoice-drafts.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Cash forecast in one currency: the cash and bank accounts' ledger balance on a
 * date, then week by week what is expected in (open customer invoices by due
 * date) and out (open supplier invoices by due date; those in a draft payment
 * run on the run's date instead), with the running balance. Past-due amounts
 * come first, as expected now. Nothing is converted: other currencies have
 * their own forecast.
 *
 * Recurring invoices count too, marked as such: the draft invoices their
 * templates have made (not yet posted), and the invoices active templates will
 * make whose due date falls within the weeks shown (none are projected beyond
 * them). Paused templates are left out until they run again.
 *
 * In the company's own currency, payroll too: the net pay of submitted or
 * posted payroll runs not yet paid, on the payroll date. What payroll owes the
 * authorities (deductions withheld, employer contributions) is given as a total
 * but not placed in a week: when it is due is for the tax reviewer (PD-007). And employee expense
 * claims submitted or approved and not yet paid back, on the claim's date (most are due now), and
 * approved advances not paid yet, on their date. Each employee's claims are netted against their open
 * advances (cash already gone), on their earliest claim's date. No orders.
 */

/** At most this many future invoices are projected from one template (a weekly horizon of 52 weeks needs 13 quarterly or 12 monthly). */
const MAX_PROJECTED = 60;

const day = isoDate;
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
  /** Of the receipts and payments, those from recurring invoices not yet posted (drafts made, or still to be made). */
  recurringReceipts: z.string(), recurringPayments: z.string(),
  /** Of the payments, net pay of payroll runs not yet paid. */
  payroll: z.string(),
  /** Of the payments, employee expense claims submitted or approved and not yet paid back, and approved advances not yet paid. */
  claims: z.string(),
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
  /** Company currency only (else null): payroll deductions and employer contributions posted but not yet paid over, not in the weeks. */
  payrollOwed: z.object({ deductions: z.string(), contributions: z.string() }).nullable(),
});

export type ForecastItem = { date: string; amount: string; direction: 'in' | 'out'; run?: boolean; recurring?: boolean; payroll?: boolean; claim?: boolean };

export type RecurringTemplate = {
  kind: 'AR' | 'AP'; frequency: Frequency; day_of_month: number; due_days: number; next_date: string | null; end_date: string | null;
  lines: Array<Pick<InvoiceLine, 'quantity' | 'unitPrice' | 'discountAmount' | 'taxAmount'>>;
};

/** The invoices an active template will make whose due date is on or before `horizon`: each its due date and total. */
export function projectedInvoices(t: RecurringTemplate, horizon: string): ForecastItem[] {
  // Saved as the form sent them: a line may leave out its quantity (1) or tax (0).
  const lines = (t.lines ?? []).map((l) => ({ quantity: l.quantity ?? '1', unitPrice: l.unitPrice, discountAmount: l.discountAmount, taxAmount: l.taxAmount ?? '0' }));
  const total = Money.toString(invoiceTotals(lines).total);
  if (!Money.gt(total, '0')) return [];
  return upcoming(t.next_date, t.frequency, t.day_of_month, t.end_date, MAX_PROJECTED)
    .map((date) => addDays(date, t.due_days))
    .filter((due) => due <= horizon)
    .map((due) => ({ date: due, amount: total, direction: t.kind === 'AR' ? 'in' as const : 'out' as const, recurring: true }));
}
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
      recurringReceipts: Money.toString(sum(own.filter((i) => i.recurring && i.direction === 'in'))),
      recurringPayments: Money.toString(sum(own.filter((i) => i.recurring && i.direction === 'out'))),
      payroll: Money.toString(sum(own.filter((i) => i.payroll))),
      claims: Money.toString(sum(own.filter((i) => i.claim))),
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
               WHERE l.account_id = c.gl_account_id AND trim(l.currency) = $2 AND h.posted_at IS NOT NULL AND h.accounting_date <= $3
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

    // Drafts made by recurring templates, by due date, until someone posts them.
    const drafts = (await fastify.pg.query(
      `SELECT i.due_date::text AS date, i.total_amount::text AS amount, 'in' AS direction, true AS recurring
       FROM ar_invoice i JOIN recurring_invoice_occurrence o ON o.invoice_id = i.id AND o.outcome = 'CREATED'
       WHERE i.legal_entity_id = $1 AND trim(i.currency) = $2 AND i.status = 'DRAFT' AND i.total_amount > 0
       UNION ALL
       SELECT i.due_date::text, i.total_amount::text, 'out', true
       FROM ap_invoice i JOIN recurring_invoice_occurrence o ON o.invoice_id = i.id AND o.outcome = 'CREATED'
       WHERE i.legal_entity_id = $1 AND trim(i.currency) = $2 AND i.status = 'DRAFT' AND i.total_amount > 0`,
      [entityId, currency]
    )).rows as ForecastItem[];
    // And those active templates are still to make, within the weeks shown.
    const templates = (await fastify.pg.query(
      `SELECT kind, frequency, day_of_month, due_days, next_date::text AS next_date, end_date::text AS end_date, template->'lines' AS lines
       FROM recurring_invoice WHERE legal_entity_id = $1 AND status = 'ACTIVE' AND upper(template->>'currency') = $2`,
      [entityId, currency]
    )).rows as RecurringTemplate[];
    const horizon = addDays(asOf, 7 * weeks - 1);
    items.push(...drafts, ...templates.flatMap((t) => projectedInvoices(t, horizon)));

    // Payroll is in the company's own currency.
    let payrollOwed: { deductions: string; contributions: string } | null = null;
    if (currency === entity.base) {
      items.push(...(await fastify.pg.query(
        `SELECT payroll_date::text AS date, (net_total - advance_recovery_total)::text AS amount, 'out' AS direction, true AS payroll
         FROM payroll_run WHERE legal_entity_id = $1 AND status IN ('SUBMITTED', 'POSTED') AND paid_date IS NULL AND net_total - advance_recovery_total > 0`,
        [entityId]
      )).rows as ForecastItem[]);
      items.push(...(await fastify.pg.query(
        `SELECT min(c.claim_date)::text AS date, GREATEST(SUM(c.total) - COALESCE((
                  SELECT SUM(d.amount - d.settled_amount - d.returned_amount) FROM employee_advance d
                  WHERE d.legal_entity_id = $1 AND d.employee_id = c.employee_id AND d.status = 'PAID'), 0), 0)::text AS amount,
                'out' AS direction, true AS claim
         FROM expense_claim c WHERE c.legal_entity_id = $1 AND c.status IN ('SUBMITTED', 'APPROVED')
         GROUP BY c.employee_id
         UNION ALL
         SELECT advance_date::text, amount::text, 'out', true FROM employee_advance WHERE legal_entity_id = $1 AND status = 'APPROVED'`,
        [entityId]
      )).rows as ForecastItem[]);
      const owed = (await fastify.pg.query(
        `SELECT (COALESCE((SELECT SUM(deduction_total) FROM payroll_run WHERE legal_entity_id = $1 AND status = 'POSTED' AND journal_id IS NOT NULL AND payroll_date <= $2), 0)
                 - COALESCE((SELECT SUM(amount) FROM payroll_remittance WHERE legal_entity_id = $1 AND kind = 'DEDUCTIONS' AND payment_date <= $2), 0))::text AS deductions,
                (COALESCE((SELECT SUM(employer_cost_total) FROM payroll_run WHERE legal_entity_id = $1 AND status = 'POSTED' AND journal_id IS NOT NULL AND payroll_date <= $2), 0)
                 - COALESCE((SELECT SUM(amount) FROM payroll_remittance WHERE legal_entity_id = $1 AND kind = 'CONTRIBUTIONS' AND payment_date <= $2), 0))::text AS contributions`,
        [entityId, asOf]
      )).rows[0] as { deductions: string; contributions: string };
      payrollOwed = { deductions: Money.toString(owed.deductions), contributions: Money.toString(owed.contributions) };
    }

    const buckets = forecastBuckets(opening, asOf, weeks, items);
    const currencies = (await fastify.pg.query(
      `SELECT DISTINCT trim(currency) AS c FROM (
         SELECT currency FROM cash_account WHERE legal_entity_id = $1 AND is_active
         UNION SELECT currency FROM ar_invoice WHERE legal_entity_id = $1 AND status = 'POSTED' AND total_amount > paid_amount
         UNION SELECT currency FROM ap_invoice WHERE legal_entity_id = $1 AND status = 'POSTED' AND total_amount > paid_amount
         UNION SELECT upper(template->>'currency') FROM recurring_invoice WHERE legal_entity_id = $1 AND status = 'ACTIVE'
       ) x ORDER BY 1`,
      [entityId]
    )).rows.map((r: { c: string }) => r.c);
    return {
      asOf, currency, baseCurrency: entity.base, weeks,
      currencies: currencies.includes(currency) ? currencies : [...currencies, currency].sort(),
      opening: { total: opening, accounts: accounts.map((a) => ({ codes: a.codes, names: a.names, balance: Money.toString(a.balance) })) },
      buckets,
      lowest: lowestPoint(opening, buckets),
      payrollOwed,
    };
  });
}
