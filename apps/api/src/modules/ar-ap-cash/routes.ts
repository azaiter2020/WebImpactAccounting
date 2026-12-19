import { FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { parseRequest } from '../../utils/request-validation.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { arApReadRoutes } from './read-routes.js';
import { partyStatementRoutes } from './party-statement.js';
import { partyAgeingRoutes } from './party-ageing.js';
import { partyRoutes } from './parties.js';
import { cashTransferRoutes } from './cash-transfers.js';
import { bankReconciliationRoutes } from './bank-reconciliation.js';
import { creditNoteRoutes, settledFuncSql } from './credit-notes.js';
import { applicationRoutes } from './applications.js';
import { refundRoutes } from './refunds.js';
import { invoiceFunctional, settle, type OpenInvoice } from './document-fx.js';
import { Refusal, createPostedJournal, documentRate, realizedFxAccounts, type PostingLine } from './document-posting.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { reconcileReceivablesAndPayables } from './ar-ap-reconciliation.js';
import { goodsReceiptProblem, goodsReceiptRoutes, lockReceipts, matchedLinePosting, matchedReceipts } from './goods-receipt-matching.js';
import { lockSalesOrderLines } from './sales-order-invoicing.js';
import { foreignRecordProblem, taxCodeDateProblem, type CompanyReference } from '../../services/company-records.js';
import { dropAttachments } from '../attachments/routes.js';
import { refusal } from '../../utils/refusal.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amountSchema = decimal('positive');

const CashAccountSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(255),
  accountType: z.enum(['CASH', 'BANK']),
  currency: z.string().length(3).toUpperCase(),
  glAccountId: z.string().uuid(),
  bankName: z.string().trim().max(255).optional(),
  iban: z.string().trim().max(100).optional(),
});

/** A cash account's name and bank details change, and it is retired or brought back. Its code, type, currency and ledger account stay. */
const CashAccountChangeSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  bankName: z.string().trim().max(255).nullable().optional(),
  iban: z.string().trim().max(100).nullable().optional(),
  isActive: z.boolean().optional(),
});

/**
 * Why the ledger account cannot hold a cash account's money, or null: the
 * company's own (checked before), an active asset account, and, when it is
 * limited to one currency, the cash account's.
 */
async function cashLedgerProblem(db: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }, accountId: string, currency: string) {
  const account = (await db.query('SELECT code, account_type, is_active, currency_restriction FROM account WHERE id = $1', [accountId])).rows[0] as
    { code: string; account_type: string; is_active: boolean; currency_restriction: string | null } | undefined;
  if (!account) return null;
  if (account.account_type !== 'ASSET') {
    return refusal('cash_account_ledger_type', `Account ${account.code} is not an asset account: cash and bank balances are assets`, { account: account.code });
  }
  if (!account.is_active) return refusal('cash_account_ledger_inactive', `Account ${account.code} is inactive`, { account: account.code });
  const restricted = account.currency_restriction ? String(account.currency_restriction).trim() : '';
  if (restricted && restricted !== currency) {
    return refusal('cash_account_ledger_currency', `Account ${account.code} is kept in ${restricted} only, not ${currency}`,
      { account: account.code, accountCurrency: restricted, currency });
  }
  return null;
}

/** A foreign-currency document's rate: typed, or a recorded rate (exchange_rate.id), or both if they agree. */
const RateFields = {
  exchangeRate: decimal('positive').optional(),
  exchangeRateId: z.string().uuid().optional(),
};

const InvoiceLineSchema = z.object({
  description: z.string().optional(),
  quantity: decimal('positive').default('1'),
  unitPrice: decimal('nonnegative'),
  taxCodeId: z.string().uuid().optional(),
  taxAmount: decimal('nonnegative').default('0'),
  accountId: z.string().uuid(),
  /** A supplier invoice line: the goods receipt it invoices, in full (its account is then goods received not invoiced). */
  goodsReceiptId: z.string().uuid().optional(),
  /** A customer invoice line: the sales order line it bills (see sales-order-invoicing.ts). */
  salesOrderLineId: z.string().uuid().optional(),
});

const ArInvoiceSchema = z.object({
  customerId: z.string().uuid(),
  invoiceNumber: z.string().min(1).max(100),
  invoiceDate: dateSchema,
  dueDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  lines: z.array(InvoiceLineSchema).min(1),
  arAccountId: z.string().uuid(),
  taxAccountId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const ApInvoiceSchema = z.object({
  supplierId: z.string().uuid(),
  invoiceNumber: z.string().min(1).max(100),
  supplierReference: z.string().max(255).optional(),
  invoiceDate: dateSchema,
  dueDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  lines: z.array(InvoiceLineSchema).min(1),
  apAccountId: z.string().uuid(),
  taxAccountId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

/** Editing a draft: the whole invoice again, as on create (no idempotency key). */
const EditArInvoiceSchema = ArInvoiceSchema.omit({ idempotencyKey: true });
const EditApInvoiceSchema = ApInvoiceSchema.omit({ idempotencyKey: true });
const InvoiceParams = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });

const ReceiptSchema = z.object({
  customerId: z.string().uuid(),
  receiptNumber: z.string().min(1).max(100),
  receiptDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: decimal('positive'),
  })).default([]),
  idempotencyKey: z.string().min(1).max(255),
});

const PaymentSchema = z.object({
  supplierId: z.string().uuid(),
  paymentNumber: z.string().min(1).max(100),
  paymentDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: decimal('positive'),
  })).default([]),
  idempotencyKey: z.string().min(1).max(255),
});

/**
 * Invoice totals in exact decimal arithmetic. Each line's net amount
 * (quantity x unit price) and tax are rounded to storage precision first, so
 * the header totals equal the sum of the stored line totals to the last digit.
 */
export function invoiceTotals(lines: Array<{ quantity: MoneyInput; unitPrice: MoneyInput; taxAmount: MoneyInput }>) {
  const lineAmounts = lines.map((line) => {
    const net = Money.round(Money.mul(line.quantity, line.unitPrice));
    const tax = Money.round(line.taxAmount);
    return { net, tax, total: Money.add(net, tax) };
  });
  const subtotal = Money.sum(lineAmounts.map((l) => l.net));
  const taxAmount = Money.sum(lineAmounts.map((l) => l.tax));
  return { lineAmounts, subtotal, taxAmount, total: Money.add(subtotal, taxAmount) };
}

/**
 * Replies 400 and returns true when one of the currencies is not one the company
 * uses (masterdata/currencies-in-use.ts). Documents, parties and cash accounts
 * are created only in the company's currencies; what was recorded stays.
 */
async function refuseCurrencyNotInUse(fastify: FastifyInstance, request: any, reply: any, codes: Array<string | undefined>): Promise<boolean> {
  const notInUse = await currenciesNotInUse(fastify.pg, request.tenantContext!.tenantId, codes.filter((c): c is string => Boolean(c)));
  if (notInUse.length === 0) return false;
  reply.code(400).send(refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
  return true;
}

export async function arApCashRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  await arApReadRoutes(fastify);

  await partyRoutes(fastify);
  await goodsReceiptRoutes(fastify);
  await partyStatementRoutes(fastify);
  await partyAgeingRoutes(fastify);
  await cashTransferRoutes(fastify);
  await bankReconciliationRoutes(fastify);
  await creditNoteRoutes(fastify);
  await applicationRoutes(fastify);
  await refundRoutes(fastify);

  fastify.post(
    '/entities/:entityId/cash-accounts',
    { preHandler: [requireEntityContext, requirePermission('cash.account.manage')] },
    async (request, reply) => {
      const body = parseRequest(CashAccountSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const foreign = await foreignRecordProblem(fastify.pg, request.params.entityId, [['account', body.glAccountId]]);
      if (foreign) return reply.code(400).send(foreign);
      const ledger = await cashLedgerProblem(fastify.pg, body.glAccountId, body.currency);
      if (ledger) return reply.code(400).send(ledger);
      const taken = () => reply.code(409).send(refusal('cash_account_code_taken', `A cash account with code ${body.code} already exists`, { code: body.code }));
      if ((await fastify.pg.query('SELECT 1 FROM cash_account WHERE legal_entity_id = $1 AND code = $2', [request.params.entityId, body.code])).rows.length > 0) {
        return taken();
      }
      const result = await fastify.pg.query(
        `INSERT INTO cash_account (
          tenant_id, legal_entity_id, code, name, account_type, currency,
          gl_account_id, bank_name, iban, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)
        RETURNING id, code, name, account_type, currency, is_active, created_at`,
        [
          request.tenantContext!.tenantId, request.params.entityId, body.code, body.name,
          body.accountType, body.currency, body.glAccountId, body.bankName || null, body.iban || null,
        ]
      ).catch((error: { code?: string; constraint?: string }) => {
        // Two requests with the same code at once: the second meets the constraint.
        if (error.code === '23505' && error.constraint === 'cash_account_legal_entity_id_code_key') return null;
        throw error;
      });
      if (!result) return taken();
      reply.code(201).send(result.rows[0]);
    }
  );

  // Rename a cash account, change its bank details, or retire it (no new receipts or payments) or bring it back.
  fastify.patch(
    '/entities/:entityId/cash-accounts/:cashAccountId',
    { preHandler: [requireEntityContext, requirePermission('cash.account.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, cashAccountId } = parseRequest(z.object({ entityId: z.string().uuid(), cashAccountId: z.string().uuid() }), request.params, 'params');
      const body = parseRequest(CashAccountChangeSchema, request.body);
      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (body.name !== undefined) set('name', body.name);
      if (body.bankName !== undefined) set('bank_name', body.bankName || null);
      if (body.iban !== undefined) set('iban', body.iban || null);
      if (body.isActive !== undefined) set('is_active', body.isActive);
      values.push(cashAccountId, entityId);
      const updated = await fastify.pg.query(
        `UPDATE cash_account SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $${values.length - 1} AND legal_entity_id = $${values.length}
         RETURNING id, code, name, account_type, currency, gl_account_id, bank_name, iban, is_active`, values
      );
      if (updated.rows.length === 0) return reply.code(404).send(refusal('cash_account_not_found', 'Cash account not found'));
      return updated.rows[0];
    }
  );

  /** Runs `work`; a Refusal it throws (rolling back its transaction) becomes the reply. */
  async function refusing(reply: any, work: () => Promise<unknown>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      // A number the entity already used (the database's unique keys decide).
      const constraint = String((error as any)?.constraint ?? '');
      if ((error as any)?.code === '23505' && /(invoice|receipt|payment)_number/.test(constraint)) {
        const what = constraint.includes('invoice') ? 'invoice' : constraint.includes('receipt') ? 'receipt' : 'payment';
        return reply.code(409).send(refusal(`${what}_number_used`, `That ${what} number is already used`));
      }
      throw error;
    }
  }

  // ==================== INVOICES ====================
  //
  // A foreign-currency invoice states its exchange rate when created or, at the
  // latest, when posted (the approver confirms it). Each line is valued at that
  // rate; the receivable/payable line takes their sum.

  const PostInvoiceSchema = z.object(RateFields).default({});

  /**
   * Replies 400 and returns true when the invoice names an account or tax code
   * that is not this company's, or a tax code not in effect on the invoice date.
   */
  async function refuseInvoiceRecords(
    kind: 'ar' | 'ap', request: { params: { entityId: string } }, reply: { code: (status: number) => { send: (body: unknown) => unknown } },
    body: { invoiceDate: string; lines: Array<{ accountId: string; taxCodeId?: string | undefined }>; taxAccountId?: string | undefined; arAccountId?: string; apAccountId?: string },
  ): Promise<boolean> {
    const entityId = request.params.entityId;
    const problem = await foreignRecordProblem(fastify.pg, entityId, [
      ['account', kind === 'ar' ? body.arAccountId : body.apAccountId],
      ['account', body.taxAccountId],
      ...body.lines.flatMap((line): CompanyReference[] => [['account', line.accountId], ['taxCode', line.taxCodeId]]),
    ]) ?? await taxCodeDateProblem(fastify.pg, entityId, body.lines.map((line) => line.taxCodeId), body.invoiceDate);
    if (!problem) return false;
    reply.code(400).send(problem);
    return true;
  }

  /** Replies and returns true when the invoice's customer/supplier is missing or inactive. */
  async function refuseInvoiceParty(kind: 'ar' | 'ap', request: any, reply: any, partyId: string): Promise<boolean> {
    const party = (await fastify.pg.query(
      `SELECT name, is_active FROM ${kind === 'ar' ? 'customer' : 'supplier'} WHERE id = $1 AND legal_entity_id = $2`,
      [partyId, request.params.entityId]
    )).rows[0];
    if (!party) {
      reply.code(404).send(refusal(`${kind === 'ar' ? 'customer' : 'supplier'}_not_found`, kind === 'ar' ? 'Customer not found' : 'Supplier not found'));
      return true;
    }
    if (!party.is_active) {
      reply.code(400).send(refusal('party_inactive', `${party.name} is inactive`, { name: party.name }));
      return true;
    }
    return false;
  }

  /** Replies 400 and returns true when a line names a goods receipt it cannot invoice (see goods-receipt-matching.ts). */
  async function refuseGoodsReceipts(kind: 'ar' | 'ap', entityId: string, reply: FastifyReply, lines: Array<z.infer<typeof InvoiceLineSchema>>, supplierId: string | undefined): Promise<boolean> {
    const problem = kind === 'ar'
      ? (lines.some((l) => l.goodsReceiptId) ? refusal('goods_receipt_supplier_only', 'Only a supplier invoice line can name a goods receipt') : null)
      : lines.some((l) => l.salesOrderLineId)
        ? refusal('sales_order_customer_only', 'Only a customer invoice line can name a sales order line')
        : await goodsReceiptProblem(fastify.pg, entityId, lines, supplierId);
    if (!problem) return false;
    reply.code(400).send(problem);
    return true;
  }
  const receiptIds = (lines: Array<{ goodsReceiptId?: string | undefined }>) => lines.flatMap((l) => (l.goodsReceiptId ? [l.goodsReceiptId] : []));

  async function insertInvoiceLines(
    client: any, kind: 'ar' | 'ap', invoiceId: string,
    lines: Array<z.infer<typeof InvoiceLineSchema>>, lineAmounts: ReturnType<typeof invoiceTotals>['lineAmounts'],
  ) {
    const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      await client.query(
        `INSERT INTO ${table}_line (
          invoice_id, line_number, description, quantity, unit_price,
          tax_code_id, tax_amount, line_total, ${kind === 'ar' ? 'revenue_account_id, sales_order_line_id' : 'expense_account_id, goods_receipt_id'}
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          invoiceId, index + 1, line.description || null, line.quantity,
          line.unitPrice, line.taxCodeId || null, Money.toString(lineAmounts[index]!.tax),
          Money.toString(lineAmounts[index]!.total), line.accountId,
          kind === 'ar' ? line.salesOrderLineId ?? null : line.goodsReceiptId ?? null,
        ]
      );
    }
  }

  /** Locks a draft invoice for a change, or refuses: not found (404), or no longer a draft (409). */
  async function lockDraftInvoice(client: any, kind: 'ar' | 'ap', request: any) {
    const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
    const current = (await client.query(
      `SELECT id, invoice_number, status, journal_id FROM ${table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
      [request.params.id, request.params.entityId]
    )).rows[0];
    if (!current) throw new Refusal(404, refusal('invoice_not_found', 'Invoice not found'));
    if (current.status !== 'DRAFT' || current.journal_id) {
      throw new Refusal(409, refusal('invoice_not_draft', `Invoice ${current.invoice_number} is ${String(current.status).toLowerCase()}: only a draft can be changed or deleted`,
        { invoice: current.invoice_number, documentStatus: String(current.status) }));
    }
    return current;
  }

  async function createInvoice(kind: 'ar' | 'ap', request: any, reply: any) {
    const body = parseRequest(kind === 'ar' ? ArInvoiceSchema : ApInvoiceSchema, request.body) as z.infer<typeof ArInvoiceSchema> & z.infer<typeof ApInvoiceSchema>;
    if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
    if (await refuseInvoiceParty(kind, request, reply, kind === 'ar' ? body.customerId : body.supplierId)) return;
    if (await refuseInvoiceRecords(kind, request, reply, body)) return;
    if (await refuseGoodsReceipts(kind, request.params.entityId, reply, body.lines, body.supplierId)) return;
    return refusing(reply, async () => {
      const rate = await documentRate(fastify, request.params.entityId, body.currency, body.invoiceDate, body, false);
      const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);
      const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
      const invoice = await fastify.pg.transaction(async (client: any) => {
        await lockIdempotencyKey(client, table, request.params.entityId, body.idempotencyKey);
        const existing = await client.query(
          `SELECT id, invoice_number, status, exchange_rate::text AS exchange_rate FROM ${table} WHERE legal_entity_id = $1 AND idempotency_key = $2`,
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];
        await lockReceipts(client, request.params.entityId, null, receiptIds(body.lines));
        if (kind === 'ar') await lockSalesOrderLines(client, request.params.entityId, null, body.customerId, body.currency, body.lines);
        const header = kind === 'ar'
          ? await client.query(
            `INSERT INTO ar_invoice (
              tenant_id, legal_entity_id, customer_id, invoice_number, invoice_date, due_date,
              currency, subtotal, tax_amount, total_amount, status, tax_account_id, idempotency_key, created_by,
              exchange_rate, exchange_rate_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'DRAFT',$11,$12,$13,$14,$15)
            RETURNING id, invoice_number, status, exchange_rate::text AS exchange_rate`,
            [
              request.tenantContext!.tenantId, request.params.entityId, body.customerId,
              body.invoiceNumber, body.invoiceDate, body.dueDate, body.currency,
              Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total), body.taxAccountId || null,
              body.idempotencyKey, request.tenantContext!.userId, rate.rate, rate.rateId,
            ]
          )
          : await client.query(
            `INSERT INTO ap_invoice (
              tenant_id, legal_entity_id, supplier_id, invoice_number, supplier_reference,
              invoice_date, due_date, currency, subtotal, tax_amount, total_amount,
              status, tax_account_id, idempotency_key, created_by, exchange_rate, exchange_rate_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12,$13,$14,$15,$16)
            RETURNING id, invoice_number, status, exchange_rate::text AS exchange_rate`,
            [
              request.tenantContext!.tenantId, request.params.entityId, body.supplierId,
              body.invoiceNumber, body.supplierReference || null, body.invoiceDate, body.dueDate,
              body.currency, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total),
              body.taxAccountId || null, body.idempotencyKey, request.tenantContext!.userId, rate.rate, rate.rateId,
            ]
          );
        await insertInvoiceLines(client, kind, header.rows[0].id, body.lines, lineAmounts);
        return header.rows[0];
      });
      reply.code(201).send({ id: invoice.id, invoice_number: invoice.invoice_number, status: invoice.status, exchangeRate: invoice.exchange_rate });
    });
  }

  /**
   * Replaces a draft invoice: header and lines, as on create. The editor is
   * recorded (last_edited_by) and can't post it afterwards.
   */
  async function editInvoice(kind: 'ar' | 'ap', request: any, reply: any) {
    parseRequest(InvoiceParams, request.params);
    const body = parseRequest(kind === 'ar' ? EditArInvoiceSchema : EditApInvoiceSchema, request.body) as
      z.infer<typeof EditArInvoiceSchema> & z.infer<typeof EditApInvoiceSchema>;
    if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
    if (await refuseInvoiceParty(kind, request, reply, kind === 'ar' ? body.customerId : body.supplierId)) return;
    if (await refuseInvoiceRecords(kind, request, reply, body)) return;
    if (await refuseGoodsReceipts(kind, request.params.entityId, reply, body.lines, body.supplierId)) return;
    return refusing(reply, async () => {
      const rate = await documentRate(fastify, request.params.entityId, body.currency, body.invoiceDate, body, false);
      const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);
      const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
      await fastify.pg.transaction(async (client: any) => {
        await lockDraftInvoice(client, kind, request);
        await lockReceipts(client, request.params.entityId, request.params.id, receiptIds(body.lines));
        if (kind === 'ar') await lockSalesOrderLines(client, request.params.entityId, request.params.id, body.customerId, body.currency, body.lines);
        await client.query(
          `UPDATE ${table} SET ${kind === 'ar' ? 'customer_id' : 'supplier_id'} = $2, invoice_number = $3, invoice_date = $4, due_date = $5,
             currency = $6, subtotal = $7, tax_amount = $8, total_amount = $9, tax_account_id = $10,
             exchange_rate = $11, exchange_rate_id = $12, last_edited_by = $13, last_edited_at = NOW(), updated_at = NOW()
             ${kind === 'ap' ? ', supplier_reference = $14' : ''}
           WHERE id = $1`,
          [
            request.params.id, kind === 'ar' ? body.customerId : body.supplierId, body.invoiceNumber, body.invoiceDate, body.dueDate,
            body.currency, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total), body.taxAccountId || null,
            rate.rate, rate.rateId, request.tenantContext!.userId,
            ...(kind === 'ap' ? [body.supplierReference || null] : []),
          ]
        );
        await client.query(`DELETE FROM ${table}_line WHERE invoice_id = $1`, [request.params.id]);
        await insertInvoiceLines(client, kind, request.params.id, body.lines, lineAmounts);
      });
      reply.send({ id: request.params.id, invoice_number: body.invoiceNumber, status: 'DRAFT', exchangeRate: rate.rate });
    });
  }

  /** Deletes a draft invoice and its lines (the audit log keeps them). */
  async function deleteInvoice(kind: 'ar' | 'ap', request: any, reply: any) {
    parseRequest(InvoiceParams, request.params);
    return refusing(reply, async () => {
      const removeFiles = await fastify.pg.transaction(async (client: any) => {
        await lockDraftInvoice(client, kind, request);
        await client.query(`DELETE FROM ${kind === 'ar' ? 'ar_invoice' : 'ap_invoice'} WHERE id = $1`, [request.params.id]);
        // Its attached files go with it.
        return dropAttachments(client, kind === 'ar' ? 'ar_invoice' : 'ap_invoice', request.params.id);
      });
      await removeFiles();
      reply.code(204).send();
    });
  }

  async function postInvoice(kind: 'ar' | 'ap', request: any, reply: any) {
    const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
    const given = parseRequest(PostInvoiceSchema, request.body ?? {});
    const invoiceResult = await fastify.pg.query(
      kind === 'ar'
        ? `SELECT i.*, i.exchange_rate::text AS rate_text, i.updated_at::text AS version, c.account_id AS party_account_id
           FROM ar_invoice i JOIN customer c ON c.id = i.customer_id WHERE i.id = $1 AND i.legal_entity_id = $2`
        : `SELECT i.*, i.exchange_rate::text AS rate_text, i.updated_at::text AS version, s.account_id AS party_account_id
           FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id WHERE i.id = $1 AND i.legal_entity_id = $2`,
      [request.params.id, request.params.entityId]
    );
    if (invoiceResult.rows.length === 0) return reply.code(404).send(refusal('invoice_not_found', 'Invoice not found'));
    const invoice = invoiceResult.rows[0];
    if (invoice.status === 'POSTED' || invoice.status === 'PAID') {
      return reply.send({ id: invoice.id, status: invoice.status, journalId: invoice.journal_id, exchangeRate: invoice.rate_text });
    }
    // Segregation of duties (also enforced by a trigger, migration 20261207130000).
    if (invoice.created_by === request.user.userId) {
      return reply.code(403).send(refusal('sod_own_invoice', 'Segregation of duties: you cannot approve an invoice you created'));
    }
    if (invoice.last_edited_by === request.user.userId) {
      return reply.code(403).send(refusal('sod_edited_invoice', 'Segregation of duties: you cannot approve an invoice you last edited'));
    }

    return refusing(reply, async () => {
      // The rate stated on the invoice, or given now by the approver; both must agree.
      const stated = invoice.rate_text !== null;
      const givenNow = given.exchangeRate !== undefined || given.exchangeRateId !== undefined;
      const rate = await documentRate(
        fastify, request.params.entityId, invoice.currency.trim(), invoice.invoice_date,
        stated && !givenNow ? { exchangeRate: invoice.rate_text, exchangeRateId: invoice.exchange_rate_id } : given, true
      );
      if (stated && givenNow && rate.rate !== invoice.rate_text) {
        throw new Refusal(400, refusal('invoice_rate_differs', `This invoice's exchange rate is ${invoice.rate_text}, not ${rate.rate}`, { rate: invoice.rate_text ?? '', given: rate.rate ?? '' }));
      }
      const docRate = rate.rate!;
      const rateId = stated && !givenNow ? invoice.exchange_rate_id : rate.rateId ?? invoice.exchange_rate_id;

      const accountColumn = kind === 'ar' ? 'revenue_account_id' : 'expense_account_id';
      const lines = (await fastify.pg.query(
        `SELECT line_number, ${accountColumn} AS account_id, line_total::text AS line_total, tax_amount::text AS tax_amount FROM ${table}_line WHERE invoice_id = $1 ORDER BY line_number`,
        [invoice.id]
      )).rows;
      // The income/expense side: each line's net amount, then the tax.
      const amounts: Array<{ accountId: string; txn: string }> = lines.map((l: any) => ({
        accountId: l.account_id, txn: Money.toString(Money.sub(l.line_total, l.tax_amount)),
      }));
      if (Money.isPositive(invoice.tax_amount) && (invoice.tax_account_id || lines.length > 0)) {
        amounts.push({ accountId: invoice.tax_account_id || lines[0].account_id, txn: Money.toString(invoice.tax_amount) });
      }
      const valued = invoiceFunctional(amounts, docRate);
      const party = kind === 'ar' ? { customerId: invoice.customer_id } : { supplierId: invoice.supplier_id };
      const control: PostingLine = {
        accountId: invoice.party_account_id, side: kind === 'ar' ? 'debit' : 'credit',
        txn: invoice.total_amount, func: valued.total, ...party,
      };
      let others: PostingLine[] = amounts.map((a, index) => ({
        accountId: a.accountId, side: kind === 'ar' ? 'credit' : 'debit', txn: a.txn, func: valued.lines[index]!, ...party,
      }));
      if (kind === 'ap') {
        // A line matched to a goods receipt clears GRNI at the value received; the rest is price variance.
        const matched = await matchedReceipts(fastify.pg, request.params.entityId, invoice.id);
        if (matched.byLine.size > 0) {
          others = others.flatMap((line, index) => {
            const received = index < lines.length ? matched.byLine.get(lines[index].line_number) : undefined;
            if (received === undefined) return [line];
            return matchedLinePosting({
              txn: String(line.txn), func: line.func, receiptValue: received, grniAccountId: line.accountId,
              varianceAccountId: matched.varianceAccountId, supplierId: invoice.supplier_id,
            });
          });
        }
      }

      // One transaction (the request's queries share a connection), so a
      // rejected status change can't leave a posted journal behind.
      const journal = await fastify.pg.transaction(async () => {
        const created = await createPostedJournal(fastify, request, {
          entityId: request.params.entityId,
          accountingDate: invoice.invoice_date,
          transactionCurrency: invoice.currency.trim(),
          exchangeRate: docRate,
          description: `${kind === 'ar' ? 'Customer' : 'Supplier'} invoice ${invoice.invoice_number}`,
          idempotencyKey: `${kind}-invoice-post:${invoice.id}`,
          source: kind === 'ar' ? 'AR_INVOICE' : 'AP_INVOICE',
          documentReference: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
          lines: kind === 'ar' ? [control, ...others] : [...others, control],
        });
        const updated = await fastify.pg.query(
          `UPDATE ${table} SET status = 'POSTED', journal_id = $1, exchange_rate = $3, exchange_rate_id = $4, total_func = $5, updated_at = NOW()
           WHERE id = $2 AND status = 'DRAFT' AND updated_at::text = $6`,
          [created.id, invoice.id, docRate, rateId, valued.total, invoice.version]
        );
        // Edited or posted by someone else since it was read: the journal rolls back.
        if (updated.rowCount !== 1) throw new Refusal(409, refusal('invoice_changed', `Invoice ${invoice.invoice_number} changed while it was being posted: reload it and try again`, { invoice: invoice.invoice_number }));
        return created;
      });
      reply.send({ id: invoice.id, status: 'POSTED', journalId: journal.id, exchangeRate: docRate });
    });
  }

  fastify.post(
    '/entities/:entityId/ar-invoices',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => createInvoice('ar', request, reply)
  );

  fastify.put(
    '/entities/:entityId/ar-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => editInvoice('ar', request, reply)
  );

  fastify.delete(
    '/entities/:entityId/ar-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => deleteInvoice('ar', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ar-invoices/:id/post',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.approve')] },
    async (request, reply) => postInvoice('ar', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-invoices',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => createInvoice('ap', request, reply)
  );

  fastify.put(
    '/entities/:entityId/ap-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => editInvoice('ap', request, reply)
  );

  fastify.delete(
    '/entities/:entityId/ap-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => deleteInvoice('ap', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-invoices/:id/post',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.approve')] },
    async (request, reply) => postInvoice('ap', request, reply)
  );

  // ==================== RECEIPTS AND PAYMENTS ====================
  //
  // A receipt or payment states its rate (in a foreign currency) and is posted
  // at once, with its allocations, in one transaction. Each invoice it settles
  // is relieved at that invoice's rate; the difference from the document's rate
  // is a realized FX gain or loss (document-fx.ts settle).

  async function settleDocument(kind: 'receipt' | 'payment', request: any, reply: any) {
    const ar = kind === 'receipt';
    const body = parseRequest(ar ? ReceiptSchema : PaymentSchema, request.body) as any;
    if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
    const number: string = ar ? body.receiptNumber : body.paymentNumber;
    const date: string = ar ? body.receiptDate : body.paymentDate;
    const partyId: string = ar ? body.customerId : body.supplierId;
    const allocations: Array<{ invoiceId: string; amount: number }> = body.allocations || [];
    const allocationTotal = Money.sum(allocations.map((allocation) => Money.round(allocation.amount)));
    const amount = Money.round(body.amount);
    if (Money.gt(allocationTotal, amount)) {
      return reply.code(400).send(refusal(`allocation_exceeds_${kind}`, `Allocation total exceeds ${kind} amount`));
    }
    if (new Set(allocations.map((a) => a.invoiceId)).size !== allocations.length) {
      return reply.code(400).send(refusal('invoice_allocated_twice', 'An invoice is allocated more than once'));
    }

    const party = await fastify.pg.query(
      `SELECT id, name, account_id, is_active FROM ${ar ? 'customer' : 'supplier'} WHERE id = $1 AND legal_entity_id = $2`,
      [partyId, request.params.entityId]
    );
    if (party.rows.length === 0) return reply.code(404).send(refusal(ar ? 'customer_not_found' : 'supplier_not_found', ar ? 'Customer not found' : 'Supplier not found'));
    if (!party.rows[0].is_active) return reply.code(400).send(refusal('party_inactive', `${party.rows[0].name} is inactive`, { name: party.rows[0].name }));
    if (!party.rows[0].account_id) return reply.code(400).send(refusal(ar ? 'customer_no_account' : 'supplier_no_account', ar ? 'Customer has no receivable account' : 'Supplier has no payable account'));
    const partyAccount: string = party.rows[0].account_id;

    const cashAccount = await fastify.pg.query(
      'SELECT code, gl_account_id, currency, is_active FROM cash_account WHERE id = $1 AND legal_entity_id = $2',
      [body.cashAccountId, request.params.entityId]
    );
    if (cashAccount.rows.length === 0) return reply.code(404).send(refusal('cash_account_not_found', 'Cash account not found'));
    if (!cashAccount.rows[0].is_active) {
      return reply.code(400).send(refusal('cash_account_inactive', `Cash account ${cashAccount.rows[0].code} is retired`, { account: cashAccount.rows[0].code }));
    }
    const cashCurrency = String(cashAccount.rows[0].currency).trim();
    if (cashCurrency !== body.currency) {
      return reply.code(400).send(refusal('cash_account_currency', `Cash account ${cashAccount.rows[0].code} is in ${cashCurrency}, not ${body.currency}`,
        { account: cashAccount.rows[0].code, accountCurrency: cashCurrency, currency: body.currency }));
    }

    const table = ar ? 'ar_receipt' : 'ap_payment';
    const invoiceTable = ar ? 'ar_invoice' : 'ap_invoice';
    const allocationTable = ar ? 'ar_receipt_allocation' : 'ap_payment_allocation';
    const documentColumn = ar ? 'receipt_id' : 'payment_id';
    const partyColumn = ar ? 'customer_id' : 'supplier_id';
    const partyRef = ar ? { customerId: partyId } : { supplierId: partyId };

    return refusing(reply, async () => {
      const result = await fastify.pg.transaction(async (client: any) => {
        await lockIdempotencyKey(client, table, request.params.entityId, body.idempotencyKey);
        const existing = await client.query(
          `SELECT id, status, journal_id, exchange_rate::text AS exchange_rate,
                  (SELECT COALESCE(SUM(realized_fx), 0)::text FROM ${allocationTable} WHERE ${documentColumn} = d.id) AS realized_fx
           FROM ${table} d WHERE legal_entity_id = $1 AND idempotency_key = $2`,
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) {
          const row = existing.rows[0];
          return { id: row.id, status: row.status, journalId: row.journal_id, exchangeRate: row.exchange_rate, realizedFx: Money.toString(row.realized_fx) };
        }

        const rate = await documentRate(fastify, request.params.entityId, body.currency, date, body, true);
        const docRate = rate.rate!;

        // The invoices, locked: their open amounts and rates decide the settlement.
        // Locked in one order (by id) first, whatever order the allocations come in,
        // so two settlements of the same invoices wait for each other, not deadlock.
        await client.query(
          `SELECT id FROM ${invoiceTable} WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2 ORDER BY id FOR UPDATE`,
          [allocations.map((a) => a.invoiceId), request.params.entityId]
        );
        const open: OpenInvoice[] = [];
        for (const allocation of allocations) {
          const found = await client.query(
            `SELECT i.id, i.invoice_number, i.currency, i.status, i.total_amount::text AS total, i.paid_amount::text AS paid,
                    i.exchange_rate::text AS rate, i.total_func::text AS total_func,
                    ${settledFuncSql(ar ? 'ar' : 'ap')}::text AS settled_func
             FROM ${invoiceTable} i WHERE i.id = $1 AND i.${partyColumn} = $2 AND i.legal_entity_id = $3 FOR UPDATE`,
            [allocation.invoiceId, partyId, request.params.entityId]
          );
          const invoice = found.rows[0];
          if (!invoice) throw new Refusal(404, refusal('invoice_not_found', `${ar ? 'Receivable' : 'Payable'} invoice not found`));
          if (invoice.status !== 'POSTED') {
            throw new Refusal(400, refusal('invoice_not_open', `Invoice ${invoice.invoice_number} is ${String(invoice.status).toLowerCase()}: only a posted, unpaid invoice is settled`,
              { invoice: invoice.invoice_number, documentStatus: String(invoice.status) }));
          }
          if (String(invoice.currency).trim() !== body.currency) {
            throw new Refusal(400, refusal('invoice_currency', `Invoice ${invoice.invoice_number} is in ${String(invoice.currency).trim()}, not ${body.currency}`,
              { invoice: invoice.invoice_number, invoiceCurrency: String(invoice.currency).trim(), currency: body.currency }));
          }
          const allocated = Money.round(allocation.amount);
          if (Money.gt(allocated, Money.sub(invoice.total, invoice.paid))) {
            throw new Refusal(400, refusal('allocation_exceeds_open', `${ar ? 'Receipt' : 'Payment'} allocation exceeds open invoice amount`, { invoice: invoice.invoice_number }));
          }
          open.push({
            invoiceId: invoice.id, amount: Money.toString(allocated), rate: invoice.rate, total: invoice.total,
            totalFunc: invoice.total_func, paid: invoice.paid, settledFunc: invoice.settled_func,
          });
        }
        const settlement = settle(ar ? 'receivable' : 'payable', Money.toString(amount), docRate, open);
        const fxAccounts = Money.isZero(settlement.realizedFx) ? null : await realizedFxAccounts(fastify, request.params.entityId);

        const header = await client.query(
          `INSERT INTO ${table} (
            tenant_id, legal_entity_id, ${partyColumn}, ${ar ? 'receipt_number, receipt_date' : 'payment_number, payment_date'}, currency,
            amount, unapplied_amount, payment_method, reference, status, idempotency_key, created_by, exchange_rate, exchange_rate_id, cash_account_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POSTED',$11,$12,$13,$14,$15)
          RETURNING id, status`,
          [
            request.tenantContext!.tenantId, request.params.entityId, partyId, number, date, body.currency,
            Money.toString(amount), Money.toString(Money.sub(amount, allocationTotal)), body.paymentMethod, body.reference || null,
            body.idempotencyKey, request.tenantContext!.userId, docRate, rate.rateId, body.cashAccountId,
          ]
        );
        const documentId = header.rows[0].id;
        for (const allocation of settlement.allocations) {
          await client.query(
            `INSERT INTO ${allocationTable} (${documentColumn}, invoice_id, amount, created_by, settled_func, realized_fx) VALUES ($1,$2,$3,$4,$5,$6)`,
            [documentId, allocation.invoiceId, allocation.amount, request.tenantContext!.userId, allocation.settledFunc, allocation.realizedFx]
          );
          await client.query(
            `UPDATE ${invoiceTable} SET paid_amount = paid_amount + $1,
               status = CASE WHEN paid_amount + $1 >= total_amount THEN 'PAID' ELSE 'POSTED' END, updated_at = NOW() WHERE id = $2`,
            [allocation.amount, allocation.invoiceId]
          );
        }

        // Cash at the document's rate; the customer's/supplier's account relieved at each invoice's rate.
        const partySide = ar ? 'credit' : 'debit';
        const lines: PostingLine[] = [
          { accountId: cashAccount.rows[0].gl_account_id, side: ar ? 'debit' : 'credit', txn: Money.toString(amount), func: settlement.cashFunc },
          ...settlement.allocations.map((a, index): PostingLine => ({
            accountId: partyAccount, side: partySide, txn: a.amount, func: a.settledFunc, rate: open[index]!.rate, ...partyRef,
          })),
          ...(settlement.unapplied ? [{ accountId: partyAccount, side: partySide, txn: settlement.unapplied.txn, func: settlement.unapplied.func, ...partyRef } as PostingLine] : []),
        ];
        if (fxAccounts) {
          const gain = Money.isPositive(settlement.realizedFx);
          lines.push({
            accountId: gain ? fxAccounts.gain : fxAccounts.loss, side: gain ? 'credit' : 'debit',
            func: Money.toString(Money.abs(settlement.realizedFx)),
          });
        }
        const journal = await createPostedJournal(fastify, request, {
          entityId: request.params.entityId,
          accountingDate: date,
          transactionCurrency: body.currency,
          exchangeRate: docRate,
          description: `${ar ? 'Customer receipt' : 'Supplier payment'} ${number}`,
          idempotencyKey: `${ar ? 'ar-receipt' : 'ap-payment'}-post:${documentId}`,
          source: ar ? 'AR_RECEIPT' : 'AP_PAYMENT',
          documentReference: ar ? { receiptId: documentId, receiptNumber: number } : { paymentId: documentId, paymentNumber: number },
          lines,
        });
        await client.query(`UPDATE ${table} SET journal_id = $1 WHERE id = $2`, [journal.id, documentId]);
        return { id: documentId, status: header.rows[0].status, journalId: journal.id, exchangeRate: docRate, realizedFx: settlement.realizedFx };
      });
      reply.code(201).send(result);
    });
  }

  fastify.post(
    '/entities/:entityId/ar-receipts',
    { preHandler: [requireEntityContext, requirePermission('ar.receipt.create')] },
    async (request, reply) => settleDocument('receipt', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-payments',
    { preHandler: [requireEntityContext, requirePermission('ap.payment.create')] },
    async (request, reply) => settleDocument('payment', request, reply)
  );

  fastify.get(
    '/entities/:entityId/ar-ap-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('accounting.reconcile')] },
    async (request) => {
      const { asOfDate } = parseRequest(z.object({ asOfDate: dateSchema.optional() }), request.query ?? {});
      return reconcileReceivablesAndPayables(fastify.pg, request.params.entityId, asOfDate ?? new Date().toISOString().slice(0, 10));
    }
  );
}
