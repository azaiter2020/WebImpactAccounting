/**
 * Using what is left on a customer's or supplier's account against another of
 * their open invoices, after the fact: a receipt's (payment's) unapplied cash, or
 * the part of a credit note left on the account.
 *
 * The amount comes off the invoice at the invoice's rate (the closing application
 * takes what is left of its functional amount) and off the credit at the rate it
 * was left on the account at (the receipt's or payment's, or the credited invoice's
 * for a credit note; the last of it takes what is left in the company's currency).
 * Where the two differ the difference is a realized exchange gain or loss: a journal
 * in the company's currency on the customer's or supplier's account and the realized
 * FX account, dated the day of the application. Where they don't, nothing is posted;
 * the application still needs an open period on its day, as it changes the ageing.
 *
 * Same customer or supplier, same currency, no more than the credit has left and the
 * invoice has open, on or after both documents' dates.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { functionalAmount } from '../accounting/journal-currency.js';
import { AppliedOut, AvailableCreditsOut, DocumentRefused } from './document-schemas.js';
import { Refusal, createPostedJournal, realizedFxAccounts, type PostingLine } from './document-posting.js';

type Kind = 'ar' | 'ap';
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const fixed = (d: Decimal.Value) => new D(d).toFixed(4);

const SHAPE = {
  ar: {
    path: 'ar-applications', invoice: 'ar_invoice', party: 'customer', partyColumn: 'customer_id',
    settlement: 'ar_receipt', settlementType: 'RECEIPT', number: 'receipt_number', date: 'receipt_date', allocation: 'ar_receipt_allocation', settlementColumn: 'receipt_id',
    credit: 'ar_credit_note', creditAllocation: 'ar_credit_note_allocation',
    apply: 'ar.receipt.create', read: 'ar.invoice.read', source: 'AR_APPLICATION', side: 'receivable' as const,
  },
  ap: {
    path: 'ap-applications', invoice: 'ap_invoice', party: 'supplier', partyColumn: 'supplier_id',
    settlement: 'ap_payment', settlementType: 'PAYMENT', number: 'payment_number', date: 'payment_date', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id',
    credit: 'ap_credit_note', creditAllocation: 'ap_credit_note_allocation',
    apply: 'ap.payment.create', read: 'ap.invoice.read', source: 'AP_APPLICATION', side: 'payable' as const,
  },
} as const;

/**
 * SQL: the functional amount a receipt (payment) or credit note has already used on invoices,
 * at its own rate. An allocation's portion at the document's rate is its settled amount
 * plus its gain (receivables) or less it (payables).
 */
const usedFuncSql = (kind: Kind, table: string, column: string, id: string) =>
  `COALESCE((SELECT SUM(a.settled_func ${kind === 'ar' ? '+' : '-'} a.realized_fx) FROM ${table} a WHERE a.${column} = ${id}), 0)`;

/** SQL: what has been refunded from a receipt, payment or credit note: its `column` (amount or credit_func) summed. */
export const refundedSql = (column: 'amount' | 'credit_func', source: string, id: string) =>
  `COALESCE((SELECT SUM(r.${column}) FROM party_refund r WHERE r.${source} = ${id}), 0)`;

/**
 * An application in the company's currency: the credit's portion at its own rate (the last of
 * the credit takes what is left of it), the invoice's portion at the invoice's rate (the closing
 * one takes what is left of the invoice), and the gain (positive) or loss between them.
 */
export function applicationFx(side: 'receivable' | 'payable', amount: string,
  credit: { rate: string; available: string; availableFunc: string },
  invoice: { rate: string; open: string; totalFunc: string; settledFunc: string }) {
  const creditFunc = new D(amount).gte(credit.available) ? new D(credit.availableFunc) : new D(functionalAmount(amount, credit.rate));
  const settledFunc = new D(amount).gte(invoice.open) ? new D(invoice.totalFunc).minus(invoice.settledFunc) : new D(functionalAmount(amount, invoice.rate));
  const realized = side === 'receivable' ? creditFunc.minus(settledFunc) : settledFunc.minus(creditFunc);
  return { creditFunc: fixed(creditFunc), settledFunc: fixed(settledFunc), realizedFx: fixed(realized) };
}

const ApplySchema = z.object({
  sourceType: z.enum(['SETTLEMENT', 'CREDIT_NOTE']),
  sourceId: z.string().uuid(),
  invoiceId: z.string().uuid(),
  amount: decimal('positive'),
  date: isoDate,
  idempotencyKey: z.string().min(1).max(255),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const AvailableQuery = z.object({ invoiceId: z.string().uuid() });

export type Credit = { id: string; number: string; date: string; partyId: string; currency: string; rate: string; available: string; availableFunc: string };
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/**
 * What a receipt (payment) or credit note still has on the account, `lock` to hold it for the
 * application. The lock is its own statement: one that waits for a lock still adds up the uses
 * it saw before waiting, and would miss the one it waited for.
 */
export async function creditsOf(db: Db, kind: Kind, entityId: string, where: { id?: string; type?: 'SETTLEMENT' | 'CREDIT_NOTE'; partyId?: string; currency?: string }, lock = false) {
  const s = SHAPE[kind];
  const out: Array<Credit & { type: 'SETTLEMENT' | 'CREDIT_NOTE' }> = [];
  const filter = (alias: string, params: unknown[]) => {
    const parts: string[] = [];
    if (where.id) { params.push(where.id); parts.push(`${alias}.id = $${params.length}`); }
    if (where.partyId) { params.push(where.partyId); parts.push(`${alias}.${s.partyColumn} = $${params.length}`); }
    if (where.currency) { params.push(where.currency); parts.push(`trim(${alias}.currency) = $${params.length}`); }
    return parts.map((p) => ` AND ${p}`).join('');
  };
  const hold = async (table: string) => {
    const params: unknown[] = [entityId];
    await db.query(`SELECT 1 FROM ${table} x WHERE x.legal_entity_id = $1${filter('x', params)} ORDER BY x.id FOR UPDATE`, params);
  };
  if (where.type !== 'CREDIT_NOTE') {
    if (lock) await hold(s.settlement);
    const params: unknown[] = [entityId];
    const rows = (await db.query(
      `SELECT d.id, d.${s.number} AS number, d.${s.date} AS date, d.${s.partyColumn} AS party_id, trim(d.currency) AS currency,
              COALESCE(d.exchange_rate, 1)::text AS rate, d.unapplied_amount::text AS available,
              (ROUND(d.amount * COALESCE(d.exchange_rate, 1), 4) - ${usedFuncSql(kind, s.allocation, s.settlementColumn, 'd.id')}
                - ${refundedSql('credit_func', s.settlementColumn, 'd.id')})::text AS available_func
       FROM ${s.settlement} d
       WHERE d.legal_entity_id = $1 AND d.journal_id IS NOT NULL AND d.unapplied_amount > 0${filter('d', params)}
       ORDER BY d.${s.date}, d.created_at`,
      params
    )).rows;
    out.push(...rows.map((r) => ({ type: 'SETTLEMENT' as const, id: r.id, number: r.number, date: day(r.date), partyId: r.party_id, currency: r.currency, rate: r.rate, available: r.available, availableFunc: r.available_func })));
  }
  if (where.type !== 'SETTLEMENT') {
    if (lock) await hold(s.credit);
    const params: unknown[] = [entityId];
    const rows = (await db.query(
      `SELECT * FROM (
         SELECT c.id, c.credit_number AS number, c.credit_date AS date, c.${s.partyColumn} AS party_id, trim(c.currency) AS currency,
                COALESCE(c.exchange_rate, 1)::text AS rate,
                (c.total_amount - c.applied_amount - COALESCE((SELECT SUM(a.amount) FROM ${s.creditAllocation} a WHERE a.credit_note_id = c.id), 0)
                 - ${refundedSql('amount', `${kind}_credit_note_id`, 'c.id')})::text AS available,
                (c.total_func - c.applied_func - ${usedFuncSql(kind, s.creditAllocation, 'credit_note_id', 'c.id')}
                 - ${refundedSql('credit_func', `${kind}_credit_note_id`, 'c.id')})::text AS available_func,
                c.created_at
         FROM ${s.credit} c
         WHERE c.legal_entity_id = $1 AND c.status = 'POSTED'${filter('c', params)}
       ) x WHERE x.available::numeric > 0 ORDER BY x.date, x.created_at`,
      params
    )).rows;
    out.push(...rows.map((r) => ({ type: 'CREDIT_NOTE' as const, id: r.id, number: r.number, date: day(r.date), partyId: r.party_id, currency: r.currency, rate: r.rate, available: r.available, availableFunc: r.available_func })));
  }
  return out;
}

export async function applicationRoutes(fastify: FastifyInstance): Promise<void> {
  for (const kind of ['ar', 'ap'] as const) {
    const s = SHAPE[kind];

    // What the invoice's customer (supplier) has on the account, in the invoice's currency.
    fastify.get(`/entities/:entityId/${s.path}/available`, { schema: { querystring: AvailableQuery, response: { 200: AvailableCreditsOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const { invoiceId } = parseRequest(AvailableQuery, request.query ?? {}, 'query');
      const invoice = (await fastify.pg.query(
        `SELECT ${s.partyColumn} AS party_id, trim(currency) AS currency FROM ${s.invoice} WHERE id = $1 AND legal_entity_id = $2`, [invoiceId, entityId]
      )).rows[0];
      if (!invoice) return reply.code(404).send(refusal('invoice_not_found', 'Invoice not found'));
      const credits = await creditsOf(fastify.pg, kind, entityId, { partyId: invoice.party_id, currency: invoice.currency });
      return { credits: credits.map(({ availableFunc: _func, partyId: _party, ...c }) => ({ ...c, type: c.type === 'SETTLEMENT' ? s.settlementType : 'CREDIT_NOTE' })) };
    });

    fastify.post(`/entities/:entityId/${s.path}`, { schema: { body: ApplySchema, response: { 200: AppliedOut, 201: AppliedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.apply)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof ApplySchema>);
      const amount = Money.toString(Money.round(body.amount));
      const settlement = body.sourceType === 'SETTLEMENT';
      const table = settlement ? s.allocation : s.creditAllocation;
      const column = settlement ? s.settlementColumn : 'credit_note_id';
      try {
        const result = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, `${kind}-application`, entityId, body.idempotencyKey);
          const done = (await client.query(
            `SELECT amount::text AS amount, realized_fx::text AS realized_fx, journal_id FROM ${table} WHERE ${column} = $1 AND idempotency_key = $2`,
            [body.sourceId, body.idempotencyKey]
          )).rows[0];
          if (done) return { status: 200, body: { applied: done.amount, realizedFx: done.realized_fx, journalId: done.journal_id } };

          const credit = (await creditsOf(client, kind, entityId, { id: body.sourceId, type: body.sourceType }, true))[0];
          if (!credit) throw new Refusal(404, refusal('application_source_not_found', `Nothing is left on the account from that ${settlement ? (kind === 'ar' ? 'receipt' : 'payment') : 'credit note'}`));
          // Locked before what is settled is added up (see creditsOf).
          await client.query(`SELECT 1 FROM ${s.invoice} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [body.invoiceId, entityId]);
          const invoice = (await client.query(
            `SELECT i.id, i.invoice_number, i.status, i.${s.partyColumn} AS party_id, trim(i.currency) AS currency, i.invoice_date,
                    COALESCE(i.exchange_rate, 1)::text AS rate, (i.total_amount - i.paid_amount)::text AS open,
                    i.total_func::text AS total_func, ${settledSql(kind)}::text AS settled_func
             FROM ${s.invoice} i WHERE i.id = $1 AND i.legal_entity_id = $2`,
            [body.invoiceId, entityId]
          )).rows[0];
          if (!invoice) throw new Refusal(404, refusal('invoice_not_found', 'Invoice not found'));
          if (invoice.party_id !== credit.partyId) {
            throw new Refusal(400, refusal('application_other_party', `${credit.number} is another ${s.party}'s: it can only be used on their invoices`, { number: credit.number }));
          }
          if (invoice.currency !== credit.currency) {
            throw new Refusal(400, refusal('application_other_currency', `${credit.number} is in ${credit.currency}, invoice ${invoice.invoice_number} in ${invoice.currency}`,
              { number: credit.number, currency: credit.currency, invoice: invoice.invoice_number, invoiceCurrency: invoice.currency }));
          }
          if (invoice.status !== 'POSTED' || !Money.isPositive(invoice.open)) {
            throw new Refusal(409, refusal('application_invoice_not_open', `Invoice ${invoice.invoice_number} has nothing open`, { invoice: invoice.invoice_number }));
          }
          const earliest = [credit.date, day(invoice.invoice_date)].sort()[1]!;
          if (body.date < earliest) {
            throw new Refusal(400, refusal('application_too_early', `It can be applied on ${earliest} at the earliest, the later of the two documents' dates`, { date: earliest }));
          }
          if (Money.gt(amount, credit.available)) {
            throw new Refusal(400, refusal('application_exceeds_available', `${credit.number} has ${Money.toString(Money.fromString(credit.available))} left on the account`,
              { number: credit.number, available: Money.toString(Money.fromString(credit.available)) }));
          }
          if (Money.gt(amount, invoice.open)) {
            throw new Refusal(400, refusal('application_exceeds_open', `Invoice ${invoice.invoice_number} has ${Money.toString(Money.fromString(invoice.open))} open`,
              { invoice: invoice.invoice_number, open: Money.toString(Money.fromString(invoice.open)) }));
          }
          // No journal when the rates agree: the day still needs an open period, as the ageing changes.
          const period = (await client.query(
            `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
             WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date ORDER BY p.start_date DESC LIMIT 1`,
            [entityId, body.date]
          )).rows[0];
          if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${body.date}`, { day: body.date }));
          if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) {
            throw new Refusal(409, refusal('period_not_open_on', `The period covering ${body.date} is ${period.state}: nothing can be posted to it`, { day: body.date, state: period.state }));
          }

          const fx = applicationFx(s.side, amount, credit, {
            rate: invoice.rate, open: invoice.open, totalFunc: invoice.total_func ?? functionalAmount(invoice.open, invoice.rate), settledFunc: invoice.settled_func,
          });
          let journalId: string | null = null;
          if (!Money.isZero(fx.realizedFx)) {
            const fxAccounts = await realizedFxAccounts(fastify, entityId);
            const partyAccount = (await client.query(`SELECT account_id FROM ${s.party} WHERE id = $1`, [credit.partyId])).rows[0]?.account_id;
            if (!partyAccount) throw new Refusal(400, refusal('party_no_account', `The ${s.party} has no ${kind === 'ar' ? 'receivable' : 'payable'} account`));
            const gain = Money.isPositive(fx.realizedFx);
            const size = Money.toString(Money.abs(fx.realizedFx));
            const party = kind === 'ar' ? { customerId: credit.partyId } : { supplierId: credit.partyId };
            const base = String((await client.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
            const lines: PostingLine[] = [
              { accountId: partyAccount, side: gain ? 'debit' : 'credit', func: size, ...party },
              { accountId: gain ? fxAccounts.gain : fxAccounts.loss, side: gain ? 'credit' : 'debit', func: size },
            ];
            const journal = await createPostedJournal(fastify, request, {
              entityId, accountingDate: body.date, transactionCurrency: base, exchangeRate: '1',
              description: `${credit.number} applied to invoice ${invoice.invoice_number}: exchange difference`,
              idempotencyKey: `${kind}-application:${body.sourceId}:${body.idempotencyKey}`,
              source: s.source,
              documentReference: { sourceType: body.sourceType, sourceId: credit.id, sourceNumber: credit.number, invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
              lines,
            });
            journalId = journal.id;
          }
          await client.query(
            `INSERT INTO ${table} (${column}, invoice_id, amount, settled_func, realized_fx, applied_on, journal_id, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [credit.id, invoice.id, amount, fx.settledFunc, fx.realizedFx, body.date, journalId, body.idempotencyKey, request.tenantContext!.userId]
          );
          if (settlement) {
            await client.query(`UPDATE ${s.settlement} SET unapplied_amount = unapplied_amount - $1 WHERE id = $2`, [amount, credit.id]);
          }
          await client.query(
            `UPDATE ${s.invoice} SET paid_amount = paid_amount + $1,
               status = CASE WHEN paid_amount + $1 >= total_amount THEN 'PAID' ELSE 'POSTED' END, updated_at = NOW() WHERE id = $2`,
            [amount, invoice.id]
          );
          return { status: 201, body: { applied: amount, realizedFx: fx.realizedFx, journalId } };
        });
        return reply.code(result.status).send(result.body);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        throw error;
      }
    });
  }
}

/**
 * SQL: what had come off invoice `invoice` by the day in `date` (a SQL date expression), in its currency:
 * receipts (payments) from their date, or the day they were applied later; credit notes on it; credits
 * used on it later.
 */
/** An allocation whose receipt's (payment's) cheque bounced or was cancelled: it relieves nothing any more. */
const bouncedAway = (kind: Kind) =>
  ` AND NOT EXISTS (SELECT 1 FROM ${SHAPE[kind].settlement} b WHERE b.id = a.${SHAPE[kind].settlementColumn} AND b.bounced_on IS NOT NULL)`;

export function appliedBySql(kind: Kind, invoice: string, date: string): string {
  const s = SHAPE[kind];
  return `(COALESCE((SELECT SUM(a.amount) FROM ${s.allocation} a JOIN ${s.settlement} d ON d.id = a.${s.settlementColumn}
      WHERE a.invoice_id = ${invoice}.id AND d.journal_id IS NOT NULL AND COALESCE(a.applied_on, d.${s.date}) <= ${date} AND (d.bounced_on IS NULL OR d.bounced_on > ${date})), 0)
    + COALESCE((SELECT SUM(c.applied_amount) FROM ${s.credit} c
      WHERE c.invoice_id = ${invoice}.id AND c.status = 'POSTED' AND c.credit_date <= ${date}), 0)
    + COALESCE((SELECT SUM(a.amount) FROM ${s.creditAllocation} a WHERE a.invoice_id = ${invoice}.id AND a.applied_on <= ${date}), 0))`;
}

/** SQL: invoice `i`'s functional amount relieved so far: receipts (payments), credit notes and later applications. */
export function settledSql(kind: Kind, invoice = 'i'): string {
  const s = SHAPE[kind];
  return `(COALESCE((SELECT SUM(a.settled_func) FROM ${s.allocation} a WHERE a.invoice_id = ${invoice}.id${bouncedAway(kind)}), 0)
    + COALESCE((SELECT SUM(c.applied_func) FROM ${s.credit} c WHERE c.invoice_id = ${invoice}.id AND c.status = 'POSTED'), 0)
    + COALESCE((SELECT SUM(a.settled_func) FROM ${s.creditAllocation} a WHERE a.invoice_id = ${invoice}.id), 0))`;
}
