/**
 * A customer's cheque that came back unpaid.
 *
 * POST /entities/:entityId/ar-receipts/:id/bounce   (ar.receipt.create)
 *   { date, reason?, bounceNumber?, idempotencyKey }
 *
 * The bounce is a cash movement of type BOUNCE, out of the account the receipt went into, on the
 * day it bounced. Its journal is the receipt's journal with every line on the other side (the same
 * amounts, rates and customer), so the cash, the customer's account and any exchange difference
 * booked by the receipt all go back. The invoices the receipt paid are open again from that day,
 * and nothing it left unapplied can be used any more. A bank charge for the bounce is an ordinary
 * bank entry; nothing is charged to the customer here.
 *
 * A cheque already paid into the bank (cheque-deposit.ts) comes back out of the bank account it went
 * into: the reversal's cash line is on that account instead of the one the receipt took it into.
 *
 * Refused for a receipt not by cheque, a day before its deposit, one already bounced, a day before the receipt, and a receipt
 * whose credit was used after it was taken (applied to invoices later, or refunded): undo those first.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal, type PostingLine } from './document-posting.js';

const Params = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });
const BounceSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format'),
  reason: z.string().trim().max(500).optional(),
  bounceNumber: z.string().trim().min(1).max(100).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

type JournalLineRow = {
  account_id: string; debit_txn: string | null; credit_txn: string | null; debit_func: string; credit_func: string;
  exchange_rate: string; customer_id: string | null; supplier_id: string | null; project_id: string | null;
};

/** A journal's lines with every amount on the other side: what undoes it. */
export function reversedLines(lines: JournalLineRow[]): PostingLine[] {
  return lines.map((l) => {
    const wasDebit = Money.isPositive(l.debit_func) || (Money.isZero(l.credit_func) && l.debit_txn !== null);
    const txn = wasDebit ? l.debit_txn : l.credit_txn;
    return {
      accountId: l.account_id,
      side: wasDebit ? 'credit' : 'debit',
      ...(txn === null ? {} : { txn, rate: l.exchange_rate }),
      func: wasDebit ? l.debit_func : l.credit_func,
      ...(l.customer_id ? { customerId: l.customer_id } : {}),
      ...(l.supplier_id ? { supplierId: l.supplier_id } : {}),
      ...(l.project_id ? { projectId: l.project_id } : {}),
    };
  });
}

export async function chequeBounceRoutes(fastify: FastifyInstance) {
  fastify.post('/entities/:entityId/ar-receipts/:id/bounce', { preHandler: [requireEntityContext, requirePermission('ar.receipt.create')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(Params, request.params, 'params');
      const body = parseRequest(BounceSchema, request.body);
      let bounceNumber = body.bounceNumber ?? '';
      try {
        const result = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
          const done = (await client.query(
            `SELECT t.id, t.journal_id, d.id AS receipt_id, d.bounced_on FROM cash_transaction t JOIN ar_receipt d ON d.bounce_transaction_id = t.id
             WHERE t.legal_entity_id = $1 AND t.idempotency_key = $2`,
            [entityId, body.idempotencyKey]
          )).rows[0];
          if (done) return { status: 200, body: { id: done.id, receiptId: done.receipt_id, bouncedOn: day(done.bounced_on), journalId: done.journal_id, reopened: [] } };

          const receipt = (await client.query(
            `SELECT d.id, d.receipt_number, d.receipt_date, d.customer_id, d.cash_account_id, d.amount::text AS amount, TRIM(d.currency) AS currency,
                    d.exchange_rate::text AS rate, d.exchange_rate_id, d.journal_id, d.payment_method, d.cheque_number, d.bounced_on,
                    p.account_id AS party_account, h.gl_account_id AS held_gl,
                    t.transaction_date::text AS deposited_on, t.counter_cash_account_id AS deposit_account, b.gl_account_id AS deposit_gl
             FROM ar_receipt d JOIN customer p ON p.id = d.customer_id
             LEFT JOIN cash_account h ON h.id = d.cash_account_id
             LEFT JOIN cash_transaction t ON t.id = d.deposit_transaction_id
             LEFT JOIN cash_account b ON b.id = t.counter_cash_account_id
             WHERE d.id = $1 AND d.legal_entity_id = $2 FOR UPDATE OF d`,
            [id, entityId]
          )).rows[0];
          if (!receipt || !receipt.journal_id) throw new Refusal(404, refusal('receipt_not_found', 'Receipt not found'));
          const number = receipt.receipt_number as string;
          if (!receipt.cheque_number) {
            throw new Refusal(400, refusal('bounce_not_cheque', `Receipt ${number} was not taken by cheque`, { number }));
          }
          if (receipt.bounced_on) {
            throw new Refusal(409, refusal('bounce_already', `The cheque on receipt ${number} already bounced on ${day(receipt.bounced_on)}`, { number, date: day(receipt.bounced_on) }));
          }
          const receiptDate = day(receipt.receipt_date);
          if (body.date < receiptDate) {
            throw new Refusal(400, refusal('bounce_too_early', `Receipt ${number} is dated ${receiptDate}: its cheque can bounce from then on`, { number, date: receiptDate }));
          }
          if (receipt.deposited_on && body.date < receipt.deposited_on) {
            throw new Refusal(400, refusal('bounce_before_deposit', `The cheque on receipt ${number} was deposited on ${receipt.deposited_on}: it can bounce from then on`,
              { number, date: receipt.deposited_on }));
          }
          const later = (await client.query(
            `SELECT EXISTS (SELECT 1 FROM ar_receipt_allocation WHERE receipt_id = $1 AND applied_on IS NOT NULL) AS applied,
                    EXISTS (SELECT 1 FROM party_refund WHERE receipt_id = $1) AS refunded`,
            [id]
          )).rows[0];
          if (later.applied) {
            throw new Refusal(409, refusal('bounce_applied_later', `Credit left by receipt ${number} was applied to invoices later; reverse that first`, { number }));
          }
          if (later.refunded) {
            throw new Refusal(409, refusal('bounce_refunded', `Credit left by receipt ${number} was refunded; it cannot bounce now`, { number }));
          }

          bounceNumber = body.bounceNumber ?? `${number}-B`;
          const created = (await client.query(
            `INSERT INTO cash_transaction (
               tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
               amount, currency, exchange_rate, exchange_rate_id, description, reference, status, idempotency_key, created_by
             ) VALUES ($1,$2,$3,$4,$5,'BOUNCE','OUT',$6,$7,$8,$9,$10,$11,$12,'POSTED',$13,$14) RETURNING id, transaction_number`,
            [request.tenantContext!.tenantId, entityId, receipt.deposit_account ?? receipt.cash_account_id, bounceNumber, body.date, receipt.party_account,
              receipt.amount, receipt.currency, receipt.rate, receipt.exchange_rate_id,
              `Bounced cheque ${receipt.cheque_number} on receipt ${number}`, body.reason || null, body.idempotencyKey, request.tenantContext!.userId]
          )).rows[0];

          // The receipt's journal, every line on the other side.
          const original = (await client.query(
            `SELECT account_id, debit_txn::text AS debit_txn, credit_txn::text AS credit_txn, debit_func::text AS debit_func, credit_func::text AS credit_func,
                    exchange_rate::text AS exchange_rate, customer_id, supplier_id, project_id
             FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
            [receipt.journal_id]
          )).rows as JournalLineRow[];
          const journal = await createPostedJournal(fastify, request, {
            entityId, accountingDate: body.date, transactionCurrency: receipt.currency, exchangeRate: receipt.rate,
            description: `Bounced cheque ${receipt.cheque_number} on receipt ${number}`,
            idempotencyKey: `ar-bounce-post:${created.id}`,
            source: 'AR_CHEQUE_BOUNCE',
            documentReference: { bounceId: created.id, receiptId: id, receiptNumber: number, chequeNumber: receipt.cheque_number },
            lines: reversedLines(original).map((l) => (receipt.deposit_gl && l.accountId === receipt.held_gl && l.side === 'credit'
              ? { ...l, accountId: receipt.deposit_gl } : l)),
          });
          await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);

          // The invoices it paid are open again.
          const reopened = (await client.query(
            `UPDATE ar_invoice i SET paid_amount = i.paid_amount - a.amount,
                    status = CASE WHEN i.status = 'PAID' THEN 'POSTED' ELSE i.status END, updated_at = NOW()
             FROM ar_receipt_allocation a WHERE a.receipt_id = $1 AND a.invoice_id = i.id
             RETURNING i.id, i.invoice_number, a.amount::text AS amount`,
            [id]
          )).rows;
          await client.query(
            'UPDATE ar_receipt SET bounced_on = $2, bounce_reason = $3, bounce_transaction_id = $4, unapplied_amount = 0 WHERE id = $1',
            [id, body.date, body.reason || null, created.id]
          );
          return {
            status: 201,
            body: {
              id: created.id, number: created.transaction_number, receiptId: id, bouncedOn: body.date, journalId: journal.id,
              reopened: reopened.map((r) => ({ invoiceId: r.id, invoiceNumber: r.invoice_number, amount: r.amount })),
            },
          };
        });
        return reply.code(result.status).send(result.body);
      } catch (error) {
        if (error instanceof Refusal) return reply.code(error.status).send(error.body);
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
          return reply.code(409).send(refusal('bounce_number_used', `Number ${bounceNumber} is already used by another cash movement`, { number: bounceNumber }));
        }
        throw error;
      }
    });
}
