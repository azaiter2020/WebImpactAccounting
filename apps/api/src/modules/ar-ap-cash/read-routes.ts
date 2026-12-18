import type { FastifyInstance } from 'fastify';
import { refusal } from '../../utils/refusal.js';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';

/**
 * Reading AR/AP documents and cash accounts, for the invoice, receipt and
 * payment screens. Amounts are exact decimal strings. Registered inside
 * arApCashRoutes, so its authentication hook applies.
 */

const ListQuery = z.object({
  status: z.enum(['DRAFT', 'POSTED', 'PAID']).optional(),
  partyId: z.string().uuid().optional(),
  /** Open (posted, not fully paid) invoices only: for allocating a receipt or payment. */
  open: z.enum(['true', 'false']).optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().uuid().optional(),
});
const DocumentParams = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });

const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

type Kind = 'ar' | 'ap';
const SHAPE = {
  ar: {
    invoice: 'ar_invoice', party: 'customer', partyColumn: 'customer_id', lineAccount: 'revenue_account_id',
    settlement: 'ar_receipt', allocation: 'ar_receipt_allocation', settlementColumn: 'receipt_id',
    number: 'receipt_number', date: 'receipt_date', read: 'ar.invoice.read',
  },
  ap: {
    invoice: 'ap_invoice', party: 'supplier', partyColumn: 'supplier_id', lineAccount: 'expense_account_id',
    settlement: 'ap_payment', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id',
    number: 'payment_number', date: 'payment_date', read: 'ap.invoice.read',
  },
} as const;

function invoiceOut(row: any) {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    partyId: row.party_id,
    partyName: row.party_name,
    supplierReference: row.supplier_reference ?? null,
    invoiceDate: day(row.invoice_date),
    dueDate: day(row.due_date),
    currency: String(row.currency).trim(),
    subtotal: text(row.subtotal),
    taxAmount: text(row.tax_amount),
    total: text(row.total_amount),
    paid: text(row.paid_amount),
    open: text(row.open_amount),
    status: row.status,
    exchangeRate: text(row.exchange_rate),
    exchangeRateId: row.exchange_rate_id,
    totalFunc: text(row.total_func),
    journalId: row.journal_id,
    taxAccountId: row.tax_account_id,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    lastEditedBy: row.last_edited_by ?? null,
    lastEditedAt: row.last_edited_at ? new Date(row.last_edited_at).toISOString() : null,
  };
}

function settlementOut(row: any) {
  return {
    id: row.id,
    number: row.number,
    partyId: row.party_id,
    partyName: row.party_name,
    date: day(row.date),
    currency: String(row.currency).trim(),
    amount: text(row.amount),
    unapplied: text(row.unapplied_amount),
    paymentMethod: row.payment_method,
    reference: row.reference,
    /** The cash or bank account it went through (null: recorded before accounts were named, and not traceable to one). */
    cashAccount: row.cash_account_id
      ? { id: row.cash_account_id, code: row.cash_account_code, name: row.cash_account_name, bankName: row.cash_account_bank ?? null }
      : null,
    exchangeRate: text(row.exchange_rate),
    realizedFx: text(row.realized_fx),
    journalId: row.journal_id,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    allocations: (row.allocations ?? []).map((a: any) => ({
      invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, amount: text(a.amount), realizedFx: text(a.realizedFx),
    })),
  };
}

export async function arApReadRoutes(fastify: FastifyInstance) {
  // Cash and bank accounts: whoever enters receipts or payments picks one.
  fastify.get(
    '/entities/:entityId/cash-accounts',
    { preHandler: [requireEntityContext, requireAnyPermission('cash.account.manage', 'ar.receipt.create', 'ap.payment.create', 'accounting.reconcile')] },
    async (request: any) => {
      const rows = (await fastify.pg.query(
        `SELECT id, code, name, account_type, currency, gl_account_id, bank_name, iban, is_active
         FROM cash_account WHERE legal_entity_id = $1 ORDER BY code`,
        [request.params.entityId]
      )).rows;
      return {
        cashAccounts: rows.map((r: any) => ({
          id: r.id, code: r.code, name: r.name, accountType: r.account_type, currency: String(r.currency).trim(),
          glAccountId: r.gl_account_id, bankName: r.bank_name, iban: r.iban, isActive: r.is_active,
        })),
      };
    }
  );

  for (const kind of ['ar', 'ap'] as Kind[]) {
    const s = SHAPE[kind];
    const invoiceSelect = `
      SELECT i.*, i.${s.partyColumn} AS party_id, p.name AS party_name, (i.total_amount - i.paid_amount) AS open_amount
      FROM ${s.invoice} i JOIN ${s.party} p ON p.id = i.${s.partyColumn}`;

    // Newest first (invoice date, then entry), paged by the last invoice's id.
    fastify.get(
      `/entities/:entityId/${kind}-invoices`,
      { preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request: any) => {
        const query = parseRequest(ListQuery, request.query ?? {});
        const params: unknown[] = [request.params.entityId];
        const where = ['i.legal_entity_id = $1'];
        const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
        if (query.status) add('i.status = ?', query.status);
        if (query.partyId) add(`i.${s.partyColumn} = ?`, query.partyId);
        if (query.currency) add('i.currency = ?', query.currency);
        if (query.open === 'true') where.push(`i.status = 'POSTED' AND i.paid_amount < i.total_amount`);
        if (query.cursor) {
          add(`(i.invoice_date, i.created_at, i.id) < (SELECT invoice_date, created_at, id FROM ${s.invoice} WHERE id = ?)`, query.cursor);
        }
        params.push(query.limit + 1);
        const rows = (await fastify.pg.query(
          `${invoiceSelect} WHERE ${where.join(' AND ')} ORDER BY i.invoice_date DESC, i.created_at DESC, i.id DESC LIMIT $${params.length}`,
          params
        )).rows;
        const page = rows.slice(0, query.limit);
        return { invoices: page.map(invoiceOut), nextCursor: rows.length > query.limit ? page[page.length - 1].id : null };
      }
    );

    // One invoice with its lines and what settled it.
    fastify.get(
      `/entities/:entityId/${kind}-invoices/:id`,
      { preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request: any, reply: any) => {
        const { entityId, id } = parseRequest(DocumentParams, request.params);
        const found = await fastify.pg.query(`${invoiceSelect} WHERE i.id = $1 AND i.legal_entity_id = $2`, [id, entityId]);
        if (found.rows.length === 0) return reply.code(404).send(refusal('invoice_not_found', 'Invoice not found'));
        const lines = (await fastify.pg.query(
          `SELECT line_number, description, quantity, unit_price, tax_amount, line_total, ${s.lineAccount} AS account_id,
                  ${kind === 'ap'
                    ? 'goods_receipt_id, (SELECT movement_number FROM inventory_movement m WHERE m.id = goods_receipt_id) AS goods_receipt_number'
                    : `NULL::uuid AS goods_receipt_id, NULL::text AS goods_receipt_number, sales_order_line_id,
                       (SELECT o.order_number FROM sales_order_line sl JOIN sales_order o ON o.id = sl.order_id WHERE sl.id = sales_order_line_id) AS sales_order_number`}
           FROM ${s.invoice}_line WHERE invoice_id = $1 ORDER BY line_number`,
          [id]
        )).rows;
        const settlements = (await fastify.pg.query(
          `SELECT d.id, d.${s.number} AS number, d.${s.date} AS date, a.amount, a.settled_func, a.realized_fx
           FROM ${s.allocation} a JOIN ${s.settlement} d ON d.id = a.${s.settlementColumn}
           WHERE a.invoice_id = $1 ORDER BY d.${s.date}, d.created_at`,
          [id]
        )).rows;
        return {
          ...invoiceOut(found.rows[0]),
          lines: lines.map((l: any) => ({
            lineNumber: l.line_number, description: l.description, quantity: text(l.quantity), unitPrice: text(l.unit_price),
            taxAmount: text(l.tax_amount), lineTotal: text(l.line_total), accountId: l.account_id,
            ...(l.goods_receipt_id ? { goodsReceiptId: l.goods_receipt_id, goodsReceiptNumber: l.goods_receipt_number } : {}),
            ...(l.sales_order_line_id ? { salesOrderLineId: l.sales_order_line_id, salesOrderNumber: l.sales_order_number } : {}),
          })),
          settlements: settlements.map((d: any) => ({
            id: d.id, number: d.number, date: day(d.date), amount: text(d.amount), settledFunc: text(d.settled_func), realizedFx: text(d.realized_fx),
          })),
        };
      }
    );

    const settlementSelect = `
      SELECT d.*, d.${s.number} AS number, d.${s.date} AS date, d.${s.partyColumn} AS party_id, p.name AS party_name,
             c.code AS cash_account_code, c.name AS cash_account_name, c.bank_name AS cash_account_bank,
             COALESCE((SELECT SUM(a.realized_fx) FROM ${s.allocation} a WHERE a.${s.settlementColumn} = d.id), 0) AS realized_fx,
             (SELECT json_agg(json_build_object('invoiceId', i.id, 'invoiceNumber', i.invoice_number, 'amount', a.amount::text, 'realizedFx', a.realized_fx::text)
                     ORDER BY i.invoice_number)
              FROM ${s.allocation} a JOIN ${s.invoice} i ON i.id = a.invoice_id WHERE a.${s.settlementColumn} = d.id) AS allocations
      FROM ${s.settlement} d JOIN ${s.party} p ON p.id = d.${s.partyColumn}
      LEFT JOIN cash_account c ON c.id = d.cash_account_id`;

    // One receipt (ar) or payment (ap) with its allocations: for its printed voucher.
    fastify.get(
      `/entities/:entityId/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}/:id`,
      { preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId, id } = parseRequest(DocumentParams, request.params);
        const found = await fastify.pg.query(`${settlementSelect} WHERE d.id = $1 AND d.legal_entity_id = $2`, [id, entityId]);
        if (found.rows.length === 0) return reply.code(404).send(kind === 'ar' ? refusal('receipt_not_found', 'Receipt not found') : refusal('payment_not_found', 'Payment not found'));
        return settlementOut(found.rows[0]);
      }
    );

    // Receipts (ar) or payments (ap), newest first, with their allocations.
    fastify.get(
      `/entities/:entityId/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`,
      { preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request: any) => {
        const query = parseRequest(ListQuery, request.query ?? {});
        const params: unknown[] = [request.params.entityId];
        const where = ['d.legal_entity_id = $1'];
        if (query.partyId) { params.push(query.partyId); where.push(`d.${s.partyColumn} = $${params.length}`); }
        if (query.cursor) {
          params.push(query.cursor);
          where.push(`(d.${s.date}, d.created_at, d.id) < (SELECT ${s.date}, created_at, id FROM ${s.settlement} WHERE id = $${params.length})`);
        }
        params.push(query.limit + 1);
        const rows = (await fastify.pg.query(
          `${settlementSelect}
           WHERE ${where.join(' AND ')}
           ORDER BY d.${s.date} DESC, d.created_at DESC, d.id DESC LIMIT $${params.length}`,
          params
        )).rows;
        const page = rows.slice(0, query.limit);
        return {
          [kind === 'ar' ? 'receipts' : 'payments']: page.map(settlementOut),
          nextCursor: rows.length > query.limit ? page[page.length - 1].id : null,
        };
      }
    );
  }
}
