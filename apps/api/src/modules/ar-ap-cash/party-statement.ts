import type { FastifyInstance } from 'fastify';
import { refusal } from '../../utils/refusal.js';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { PartyRefused, StatementOut } from './party-schemas.js';
import { appliedBySql } from './applications.js';
import { businessToday } from '../../utils/business-day.js';

/**
 * A customer's or supplier's statement for a date range, in one currency:
 * the balance brought forward, each posted invoice and each receipt (or
 * payment) in the range with the running balance, the balance at the end,
 * and how old what is still open was on the last day.
 *
 * Everything is as of the dates: an invoice counts from its invoice date, a
 * receipt or payment from its own date, and an allocation from the date of
 * the receipt or payment that made it. The ageing always adds back to the
 * closing balance: open invoices by age, less cash not yet applied.
 */

export const Bounds = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  currency: z.string().length(3).toUpperCase().optional(),
});
const Params = z.object({ entityId: z.string().uuid(), partyId: z.string().uuid() });

export type Side = 'customer' | 'supplier';
const SHAPE = {
  customer: {
    path: 'customers', party: 'customer', invoice: 'ar_invoice', partyColumn: 'customer_id', read: 'ar.invoice.read',
    settlement: 'ar_receipt', number: 'receipt_number', date: 'receipt_date', allocation: 'ar_receipt_allocation', settlementColumn: 'receipt_id', credit: 'ar_credit_note',
    settlementType: 'RECEIPT',
  },
  supplier: {
    path: 'suppliers', party: 'supplier', invoice: 'ap_invoice', partyColumn: 'supplier_id', read: 'ap.invoice.read',
    settlement: 'ap_payment', number: 'payment_number', date: 'payment_date', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id', credit: 'ap_credit_note',
    settlementType: 'PAYMENT',
  },
} as const;

export type StatementDocument = {
  type: 'INVOICE' | 'RECEIPT' | 'PAYMENT' | 'CREDIT_NOTE' | 'REFUND' | 'BOUNCED_CHEQUE';
  id: string;
  number: string;
  date: string;
  /** Invoices only. */
  dueDate?: string;
  reference?: string | null;
  /** What it added to the balance (an invoice, or a refund of credit left on the account) or took off it (a receipt, payment or credit note). */
  invoiced: MoneyInput;
  paid: MoneyInput;
};

export type StatementEntry = Omit<StatementDocument, 'invoiced' | 'paid'> & { invoiced: string; paid: string; balance: string };

const str = (m: MoneyInput) => Money.toString(m);

/** The documents in date order (an invoice before a receipt on the same day), each with the balance after it. */
export function statementEntries(opening: MoneyInput, documents: StatementDocument[]): { entries: StatementEntry[]; closing: string } {
  const ordered = [...documents].sort((a, b) =>
    a.date.localeCompare(b.date) || (a.type === 'INVOICE' ? 0 : 1) - (b.type === 'INVOICE' ? 0 : 1) || a.number.localeCompare(b.number));
  let balance = Money.orZero(opening);
  const entries = ordered.map((d) => {
    balance = Money.sub(Money.add(balance, d.invoiced), d.paid);
    return { ...d, invoiced: str(d.invoiced), paid: str(d.paid), balance: str(balance) };
  });
  return { entries, closing: str(balance) };
}

export const AGE_BUCKETS = ['current', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

/** Not yet due (or due that day), then by days past due. */
export function ageBucket(dueDate: string, asOf: string): AgeBucket {
  const late = dayNumber(asOf) - dayNumber(dueDate);
  if (late <= 0) return 'current';
  if (late <= 30) return 'days1to30';
  if (late <= 60) return 'days31to60';
  if (late <= 90) return 'days61to90';
  return 'over90';
}

export type Ageing = Record<AgeBucket, string> & { unapplied: string; total: string };

/** Open invoice amounts by age; whatever the closing balance is short of them is cash received but not applied. */
export function ageing(open: Array<{ dueDate: string; open: MoneyInput }>, closing: MoneyInput, asOf: string): Ageing {
  const sums = Object.fromEntries(AGE_BUCKETS.map((b) => [b, Money.orZero(0)])) as Record<AgeBucket, ReturnType<typeof Money.orZero>>;
  for (const invoice of open) {
    const bucket = ageBucket(invoice.dueDate, asOf);
    sums[bucket] = Money.add(sums[bucket], invoice.open);
  }
  const openTotal = Money.sum(AGE_BUCKETS.map((b) => sums[b]));
  return {
    ...(Object.fromEntries(AGE_BUCKETS.map((b) => [b, str(sums[b])])) as Record<AgeBucket, string>),
    unapplied: str(Money.sub(openTotal, closing)),
    total: str(closing),
  };
}

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const monthStart = (date: string) => `${date.slice(0, 8)}01`;

export async function partyStatementRoutes(fastify: FastifyInstance) {
  for (const side of ['customer', 'supplier'] as Side[]) {
    const s = SHAPE[side];
    fastify.get(
      `/entities/:entityId/${s.path}/:partyId/statement`,
      { schema: { querystring: Bounds, response: { 200: StatementOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId, partyId } = parseRequest(Params, request.params);
        const bounds = parseRequest(Bounds, request.query ?? {});
        const result = await readStatement(fastify.pg, side, entityId, partyId, bounds);
        if ('refused' in result) return reply.code(result.refused.status as 400).send(result.refused.body);
        return result.statement;
      }
    );
  }
}

export type StatementBounds = z.infer<typeof Bounds>;
type Query = { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> };
const refused = (status: number, body: ReturnType<typeof refusal>) => ({ refused: { status, body } });

/** A customer's or supplier's statement for the bounds (default: this month to today, in the party's currency), or why not. */
export async function readStatement(pg: Query, side: Side, entityId: string, partyId: string, bounds: StatementBounds) {
  const s = SHAPE[side];
  const to = bounds.to ?? businessToday();
  const from = bounds.from ?? monthStart(to);
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return refused(400, refusal('date_invalid', 'Give real dates'));
  if (from > to) return refused(400, refusal('statement_dates_order', 'The statement must start on or before its last day', { from, to }));

  const party = (await pg.query(
    `SELECT p.id, p.code, p.name, p.name_ar, p.tax_id, p.email, p.phone, trim(p.currency) AS currency, e.base_currency
     FROM ${s.party} p JOIN legal_entity e ON e.id = p.legal_entity_id
     WHERE p.id = $1 AND p.legal_entity_id = $2`,
    [partyId, entityId]
  )).rows[0];
  if (!party) return refused(404, refusal(`${side}_not_found`, `${side === 'customer' ? 'Customer' : 'Supplier'} not found`));
  const currency: string = bounds.currency ?? party.currency ?? String(party.base_currency).trim();

  const args = [partyId, entityId, currency, from, to];
  // A cheque that bounced (a customer's) or was cancelled (the company's) puts its document's amount back that day.
  const bounced = 'bounced_on';
  const opening = (await pg.query(
    `SELECT
       COALESCE((SELECT SUM(total_amount) FROM ${s.invoice} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
                  AND status <> 'DRAFT' AND invoice_date < $4::date), 0)
     - COALESCE((SELECT SUM(amount) FROM ${s.settlement} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
                  AND status = 'POSTED' AND ${s.date} < $4::date), 0)
     - COALESCE((SELECT SUM(total_amount) FROM ${s.credit} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
                  AND status = 'POSTED' AND credit_date < $4::date), 0)
     + COALESCE((SELECT SUM(r.amount) FROM party_refund r JOIN cash_transaction t ON t.id = r.cash_transaction_id
                  WHERE r.${s.partyColumn} = $1 AND r.legal_entity_id = $2 AND t.currency = $3 AND t.transaction_date < $4::date), 0)
     + COALESCE((SELECT SUM(amount) FROM ${s.settlement} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
                  AND ${bounced} < $4::date), 0) AS opening`,
    args.slice(0, 4)
  )).rows[0].opening;
  const invoices = (await pg.query(
    `SELECT id, invoice_number AS number, invoice_date AS date, due_date, total_amount
     FROM ${s.invoice} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
       AND status <> 'DRAFT' AND invoice_date BETWEEN $4::date AND $5::date`,
    args
  )).rows;
  const settlements = (await pg.query(
    `SELECT id, ${s.number} AS number, ${s.date} AS date, reference, amount
     FROM ${s.settlement} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
       AND status = 'POSTED' AND ${s.date} BETWEEN $4::date AND $5::date`,
    args
  )).rows;
  const credits = (await pg.query(
    `SELECT id, credit_number AS number, credit_date AS date, reason, total_amount
     FROM ${s.credit} WHERE ${s.partyColumn} = $1 AND legal_entity_id = $2 AND currency = $3
       AND status = 'POSTED' AND credit_date BETWEEN $4::date AND $5::date`,
    args
  )).rows;
  const bounces = (await pg.query(
    `SELECT t.id, t.transaction_number AS number, d.bounced_on AS date, d.${s.number} AS receipt, d.amount
     FROM ${s.settlement} d JOIN cash_transaction t ON t.id = d.bounce_transaction_id
     WHERE d.${s.partyColumn} = $1 AND d.legal_entity_id = $2 AND d.currency = $3 AND d.bounced_on BETWEEN $4::date AND $5::date`,
    args
  )).rows;
  const refunds = (await pg.query(
    `SELECT t.id, t.transaction_number AS number, t.transaction_date AS date, t.reference, r.amount
     FROM party_refund r JOIN cash_transaction t ON t.id = r.cash_transaction_id
     WHERE r.${s.partyColumn} = $1 AND r.legal_entity_id = $2 AND t.currency = $3 AND t.transaction_date BETWEEN $4::date AND $5::date`,
    args
  )).rows;
  // What each invoice still had open on the last day: allocations count from their receipt's or payment's date, or the day applied.
  const open = (await pg.query(
    `SELECT i.due_date, i.total_amount - ${appliedBySql(side === 'customer' ? 'ar' : 'ap', 'i', '$4::date')} AS open
     FROM ${s.invoice} i WHERE i.${s.partyColumn} = $1 AND i.legal_entity_id = $2 AND i.currency = $3
       AND i.status <> 'DRAFT' AND i.invoice_date <= $4::date`,
    [partyId, entityId, currency, to]
  )).rows.filter((r) => !Money.isZero(r.open));

  const { entries, closing } = statementEntries(opening, [
    ...invoices.map((r): StatementDocument => ({
      type: 'INVOICE', id: r.id, number: r.number, date: day(r.date), dueDate: day(r.due_date), invoiced: r.total_amount, paid: 0,
    })),
    ...settlements.map((r): StatementDocument => ({
      type: s.settlementType, id: r.id, number: r.number, date: day(r.date), reference: r.reference ?? null, invoiced: 0, paid: r.amount,
    })),
    ...credits.map((r): StatementDocument => ({
      type: 'CREDIT_NOTE', id: r.id, number: r.number, date: day(r.date), reference: r.reason, invoiced: 0, paid: r.total_amount,
    })),
    ...bounces.map((r): StatementDocument => ({
      type: 'BOUNCED_CHEQUE', id: r.id, number: r.number, date: day(r.date), reference: r.receipt ?? null, invoiced: r.amount, paid: 0,
    })),
    ...refunds.map((r): StatementDocument => ({
      type: 'REFUND', id: r.id, number: r.number, date: day(r.date), reference: r.reference ?? null, invoiced: r.amount, paid: 0,
    })),
  ]);
  return { statement: {
    party: { id: party.id, code: party.code, name: party.name, nameAr: party.name_ar, taxId: party.tax_id, email: party.email, phone: party.phone },
    currency, from, to,
    openingBalance: str(opening),
    entries,
    totals: {
      invoiced: str(Money.sum(invoices.map((r) => r.total_amount))),
      paid: str(Money.sum(settlements.map((r) => r.amount))),
      credited: str(Money.sum(credits.map((r) => r.total_amount))),
      refunded: str(Money.sum(refunds.map((r) => r.amount))),
      bounced: str(Money.sum(bounces.map((r) => r.amount))),
    },
    closingBalance: closing,
    ageing: ageing(open.map((r) => ({ dueDate: day(r.due_date), open: r.open })), closing, to),
  } };
}

// ==================== AGE BANDS (the ageing report) ====================

/** What an invoice's age is counted from: days past its due date, or days since it was issued. */
export const AGE_BASES = ['DUE_DATE', 'INVOICE_DATE'] as const;
export type AgeBasis = (typeof AGE_BASES)[number];
/** The bands the ageing report uses unless asked for others. */
export const DEFAULT_AGE_EDGES = [30, 60, 90];

/** A band of days, both ends included; from null is "not yet due", to null is "over". */
export type AgeBand = { from: number | null; to: number | null };

/**
 * Bands from their edges (increasing day counts). By due date: not yet due, then
 * 1-30, 31-60, 61-90, over 90 for 30,60,90. By invoice date: 0-30, 31-60, 61-90, over 90.
 */
export function ageBands(edges: number[], basis: AgeBasis): AgeBand[] {
  const bands: AgeBand[] = basis === 'DUE_DATE' ? [{ from: null, to: 0 }] : [];
  let from = basis === 'DUE_DATE' ? 1 : 0;
  for (const edge of edges) {
    bands.push({ from, to: edge });
    from = edge + 1;
  }
  bands.push({ from, to: null });
  return bands;
}

/** An invoice's age in days on a date: past its due date, or since its date. */
export function ageInDays(invoice: { dueDate: string; invoiceDate: string }, asOf: string, basis: AgeBasis): number {
  return dayNumber(asOf) - dayNumber(basis === 'DUE_DATE' ? invoice.dueDate : invoice.invoiceDate);
}

/** Which band an age falls in. */
export function bandIndex(days: number, bands: AgeBand[]): number {
  const i = bands.findIndex((b) => (b.from === null || days >= b.from) && (b.to === null || days <= b.to));
  return i === -1 ? 0 : i;
}

/** Open amounts summed by band. */
export function byBand(open: Array<{ dueDate: string; invoiceDate: string; open: MoneyInput }>, asOf: string, basis: AgeBasis, bands: AgeBand[]): string[] {
  const sums = bands.map(() => Money.orZero(0));
  for (const invoice of open) {
    const i = bandIndex(ageInDays(invoice, asOf, basis), bands);
    sums[i] = Money.add(sums[i]!, invoice.open);
  }
  return sums.map(str);
}
