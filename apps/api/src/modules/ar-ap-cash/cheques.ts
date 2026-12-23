/**
 * The cheque register: receipts (received) or payments (issued) by cheque whose cheque is drawn for a
 * date in a window, earliest first, with each currency's total. A cheque with no date of its own
 * counts on its document's date. A received cheque that bounced is listed with the day it bounced,
 * and left out of the totals; one paid into the bank, with the day and the account. A cheque has
 * cleared on the date of the bank statement line it was matched to in bank reconciliation (a received
 * cheque that was deposited: the line matching its deposit); each currency's total also gives what is
 * still outstanding (neither cleared nor bounced).
 * - GET /entities/:entityId/cheques/received?from=&to=   (ar.invoice.read)
 * - GET /entities/:entityId/cheques/issued?from=&to=     (ap.invoice.read)
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');
const Query = z.object({ from: day, to: day });
const ChequeRow = z.object({
  documentId: z.guid(), documentNumber: z.string(), documentDate: z.string(), dueDate: z.string(), postDated: z.boolean(),
  chequeNumber: z.string(), bank: z.string().nullable(),
  party: z.object({ id: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable() }),
  amount: z.string(), currency: z.string(),
  cashAccount: z.object({ id: z.guid(), code: z.string(), name: z.string() }).nullable(),
  bouncedOn: z.string().nullable(),
  deposit: z.object({ id: z.guid(), number: z.string(), date: z.string(), account: z.object({ id: z.guid(), code: z.string(), name: z.string() }) }).nullable(),
  clearedOn: z.string().nullable(),
});
const Register = z.object({
  kind: z.enum(['received', 'issued']), from: z.string(), to: z.string(),
  cheques: z.array(ChequeRow),
  totals: z.array(z.object({ currency: z.string(), count: z.number().int(), amount: z.string(), outstandingCount: z.number().int(), outstandingAmount: z.string() })),
});

const SHAPE = {
  received: { table: 'ar_receipt', number: 'receipt_number', date: 'receipt_date', party: 'customer', partyColumn: 'customer_id', read: 'ar.invoice.read' },
  issued: { table: 'ap_payment', number: 'payment_number', date: 'payment_date', party: 'supplier', partyColumn: 'supplier_id', read: 'ap.invoice.read' },
} as const;

export async function chequeRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  for (const kind of ['received', 'issued'] as const) {
  const s = SHAPE[kind];
  fastify.get(`/entities/:entityId/cheques/${kind}`, {
    schema: {
      params: z.object({ entityId: z.guid() }), querystring: Query,
      response: { 200: Register, 400: RefusalSchema, 403: RefusalSchema }, tags: ['AR/AP'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(s.read)],
  }, async (request, reply) => {
    const { from, to } = request.query;
    if (from > to) return reply.code(400).send(refusal('window_from_after_to', 'from is after to', { from, to }));
    const rows = (await fastify.pg.query(
      `SELECT d.id, d.${s.number} AS number, d.${s.date}::text AS date, COALESCE(d.cheque_due_date, d.${s.date})::text AS due_date,
              d.cheque_number, d.cheque_bank, d.amount::text AS amount, TRIM(d.currency) AS currency,
              p.id AS party_id, p.code AS party_code, p.name AS party_name, p.name_ar AS party_name_ar,
              c.id AS cash_id, c.code AS cash_code, c.name AS cash_name,
              ${kind === 'received' ? 'd.bounced_on::text' : 'NULL::text'} AS bounced_on,
              t.id AS deposit_id, t.transaction_number AS deposit_number, t.transaction_date::text AS deposit_date,
              b.id AS deposit_account_id, b.code AS deposit_account_code, b.name AS deposit_account_name,
              COALESCE(
                (SELECT l.transaction_date FROM bank_statement_line l WHERE l.${kind === 'received' ? 'matched_receipt_id' : 'matched_payment_id'} = d.id),
                (SELECT l.transaction_date FROM bank_statement_line l WHERE l.matched_cash_transaction_id = t.id AND l.cash_account_id = t.counter_cash_account_id)
              )::text AS cleared_on
       FROM ${s.table} d JOIN ${s.party} p ON p.id = d.${s.partyColumn}
       LEFT JOIN cash_account c ON c.id = d.cash_account_id
       LEFT JOIN cash_transaction t ON t.id = ${kind === 'received' ? 'd.deposit_transaction_id' : 'NULL::uuid'}
       LEFT JOIN cash_account b ON b.id = t.counter_cash_account_id
       WHERE d.legal_entity_id = $1 AND d.cheque_number IS NOT NULL
         AND COALESCE(d.cheque_due_date, d.${s.date}) BETWEEN $2::date AND $3::date
       ORDER BY COALESCE(d.cheque_due_date, d.${s.date}), d.${s.number}`,
      [request.params.entityId, from, to]
    )).rows;
    const totals = new Map<string, { count: number; amount: Money; outstandingCount: number; outstandingAmount: Money }>();
    for (const r of rows.filter((r) => !r.bounced_on)) {
      const t = totals.get(r.currency) ?? { count: 0, amount: Money.ZERO, outstandingCount: 0, outstandingAmount: Money.ZERO };
      const open = !r.cleared_on;
      totals.set(r.currency, {
        count: t.count + 1, amount: Money.add(t.amount, r.amount),
        outstandingCount: t.outstandingCount + (open ? 1 : 0), outstandingAmount: open ? Money.add(t.outstandingAmount, r.amount) : t.outstandingAmount,
      });
    }
    return {
      kind, from, to,
      cheques: rows.map((r) => ({
        documentId: r.id, documentNumber: r.number, documentDate: r.date, dueDate: r.due_date, postDated: r.due_date > r.date,
        chequeNumber: r.cheque_number, bank: r.cheque_bank,
        party: { id: r.party_id, code: r.party_code, name: r.party_name, nameAr: r.party_name_ar },
        amount: r.amount, currency: r.currency,
        cashAccount: r.cash_id ? { id: r.cash_id, code: r.cash_code, name: r.cash_name } : null,
        bouncedOn: r.bounced_on ?? null,
        deposit: r.deposit_id
          ? { id: r.deposit_id, number: r.deposit_number, date: r.deposit_date, account: { id: r.deposit_account_id, code: r.deposit_account_code, name: r.deposit_account_name } }
          : null,
        clearedOn: r.cleared_on ?? null,
      })),
      totals: [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, t]) => ({
          currency, count: t.count, amount: Money.toString(t.amount), outstandingCount: t.outstandingCount, outstandingAmount: Money.toString(t.outstandingAmount),
        })),
    };
  });
  }
}
