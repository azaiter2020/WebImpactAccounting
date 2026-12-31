import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal, rateDecimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal, documentRate } from './document-posting.js';
import { CashRefused, TransferListOut, TransferOut, TransferSavedOut } from './cash-schemas.js';
import { takeSeriesNumber } from './document-series.js';

/**
 * Money moved between two of the company's own cash or bank accounts: cash
 * banked, a bank topping up petty cash. Both accounts are in the same currency
 * (moving between currencies is a purchase of currency, with its own rate
 * decision, and is not done here). In a foreign currency the transfer states
 * its rate, as receipts and payments do; the system does not pick one. Posted
 * at once as one journal: the receiving account's ledger account debited, the
 * sending one's credited. Registered inside arApCashRoutes, so its
 * authentication hook applies.
 */

const TransferSchema = z.object({
  fromAccountId: z.string().uuid(),
  toAccountId: z.string().uuid(),
  /** Empty: the next number of the cash transfer series (an error without one). */
  transferNumber: z.string().trim().max(100).default(''),
  transferDate: isoDate,
  amount: decimal('positive'),
  exchangeRate: rateDecimal().optional(),
  exchangeRateId: z.string().uuid().optional(),
  reference: z.string().trim().max(255).optional(),
  description: z.string().trim().max(1000).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const EntityParams = z.object({ entityId: z.string().uuid() });

type CashRow = { id: string; code: string; name: string; gl_account_id: string; currency: string; is_active: boolean };

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function cashTransferRoutes(fastify: FastifyInstance) {
  fastify.post(
    '/entities/:entityId/cash-transfers',
    { schema: { body: TransferSchema, response: { 200: TransferSavedOut, 201: TransferSavedOut, ...CashRefused } }, preHandler: [requireEntityContext, requirePermission('cash.transfer.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof TransferSchema>);
      if (body.fromAccountId === body.toAccountId) {
        return reply.code(400).send(refusal('cash_transfer_same_account', 'Money moves between two different accounts'));
      }
      const amount = Money.round(body.amount);

      try {
        const result = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
          const existing = (await client.query(
            `SELECT id, transaction_number, journal_id, exchange_rate::text AS exchange_rate FROM cash_transaction WHERE legal_entity_id = $1 AND idempotency_key = $2`,
            [entityId, body.idempotencyKey]
          )).rows[0];
          if (existing) return { status: 200, body: { id: existing.id, number: existing.transaction_number, journalId: existing.journal_id, exchangeRate: existing.exchange_rate } };

          // Both accounts, locked so neither is retired or changed while the money moves.
          const accounts = (await client.query(
            `SELECT id, code, name, gl_account_id, currency, is_active FROM cash_account
             WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2 ORDER BY id FOR SHARE`,
            [[body.fromAccountId, body.toAccountId], entityId]
          )).rows as CashRow[];
          const from = accounts.find((a) => a.id === body.fromAccountId);
          const to = accounts.find((a) => a.id === body.toAccountId);
          if (!from || !to) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
          for (const account of [from, to]) {
            if (!account.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${account.code} is retired`, { account: account.code }));
          }
          const currency = String(from.currency).trim();
          const toCurrency = String(to.currency).trim();
          if (currency !== toCurrency) {
            throw new Refusal(400, refusal('cash_transfer_currency', `${from.code} is in ${currency} and ${to.code} in ${toCurrency}: a transfer stays in one currency`,
              { from: from.code, fromCurrency: currency, to: to.code, toCurrency }));
          }

          const rate = await documentRate(fastify, entityId, currency, body.transferDate, body, true);
          const func = Money.toString(Money.round(Money.mul(amount, rate.rate!)));
          const number = body.transferNumber || await takeSeriesNumber(client, entityId, 'CASH_TRANSFER', body.transferDate);
          if (!number) throw new Refusal(400, refusal('transfer_number_needed', 'Give the transfer a number: the company has no numbering series for transfers'));
          const created = (await client.query(
            `INSERT INTO cash_transaction (
               tenant_id, legal_entity_id, cash_account_id, counter_cash_account_id, transaction_number, transaction_date, transaction_type,
               amount, currency, exchange_rate, exchange_rate_id, description, reference, status, idempotency_key, created_by
             ) VALUES ($1,$2,$3,$4,$5,$6,'TRANSFER',$7,$8,$9,$10,$11,$12,'POSTED',$13,$14)
             RETURNING id`,
            [
              request.tenantContext!.tenantId, entityId, from.id, to.id, number, body.transferDate,
              Money.toString(amount), currency, rate.rate, rate.rateId, body.description || null, body.reference || null,
              body.idempotencyKey, request.tenantContext!.userId,
            ]
          )).rows[0];
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: body.transferDate,
            transactionCurrency: currency,
            exchangeRate: rate.rate!,
            description: `Transfer ${number}: ${from.code} to ${to.code}`,
            idempotencyKey: `cash-transfer-post:${created.id}`,
            source: 'CASH_TRANSFER',
            documentReference: { cashTransferId: created.id, transferNumber: number },
            lines: [
              { accountId: to.gl_account_id, side: 'debit', txn: Money.toString(amount), func },
              { accountId: from.gl_account_id, side: 'credit', txn: Money.toString(amount), func },
            ],
          });
          await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);
          return { status: 201, body: { id: created.id, number, journalId: journal.id, exchangeRate: rate.rate } };
        });
        return reply.code(result.status).send(result.body);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
          return reply.code(409).send(refusal('transfer_number_used', `Transfer number ${body.transferNumber} is already used`, { number: body.transferNumber }));
        }
        throw error;
      }
    }
  );

  // A transfer as listed and shown: both accounts named, and who recorded it.
  const TRANSFER_SELECT = `SELECT t.id, t.transaction_number, t.transaction_date, t.amount::text AS amount, t.currency, t.exchange_rate::text AS exchange_rate,
                t.reference, t.description, t.journal_id, t.created_by, t.created_at,
                COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS created_by_name,
                f.id AS from_id, f.code AS from_code, f.name AS from_name, d.id AS to_id, d.code AS to_code, d.name AS to_name
         FROM cash_transaction t JOIN cash_account f ON f.id = t.cash_account_id JOIN cash_account d ON d.id = t.counter_cash_account_id
         LEFT JOIN "user" u ON u.id = t.created_by
         WHERE t.legal_entity_id = $1 AND t.transaction_type = 'TRANSFER'`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const transferOf = (r: any) => ({
    id: r.id, number: r.transaction_number, date: day(r.transaction_date), amount: r.amount, currency: String(r.currency).trim(),
    exchangeRate: r.exchange_rate, reference: r.reference ?? null, description: r.description ?? null, journalId: r.journal_id,
    from: { id: r.from_id, code: r.from_code, name: r.from_name }, to: { id: r.to_id, code: r.to_code, name: r.to_name },
    createdBy: r.created_by, createdByName: r.created_by_name ?? null, createdAt: new Date(r.created_at).toISOString(),
  });

  // Transfers, newest first.
  const cashTransfersQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
  fastify.get(
    '/entities/:entityId/cash-transfers',
    { schema: { querystring: cashTransfersQuery, response: { 200: TransferListOut } }, preHandler: [requireEntityContext, requireAnyPermission('cash.transfer.create', 'cash.account.manage', 'accounting.reconcile')] },
    async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const { limit } = parseRequest(cashTransfersQuery, request.query ?? {});
      const rows = (await fastify.pg.query(`${TRANSFER_SELECT}
         ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC LIMIT $2`, [entityId, limit])).rows;
      return { transfers: rows.map(transferOf) };
    }
  );

  // One transfer (its printed voucher). A cheque deposit also lists the cheques paid in (its deposit slip).
  fastify.get(
    '/entities/:entityId/cash-transfers/:id',
    { schema: { response: { 200: TransferOut, ...CashRefused } }, preHandler: [requireEntityContext, requireAnyPermission('cash.transfer.create', 'cash.account.manage', 'accounting.reconcile')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(EntityParams.extend({ id: z.guid() }), request.params, 'params');
      const row = (await fastify.pg.query(`${TRANSFER_SELECT} AND t.id = $2`, [entityId, id])).rows[0];
      if (!row) return reply.code(404).send(refusal('cash_transfer_not_found', 'Transfer not found'));
      const cheques = (await fastify.pg.query(
        `SELECT d.id, d.receipt_number, d.receipt_date::text AS receipt_date, d.cheque_number, d.cheque_bank,
                COALESCE(d.cheque_due_date, d.receipt_date)::text AS due_date, d.amount::text AS amount, d.bounced_on::text AS bounced_on,
                c.id AS customer_id, c.code AS customer_code, c.name AS customer_name, c.name_ar AS customer_name_ar
         FROM ar_receipt d JOIN customer c ON c.id = d.customer_id
         WHERE d.legal_entity_id = $1 AND d.deposit_transaction_id = $2 ORDER BY d.receipt_number`,
        [entityId, id]
      )).rows.map((c) => ({
        receiptId: c.id, receiptNumber: c.receipt_number, receiptDate: c.receipt_date, chequeNumber: c.cheque_number, bank: c.cheque_bank ?? null,
        dueDate: c.due_date, amount: c.amount, bouncedOn: c.bounced_on ?? null,
        customer: { id: c.customer_id, code: c.customer_code, name: c.customer_name, nameAr: c.customer_name_ar ?? null },
      }));
      return { ...transferOf(row), cheques };
    }
  );
}
