/**
 * Paying customers' cheques into the bank.
 *
 * POST /entities/:entityId/cheques/deposit   (cash.transfer.create)
 *   { receiptIds, toAccountId, depositNumber, date, reference?, idempotencyKey }
 *
 * Cheques received into one cash account (typically "cheques on hand") move to a bank account in
 * the same currency as one transfer, the deposit slip, which each cheque's receipt then points to.
 * The cheques move at the value they were booked at (each receipt's amount at its own rate), so the
 * cheques-on-hand account empties exactly and no rate is chosen here.
 *
 * Refused for a receipt not by cheque, a cheque bounced or already deposited, a cheque not yet due
 * on the deposit date (a post-dated one) or dated after it, cheques sitting in different accounts,
 * and the usual account checks. A cheque that bounces after it was deposited comes back out of the
 * bank account it went into (see cheque-bounce.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { rateText } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal } from './document-posting.js';
import { CashRefused, DepositOut } from './cash-schemas.js';
import { takeSeriesNumber } from './document-series.js';

const Params = z.object({ entityId: z.string().uuid() });
const DepositSchema = z.object({
  receiptIds: z.array(z.string().uuid()).min(1).max(200),
  toAccountId: z.string().uuid(),
  /** Empty: the next number of the company's transfer series (a deposit is a transfer). */
  depositNumber: z.string().trim().max(100).default(''),
  date: isoDate,
  reference: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type DepositCheque = {
  number: string; cheque: string; cashAccountId: string | null; currency: string; date: string; dueDate: string;
  bouncedOn: string | null; depositedOn: string | null;
};

/** Why these cheques cannot go into the bank on `date`, or null. */
export function depositProblem(cheques: DepositCheque[], date: string): { status: number; code: string; text: string; details: Record<string, string> } | null {
  for (const c of cheques) {
    if (c.bouncedOn) return { status: 409, code: 'deposit_bounced', text: `The cheque on receipt ${c.number} bounced on ${c.bouncedOn}`, details: { number: c.number, date: c.bouncedOn } };
    if (c.depositedOn) return { status: 409, code: 'deposit_already', text: `The cheque on receipt ${c.number} was deposited on ${c.depositedOn}`, details: { number: c.number, date: c.depositedOn } };
    if (date < c.dueDate) return { status: 400, code: 'deposit_not_due', text: `The cheque on receipt ${c.number} is drawn for ${c.dueDate}`, details: { number: c.number, date: c.dueDate } };
  }
  const first = cheques[0]!;
  if (cheques.some((c) => c.cashAccountId !== first.cashAccountId || c.currency !== first.currency)) {
    return { status: 400, code: 'deposit_mixed_accounts', text: 'The cheques are held in different accounts or currencies: deposit each account\'s separately', details: {} };
  }
  return null;
}

export async function chequeDepositRoutes(fastify: FastifyInstance) {
  fastify.post('/entities/:entityId/cheques/deposit', { schema: { body: DepositSchema, response: { 200: DepositOut, 201: DepositOut, ...CashRefused } }, preHandler: [requireEntityContext, requirePermission('cash.transfer.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(Params, request.params, 'params');
      const body = (request.body as z.output<typeof DepositSchema>);
      const ids = [...new Set(body.receiptIds)];
      let number = body.depositNumber;
      try {
        const result = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
          const done = (await client.query(
            `SELECT id, journal_id, transaction_number, amount::text AS amount, TRIM(currency) AS currency FROM cash_transaction WHERE legal_entity_id = $1 AND idempotency_key = $2`,
            [entityId, body.idempotencyKey]
          )).rows[0];
          if (done) return { status: 200, body: { id: done.id, number: done.transaction_number, journalId: done.journal_id, amount: done.amount, currency: done.currency, count: ids.length } };

          const rows = (await client.query(
            `SELECT d.id, d.receipt_number, d.receipt_date::text AS date, COALESCE(d.cheque_due_date, d.receipt_date)::text AS due_date,
                    d.cheque_number, d.cash_account_id, TRIM(d.currency) AS currency, d.amount::text AS amount,
                    ROUND(d.amount * COALESCE(d.exchange_rate, 1), 4)::text AS func, d.bounced_on::text AS bounced_on,
                    (SELECT t.transaction_date::text FROM cash_transaction t WHERE t.id = d.deposit_transaction_id) AS deposited_on
             FROM ar_receipt d WHERE d.id = ANY($1::uuid[]) AND d.legal_entity_id = $2 AND d.journal_id IS NOT NULL
             ORDER BY d.receipt_number FOR UPDATE OF d`,
            [ids, entityId]
          )).rows;
          if (rows.length !== ids.length) throw new Refusal(404, refusal('receipt_not_found', 'Receipt not found'));
          const notCheque = rows.find((r) => !r.cheque_number);
          if (notCheque) throw new Refusal(400, refusal('bounce_not_cheque', `Receipt ${notCheque.receipt_number} was not taken by cheque`, { number: notCheque.receipt_number }));
          const problem = depositProblem(rows.map((r) => ({
            number: r.receipt_number, cheque: r.cheque_number, cashAccountId: r.cash_account_id, currency: r.currency, date: r.date, dueDate: r.due_date,
            bouncedOn: r.bounced_on, depositedOn: r.deposited_on,
          })), body.date);
          if (problem) throw new Refusal(problem.status, refusal(problem.code, problem.text, problem.details));

          const fromId = rows[0].cash_account_id as string | null;
          if (!fromId) throw new Refusal(400, refusal('deposit_no_account', 'These receipts were recorded before cash accounts were named; transfer them by hand'));
          if (fromId === body.toAccountId) throw new Refusal(400, refusal('cash_transfer_same_account', 'Money moves between two different accounts'));
          const accounts = (await client.query(
            `SELECT id, code, gl_account_id, TRIM(currency) AS currency, is_active FROM cash_account WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2 ORDER BY id FOR SHARE`,
            [[fromId, body.toAccountId], entityId]
          )).rows;
          const from = accounts.find((a) => a.id === fromId);
          const to = accounts.find((a) => a.id === body.toAccountId);
          if (!from || !to) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
          if (!to.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${to.code} is retired`, { account: to.code }));
          const currency = rows[0].currency as string;
          if (to.currency !== currency) {
            throw new Refusal(400, refusal('cash_transfer_currency', `${from.code} is in ${currency} and ${to.code} in ${to.currency}: a transfer stays in one currency`,
              { from: from.code, fromCurrency: currency, to: to.code, toCurrency: to.currency }));
          }

          // The cheques at the value they were booked at.
          const amount = Money.toString(Money.sum(rows.map((r) => r.amount)));
          const func = Money.toString(Money.sum(rows.map((r) => r.func)));
          const rate = rateText(new D(func).div(amount));
          const numbers = rows.map((r) => r.cheque_number).join(', ');
          number = body.depositNumber || await takeSeriesNumber(client, entityId, 'CASH_TRANSFER', body.date) || '';
          if (!number) throw new Refusal(400, refusal('transfer_number_needed', 'Give the deposit a number: the company has no numbering series for transfers'));
          const created = (await client.query(
            `INSERT INTO cash_transaction (
               tenant_id, legal_entity_id, cash_account_id, counter_cash_account_id, transaction_number, transaction_date, transaction_type,
               amount, currency, exchange_rate, description, reference, status, idempotency_key, created_by
             ) VALUES ($1,$2,$3,$4,$5,$6,'TRANSFER',$7,$8,$9,$10,$11,'POSTED',$12,$13) RETURNING id`,
            [request.tenantContext!.tenantId, entityId, from.id, to.id, number, body.date, amount, currency, rate,
              `Cheques deposited: ${numbers}`.slice(0, 1000), body.reference || null, body.idempotencyKey, request.tenantContext!.userId]
          )).rows[0];
          const journal = await createPostedJournal(fastify, request, {
            entityId, accountingDate: body.date, transactionCurrency: currency, exchangeRate: rate,
            description: `Deposit ${number}: ${rows.length} cheque(s) from ${from.code} to ${to.code}`,
            idempotencyKey: `cash-transfer-post:${created.id}`,
            source: 'CASH_TRANSFER',
            documentReference: { cashTransferId: created.id, transferNumber: number, receiptIds: rows.map((r) => r.id) },
            lines: [
              { accountId: to.gl_account_id, side: 'debit', txn: amount, func },
              { accountId: from.gl_account_id, side: 'credit', txn: amount, func },
            ],
          });
          await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);
          await client.query('UPDATE ar_receipt SET deposit_transaction_id = $1 WHERE id = ANY($2::uuid[])', [created.id, rows.map((r) => r.id)]);
          return { status: 201, body: { id: created.id, number, journalId: journal.id, amount, currency, count: rows.length } };
        });
        return reply.code(result.status).send(result.body);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
          return reply.code(409).send(refusal('transfer_number_used', `Transfer number ${number} is already used`, { number }));
        }
        throw error;
      }
    });
}
