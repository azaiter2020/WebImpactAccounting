import type { FastifyInstance } from 'fastify';
import { refusal } from '../../utils/refusal.js';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { appliedBySql } from './applications.js';
import { AGE_BUCKETS, ageing, type Ageing } from './party-statement.js';

/**
 * Receivables (customers) or payables (suppliers) by age on a date: one row per
 * party and currency with a balance, using the same rules as the statement
 * (party-statement.ts), and the totals per currency. Amounts in different
 * currencies are never added together.
 */

const Query = z.object({
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  currency: z.string().length(3).toUpperCase().optional(),
});
const Params = z.object({ entityId: z.string().uuid() });

const SHAPE = {
  customers: {
    party: 'customer', invoice: 'ar_invoice', partyColumn: 'customer_id', read: 'ar.invoice.read',
    settlement: 'ar_receipt', date: 'receipt_date', allocation: 'ar_receipt_allocation', settlementColumn: 'receipt_id', credit: 'ar_credit_note',
  },
  suppliers: {
    party: 'supplier', invoice: 'ap_invoice', partyColumn: 'supplier_id', read: 'ap.invoice.read',
    settlement: 'ap_payment', date: 'payment_date', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id', credit: 'ap_credit_note',
  },
} as const;

export type AgeingRow = Ageing & { partyId: string; code: string; name: string; nameAr: string | null; currency: string };

/** The totals of the rows, per currency, in currency order. */
export function ageingTotals(rows: AgeingRow[]): Array<Ageing & { currency: string }> {
  const byCurrency = new Map<string, AgeingRow[]>();
  for (const row of rows) byCurrency.set(row.currency, [...(byCurrency.get(row.currency) ?? []), row]);
  return [...byCurrency.keys()].sort().map((currency) => {
    const group = byCurrency.get(currency)!;
    const sum = (key: keyof Ageing) => Money.toString(Money.sum(group.map((r) => r[key])));
    return {
      currency,
      ...(Object.fromEntries(AGE_BUCKETS.map((b) => [b, sum(b)])) as Record<(typeof AGE_BUCKETS)[number], string>),
      unapplied: sum('unapplied'),
      total: sum('total'),
    };
  });
}

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function partyAgeingRoutes(fastify: FastifyInstance) {
  for (const path of ['customers', 'suppliers'] as const) {
    const s = SHAPE[path];
    fastify.get(
      `/entities/:entityId/${path}/ageing`,
      { preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId } = parseRequest(Params, request.params);
        const query = parseRequest(Query, request.query ?? {});
        const asOf = query.asOf ?? new Date().toISOString().slice(0, 10);
        if (Number.isNaN(Date.parse(asOf))) return reply.code(400).send(refusal('date_invalid', 'Give a real date'));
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
             SELECT ${s.partyColumn}, currency, -total_amount FROM ${s.credit}
             WHERE legal_entity_id = $1 AND status = 'POSTED' AND credit_date <= $2::date ${currencyFilter('currency')}
             UNION ALL
             SELECT r.${s.partyColumn}, t.currency, r.amount FROM party_refund r JOIN cash_transaction t ON t.id = r.cash_transaction_id
             WHERE r.legal_entity_id = $1 AND r.${s.partyColumn} IS NOT NULL AND t.transaction_date <= $2::date ${currencyFilter('t.currency')}
           ) movements GROUP BY party_id, currency`,
          params
        )).rows;
        // What each invoice still had open that day: allocations count from their receipt's or payment's date, or the day applied.
        const open = (await fastify.pg.query(
          `SELECT i.${s.partyColumn} AS party_id, i.currency, i.due_date, i.total_amount - ${appliedBySql(path === 'customers' ? 'ar' : 'ap', 'i', '$2::date')} AS open
           FROM ${s.invoice} i
           WHERE i.legal_entity_id = $1 AND i.status <> 'DRAFT' AND i.invoice_date <= $2::date ${currencyFilter('i.currency')}`,
          params
        )).rows.filter((r) => !Money.isZero(r.open));
        const parties = new Map((await fastify.pg.query(
          `SELECT id, code, name, name_ar FROM ${s.party} WHERE legal_entity_id = $1`, [entityId]
        )).rows.map((p) => [p.id, p]));

        const key = (partyId: string, currency: string) => `${partyId}|${String(currency).trim()}`;
        const openBy = new Map<string, Array<{ dueDate: string; open: string }>>();
        for (const r of open) {
          const k = key(r.party_id, r.currency);
          openBy.set(k, [...(openBy.get(k) ?? []), { dueDate: day(r.due_date), open: r.open }]);
        }
        const rows: AgeingRow[] = balances
          .filter((b) => !Money.isZero(b.balance) || openBy.has(key(b.party_id, b.currency)))
          .map((b) => {
            const party = parties.get(b.party_id);
            return {
              partyId: b.party_id, code: party?.code ?? '', name: party?.name ?? '', nameAr: party?.name_ar ?? null,
              currency: String(b.currency).trim(),
              ...ageing(openBy.get(key(b.party_id, b.currency)) ?? [], b.balance, asOf),
            };
          })
          .sort((a, b) => a.currency.localeCompare(b.currency) || a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
        return { asOf, rows, totals: ageingTotals(rows) };
      }
    );
  }
}
