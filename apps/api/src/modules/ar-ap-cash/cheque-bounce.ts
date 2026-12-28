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
 * A cheque the company issued can be cancelled the same way (POST ap-payments/:id/void): money back into the
 * account the payment went out of, the payment's journal reversed, the supplier invoices it paid open again;
 * refused once the bank has paid the cheque (matched in bank reconciliation).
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
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { BounceOut, DocumentRefused } from './document-schemas.js';
import { Refusal, createPostedJournal, type PostingLine } from './document-posting.js';

const Params = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });
const BounceSchema = z.object({
  date: isoDate,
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

const SHAPE = {
  ar: {
    path: 'ar-receipts/:id/bounce', permission: 'ar.receipt.create', table: 'ar_receipt', number: 'receipt_number', date: 'receipt_date',
    party: 'customer', partyColumn: 'customer_id', allocation: 'ar_receipt_allocation', column: 'receipt_id', invoice: 'ar_invoice',
    direction: 'OUT', source: 'AR_CHEQUE_BOUNCE', key: 'ar-bounce-post', idKey: 'receiptId', code: 'bounce', suffix: '-B',
    notFound: ['receipt_not_found', 'Receipt not found'], document: 'receipt', what: 'Bounced cheque',
    // The cash line of a receipt's journal is its debit; reversed, a credit.
    cashSide: 'credit' as const,
  },
  ap: {
    path: 'ap-payments/:id/void', permission: 'ap.payment.create', table: 'ap_payment', number: 'payment_number', date: 'payment_date',
    party: 'supplier', partyColumn: 'supplier_id', allocation: 'ap_payment_allocation', column: 'payment_id', invoice: 'ap_invoice',
    direction: 'IN', source: 'AP_CHEQUE_VOID', key: 'ap-void-post', idKey: 'paymentId', code: 'cheque_void', suffix: '-V',
    notFound: ['payment_not_found', 'Payment not found'], document: 'payment', what: 'Cancelled cheque',
    cashSide: 'debit' as const,
  },
} as const;

/**
 * POST /entities/:entityId/ar-receipts/:id/bounce   (ar.receipt.create): a customer's cheque came back unpaid.
 * POST /entities/:entityId/ap-payments/:id/void     (ap.payment.create): a cheque the company issued is cancelled
 *   (lost, spoiled, stale, returned); refused once the bank has paid it (matched in bank reconciliation).
 */
export async function chequeBounceRoutes(fastify: FastifyInstance) {
  for (const kind of ['ar', 'ap'] as const) {
    const s = SHAPE[kind];
    const code = (what: string) => `${s.code}_${what}`;
    fastify.post(`/entities/:entityId/${s.path}`, { schema: { body: BounceSchema, response: { 200: BounceOut, 201: BounceOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.permission)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, id } = parseRequest(Params, request.params, 'params');
        const body = (request.body as z.output<typeof BounceSchema>);
        let bounceNumber = body.bounceNumber ?? '';
        try {
          const result = await fastify.pg.transaction(async (client) => {
            await lockIdempotencyKey(client, 'cash_transaction', entityId, body.idempotencyKey);
            const done = (await client.query(
              `SELECT t.id, t.journal_id, d.id AS document_id, d.bounced_on FROM cash_transaction t JOIN ${s.table} d ON d.bounce_transaction_id = t.id
               WHERE t.legal_entity_id = $1 AND t.idempotency_key = $2`,
              [entityId, body.idempotencyKey]
            )).rows[0];
            if (done) return { status: 200, body: { id: done.id, [s.idKey]: done.document_id, bouncedOn: day(done.bounced_on), journalId: done.journal_id, reopened: [] } };

            const doc = (await client.query(
              `SELECT d.id, d.${s.number} AS number, d.${s.date} AS date, d.cash_account_id, d.amount::text AS amount, TRIM(d.currency) AS currency,
                      d.exchange_rate::text AS rate, d.exchange_rate_id, d.journal_id, d.cheque_number, d.bounced_on,
                      p.account_id AS party_account, h.gl_account_id AS held_gl,
                      ${kind === 'ar'
                        ? 't.transaction_date::text AS deposited_on, t.counter_cash_account_id AS deposit_account, b.gl_account_id AS deposit_gl, NULL::date AS cleared_on'
                        : `NULL::text AS deposited_on, NULL::uuid AS deposit_account, NULL::uuid AS deposit_gl,
                           (SELECT l.transaction_date::text FROM bank_statement_line l WHERE l.matched_payment_id = d.id) AS cleared_on`}
               FROM ${s.table} d JOIN ${s.party} p ON p.id = d.${s.partyColumn}
               LEFT JOIN cash_account h ON h.id = d.cash_account_id
               ${kind === 'ar' ? `LEFT JOIN cash_transaction t ON t.id = d.deposit_transaction_id
               LEFT JOIN cash_account b ON b.id = t.counter_cash_account_id` : ''}
               WHERE d.id = $1 AND d.legal_entity_id = $2 FOR UPDATE OF d`,
              [id, entityId]
            )).rows[0];
            if (!doc || !doc.journal_id) throw new Refusal(404, refusal(s.notFound[0], s.notFound[1]));
            const number = doc.number as string;
            const label = `${s.document} ${number}`;
            if (!doc.cheque_number) throw new Refusal(400, refusal(code('not_cheque'), `The ${label} was not by cheque`, { number }));
            if (doc.bounced_on) {
              const date = day(doc.bounced_on);
              throw new Refusal(409, refusal(code('already'), `The cheque on ${label} is already recorded as ${kind === 'ar' ? 'bounced' : 'cancelled'} on ${date}`, { number, date }));
            }
            const docDate = day(doc.date);
            if (body.date < docDate) throw new Refusal(400, refusal(code('too_early'), `The ${label} is dated ${docDate}`, { number, date: docDate }));
            if (doc.deposited_on && body.date < doc.deposited_on) {
              throw new Refusal(400, refusal('bounce_before_deposit', `The cheque on ${label} was deposited on ${doc.deposited_on}: it can bounce from then on`,
                { number, date: doc.deposited_on }));
            }
            if (doc.cleared_on) {
              throw new Refusal(409, refusal(code('cleared'), `The cheque on ${label} was paid by the bank on ${doc.cleared_on}`, { number, date: doc.cleared_on }));
            }
            const later = (await client.query(
              `SELECT EXISTS (SELECT 1 FROM ${s.allocation} WHERE ${s.column} = $1 AND applied_on IS NOT NULL) AS applied,
                      EXISTS (SELECT 1 FROM party_refund WHERE ${s.column} = $1) AS refunded`,
              [id]
            )).rows[0];
            if (later.applied) throw new Refusal(409, refusal(code('applied_later'), `Credit left by ${label} was applied to invoices later`, { number }));
            if (later.refunded) throw new Refusal(409, refusal(code('refunded'), `Credit left by ${label} was refunded`, { number }));

            bounceNumber = body.bounceNumber ?? `${number}${s.suffix}`;
            const description = `${s.what} ${doc.cheque_number} on ${label}`;
            const created = (await client.query(
              `INSERT INTO cash_transaction (
                 tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
                 amount, currency, exchange_rate, exchange_rate_id, description, reference, status, idempotency_key, created_by
               ) VALUES ($1,$2,$3,$4,$5,'BOUNCE',$6,$7,$8,$9,$10,$11,$12,$13,'POSTED',$14,$15) RETURNING id, transaction_number`,
              [request.tenantContext!.tenantId, entityId, doc.deposit_account ?? doc.cash_account_id, bounceNumber, body.date, s.direction, doc.party_account,
                doc.amount, doc.currency, doc.rate, doc.exchange_rate_id, description, body.reason || null, body.idempotencyKey, request.tenantContext!.userId]
            )).rows[0];

            // The document's journal, every line on the other side; a deposited cheque's cash line on the bank it went into.
            const original = (await client.query(
              `SELECT account_id, debit_txn::text AS debit_txn, credit_txn::text AS credit_txn, debit_func::text AS debit_func, credit_func::text AS credit_func,
                      exchange_rate::text AS exchange_rate, customer_id, supplier_id, project_id
               FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
              [doc.journal_id]
            )).rows as JournalLineRow[];
            const journal = await createPostedJournal(fastify, request, {
              entityId, accountingDate: body.date, transactionCurrency: doc.currency, exchangeRate: doc.rate,
              description, idempotencyKey: `${s.key}:${created.id}`, source: s.source,
              documentReference: { bounceId: created.id, [s.idKey]: id, number, chequeNumber: doc.cheque_number },
              lines: reversedLines(original).map((l) => (doc.deposit_gl && l.accountId === doc.held_gl && l.side === s.cashSide
                ? { ...l, accountId: doc.deposit_gl } : l)),
            });
            await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, created.id]);

            // The invoices it paid are open again.
            const reopened = (await client.query(
              `UPDATE ${s.invoice} i SET paid_amount = i.paid_amount - a.amount,
                      status = CASE WHEN i.status = 'PAID' THEN 'POSTED' ELSE i.status END, updated_at = NOW()
               FROM ${s.allocation} a WHERE a.${s.column} = $1 AND a.invoice_id = i.id
               RETURNING i.id, i.invoice_number, a.amount::text AS amount`,
              [id]
            )).rows;
            await client.query(
              `UPDATE ${s.table} SET bounced_on = $2, bounce_reason = $3, bounce_transaction_id = $4, unapplied_amount = 0 WHERE id = $1`,
              [id, body.date, body.reason || null, created.id]
            );
            return {
              status: 201,
              body: {
                id: created.id, number: created.transaction_number, [s.idKey]: id, bouncedOn: body.date, journalId: journal.id,
                reopened: reopened.map((r) => ({ invoiceId: r.id, invoiceNumber: r.invoice_number, amount: r.amount })),
              },
            };
          });
          return reply.code(result.status).send(result.body);
        } catch (error) {
          if (error instanceof Refusal) return reply.code(error.status).send(error.body);
          const failure = error as { code?: string; constraint?: string };
          if (failure.code === '23505' && failure.constraint === 'cash_transaction_legal_entity_id_transaction_number_key') {
            return reply.code(409).send(refusal(code('number_used'), `Number ${bounceNumber} is already used by another cash movement`, { number: bounceNumber }));
          }
          throw error;
        }
      });
  }
}
