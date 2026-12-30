/**
 * Customer and supplier credit notes (tables ar_credit_note, ap_credit_note).
 *
 * A credit note names one posted invoice and credits part of it: its own lines
 * (account, quantity, price, tax) for a stated reason, in the invoice's currency
 * and at the invoice's rate, so no exchange difference arises. It is written as a
 * DRAFT and posted by someone else (segregation of duties, also a trigger).
 * Posting reverses the lines in the ledger (customer: revenue and tax debited,
 * receivable credited; supplier: payable debited, expense and tax credited) and
 * takes the amount off what the invoice has open, as a receipt (payment)
 * allocation does: paid_amount grows, and the invoice is PAID when nothing is
 * left. The credit closing an invoice takes what is left of its functional amount,
 * so a fully credited invoice leaves no rounding behind.
 *
 * A note may credit up to the invoice's total less its earlier posted credits.
 * What goes beyond the invoice's open amount (an invoice already paid) is left on
 * the customer's or supplier's account as a credit, at the invoice's rate, as
 * unapplied cash is (applied_amount / applied_func record the part taken off the
 * invoice). Using that credit against another invoice, or refunding it, is not
 * covered yet.
 *
 * A bad debt is written off (customer side, migration 20261222200000) as a
 * credit note marked write_off: POST /ar-invoices/:id/write-off drafts it with
 * one line to the allowance for credit losses (an asset account that is not a
 * control account) or, with no allowance, an expense account, and no tax; it
 * needs ar.allowance.manage. Someone else posts it as any credit note (journal
 * source AR_WRITE_OFF). It is never more than the invoice has open.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { foreignRecordProblem, type CompanyReference } from '../../services/company-records.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { functionalAmount } from '../accounting/journal-currency.js';
import { invoiceFunctional } from './document-fx.js';
import { settledSql } from './applications.js';
import { takeSeriesNumber } from './document-series.js';
import { dropAttachments } from '../attachments/routes.js';
import { Refusal, createPostedJournal, type PostingLine } from './document-posting.js';
import { CreditNoteDetailOut, CreditNoteListOut, CreditPostedOut, CreditSavedOut, DocumentRefused } from './document-schemas.js';
import { creditedReturns, goodsReturnProblem, lockReturns, returnCreditPosting } from './goods-receipt-matching.js';

type Kind = 'ar' | 'ap';

export const CREDIT_SHAPE = {
  ar: {
    table: 'ar_credit_note', invoice: 'ar_invoice', party: 'customer', partyColumn: 'customer_id', lineAccount: 'revenue_account_id',
    allocation: 'ar_receipt_allocation', source: 'AR_CREDIT_NOTE', create: 'ar.invoice.create', post: 'ar.invoice.approve', read: 'ar.invoice.read',
    path: 'ar-credit-notes', who: 'Customer',
  },
  ap: {
    table: 'ap_credit_note', invoice: 'ap_invoice', party: 'supplier', partyColumn: 'supplier_id', lineAccount: 'expense_account_id',
    allocation: 'ap_payment_allocation', source: 'AP_CREDIT_NOTE', create: 'ap.invoice.create', post: 'ap.invoice.approve', read: 'ap.invoice.read',
    path: 'ap-credit-notes', who: 'Supplier',
  },
} as const;

/** SQL: the functional amount already taken off invoice `i` by allocations and posted credit notes. */
export function settledFuncSql(kind: Kind, invoice = 'i'): string {
  const s = CREDIT_SHAPE[kind];
  void s;
  return settledSql(kind, invoice);
}

/** SQL: what invoice `i` can still be credited, its total less its posted credit notes. */
function creditableSql(kind: Kind, invoice = 'i'): string {
  return `(${invoice}.total_amount - COALESCE((SELECT SUM(c.total_amount) FROM ${CREDIT_SHAPE[kind].table} c
    WHERE c.invoice_id = ${invoice}.id AND c.status = 'POSTED'), 0))`;
}

const dateSchema = isoDate;

const CreditLineSchema = z.object({
  description: z.string().max(500).optional(),
  quantity: decimal('positive', 6).default('1'),
  unitPrice: decimal('nonnegative'),
  taxAmount: decimal('nonnegative').default('0'),
  accountId: z.string().uuid(),
  /** Supplier credit notes: the goods sent back after the invoice (SUPPLIER_RETURN) this line credits. */
  goodsReturnId: z.string().uuid().optional(),
  /** The company's project whose income or cost this line takes back. */
  projectId: z.string().uuid().optional(),
  /** The company's item the line takes back (for sales and purchases by item); a line crediting goods sent back takes that item. */
  itemId: z.string().uuid().optional(),
});

const CreditNoteSchema = z.object({
  invoiceId: z.string().uuid(),
  /** Left empty on a customer credit note: the next number of the company's credit note series (document-series.ts). */
  creditNumber: z.string().trim().max(100).default(''),
  creditDate: dateSchema,
  reason: z.string().trim().min(1, 'A reason is required').max(2000),
  supplierReference: z.string().max(255).optional(),
  lines: z.array(CreditLineSchema).min(1).max(200),
  idempotencyKey: z.string().min(1).max(255),
});

const WriteOffSchema = z.object({
  creditNumber: z.string().trim().min(1).max(100).optional(),
  writeOffDate: dateSchema,
  /** In the invoice's currency; what the invoice has open when left out. */
  amount: decimal('positive').optional(),
  accountId: z.string().uuid(),
  reason: z.string().trim().min(1, 'A reason is required').max(2000),
  idempotencyKey: z.string().min(1).max(255),
});

const Params = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });
const EntityParams = z.object({ entityId: z.string().uuid() });
const ListQuery = z.object({ invoiceId: z.string().uuid().optional(), partyId: z.string().uuid().optional() });

/** Each line's net and tax rounded first, so the header equals the sum of the stored lines. */
export function creditTotals(lines: Array<{ quantity: number | string; unitPrice: number | string; taxAmount: number | string }>) {
  const amounts = lines.map((l) => {
    const net = Money.round(Money.mul(l.quantity, l.unitPrice));
    const tax = Money.round(l.taxAmount);
    return { net, tax, total: Money.add(net, tax) };
  });
  const subtotal = Money.sum(amounts.map((a) => a.net));
  const taxAmount = Money.sum(amounts.map((a) => a.tax));
  return { amounts, subtotal, taxAmount, total: Money.add(subtotal, taxAmount) };
}

/**
 * The posting of a credit note in the company's currency: each line's net, the tax,
 * and the total. `closingFunc`, when the credit closes the invoice, is what is left
 * of the invoice there: the rounding difference goes to the last line.
 */
export function creditFunctional(
  amounts: Array<{ accountId: string; txn: string }>, rate: string, closingFunc: string | null,
): { lines: string[]; total: string } {
  const valued = invoiceFunctional(amounts, rate);
  if (closingFunc === null || amounts.length === 0) return valued;
  const difference = Money.sub(closingFunc, valued.total);
  const lines = [...valued.lines];
  lines[lines.length - 1] = Money.toString(Money.add(lines[lines.length - 1]!, difference));
  return { lines, total: Money.toString(Money.fromString(closingFunc)) };
}

/** ar_credit_note or ap_credit_note; the columns after refunded come only from readOne or one of the two tables. */
type CreditRow = {
  id: string; credit_number: string; invoice_id: string; credit_date: string | Date; reason: string; currency: string; exchange_rate: string | null;
  subtotal: string; tax_amount: string; total_amount: string; total_func: string | null; applied_amount?: string | null; status: string;
  journal_id: string | null; created_by: string; posted_by: string | null; posted_at: string | null; created_at: string;
  used_later?: string; refunded?: string; invoice_number?: string; party_name?: string;
  customer_id?: string; supplier_id?: string; supplier_reference?: string | null; write_off?: boolean;
};

function creditOut(row: CreditRow) {
  return {
    id: row.id,
    creditNumber: row.credit_number,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number ?? null,
    partyId: row.customer_id ?? row.supplier_id,
    partyName: row.party_name ?? null,
    supplierReference: row.supplier_reference ?? null,
    creditDate: String(row.credit_date instanceof Date ? row.credit_date.toISOString() : row.credit_date).slice(0, 10),
    reason: row.reason,
    currency: String(row.currency).trim(),
    exchangeRate: row.exchange_rate === null ? null : String(row.exchange_rate),
    subtotal: String(row.subtotal),
    taxAmount: String(row.tax_amount),
    total: String(row.total_amount),
    totalFunc: row.total_func === null ? null : String(row.total_func),
    /** Posted: the part taken off the invoice, and the credit left on the account. */
    applied: row.applied_amount === null || row.applied_amount === undefined ? null : String(row.applied_amount),
    leftOnAccount: row.applied_amount === null || row.applied_amount === undefined ? null
      : Money.toString(Money.sub(Money.sub(Money.sub(row.total_amount, row.applied_amount), row.used_later ?? 0), row.refunded ?? 0)),
    /** Of what was left on the account, used on other invoices since. */
    usedLater: row.used_later === undefined ? null : Money.toString(Money.fromString(String(row.used_later))),
    /** Of what was left on the account, paid back (refunded) since. */
    refunded: row.refunded === undefined ? null : Money.toString(Money.fromString(String(row.refunded))),
    status: row.status,
    /** Customer notes: a bad debt written off. */
    writeOff: Boolean(row.write_off),
    journalId: row.journal_id,
    createdBy: row.created_by,
    postedBy: row.posted_by,
    postedAt: row.posted_at ? new Date(row.posted_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function creditNoteRoutes(fastify: FastifyInstance): Promise<void> {
  async function refusing(reply: FastifyReply, work: () => Promise<unknown>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      const pgError = error as { code?: string; constraint?: string } | null;
      if (pgError?.code === '23505' && String(pgError?.constraint ?? '').includes('credit_number')) {
        return reply.code(409).send(refusal('credit_number_used', 'That credit note number is already used'));
      }
      throw error;
    }
  }

  const readOne = async (kind: Kind, entityId: string, id: string) => {
    const s = CREDIT_SHAPE[kind];
    const header = (await fastify.pg.query(
      `SELECT c.*, i.invoice_number, p.name AS party_name,
              (SELECT COALESCE(SUM(a.amount), 0) FROM ${s.table}_allocation a WHERE a.credit_note_id = c.id)::text AS used_later,
              (SELECT COALESCE(SUM(r.amount), 0) FROM party_refund r WHERE r.${s.table}_id = c.id)::text AS refunded
       FROM ${s.table} c
       JOIN ${s.invoice} i ON i.id = c.invoice_id JOIN ${s.party} p ON p.id = c.${s.partyColumn}
       WHERE c.id = $1 AND c.legal_entity_id = $2`,
      [id, entityId]
    )).rows[0];
    if (!header) return null;
    const lines = (await fastify.pg.query(
      `SELECT line_number, description, quantity::text AS quantity, unit_price::text AS unit_price, tax_amount::text AS tax_amount,
              line_total::text AS line_total, ${s.lineAccount} AS account_id, l.project_id, l.item_id, (SELECT code FROM item WHERE item.id = l.item_id) AS item_code${kind === 'ap' ? ', l.goods_return_id, (SELECT movement_number FROM inventory_movement WHERE id = l.goods_return_id) AS goods_return_number' : ''}
       FROM ${s.table}_line l WHERE credit_note_id = $1 ORDER BY line_number`,
      [id]
    )).rows;
    return {
      ...creditOut(header),
      lines: lines.map((l) => ({
        lineNumber: l.line_number, description: l.description, quantity: l.quantity, unitPrice: l.unit_price,
        taxAmount: l.tax_amount, lineTotal: l.line_total, accountId: l.account_id,
        ...(l.project_id ? { projectId: l.project_id } : {}),
        ...(l.item_id ? { itemId: l.item_id, itemCode: l.item_code } : {}),
        ...(kind === 'ap' ? { goodsReturnId: l.goods_return_id ?? null, goodsReturnNumber: l.goods_return_number ?? null } : {}),
      })),
    };
  };

  for (const kind of ['ar', 'ap'] as const) {
    const s = CREDIT_SHAPE[kind];

    // Write a draft credit note against a posted invoice.
    fastify.post(`/entities/:entityId/${s.path}`, { schema: { body: CreditNoteSchema, response: { 201: CreditSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.create)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof CreditNoteSchema>);
      const problem = await foreignRecordProblem(fastify.pg, entityId, body.lines.flatMap((l): CompanyReference[] => [['account', l.accountId], ['project', l.projectId], ['item', l.itemId]]));
      if (problem) return reply.code(400).send(problem);
      const { amounts, subtotal, taxAmount, total } = creditTotals(body.lines);
      if (!Money.isPositive(total)) return reply.code(400).send(refusal('credit_note_empty', 'A credit note must credit something: its total is zero'));
      const returnIds = body.lines.flatMap((l) => (l.goodsReturnId ? [l.goodsReturnId] : []));
      if (kind === 'ar' && returnIds.length > 0) {
        return reply.code(400).send(refusal('goods_return_supplier_only', 'Only a supplier credit note credits goods sent back to the supplier'));
      }
      if (kind === 'ap') {
        const returnProblem = await goodsReturnProblem(fastify.pg, entityId, body.invoiceId, body.creditDate, body.lines);
        if (returnProblem) return reply.code(400).send(returnProblem);
      }

      return refusing(reply, async () => {
        const created = await fastify.pg.transaction(async (client) => {
          await lockIdempotencyKey(client, s.table, entityId, body.idempotencyKey);
          const existing = (await client.query(
            `SELECT id, credit_number, status FROM ${s.table} WHERE legal_entity_id = $1 AND idempotency_key = $2`, [entityId, body.idempotencyKey]
          )).rows[0];
          if (existing) return existing;
          await lockReturns(client, entityId, returnIds);
          const invoice = (await client.query(
            `SELECT id, invoice_number, status, ${s.partyColumn} AS party_id, currency, exchange_rate::text AS rate, invoice_date::text AS invoice_date,
                    ${creditableSql(kind, s.invoice)}::text AS creditable
             FROM ${s.invoice} WHERE id = $1 AND legal_entity_id = $2 FOR SHARE`,
            [body.invoiceId, entityId]
          )).rows[0];
          if (!invoice) throw new Refusal(404, refusal('invoice_not_found', 'Invoice not found'));
          if (invoice.status !== 'POSTED' && invoice.status !== 'PAID') {
            throw new Refusal(409, refusal('credit_invoice_not_posted', `Invoice ${invoice.invoice_number} is ${String(invoice.status).toLowerCase()}: only a posted invoice can be credited`,
              { invoice: invoice.invoice_number, documentStatus: String(invoice.status) }));
          }
          if (body.creditDate < String(invoice.invoice_date).slice(0, 10)) {
            throw new Refusal(400, refusal('credit_before_invoice', `A credit note cannot be dated before its invoice (${String(invoice.invoice_date).slice(0, 10)})`,
              { date: String(invoice.invoice_date).slice(0, 10) }));
          }
          if (Money.gt(total, invoice.creditable)) {
            throw new Refusal(400, refusal('credit_exceeds_invoice', `Invoice ${invoice.invoice_number} can be credited ${Money.toString(Money.fromString(invoice.creditable))} more: its total less its posted credit notes`,
              { invoice: invoice.invoice_number, creditable: Money.toString(Money.fromString(invoice.creditable)) }));
          }
          const creditNumber = body.creditNumber || (kind === 'ar' ? await takeSeriesNumber(client, entityId, 'AR_CREDIT_NOTE') : null);
          if (!creditNumber) {
            throw new Refusal(400, refusal('credit_number_needed', kind === 'ar'
              ? 'Give the credit note a number, or set a numbering series for customer credit notes' : 'Give the credit note a number'));
          }
          const header = (await client.query(
            `INSERT INTO ${s.table} (tenant_id, legal_entity_id, ${s.partyColumn}, invoice_id, credit_number, ${kind === 'ap' ? 'supplier_reference, ' : ''}
               credit_date, reason, currency, exchange_rate, subtotal, tax_amount, total_amount, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,${kind === 'ap' ? '$14,' : ''}$6,$7,$8,$9,$10,$11,$12,$13,${kind === 'ap' ? '$15' : '$14'})
             RETURNING id, credit_number, status`,
            [
              request.tenantContext!.tenantId, entityId, invoice.party_id, invoice.id, creditNumber, body.creditDate, body.reason,
              String(invoice.currency).trim(), invoice.rate, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total),
              body.idempotencyKey, ...(kind === 'ap' ? [body.supplierReference ?? null] : []), request.tenantContext!.userId,
            ]
          )).rows[0];
          for (let index = 0; index < body.lines.length; index++) {
            const line = body.lines[index]!;
            await client.query(
              `INSERT INTO ${s.table}_line (credit_note_id, line_number, description, quantity, unit_price, tax_amount, line_total, ${s.lineAccount}, project_id, item_id${kind === 'ap' ? ', goods_return_id' : ''})
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,${kind === 'ap' ? 'COALESCE($10::uuid, (SELECT item_id FROM inventory_movement WHERE id = $11)),$11' : '$10'})`,
              [header.id, index + 1, line.description ?? null, line.quantity, line.unitPrice,
                Money.toString(amounts[index]!.tax), Money.toString(amounts[index]!.total), line.accountId, line.projectId ?? null, line.itemId ?? null,
                ...(kind === 'ap' ? [line.goodsReturnId ?? null] : [])]
            );
          }
          return header;
        });
        reply.code(201).send({ id: created.id, creditNumber: created.credit_number, status: created.status });
      });
    });

    // Customer invoices: draft the write-off of what will not be collected.
    if (kind === 'ar') {
      fastify.post('/entities/:entityId/ar-invoices/:id/write-off', { schema: { body: WriteOffSchema, response: { 200: CreditSavedOut, 201: CreditSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ar.allowance.manage')] }, async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, id } = parseRequest(Params, request.params, 'params');
        const body = (request.body as z.output<typeof WriteOffSchema>);
        return refusing(reply, async () => {
          const created = await fastify.pg.transaction(async (client) => {
            await lockIdempotencyKey(client, s.table, entityId, body.idempotencyKey);
            const existing = (await client.query(
              `SELECT id, credit_number, status, invoice_id, write_off FROM ar_credit_note WHERE legal_entity_id = $1 AND idempotency_key = $2`, [entityId, body.idempotencyKey]
            )).rows[0];
            if (existing) {
              if (existing.invoice_id !== id || !existing.write_off) throw new Refusal(409, refusal('idempotency_key_reused', 'This idempotency key was used for another document'));
              return { ...existing, again: true };
            }
            const invoice = (await client.query(
              `SELECT id, invoice_number, status, customer_id, currency, exchange_rate::text AS rate, invoice_date::text AS invoice_date,
                      (total_amount - paid_amount)::text AS open
               FROM ar_invoice WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
              [id, entityId]
            )).rows[0];
            if (!invoice) throw new Refusal(404, refusal('invoice_not_found', 'Invoice not found'));
            if (invoice.status !== 'POSTED' && invoice.status !== 'PAID') {
              throw new Refusal(409, refusal('credit_invoice_not_posted', `Invoice ${invoice.invoice_number} is ${String(invoice.status).toLowerCase()}: only a posted invoice can be credited`,
                { invoice: invoice.invoice_number, documentStatus: String(invoice.status) }));
            }
            const open = Money.fromString(invoice.open);
            if (!Money.isPositive(open)) {
              throw new Refusal(409, refusal('write_off_nothing_open', `Invoice ${invoice.invoice_number} has nothing open to write off`, { invoice: invoice.invoice_number }));
            }
            const draft = (await client.query(
              `SELECT credit_number FROM ar_credit_note WHERE invoice_id = $1 AND write_off AND status = 'DRAFT' LIMIT 1`, [invoice.id]
            )).rows[0];
            if (draft) {
              throw new Refusal(409, refusal('write_off_draft_waiting', `Write-off ${draft.credit_number} of this invoice is waiting to be posted`, { credit: draft.credit_number }));
            }
            if (body.writeOffDate < invoice.invoice_date) {
              throw new Refusal(400, refusal('credit_before_invoice', `A credit note cannot be dated before its invoice (${invoice.invoice_date})`, { date: invoice.invoice_date }));
            }
            const amount = body.amount === undefined ? open : Money.round(body.amount);
            if (Money.gt(amount, open)) {
              throw new Refusal(400, refusal('write_off_exceeds_open', `Invoice ${invoice.invoice_number} has ${Money.toString(open)} open: no more can be written off`,
                { invoice: invoice.invoice_number, open: Money.toString(open) }));
            }
            const account = (await client.query(
              `SELECT a.code, a.account_type, a.is_control_account FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
               WHERE a.id = $1 AND c.legal_entity_id = $2`,
              [body.accountId, entityId]
            )).rows[0] as { code: string; account_type: string; is_control_account: boolean } | undefined;
            if (!account || !((account.account_type === 'ASSET' && !account.is_control_account) || account.account_type === 'EXPENSE')) {
              throw new Refusal(400, refusal('write_off_account', 'A bad debt is written off against the allowance for credit losses (an asset account that is not a control account) or to an expense account',
                { account: account?.code ?? '' }));
            }
            let creditNumber = body.creditNumber;
            if (!creditNumber) {
              const earlier = Number((await client.query('SELECT count(*)::int AS n FROM ar_credit_note WHERE invoice_id = $1 AND write_off', [invoice.id])).rows[0].n);
              creditNumber = `WO-${invoice.invoice_number}${earlier > 0 ? `-${earlier + 1}` : ''}`;
            }
            const value = Money.toString(amount);
            const header = (await client.query(
              `INSERT INTO ar_credit_note (tenant_id, legal_entity_id, customer_id, invoice_id, credit_number, credit_date, reason, currency, exchange_rate,
                 subtotal, tax_amount, total_amount, idempotency_key, created_by, write_off)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,$11,$12,true) RETURNING id, credit_number, status`,
              [request.tenantContext!.tenantId, entityId, invoice.customer_id, invoice.id, creditNumber, body.writeOffDate, body.reason,
                String(invoice.currency).trim(), invoice.rate, value, body.idempotencyKey, request.tenantContext!.userId]
            )).rows[0];
            await client.query(
              `INSERT INTO ar_credit_note_line (credit_note_id, line_number, description, quantity, unit_price, tax_amount, line_total, revenue_account_id)
               VALUES ($1, 1, 'Bad debt written off', 1, $2, 0, $2, $3)`,
              [header.id, value, body.accountId]
            );
            return header;
          });
          reply.code(created.again ? 200 : 201).send({ id: created.id, creditNumber: created.credit_number, status: created.status, writeOff: true });
        });
      });
    }

    // Post it: reverse its lines and take it off the invoice.
    fastify.post(`/entities/:entityId/${s.path}/:id/post`, { schema: { response: { 200: CreditPostedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.post)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(Params, request.params, 'params');
      return refusing(reply, async () => {
        const result = await fastify.pg.transaction(async (client) => {
          const credit = (await client.query(
            `SELECT c.*, c.exchange_rate::text AS rate_text, p.account_id AS party_account_id
             FROM ${s.table} c JOIN ${s.party} p ON p.id = c.${s.partyColumn}
             WHERE c.id = $1 AND c.legal_entity_id = $2 FOR UPDATE OF c`,
            [id, entityId]
          )).rows[0];
          if (!credit) throw new Refusal(404, refusal('credit_note_not_found', 'Credit note not found'));
          if (credit.status === 'POSTED') return { id: credit.id, status: 'POSTED', journalId: credit.journal_id };
          if (credit.created_by === request.user!.userId) {
            throw new Refusal(403, refusal('sod_own_credit_note', 'Segregation of duties: you cannot post a credit note you wrote'));
          }
          if (!credit.party_account_id) {
            throw new Refusal(400, refusal('party_no_account', `The ${s.party} of this credit note has no ${kind === 'ar' ? 'receivable' : 'payable'} account`));
          }
          // Locked by a statement of its own: one that waits for the lock would still add up the credits
          // it saw before waiting, and miss the credit note it waited for.
          await client.query(`SELECT 1 FROM ${s.invoice} WHERE id = $1 FOR UPDATE`, [credit.invoice_id]);
          const invoice = (await client.query(
            `SELECT i.id, i.invoice_number, i.status, i.tax_account_id, i.total_amount::text AS total, i.paid_amount::text AS paid,
                    i.total_func::text AS total_func, ${settledFuncSql(kind)}::text AS settled_func, ${creditableSql(kind)}::text AS creditable
             FROM ${s.invoice} i WHERE i.id = $1`,
            [credit.invoice_id]
          )).rows[0];
          if (Money.gt(credit.total_amount, invoice.creditable)) {
            throw new Refusal(409, refusal('credit_exceeds_invoice', `Invoice ${invoice.invoice_number} can be credited ${Money.toString(Money.fromString(invoice.creditable))} more: its total less its posted credit notes`,
              { invoice: invoice.invoice_number, creditable: Money.toString(Money.fromString(invoice.creditable)) }));
          }
          // Taken off the invoice up to what it has open; the rest is left on the account.
          const open = Money.sub(invoice.total, invoice.paid);
          if (credit.write_off && Money.gt(credit.total_amount, open)) {
            throw new Refusal(409, refusal('write_off_exceeds_open', `Invoice ${invoice.invoice_number} has ${Money.toString(open)} open: no more can be written off`,
              { invoice: invoice.invoice_number, open: Money.toString(open) }));
          }
          const applied = Money.gt(credit.total_amount, open) ? open : Money.fromString(String(credit.total_amount));
          const leftOver = Money.sub(credit.total_amount, applied);

          const lines = (await client.query(
            `SELECT ${s.lineAccount} AS account_id, project_id, line_total::text AS line_total, tax_amount::text AS tax_amount
             FROM ${s.table}_line WHERE credit_note_id = $1 ORDER BY line_number`,
            [credit.id]
          )).rows as Array<{ account_id: string; project_id: string | null; line_total: string; tax_amount: string }>;
          const amounts = lines.map((l) => ({ accountId: l.account_id, txn: Money.toString(Money.sub(l.line_total, l.tax_amount)) }));
          // A line's project goes onto its own reversal (and a return's price variance), never the control or tax line.
          const projectOf = (index: number) => (index < lines.length && lines[index]!.project_id ? { projectId: lines[index]!.project_id! } : {});
          if (Money.isPositive(credit.tax_amount)) {
            amounts.push({ accountId: invoice.tax_account_id || lines[0]!.account_id, txn: Money.toString(credit.tax_amount) });
          }
          const rate = credit.rate_text ?? '1';
          // Closing the invoice: the applied part takes what is left of its functional amount, the rest goes at the rate.
          const leftOverFunc = functionalAmount(Money.toString(leftOver), rate);
          const closes = Money.isPositive(applied) && !Money.gt(open, applied);
          const closingFunc = closes && invoice.total_func !== null
            ? Money.toString(Money.add(Money.sub(invoice.total_func, invoice.settled_func), leftOverFunc)) : null;
          const valued = creditFunctional(amounts, rate, closingFunc);
          const appliedFunc = Money.toString(Money.sub(valued.total, leftOverFunc));
          const party = kind === 'ar' ? { customerId: credit.customer_id } : { supplierId: credit.supplier_id };
          const control: PostingLine = {
            accountId: credit.party_account_id, side: kind === 'ar' ? 'credit' : 'debit', txn: String(credit.total_amount), func: valued.total, ...party,
          };
          // A line naming goods sent back credits GRNI at what the return took off it; the rest goes to price variance.
          const returned = kind === 'ap' ? await creditedReturns(client, entityId, credit.id) : null;
          const others: PostingLine[] = amounts.flatMap((a, index): PostingLine[] => {
            const value = index < lines.length ? returned?.byLine.get(index + 1) : undefined;
            if (value !== undefined) {
              return returnCreditPosting({
                txn: a.txn, func: valued.lines[index]!, receiptValue: value, grniAccountId: returned!.grniAccountId!,
                varianceAccountId: returned!.varianceAccountId, supplierId: credit.supplier_id,
              }).map((l) => (l.accountId === returned!.grniAccountId ? l : { ...l, ...projectOf(index) }));
            }
            return [{ accountId: a.accountId, side: kind === 'ar' ? 'debit' : 'credit', txn: a.txn, func: valued.lines[index]!, ...party, ...projectOf(index) }];
          });
          const journal = await createPostedJournal(fastify, request, {
            entityId,
            accountingDate: String(credit.credit_date instanceof Date ? credit.credit_date.toISOString() : credit.credit_date).slice(0, 10),
            transactionCurrency: String(credit.currency).trim(),
            exchangeRate: rate,
            description: credit.write_off ? `Bad debt written off: invoice ${invoice.invoice_number} (${credit.credit_number})` : `${s.who} credit note ${credit.credit_number} on invoice ${invoice.invoice_number}`,
            idempotencyKey: `${kind}-credit-note-post:${credit.id}`,
            source: credit.write_off ? 'AR_WRITE_OFF' : s.source,
            documentReference: { creditNoteId: credit.id, creditNumber: credit.credit_number, invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
            lines: kind === 'ar' ? [...others, control] : [control, ...others],
          });
          await client.query(
            `UPDATE ${s.table} SET status = 'POSTED', journal_id = $2, total_func = $3, posted_by = $4, posted_at = NOW(), updated_at = NOW(),
               applied_amount = $5, applied_func = $6 WHERE id = $1`,
            [credit.id, journal.id, valued.total, request.tenantContext!.userId, Money.toString(applied), appliedFunc]
          );
          await client.query(
            `UPDATE ${s.invoice} SET paid_amount = paid_amount + $1,
               status = CASE WHEN paid_amount + $1 >= total_amount THEN 'PAID' ELSE 'POSTED' END, updated_at = NOW() WHERE id = $2`,
            [Money.toString(applied), invoice.id]
          );
          return { id: credit.id, status: 'POSTED', journalId: journal.id, applied: Money.toString(applied), leftOnAccount: Money.toString(leftOver) };
        });
        reply.send(result);
      });
    });

    // Delete a draft (the audit trail keeps it), and its attached files with it.
    fastify.delete(`/entities/:entityId/${s.path}/:id`, { preHandler: [requireEntityContext, requirePermission(s.create)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(Params, request.params, 'params');
      const removeFiles = await fastify.pg.transaction(async (client) => {
        const removed = await client.query(
          `DELETE FROM ${s.table} WHERE id = $1 AND legal_entity_id = $2 AND status = 'DRAFT' RETURNING id`, [id, entityId]
        );
        return removed.rowCount === 1 ? dropAttachments(client, s.table, id) : null;
      });
      if (removeFiles) {
        await removeFiles();
        return reply.code(204).send();
      }
      const found = (await fastify.pg.query(`SELECT credit_number FROM ${s.table} WHERE id = $1 AND legal_entity_id = $2`, [id, entityId])).rows[0];
      if (!found) return reply.code(404).send(refusal('credit_note_not_found', 'Credit note not found'));
      return reply.code(409).send(refusal('credit_note_posted', `Credit note ${found.credit_number} is posted: only a draft can be deleted`, { credit: found.credit_number }));
    });

    // List: newest first, for an invoice or a party.
    fastify.get(`/entities/:entityId/${s.path}`, { schema: { querystring: ListQuery, response: { 200: CreditNoteListOut } }, preHandler: [requireEntityContext, requirePermission(s.read)] }, async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const query = parseRequest(ListQuery, request.query ?? {}, 'query');
      const where = ['c.legal_entity_id = $1'];
      const params: unknown[] = [entityId];
      if (query.invoiceId) { params.push(query.invoiceId); where.push(`c.invoice_id = $${params.length}`); }
      if (query.partyId) { params.push(query.partyId); where.push(`c.${s.partyColumn} = $${params.length}`); }
      const rows = (await fastify.pg.query(
        `SELECT c.*, i.invoice_number, p.name AS party_name,
              (SELECT COALESCE(SUM(a.amount), 0) FROM ${s.table}_allocation a WHERE a.credit_note_id = c.id)::text AS used_later,
              (SELECT COALESCE(SUM(r.amount), 0) FROM party_refund r WHERE r.${s.table}_id = c.id)::text AS refunded
       FROM ${s.table} c
         JOIN ${s.invoice} i ON i.id = c.invoice_id JOIN ${s.party} p ON p.id = c.${s.partyColumn}
         WHERE ${where.join(' AND ')} ORDER BY c.credit_date DESC, c.created_at DESC LIMIT 500`,
        params
      )).rows;
      return { creditNotes: rows.map(creditOut) };
    });

    fastify.get(`/entities/:entityId/${s.path}/:id`, { schema: { response: { 200: CreditNoteDetailOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, id } = parseRequest(Params, request.params, 'params');
      const found = await readOne(kind, entityId, id);
      if (!found) return reply.code(404).send(refusal('credit_note_not_found', 'Credit note not found'));
      return found;
    });
  }
}

