import type { FastifyInstance } from 'fastify';
import { refusal } from '../../utils/refusal.js';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { appliedBySql } from './applications.js';
import {
  AGE_BASES, AGE_BUCKETS, DEFAULT_AGE_EDGES, ageBands, ageInDays, ageing, bandIndex, byBand,
  type AgeBand, type AgeBasis, type Ageing,
} from './party-statement.js';
import { AgeingInvoicesOut, AgeingOut, PartyRefused } from './party-schemas.js';
import { businessToday } from '../../utils/business-day.js';

/**
 * Receivables (customers) or payables (suppliers) by age on a date: one row per
 * party and currency with a balance, using the same rules as the statement
 * (party-statement.ts), and the totals per currency. Amounts in different
 * currencies are never added together.
 *
 * The fixed fields (current, days1to30 ... over90) are always by due date. The
 * bands follow the basis asked for (due date or invoice date) and the edges
 * asked for (default 30,60,90): `bands` names them, `byBand` gives each row's
 * amounts in that order. The invoices route lists one party's open invoices
 * with their age, for drilling into a row.
 */

export const AGE_BANDS_MESSAGE = 'Age bands are up to six increasing day counts, such as 30,60,90';

const Edges = z.string().trim()
  .refine((v) => /^\d{1,4}(,\d{1,4}){0,5}$/.test(v) && v.split(',').map(Number).every((n, i, all) => n > 0 && (i === 0 || n > all[i - 1]!)), {
    message: AGE_BANDS_MESSAGE,
  })
  .transform((v) => v.split(',').map(Number));

const Query = z.object({
  asOf: isoDate.optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  basis: z.enum(AGE_BASES).default('DUE_DATE'),
  bands: Edges.optional(),
});
const InvoiceQuery = Query.extend({ partyId: z.string().uuid() });
const Params = z.object({ entityId: z.string().uuid() });

const SHAPE = {
  customers: {
    party: 'customer', invoice: 'ar_invoice', partyColumn: 'customer_id', read: 'ar.invoice.read', side: 'ar', hold: 'sales_hold',
    settlement: 'ar_receipt', date: 'receipt_date', allocation: 'ar_receipt_allocation', settlementColumn: 'receipt_id', credit: 'ar_credit_note',
  },
  suppliers: {
    party: 'supplier', invoice: 'ap_invoice', partyColumn: 'supplier_id', read: 'ap.invoice.read', side: 'ap', hold: 'payment_hold',
    settlement: 'ap_payment', date: 'payment_date', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id', credit: 'ap_credit_note',
  },
} as const;

/** hold: why the party is on hold (a customer's sales hold, a supplier's payment hold); null when it is not. */
export type AgeingRow = Ageing & {
  partyId: string; code: string; name: string; nameAr: string | null; currency: string; byBand: string[]; hold: string | null;
};

/** The totals of the rows, per currency, in currency order. */
export function ageingTotals(rows: AgeingRow[]): Array<Ageing & { currency: string; byBand: string[] }> {
  const byCurrency = new Map<string, AgeingRow[]>();
  for (const row of rows) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);
  return [...byCurrency.keys()].sort().map((currency) => {
    const group = byCurrency.get(currency)!;
    const sum = (key: keyof Ageing) => Money.toString(Money.sum(group.map((r) => r[key])));
    const bandCount = group[0]?.byBand.length ?? 0;
    return {
      currency,
      ...(Object.fromEntries(AGE_BUCKETS.map((b) => [b, sum(b)])) as Record<(typeof AGE_BUCKETS)[number], string>),
      unapplied: sum('unapplied'),
      total: sum('total'),
      byBand: Array.from({ length: bandCount }, (_, i) => Money.toString(Money.sum(group.map((r) => r.byBand[i] ?? '0')))),
    };
  });
}

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

type Settings = { asOf: string; basis: AgeBasis; bands: AgeBand[] };

function settings(query: z.infer<typeof Query>): Settings | null {
  const asOf = query.asOf ?? businessToday();
  if (Number.isNaN(Date.parse(asOf))) return null;
  return { asOf, basis: query.basis, bands: ageBands(query.bands ?? DEFAULT_AGE_EDGES, query.basis) };
}

export async function partyAgeingRoutes(fastify: FastifyInstance) {
  for (const path of ['customers', 'suppliers'] as const) {
    const s = SHAPE[path];

    /** What each invoice still had open that day: allocations count from their receipt's or payment's date, or the day applied. */
    const openInvoices = async (entityId: string, asOf: string, currency: string | undefined, partyId?: string) => {
      const params: unknown[] = [entityId, asOf];
      const filters: string[] = [];
      if (currency) { params.push(currency); filters.push(`AND i.currency = $${params.length}`); }
      if (partyId) { params.push(partyId); filters.push(`AND i.${s.partyColumn} = $${params.length}`); }
      return (await fastify.pg.query(
        `SELECT i.id, i.invoice_number, i.${s.partyColumn} AS party_id, i.currency, i.invoice_date, i.due_date, i.total_amount,
                i.total_amount - ${appliedBySql(s.side, 'i', '$2::date')} AS open
         FROM ${s.invoice} i
         WHERE i.legal_entity_id = $1 AND i.status <> 'DRAFT' AND i.invoice_date <= $2::date ${filters.join(' ')}`,
        params
      )).rows.filter((r) => !Money.isZero(r.open));
    };

    fastify.get(
      `/entities/:entityId/${path}/ageing`,
      { schema: { querystring: Query, response: { 200: AgeingOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId } = parseRequest(Params, request.params);
        // Checked against Query on the way in; read as it came out (bands parsed into numbers).
        const query = request.query as z.output<typeof Query>;
        const set = settings(query);
        if (!set) return reply.code(400).send(refusal('date_invalid', 'Give a real date'));
        const { asOf, basis, bands } = set;
        const params: unknown[] = [entityId, asOf, ...(query.currency ? [query.currency] : [])];
        const currencyFilter = (column: string) => (query.currency ? `AND ${column} = $3` : '');

        // Each party's balance per currency on the day: posted invoices less posted receipts or payments.
        const balances = (await fastify.pg.query(
          `SELECT party_id, currency, SUM(amount) AS balance FROM (
             SELECT ${s.partyColumn} AS party_id, currency, total_amount AS amount FROM ${s.invoice}
             WHERE legal_entity_id = $1 AND status <> 'DRAFT' AND invoice_date <= $2::date ${currencyFilter('currency')}
             UNION ALL
             SELECT ${s.partyColumn}, currency, -amount FROM ${s.settlement}
             WHERE legal_entity_id = $1 AND status = 'POSTED' AND ${s.date} <= $2::date ${currencyFilter('currency')}
             UNION ALL
             SELECT ${s.partyColumn}, currency, amount FROM ${s.settlement}
             WHERE bounced_on <= $2::date AND legal_entity_id = $1 ${currencyFilter('currency')}
             UNION ALL
             SELECT ${s.partyColumn}, currency, -total_amount FROM ${s.credit}
             WHERE legal_entity_id = $1 AND status = 'POSTED' AND credit_date <= $2::date ${currencyFilter('currency')}
             UNION ALL
             SELECT r.${s.partyColumn}, t.currency, r.amount FROM party_refund r JOIN cash_transaction t ON t.id = r.cash_transaction_id
             WHERE r.legal_entity_id = $1 AND r.${s.partyColumn} IS NOT NULL AND t.transaction_date <= $2::date ${currencyFilter('t.currency')}
           ) movements GROUP BY party_id, currency`,
          params
        )).rows;
        const open = await openInvoices(entityId, asOf, query.currency);
        const parties = new Map((await fastify.pg.query(
          `SELECT id, code, name, name_ar, CASE WHEN ${s.hold} THEN ${s.hold}_reason END AS hold FROM ${s.party} WHERE legal_entity_id = $1`, [entityId]
        )).rows.map((p) => [p.id, p]));

        const key = (partyId: string, currency: string) => `${partyId}|${String(currency).trim()}`;
        const openBy = new Map<string, Array<{ dueDate: string; invoiceDate: string; open: string }>>();
        for (const r of open) {
          const k = key(r.party_id, r.currency);
          openBy.set(k, [...(openBy.get(k) ?? []), { dueDate: day(r.due_date), invoiceDate: day(r.invoice_date), open: r.open }]);
        }
        const rows: AgeingRow[] = balances
          .filter((b) => !Money.isZero(b.balance) || openBy.has(key(b.party_id, b.currency)))
          .map((b) => {
            const party = parties.get(b.party_id);
            const invoices = openBy.get(key(b.party_id, b.currency)) ?? [];
            return {
              partyId: b.party_id, code: party?.code ?? '', name: party?.name ?? '', nameAr: party?.name_ar ?? null, hold: party?.hold ?? null,
              currency: String(b.currency).trim(),
              ...ageing(invoices, b.balance, asOf),
              byBand: byBand(invoices, asOf, basis, bands),
            };
          })
          .sort((a, b) => a.currency.localeCompare(b.currency) || a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
        return { asOf, basis, bands, rows, totals: ageingTotals(rows) };
      }
    );

    // One party's open invoices on the day, oldest due first, each with its age and band.
    fastify.get(
      `/entities/:entityId/${path}/ageing/invoices`,
      { schema: { querystring: InvoiceQuery, response: { 200: AgeingInvoicesOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId } = parseRequest(Params, request.params);
        const query = request.query as z.output<typeof InvoiceQuery>;
        const set = settings(query);
        if (!set) return reply.code(400).send(refusal('date_invalid', 'Give a real date'));
        const { asOf, basis, bands } = set;
        const party = (await fastify.pg.query(
          `SELECT id, code, name, name_ar FROM ${s.party} WHERE id = $1 AND legal_entity_id = $2`, [query.partyId, entityId]
        )).rows[0];
        if (!party) return reply.code(404).send(refusal(`${s.party}_not_found`, `${s.party === 'customer' ? 'Customer' : 'Supplier'} not found`));
        const invoices = (await openInvoices(entityId, asOf, query.currency, query.partyId))
          .map((r) => {
            const dates = { dueDate: day(r.due_date), invoiceDate: day(r.invoice_date) };
            const days = ageInDays(dates, asOf, basis);
            return {
              invoiceId: r.id as string, invoiceNumber: r.invoice_number as string, ...dates, currency: String(r.currency).trim(),
              total: String(r.total_amount), open: String(r.open), days, band: bandIndex(days, bands),
            };
          })
          .sort((a, b) => a.currency.localeCompare(b.currency) || a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
        return {
          asOf, basis, bands,
          party: { id: party.id, code: party.code, name: party.name, nameAr: party.name_ar ?? null },
          invoices,
        };
      }
    );
  }
}
