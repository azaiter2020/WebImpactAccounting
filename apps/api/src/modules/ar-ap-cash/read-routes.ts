import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { refusal } from '../../utils/refusal.js';
import { personNameSql } from '../../utils/person-name.js';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { invoiceEmailState, receiptEmailState } from './invoice-emails.js';
import { DocumentRefused, InvoiceDetailOut, InvoiceListOut, SETTLEMENT_LIST_OUT, SettlementOut } from './document-schemas.js';
import { CASH_JOURNALS } from './cash-journals.js';
import { CashAccountListOut, CashActivityOut, CashRefused } from './cash-schemas.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';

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
  /** Only invoices with attached files, or only those without any (evidence still missing). */
  files: z.enum(['with', 'without']).optional(),
  /** Booked invoices only (posted, paid or not), and invoice dates from/to: what the close checklist counts. */
  booked: z.enum(['true']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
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
    settlementType: 'RECEIPT', credit: 'ar_credit_note', creditAllocation: 'ar_credit_note_allocation',
  },
  ap: {
    invoice: 'ap_invoice', party: 'supplier', partyColumn: 'supplier_id', lineAccount: 'expense_account_id',
    settlement: 'ap_payment', allocation: 'ap_payment_allocation', settlementColumn: 'payment_id',
    number: 'payment_number', date: 'payment_date', read: 'ap.invoice.read',
    settlementType: 'PAYMENT', credit: 'ap_credit_note', creditAllocation: 'ap_credit_note_allocation',
  },
} as const;

/** An invoice row as the list and detail queries select it. */
type InvoiceRow = {
  id: string; invoice_number: string; party_id: string; party_name: string; supplier_reference?: string | null;
  invoice_date: unknown; due_date: unknown; currency: string; subtotal: unknown; tax_amount: unknown; total_amount: unknown;
  paid_amount: unknown; open_amount: unknown; status: string; exchange_rate: unknown; exchange_rate_id: string | null; total_func: unknown;
  journal_id: string | null; tax_account_id: string | null; created_by: string; created_at: Date | string;
  last_edited_by?: string | null; edited_by_all?: string[]; last_edited_at?: Date | string | null; credit_override?: Record<string, unknown> | null;
  file_count?: number; original_date?: unknown;
};
/** A receipt or payment row as the queries select it. */
type SettlementRow = {
  id: string; number: string; party_id: string; party_name: string; date: unknown; currency: string; amount: unknown;
  unapplied_amount: unknown; payment_method: string; reference: string | null; cash_account_id: string | null; cash_account_code?: string;
  cash_account_name?: string; cash_account_bank?: string | null; exchange_rate: unknown; realized_fx: unknown; journal_id: string | null;
  created_by: string; created_at: Date | string;
  cheque_number?: string | null; cheque_bank?: string | null; cheque_due_date?: unknown;
  allocations?: Array<{ invoiceId: string; invoiceNumber: string; amount: unknown; realizedFx: unknown }> | null;
  bounce?: { date: string; reason: string | null; id: string; number: string; journalId: string | null } | null;
  file_count?: number;
};

function invoiceOut(row: InvoiceRow) {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    partyId: row.party_id,
    partyName: row.party_name,
    supplierReference: row.supplier_reference ?? null,
    invoiceDate: day(row.invoice_date),
    dueDate: day(row.due_date),
    /** Loaded as an opening balance: the date on the document (invoiceDate is the opening date). */
    originalDate: row.original_date ? day(row.original_date) : null,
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
    editedByIds: row.edited_by_all ?? [],
    lastEditedAt: row.last_edited_at ? new Date(row.last_edited_at).toISOString() : null,
    /** How many files are attached to it (its evidence). */
    fileCount: row.file_count ?? 0,
    /** A customer invoice posted over the customer's credit limit: who said so, and the figures then. */
    ...(row.credit_override ? { creditOverride: row.credit_override } : {}),
  };
}

function settlementOut(row: SettlementRow) {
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
    /** Paid by cheque: its number, bank and the date it is drawn for. */
    cheque: row.cheque_number ? { number: row.cheque_number, bank: row.cheque_bank ?? null, dueDate: row.cheque_due_date ? day(row.cheque_due_date) : null } : null,
    /** The cash or bank account it went through (null: recorded before accounts were named, and not traceable to one). */
    cashAccount: row.cash_account_id
      ? { id: row.cash_account_id, code: row.cash_account_code, name: row.cash_account_name, bankName: row.cash_account_bank ?? null }
      : null,
    exchangeRate: text(row.exchange_rate),
    realizedFx: text(row.realized_fx),
    journalId: row.journal_id,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    allocations: (row.allocations ?? []).map((a) => ({
      invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, amount: text(a.amount), realizedFx: text(a.realizedFx),
    })),
    /** A customer's cheque that came back unpaid: the day, why, and the cash movement that reversed the receipt. */
    bounce: row.bounce ? { date: row.bounce.date, reason: row.bounce.reason ?? null, id: row.bounce.id, number: row.bounce.number, journalId: row.bounce.journalId ?? null } : null,
    /** How many files are attached to it (the bank's advice, the cheque). */
    fileCount: row.file_count ?? 0,
  };
}

export async function arApReadRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // Cash and bank accounts: whoever enters receipts or payments picks one.
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/cash-accounts',
    { schema: { response: { 200: CashAccountListOut } }, preHandler: [requireEntityContext, requireAnyPermission('cash.account.manage', 'ar.receipt.create', 'ap.payment.create', 'accounting.reconcile', 'cash.statement.read')] },
    async (request) => {
      const rows = (await fastify.pg.query(
        `SELECT id, code, name, account_type, currency, gl_account_id, bank_name, iban, is_active
         FROM cash_account WHERE legal_entity_id = $1 ORDER BY code`,
        [request.params.entityId]
      )).rows;
      return {
        cashAccounts: rows.map((r) => ({
          id: r.id, code: r.code, name: r.name, accountType: r.account_type, currency: String(r.currency).trim(),
          glAccountId: r.gl_account_id, bankName: r.bank_name, iban: r.iban, isActive: r.is_active,
        })),
      };
    }
  );

  // What went through one cash or bank account: the receipts taken into it and the
  // payments made from it, transfers to and from the company's other accounts, and
  // salaries, payroll remittances and assets paid through it (cash-journals.ts),
  // in its currency, newest first. With a start date the movements before it are
  // brought forward. Other journals entered straight to its ledger account are not tied
  // to a cash account, so they are not here.
  const ActivityQuery = z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  });
  fastify.get(
    '/entities/:entityId/cash-accounts/:cashAccountId/activity',
    { schema: { querystring: ActivityQuery, response: { 200: CashActivityOut, ...CashRefused } }, preHandler: [requireEntityContext, requireAnyPermission('cash.account.manage', 'accounting.reconcile')] },
    async (request, reply) => {
      const { entityId, cashAccountId } = parseRequest(z.object({ entityId: z.string().uuid(), cashAccountId: z.string().uuid() }), request.params, 'params');
      const query = parseRequest(ActivityQuery, request.query ?? {});
      if (query.from && query.to && query.from > query.to) {
        return reply.code(400).send(refusal('activity_dates_reversed', `The start date ${query.from} is after the end date ${query.to}`, { from: query.from, to: query.to }));
      }
      const found = (await fastify.pg.query(
        'SELECT id, code, name, currency, bank_name FROM cash_account WHERE id = $1 AND legal_entity_id = $2', [cashAccountId, entityId]
      )).rows[0];
      if (!found) return reply.code(404).send(refusal('cash_account_not_found', 'Cash account not found'));
      const moves = `
        SELECT 'receipt' AS kind, d.id, d.receipt_number AS number, d.receipt_date AS date, d.amount, d.amount AS signed,
               d.reference, d.payment_method, p.name AS party_name, d.created_at, d.journal_id
        FROM ar_receipt d JOIN customer p ON p.id = d.customer_id
        WHERE d.cash_account_id = $1 AND d.legal_entity_id = $2 AND d.status = 'POSTED'
        UNION ALL
        SELECT 'payment', d.id, d.payment_number, d.payment_date, d.amount, -d.amount,
               d.reference, d.payment_method, p.name, d.created_at, d.journal_id
        FROM ap_payment d JOIN supplier p ON p.id = d.supplier_id
        WHERE d.cash_account_id = $1 AND d.legal_entity_id = $2 AND d.status = 'POSTED'
        UNION ALL
        SELECT 'transfer_out', t.id, t.transaction_number, t.transaction_date, t.amount, -t.amount,
               t.reference, 'TRANSFER', c.code || ' ' || c.name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN cash_account c ON c.id = t.counter_cash_account_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'TRANSFER'
        UNION ALL
        SELECT 'transfer_in', t.id, t.transaction_number, t.transaction_date, t.amount, t.amount,
               t.reference, 'TRANSFER', c.code || ' ' || c.name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN cash_account c ON c.id = t.cash_account_id
        WHERE t.counter_cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'TRANSFER'
        UNION ALL
        SELECT CASE WHEN t.direction = 'IN' THEN 'bank_in' ELSE 'bank_out' END, t.id, t.transaction_number, t.transaction_date, t.amount,
               CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END,
               t.reference, 'BANK', a.code || ' ' || a.name_en, t.created_at, t.journal_id
        FROM cash_transaction t JOIN account a ON a.id = t.offset_account_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BANK_ENTRY'
        UNION ALL
        SELECT CASE WHEN t.direction = 'IN' THEN 'refund_in' ELSE 'refund_out' END, t.id, t.transaction_number, t.transaction_date, t.amount,
               CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END,
               t.reference, 'REFUND', COALESCE((SELECT c.name FROM party_refund r JOIN customer c ON c.id = r.customer_id WHERE r.cash_transaction_id = t.id),
                       (SELECT s.name FROM party_refund r JOIN supplier s ON s.id = r.supplier_id WHERE r.cash_transaction_id = t.id)), t.created_at, t.journal_id
        FROM cash_transaction t
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'REFUND'
        UNION ALL
        SELECT 'bounce', t.id, t.transaction_number, t.transaction_date, t.amount, -t.amount,
               t.reference, 'BOUNCE', p.name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN ar_receipt d ON d.bounce_transaction_id = t.id JOIN customer p ON p.id = d.customer_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BOUNCE'
        UNION ALL
        SELECT 'void_in', t.id, t.transaction_number, t.transaction_date, t.amount, t.amount,
               t.reference, 'VOID', p.name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN ap_payment d ON d.bounce_transaction_id = t.id JOIN supplier p ON p.id = d.supplier_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BOUNCE'
        UNION ALL
        SELECT 'claim_out', t.id, t.transaction_number, t.transaction_date, t.amount, -t.amount,
               t.reference, 'CLAIM', e.first_name || ' ' || e.last_name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN expense_claim c ON c.payment_transaction_id = t.id JOIN payroll_employee e ON e.id = c.employee_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'CLAIM_PAYMENT'
        UNION ALL
        SELECT 'advance_out', t.id, t.transaction_number, t.transaction_date, t.amount, -t.amount,
               t.reference, 'ADVANCE', e.first_name || ' ' || e.last_name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN employee_advance d ON d.payment_transaction_id = t.id JOIN payroll_employee e ON e.id = d.employee_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'ADVANCE'
        UNION ALL
        SELECT 'advance_in', t.id, t.transaction_number, t.transaction_date, t.amount, t.amount,
               t.reference, 'ADVANCE_RETURN', e.first_name || ' ' || e.last_name, t.created_at, t.journal_id
        FROM cash_transaction t JOIN employee_advance_return x ON x.cash_transaction_id = t.id
        JOIN employee_advance d ON d.id = x.advance_id JOIN payroll_employee e ON e.id = d.employee_id
        WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'ADVANCE_RETURN'
        UNION ALL
        SELECT kind, id, number, date, abs(signed), signed, reference,
               CASE kind WHEN 'payroll_out' THEN 'PAYROLL' WHEN 'remittance_out' THEN 'REMITTANCE' ELSE 'ASSET' END, party, created_at, id
        FROM (${CASH_JOURNALS}) journals`;
      const params = [cashAccountId, entityId, query.from ?? null, query.to ?? null];
      const inRange = '($3::date IS NULL OR date >= $3::date) AND ($4::date IS NULL OR date <= $4::date)';
      const totals = (await fastify.pg.query(
        `SELECT COALESCE(SUM(amount) FILTER (WHERE signed > 0 AND ${inRange}), 0)::text AS total_in,
                COALESCE(SUM(amount) FILTER (WHERE signed < 0 AND ${inRange}), 0)::text AS total_out,
                COUNT(*) FILTER (WHERE ${inRange})::int AS count,
                COALESCE(SUM(signed) FILTER (WHERE $3::date IS NOT NULL AND date < $3::date), 0)::text AS brought_forward,
                COALESCE(SUM(signed) FILTER (WHERE $4::date IS NULL OR date <= $4::date), 0)::text AS closing
         FROM (${moves}) m`,
        params
      )).rows[0];
      const rows = (await fastify.pg.query(
        `SELECT * FROM (${moves}) m WHERE ${inRange} ORDER BY date DESC, created_at DESC, id DESC LIMIT $5`,
        [...params, query.limit]
      )).rows;
      return {
        cashAccount: { id: found.id, code: found.code, name: found.name, currency: String(found.currency).trim(), bankName: found.bank_name ?? null },
        from: query.from ?? null,
        to: query.to ?? null,
        broughtForward: totals.brought_forward,
        totalIn: totals.total_in,
        totalOut: totals.total_out,
        closing: totals.closing,
        count: totals.count,
        entries: rows.map((r: { kind: string; id: string; number: string; date: unknown; party_name: string; amount: unknown; reference: string | null; payment_method: string; journal_id: string | null }) => ({
          kind: r.kind, id: r.id, number: r.number, date: day(r.date), partyName: r.party_name,
          amount: text(r.amount), reference: r.reference ?? null, paymentMethod: r.payment_method, journalId: r.journal_id,
        })),
        more: totals.count > rows.length,
      };
    }
  );

  for (const kind of ['ar', 'ap'] as Kind[]) {
    const s = SHAPE[kind];
    const invoiceSelect = `
      SELECT i.*, i.${s.partyColumn} AS party_id, p.name AS party_name, (i.total_amount - i.paid_amount) AS open_amount,
             (SELECT COUNT(*)::int FROM attachment f WHERE f.owner_type = '${s.invoice}' AND f.owner_id = i.id) AS file_count
      FROM ${s.invoice} i JOIN ${s.party} p ON p.id = i.${s.partyColumn}`;

    // Newest first (invoice date, then entry), paged by the last invoice's id.
    fastify.get<{ Params: { entityId: string } }>(
      `/entities/:entityId/${kind}-invoices`,
      { schema: { querystring: ListQuery, response: { 200: InvoiceListOut } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request) => {
        const query = parseRequest(ListQuery, request.query ?? {});
        const params: unknown[] = [request.params.entityId];
        const where = ['i.legal_entity_id = $1'];
        const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
        if (query.status) add('i.status = ?', query.status);
        if (query.partyId) add(`i.${s.partyColumn} = ?`, query.partyId);
        if (query.currency) add('i.currency = ?', query.currency);
        if (query.open === 'true') where.push(`i.status = 'POSTED' AND i.paid_amount < i.total_amount`);
        if (query.booked === 'true') where.push(`i.status <> 'DRAFT'`);
        if (query.from) add('i.invoice_date >= ?::date', query.from);
        if (query.to) add('i.invoice_date <= ?::date', query.to);
        if (query.files) {
          where.push(`${query.files === 'with' ? '' : 'NOT '}EXISTS (SELECT 1 FROM attachment f WHERE f.owner_type = '${s.invoice}' AND f.owner_id = i.id)`);
        }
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
      { schema: { response: { 200: InvoiceDetailOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId, id } = parseRequest(DocumentParams, request.params);
        const found = await fastify.pg.query(`${invoiceSelect} WHERE i.id = $1 AND i.legal_entity_id = $2`, [id, entityId]);
        if (found.rows.length === 0) return reply.code(404).send(refusal('invoice_not_found', 'Invoice not found'));
        const lines = (await fastify.pg.query(
          `SELECT line_number, description, quantity, unit_price, tax_amount, line_total, ${s.lineAccount} AS account_id, project_id,
                  (SELECT a.code FROM account a WHERE a.id = ${s.lineAccount}) AS account_code,
                  (SELECT a.name_en FROM account a WHERE a.id = ${s.lineAccount}) AS account_name,
                  (SELECT a.name_ar FROM account a WHERE a.id = ${s.lineAccount}) AS account_name_ar,
                  item_id, (SELECT code FROM item WHERE item.id = item_id) AS item_code,
                  warehouse_id, (SELECT w.code FROM warehouse w WHERE w.id = warehouse_id) AS warehouse_code,
                  (SELECT json_build_object('id', m.id, 'number', m.movement_number) FROM inventory_movement m
                    WHERE m.reference_type = '${s.invoice}_line' AND m.reference_id = ${s.invoice}_line.id AND m.movement_type = '${kind === 'ar' ? 'ISSUE' : 'RECEIPT'}') AS stock_movement,
                  tax_code_id, (SELECT c.code FROM tax_code c WHERE c.id = tax_code_id) AS tax_code,
                  ${kind === 'ap'
                    ? 'goods_receipt_id, (SELECT movement_number FROM inventory_movement m WHERE m.id = goods_receipt_id) AS goods_receipt_number'
                    : `NULL::uuid AS goods_receipt_id, NULL::text AS goods_receipt_number, sales_order_line_id, discount_amount,
                       (SELECT o.order_number FROM sales_order_line sl JOIN sales_order o ON o.id = sl.order_id WHERE sl.id = sales_order_line_id) AS sales_order_number`}
           FROM ${s.invoice}_line WHERE invoice_id = $1 ORDER BY line_number`,
          [id]
        )).rows;
        const settlements = (await fastify.pg.query(
          `SELECT * FROM (
             SELECT d.id, d.${s.number} AS number, COALESCE(a.applied_on, d.${s.date}) AS date, a.amount, a.settled_func, a.realized_fx,
                    '${s.settlementType}' AS type, a.allocated_at AS at, d.bounced_on
             FROM ${s.allocation} a JOIN ${s.settlement} d ON d.id = a.${s.settlementColumn}
             WHERE a.invoice_id = $1
             UNION ALL
             -- A credit note left on the account and used on this invoice later.
             SELECT c.id, c.credit_number, a.applied_on, a.amount, a.settled_func, a.realized_fx, 'CREDIT_NOTE', a.created_at, NULL::date
             FROM ${s.creditAllocation} a JOIN ${s.credit} c ON c.id = a.credit_note_id
             WHERE a.invoice_id = $1
           ) x ORDER BY x.date, x.at`,
          [id]
        )).rows;
        // An invoice made from a recurring invoice of its kind: which, and for which date.
        const recurring = (await fastify.pg.query(
          `SELECT r.id, r.code, r.name, o.occurrence_date::text AS date
           FROM recurring_invoice_occurrence o JOIN recurring_invoice r ON r.id = o.recurring_invoice_id
           WHERE o.invoice_id = $1 AND o.outcome = 'CREATED' AND r.kind = $2 LIMIT 1`,
          [id, kind.toUpperCase()]
        )).rows[0];
        // Who entered it and who posted it, by name, and its journal, for the printed voucher.
        const people = (await fastify.pg.query(
          `SELECT ${personNameSql('i.created_by')} AS created_by_name, ${personNameSql('i.last_edited_by')} AS last_edited_by_name,
                  j.journal_number, ${personNameSql('j.posted_by')} AS posted_by_name, j.posted_at
           FROM ${s.invoice} i LEFT JOIN journal_header j ON j.id = i.journal_id WHERE i.id = $1`,
          [id]
        )).rows[0];
        // A customer invoice's latest email to the customer.
        const email = kind === 'ar' ? await invoiceEmailState(fastify.pg, id) : null;
        // A supplier invoice that may be the same bill entered twice: another from the same supplier
        // for the same total in the same currency, dated within a week of it.
        const lookalikes = kind === 'ap' ? (await fastify.pg.query(
          `SELECT o.id, o.invoice_number, o.supplier_reference, COALESCE(o.original_date, o.invoice_date)::text AS invoice_date, o.total_amount::text AS total, o.status
           FROM ap_invoice i JOIN ap_invoice o ON o.legal_entity_id = i.legal_entity_id AND o.supplier_id = i.supplier_id AND o.id <> i.id
             AND o.currency = i.currency AND o.total_amount = i.total_amount AND abs(COALESCE(o.original_date, o.invoice_date) - COALESCE(i.original_date, i.invoice_date)) <= 7
           WHERE i.id = $1 ORDER BY o.invoice_date, o.invoice_number LIMIT 20`,
          [id]
        )).rows : [];
        return {
          ...invoiceOut(found.rows[0]),
          journalNumber: people.journal_number ?? null, createdByName: people.created_by_name ?? null, lastEditedByName: people.last_edited_by_name ?? null,
          postedByName: people.posted_by_name ?? null, postedAt: people.posted_at ? new Date(people.posted_at).toISOString() : null,
          ...(kind === 'ar' ? { email } : {}),
          ...(kind === 'ap' ? {
            possibleDuplicates: lookalikes.map((o) => ({
              id: o.id, number: o.invoice_number, supplierReference: o.supplier_reference ?? null, date: o.invoice_date, total: text(o.total), status: o.status,
            })),
          } : {}),
          ...(recurring ? { recurringInvoice: { id: recurring.id, code: recurring.code, name: recurring.name, date: recurring.date } } : {}),
          lines: lines.map((l) => ({
            lineNumber: l.line_number, description: l.description, quantity: text(l.quantity), unitPrice: text(l.unit_price),
            taxAmount: text(l.tax_amount), lineTotal: text(l.line_total), accountId: l.account_id,
            account: l.account_code ? { code: l.account_code, name: l.account_name, nameAr: l.account_name_ar ?? null } : null,
            ...(kind === 'ar' && Number(l.discount_amount) !== 0 ? { discountAmount: text(l.discount_amount) } : {}),
            ...(l.goods_receipt_id ? { goodsReceiptId: l.goods_receipt_id, goodsReceiptNumber: l.goods_receipt_number } : {}),
            ...(l.sales_order_line_id ? { salesOrderLineId: l.sales_order_line_id, salesOrderNumber: l.sales_order_number } : {}),
            ...(l.project_id ? { projectId: l.project_id } : {}),
            ...(l.item_id ? { itemId: l.item_id, itemCode: l.item_code } : {}),
            ...(l.warehouse_id ? { warehouseId: l.warehouse_id, warehouseCode: l.warehouse_code } : {}),
            ...(l.stock_movement ? { stockMovement: l.stock_movement } : {}),
            ...(l.tax_code_id ? { taxCodeId: l.tax_code_id, taxCode: l.tax_code } : {}),
          })),
          settlements: settlements.map((d) => ({
            id: d.id, number: d.number, date: day(d.date), amount: text(d.amount), settledFunc: text(d.settled_func), realizedFx: text(d.realized_fx), type: d.type,
            /** A receipt whose cheque bounced: it no longer pays the invoice from this day. */
            bouncedOn: d.bounced_on ? day(d.bounced_on) : null,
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
              FROM ${s.allocation} a JOIN ${s.invoice} i ON i.id = a.invoice_id WHERE a.${s.settlementColumn} = d.id) AS allocations,
             (SELECT json_build_object('date', d.bounced_on::text, 'reason', d.bounce_reason, 'id', t.id, 'number', t.transaction_number, 'journalId', t.journal_id)
              FROM cash_transaction t WHERE t.id = d.bounce_transaction_id) AS bounce,
             (SELECT COUNT(*)::int FROM attachment f WHERE f.owner_type = '${s.settlement}' AND f.owner_id = d.id) AS file_count
      FROM ${s.settlement} d JOIN ${s.party} p ON p.id = d.${s.partyColumn}
      LEFT JOIN cash_account c ON c.id = d.cash_account_id`;

    // One receipt (ar) or payment (ap) with its allocations: for its printed voucher.
    fastify.get(
      `/entities/:entityId/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}/:id`,
      { schema: { response: { 200: SettlementOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request, reply) => {
        const { entityId, id } = parseRequest(DocumentParams, request.params);
        const found = await fastify.pg.query(`${settlementSelect} WHERE d.id = $1 AND d.legal_entity_id = $2`, [id, entityId]);
        if (found.rows.length === 0) return reply.code(404).send(kind === 'ar' ? refusal('receipt_not_found', 'Receipt not found') : refusal('payment_not_found', 'Payment not found'));
        const out = settlementOut(found.rows[0]);
        // A customer receipt's latest email to the customer.
        return kind === 'ar' ? { ...out, email: await receiptEmailState(fastify.pg, id) } : out;
      }
    );

    // Receipts (ar) or payments (ap), newest first, with their allocations.
    fastify.get<{ Params: { entityId: string } }>(
      `/entities/:entityId/${kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`,
      { schema: { querystring: ListQuery, response: { 200: SETTLEMENT_LIST_OUT[kind] } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request) => {
        const query = parseRequest(ListQuery, request.query ?? {});
        const params: unknown[] = [request.params.entityId];
        const where = ['d.legal_entity_id = $1'];
        if (query.partyId) { params.push(query.partyId); where.push(`d.${s.partyColumn} = $${params.length}`); }
        if (query.files) {
          where.push(`${query.files === 'with' ? '' : 'NOT '}EXISTS (SELECT 1 FROM attachment f WHERE f.owner_type = '${s.settlement}' AND f.owner_id = d.id)`);
        }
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
