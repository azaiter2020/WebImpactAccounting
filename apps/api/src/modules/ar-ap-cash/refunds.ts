/**
 * Paying back what is left on a customer's account (their unapplied cash, or a credit
 * note's credit beyond what they owed), or getting back what is left on a supplier's.
 *
 * The money is a cash_transaction of type REFUND: out of a cash or bank account to the
 * customer, into one from the supplier, in the credit's currency, at the rate the user
 * states (the system picks none). It moves the cash account like a payment or receipt,
 * so the account's activity and its bank reconciliation see it. party_refund ties it to
 * the receipt, payment or credit note whose credit it uses.
 *
 * In the company's currency the credit comes off the customer's (supplier's) account at
 * the rate it was left there at (the last of it takes what is left), the cash at the
 * refund's rate, and the difference is a realized exchange gain or loss. One journal:
 *   customer: Dr receivable (credit's value), Cr cash (cash value), FX to balance;
 *   supplier: Dr cash (cash value), Cr payable (credit's value), FX to balance.
 *
 * No more than the credit has left, in the cash account's currency, on or after the
 * credit's date. Registered inside arApCashRoutes, so its authentication hook applies.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { decimal, rateDecimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { personNameSql } from '../../utils/person-name.js';
import { functionalAmount } from '../accounting/journal-currency.js';
import { creditsOf } from './applications.js';
import { takeSeriesNumber } from './document-series.js';
import { DocumentRefused, RefundListOut, RefundOut, RefundSavedOut } from './document-schemas.js';
import { Refusal, createPostedJournal, documentRate, realizedFxAccounts, type PostingLine } from './document-posting.js';

type Kind = 'ar' | 'ap';
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const fixed = (d: Decimal.Value) => new D(d).toFixed(4);

const SHAPE = {
  ar: {
    path: 'ar-refunds', party: 'customer', partyColumn: 'customer_id', side: 'AR', direction: 'OUT', settlement: 'ar_receipt',
    settlementColumn: 'receipt_id', settlementNumber: 'receipt_number', creditColumn: 'ar_credit_note_id', credit: 'ar_credit_note',
    create: 'ar.receipt.create', read: 'ar.invoice.read', source: 'AR_REFUND',
  },
  ap: {
    path: 'ap-refunds', party: 'supplier', partyColumn: 'supplier_id', side: 'AP', direction: 'IN', settlement: 'ap_payment',
    settlementColumn: 'payment_id', settlementNumber: 'payment_number', creditColumn: 'ap_credit_note_id', credit: 'ap_credit_note',
    create: 'ap.payment.create', read: 'ap.invoice.read', source: 'AP_REFUND',
  },
} as const;

/**
 * A refund in the company's currency: the credit's portion at its own rate (all that is
 * left of it when the refund takes the rest), the cash at the refund's rate, and the gain
 * (positive) or loss between them. A customer refunded less (in the company's currency)
 * than the credit was worth is a gain; a supplier refunding more than it was worth is one.
 */
export function refundFx(kind: Kind, amount: string, refundRate: string, credit: { rate: string; available: string; availableFunc: string }) {
  const creditFunc = new D(amount).gte(credit.available) ? new D(credit.availableFunc) : new D(functionalAmount(amount, credit.rate));
  const cashFunc = new D(functionalAmount(amount, refundRate));
  const realized = kind === 'ar' ? creditFunc.minus(cashFunc) : cashFunc.minus(creditFunc);
  return { creditFunc: fixed(creditFunc), cashFunc: fixed(cashFunc), realizedFx: fixed(realized) };
}

const RefundSchema = z.object({
  sourceType: z.enum(['SETTLEMENT', 'CREDIT_NOTE']),
  sourceId: z.string().uuid(),
  cashAccountId: z.string().uuid(),
  /** Empty: the next number of the company's refund series. */
  refundNumber: z.string().trim().max(100).default(''),
  date: isoDate,
  amount: decimal('positive'),
  exchangeRate: rateDecimal().optional(),
  exchangeRateId: z.string().uuid().optional(),
  reference: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const ListQuery = z.object({ partyId: z.string().uuid().optional(), sourceId: z.string().uuid().optional() });

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function refundRoutes(fastify: FastifyInstance): Promise<void> {
  for (const kind of ['ar', 'ap'] as const) {
    const s = SHAPE[kind];

    // Refunds, newest first, with the cash account and what each refunded.
    fastify.get(`/entities/:entityId/${s.path}`, { schema: { querystring: ListQuery, response: { 200: RefundListOut } }, preHandler: [requireEntityContext, requirePermission(s.read)] }, async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const query = parseRequest(ListQuery, request.query ?? {}, 'query');
      const where = ['r.legal_entity_id = $1', `r.side = '${s.side}'`];
      const params: unknown[] = [entityId];
      if (query.partyId) { params.push(query.partyId); where.push(`r.${s.partyColumn} = $${params.length}`); }
      if (query.sourceId) { params.push(query.sourceId); where.push(`(r.${s.settlementColumn} = $${params.length} OR r.${s.creditColumn} = $${params.length})`); }
      const rows = (await fastify.pg.query(
        `SELECT r.id, t.transaction_number, t.transaction_date, r.amount::text AS amount, trim(t.currency) AS currency, t.exchange_rate::text AS rate,
                r.credit_func::text AS credit_func, r.realized_fx::text AS realized_fx, t.reference, t.journal_id,
                r.${s.partyColumn} AS party_id, p.name AS party_name, c.code AS cash_code, c.name AS cash_name,
                CASE WHEN r.${s.settlementColumn} IS NULL THEN 'CREDIT_NOTE' ELSE 'SETTLEMENT' END AS source_type,
                COALESCE(r.${s.settlementColumn}, r.${s.creditColumn}) AS source_id, COALESCE(d.${s.settlementNumber}, n.credit_number) AS source_number
         FROM party_refund r
         JOIN cash_transaction t ON t.id = r.cash_transaction_id JOIN cash_account c ON c.id = t.cash_account_id
         JOIN ${s.party} p ON p.id = r.${s.partyColumn}
         LEFT JOIN ${s.settlement} d ON d.id = r.${s.settlementColumn} LEFT JOIN ${s.credit} n ON n.id = r.${s.creditColumn}
         WHERE ${where.join(' AND ')}
         ORDER BY t.transaction_date DESC, r.created_at DESC LIMIT 500`,
        params
      )).rows;
      return {
        refunds: rows.map((r) => ({
          id: r.id, number: r.transaction_number, date: day(r.transaction_date), amount: r.amount, currency: r.currency, exchangeRate: r.rate,
          creditFunc: r.credit_func, realizedFx: r.realized_fx, reference: r.reference ?? null, journalId: r.journal_id,
          partyId: r.party_id, partyName: r.party_name, cashAccount: `${r.cash_code} ${r.cash_name}`,
          sourceType: r.source_type, sourceId: r.source_id, sourceNumber: r.source_number,
        })),
      };
    });

    // One refund (by its id in the list or the id its creation answered with), for its printed voucher: the party, the cash account, what it refunded, the journal and who recorded it.
    fastify.get(`/entities/:entityId/${s.path}/:id`, { schema: { response: { 200: RefundOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(EntityParams.extend({ id: z.string().uuid() }), request.params, 'params');
      const r = (await fastify.pg.query(
        `SELECT r.id, t.transaction_number, t.transaction_date, r.amount::text AS amount, trim(t.currency) AS currency, t.exchange_rate::text AS rate,
                r.credit_func::text AS credit_func, r.realized_fx::text AS realized_fx, t.reference, j.journal_number, t.created_at,
                ${personNameSql('t.created_by')} AS created_by_name,
                p.id AS party_id, p.code AS party_code, p.name AS party_name, p.name_ar AS party_name_ar, c.code AS cash_code, c.name AS cash_name,
                CASE WHEN r.${s.settlementColumn} IS NULL THEN 'CREDIT_NOTE' ELSE 'SETTLEMENT' END AS source_type,
                COALESCE(r.${s.settlementColumn}, r.${s.creditColumn}) AS source_id, COALESCE(d.${s.settlementNumber}, n.credit_number) AS source_number
         FROM party_refund r
         JOIN cash_transaction t ON t.id = r.cash_transaction_id JOIN cash_account c ON c.id = t.cash_account_id
         JOIN ${s.party} p ON p.id = r.${s.partyColumn}
         LEFT JOIN ${s.settlement} d ON d.id = r.${s.settlementColumn} LEFT JOIN ${s.credit} n ON n.id = r.${s.creditColumn}
         LEFT JOIN journal_header j ON j.id = t.journal_id
         WHERE r.legal_entity_id = $1 AND r.side = '${s.side}' AND (r.id = $2 OR r.cash_transaction_id = $2)`,
        [entityId, id]
      )).rows[0];
      if (!r) return reply.code(404).send(refusal('refund_not_found', 'Refund not found'));
      return {
        id: r.id, number: r.transaction_number, date: day(r.transaction_date), amount: r.amount, currency: r.currency, exchangeRate: r.rate,
        creditFunc: r.credit_func, realizedFx: r.realized_fx, reference: r.reference ?? null, journalNumber: r.journal_number ?? null,
        party: { id: r.party_id, code: r.party_code, name: r.party_name, nameAr: r.party_name_ar ?? null },
        cashAccount: `${r.cash_code} ${r.cash_name}`, sourceType: r.source_type, sourceId: r.source_id, sourceNumber: r.source_number,
        createdByName: r.created_by_name ?? null, createdAt: new Date(r.created_at).toISOString(),
      };
    });

    fastify.post(`/entities/:entityId/${s.path}`, { schema: { body: RefundSchema, response: { 200: RefundSavedOut, 201: RefundSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.create)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof RefundSchema>);
      const amount = Money.toString(Money.round(body.amount));
      const settlement = body.sourceType === 'SETTLEMENT';
      let number = body.refundNumber;
      try {
        const result = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
          const done = (await client.query(
            `SELECT t.id, t.journal_id, t.transaction_number, r.amount::text AS amount, r.realized_fx::text AS realized_fx
             FROM cash_transaction t JOIN party_refund r ON r.cash_transaction_id = t.id
             WHERE t.legal_entity_id = $1 AND t.idempotency_key = $2`,
            [entityId, body.idempotencyKey]
          )).rows[0];
          if (done) return { status: 200, body: { id: done.id, number: done.transaction_number, refunded: done.amount, realizedFx: done.realized_fx, journalId: done.journal_id } };

          const credit = (await creditsOf(client, kind, entityId, { id: body.sourceId, type: body.sourceType }, true))[0];
          if (!credit) {
            throw new Refusal(404, refusal('refund_source_not_found', `Nothing is left on the account from that ${settlement ? (kind === 'ar' ? 'receipt' : 'payment') : 'credit note'}`));
          }
          const cash = (await client.query(
            'SELECT id, code, gl_account_id, trim(currency) AS currency, is_active FROM cash_account WHERE id = $1 AND legal_entity_id = $2 FOR SHARE',
            [body.cashAccountId, entityId]
          )).rows[0];
          if (!cash) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
          if (!cash.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${cash.code} is retired`, { account: cash.code }));
          if (cash.currency !== credit.currency) {
            throw new Refusal(400, refusal('cash_account_currency', `Cash account ${cash.code} is in ${cash.currency}, not ${credit.currency}`,
              { account: cash.code, accountCurrency: cash.currency, currency: credit.currency }));
          }
          if (body.date < credit.date) {
            throw new Refusal(400, refusal('refund_too_early', `${credit.number} is dated ${credit.date}: it can be refunded from then on`, { number: credit.number, date: credit.date }));
          }
          if (Money.gt(amount, credit.available)) {
            throw new Refusal(400, refusal('refund_exceeds_available', `${credit.number} has ${Money.toString(Money.fromString(credit.available))} left on the account`,
              { number: credit.number, available: Money.toString(Money.fromString(credit.available)) }));
          }
          const partyAccount = (await client.query(`SELECT account_id FROM ${s.party} WHERE id = $1`, [credit.partyId])).rows[0]?.account_id;
          if (!partyAccount) throw new Refusal(400, refusal('party_no_account', `The ${s.party} has no ${kind === 'ar' ? 'receivable' : 'payable'} account`));

          const rate = await documentRate(fastify, entityId, credit.currency, body.date, body, true);
          const fx = refundFx(kind, amount, rate.rate!, credit);
          const fxAccounts = Money.isZero(fx.realizedFx) ? null : await realizedFxAccounts(fastify, entityId);

          number = body.refundNumber || await takeSeriesNumber(client, entityId, 'REFUND', body.date) || '';
          if (!number) throw new Refusal(400, refusal('refund_number_needed', 'Give the refund a number: the company has no numbering series for refunds'));
          const created = (await client.query(
            `INSERT INTO cash_transaction (
               tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
               amount, currency, exchange_rate, exchange_rate_id, description, reference, status, idempotency_key, created_by
             ) VALUES ($1,$2,$3,$4,$5,'REFUND',$6,$7,$8,$9,$10,$11,$12,$13,'POSTED',$14,$15) RETURNING id`,
            [request.tenantContext!.tenantId, entityId, cash.id, number, body.date, s.direction, partyAccount,
              amount, credit.currency, rate.rate, rate.rateId, `Refund of ${credit.number}`, body.reference || null, body.idempotencyKey, request.tenantContext!.userId]
          )).rows[0];
          await client.query(
            `INSERT INTO party_refund (tenant_id, legal_entity_id, cash_transaction_id, side, ${s.partyColumn}, ${settlement ? s.settlementColumn : s.creditColumn},
               amount, credit_func, realized_fx, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [request.tenantContext!.tenantId, entityId, created.id, s.side, credit.partyId, credit.id, amount, fx.creditFunc, fx.realizedFx, request.tenantContext!.userId]
          );
          if (settlement) {
            await client.query(`UPDATE ${s.settlement} SET unapplied_amount = unapplied_amount - $1 WHERE id = $2`, [amount, credit.id]);
          }

          const party = kind === 'ar' ? { customerId: credit.partyId } : { supplierId: credit.partyId };
          const lines: PostingLine[] = [
            { accountId: partyAccount, side: kind === 'ar' ? 'debit' : 'credit', txn: amount, func: fx.creditFunc, rate: credit.rate, ...party },
            { accountId: cash.gl_account_id, side: kind === 'ar' ? 'credit' : 'debit', txn: amount, func: fx.cashFunc },
          ];
          if (fxAccounts) {
            const gain = Money.isPositive(fx.realizedFx);
            lines.push({ accountId: gain ? fxAccounts.gain : fxAccounts.loss, side: gain ? 'credit' : 'debit', func: Money.toString(Money.abs(fx.realizedFx)) });
          }
          const journal = await createPostedJournal(fastify, request, {
            entityId, accountingDate: body.date, transactionCurrency: credit.currency, exchangeRate: rate.rate!,
            description: `Refund ${number} of ${credit.number}`,
            idempotencyKey: `${s.path}-post:${created.id}`,
            source: s.source,
            documentReference: { refundId: created.id, refundNumber: number, sourceType: body.sourceType, sourceId: credit.id, sourceNumber: credit.number },
            lines,
          });
          await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);
          return { status: 201, body: { id: created.id, number, refunded: amount, realizedFx: fx.realizedFx, journalId: journal.id, exchangeRate: rate.rate } };
        });
        return reply.code(result.status).send(result.body);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
          return reply.code(409).send(refusal('refund_number_used', `Number ${number} is already used by another cash movement`, { number }));
        }
        throw error;
      }
    });
  }
}
