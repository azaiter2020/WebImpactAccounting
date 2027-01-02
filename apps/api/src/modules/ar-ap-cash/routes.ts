import { FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { moduleOffRefusal, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money } from '@impact-erp/domain';
import { orEmptyBody, parseRequest, isoDate } from '../../utils/request-validation.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { arApReadRoutes } from './read-routes.js';
import { partyStatementRoutes } from './party-statement.js';
import { partyAgeingRoutes } from './party-ageing.js';
import { partySalesRoutes } from './party-sales.js';
import { itemPriceRoutes } from './item-prices.js';
import { chequeRoutes } from './cheques.js';
import { chequeBounceRoutes } from './cheque-bounce.js';
import { chequeDepositRoutes } from './cheque-deposit.js';
import { partyRoutes } from './parties.js';
import { partyContactRoutes } from './party-contacts.js';
import { documentSeriesRoutes } from './document-series.js';
import { cashTransferRoutes } from './cash-transfers.js';
import { bankReconciliationRoutes } from './bank-reconciliation.js';
import { creditNoteRoutes } from './credit-notes.js';
import { applicationRoutes } from './applications.js';
import { refundRoutes } from './refunds.js';
import { expenseClaimRoutes } from './expense-claims.js';
import { employeeAdvanceRoutes } from './employee-advances.js';
import { employeeBalanceRoutes } from './employee-balances.js';
import { recurringInvoiceRoutes } from './recurring-invoice-routes.js';
import { paymentRunRoutes } from './payment-runs.js';
import { paymentReminderRoutes } from './payment-reminders.js';
import { invoiceEmailRoutes } from './invoice-emails.js';
import { statementEmailRoutes } from './statement-emails.js';
import { cashForecastRoutes } from './cash-forecast.js';
import { creditLossRoutes } from './credit-loss.js';
import { OVERRIDE_PERMISSION, creditExcess, creditLimitRoutes, customerCredit, overHiddenLimitRefusal, overLimitRefusal } from './credit-limits.js';
import { invoiceFunctional } from './document-fx.js';
import { Refusal, createPostedJournal, documentRate, type PostingLine } from './document-posting.js';
import { reconcileReceivablesAndPayables } from './ar-ap-reconciliation.js';
import { recordSettlement, settlementCashAccount, settlementParty } from './settlement.js';
import { moveInvoiceStock, type StockLine } from './invoice-stock.js';
import type { EntityRequest } from '../sales-procurement-inventory/inventory-routes.js';
import { goodsReceiptRoutes, lockReceipts, matchedLinePosting, matchedReceipts } from './goods-receipt-matching.js';
import {
  ApInvoiceSchema, ArInvoiceSchema, EditApInvoiceSchema, EditArInvoiceSchema, RateFields, checkInvoiceDraft, createInvoiceDraft, duplicateReferenceRefusal, insertInvoiceLines,
  invoiceTotals, receiptIds, taxAccountMissing, type InvoiceDraft,
} from './invoice-drafts.js';
import { lockSalesOrderLines } from './sales-order-invoicing.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { dropAttachments } from '../attachments/routes.js';
import { DocumentRefused, InvoicePostedOut, InvoiceSavedOut, SettlementSavedOut } from './document-schemas.js';
import { CashAccountRowOut, CashRefused } from './cash-schemas.js';
import { ArApReconciliationOut } from './ledger-schemas.js';
import { refusal } from '../../utils/refusal.js';
import { businessToday } from '../../utils/business-day.js';
import { takeSeriesNumber } from './document-series.js';
import { SEES_CREDIT } from '../../services/field-access.js';

const dateSchema = isoDate;
const amountSchema = decimal('positive');

const CashAccountSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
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

const InvoiceParams = z.object({ entityId: z.string().uuid(), id: z.string().uuid() });

/** A receipt or payment by cheque: its number, bank and the date it is drawn for (a post-dated cheque's later date). */
const ChequeSchema = z.object({
  number: z.string().trim().min(1).max(50),
  bank: z.string().trim().max(100).optional(),
  dueDate: dateSchema.optional(),
});

const ReceiptSchema = z.object({
  customerId: z.string().uuid(),
  /** Empty: the next number of the receipt series (an error without one). */
  receiptNumber: z.string().trim().max(100).default(''),
  receiptDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  cheque: ChequeSchema.optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: decimal('positive'),
  })).default([]),
  idempotencyKey: z.string().min(1).max(255),
});

const PaymentSchema = z.object({
  supplierId: z.string().uuid(),
  /** Empty: the next number of the payment series (an error without one). */
  paymentNumber: z.string().trim().max(100).default(''),
  paymentDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  cheque: ChequeSchema.optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: decimal('positive'),
  })).default([]),
  idempotencyKey: z.string().min(1).max(255),
});


/**
 * Replies 400 and returns true when one of the currencies is not one the company
 * uses (masterdata/currencies-in-use.ts). Documents, parties and cash accounts
 * are created only in the company's currencies; what was recorded stays.
 */
/** The route's path ids (each route checks them, with requireEntityContext or a params schema). */
const paramsOf = (request: FastifyRequest) => request.params as { entityId: string; id: string };

async function refuseCurrencyNotInUse(fastify: FastifyInstance, request: FastifyRequest, reply: FastifyReply, codes: Array<string | undefined>): Promise<boolean> {
  const notInUse = await currenciesNotInUse(fastify.pg, request.tenantContext!.tenantId, codes.filter((c): c is string => Boolean(c)));
  if (notInUse.length === 0) return false;
  reply.code(400).send(refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
  return true;
}

export async function arApCashRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  await arApReadRoutes(fastify);

  await partyRoutes(fastify);
  await partyContactRoutes(fastify);
  await documentSeriesRoutes(fastify);
  await goodsReceiptRoutes(fastify);
  await partyStatementRoutes(fastify);
  await partyAgeingRoutes(fastify);
  await partySalesRoutes(fastify);
  await itemPriceRoutes(fastify);
  await chequeRoutes(fastify);
  await chequeBounceRoutes(fastify);
  await chequeDepositRoutes(fastify);
  await cashTransferRoutes(fastify);
  await bankReconciliationRoutes(fastify);
  await creditNoteRoutes(fastify);
  await applicationRoutes(fastify);
  await refundRoutes(fastify);
  await expenseClaimRoutes(fastify);
  await employeeAdvanceRoutes(fastify);
  await employeeBalanceRoutes(fastify);
  await recurringInvoiceRoutes(fastify);
  await paymentRunRoutes(fastify);
  await paymentReminderRoutes(fastify);
  await invoiceEmailRoutes(fastify);
  await statementEmailRoutes(fastify);
  await cashForecastRoutes(fastify);
  await creditLossRoutes(fastify);
  await creditLimitRoutes(fastify);

  fastify.post(
    '/entities/:entityId/cash-accounts',
    { schema: { body: CashAccountSchema, response: { 201: CashAccountRowOut, ...CashRefused } }, preHandler: [requireEntityContext, requirePermission('cash.account.manage')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof CashAccountSchema>);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const foreign = await foreignRecordProblem(fastify.pg, paramsOf(request).entityId, [['account', body.glAccountId]]);
      if (foreign) return reply.code(400).send(foreign);
      const ledger = await cashLedgerProblem(fastify.pg, body.glAccountId, body.currency);
      if (ledger) return reply.code(400).send(ledger);
      const taken = () => reply.code(409).send(refusal('cash_account_code_taken', `A cash account with code ${body.code} already exists`, { code: body.code }));
      if ((await fastify.pg.query('SELECT 1 FROM cash_account WHERE legal_entity_id = $1 AND code = $2', [paramsOf(request).entityId, body.code])).rows.length > 0) {
        return taken();
      }
      const result = await fastify.pg.transaction(async (client) => {
        const code = body.code || await takeSeriesNumber(client, paramsOf(request).entityId, 'CASH_ACCOUNT');
        return code ? client.query(
        `INSERT INTO cash_account (
          tenant_id, legal_entity_id, code, name, account_type, currency,
          gl_account_id, bank_name, iban, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)
        RETURNING id, code, name, account_type, currency, is_active, created_at`,
        [
          request.tenantContext!.tenantId, paramsOf(request).entityId, code, body.name,
          body.accountType, body.currency, body.glAccountId, body.bankName || null, body.iban || null,
        ]
        ) : 'needed' as const;
      }).catch((error: { code?: string; constraint?: string }) => {
        // Two requests with the same code at once: the second meets the constraint.
        if (error.code === '23505' && error.constraint === 'cash_account_legal_entity_id_code_key') return null;
        throw error;
      });
      if (!result) return taken();
      if (result === 'needed') return reply.code(400).send(refusal('cash_account_code_needed', 'Give the cash account a code: its numbering series is stopped'));
      reply.code(201).send(result.rows[0]);
    }
  );

  // Rename a cash account, change its bank details, or retire it (no new receipts or payments) or bring it back.
  fastify.patch(
    '/entities/:entityId/cash-accounts/:cashAccountId',
    { schema: { body: CashAccountChangeSchema, response: { 200: CashAccountRowOut, ...CashRefused } }, preHandler: [requireEntityContext, requirePermission('cash.account.manage')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, cashAccountId } = parseRequest(z.object({ entityId: z.string().uuid(), cashAccountId: z.string().uuid() }), request.params, 'params');
      const body = (request.body as z.output<typeof CashAccountChangeSchema>);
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
  async function refusing(reply: FastifyReply, work: () => Promise<unknown>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      // A number the entity already used (the database's unique keys decide).
      const failure = error as { code?: string; constraint?: string } | null;
      const constraint = String(failure?.constraint ?? '');
      if (failure?.code === '23505' && /(invoice|receipt|payment)_number/.test(constraint)) {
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

  /** overrideCreditLimit: post a customer invoice over the customer's credit limit (needs ar.credit.override). */
  const PostInvoiceSchema = z.object({ ...RateFields, overrideCreditLimit: z.boolean().optional() }).default({});

  /** Locks a draft invoice for a change, or refuses: not found (404), or no longer a draft (409). */
  async function lockDraftInvoice(client: PoolClient, kind: 'ar' | 'ap', request: FastifyRequest) {
    const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
    const current = (await client.query(
      `SELECT id, invoice_number, status, journal_id FROM ${table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
      [paramsOf(request).id, paramsOf(request).entityId]
    )).rows[0];
    if (!current) throw new Refusal(404, refusal('invoice_not_found', 'Invoice not found'));
    if (current.status !== 'DRAFT' || current.journal_id) {
      throw new Refusal(409, refusal('invoice_not_draft', `Invoice ${current.invoice_number} is ${String(current.status).toLowerCase()}: only a draft can be changed or deleted`,
        { invoice: current.invoice_number, documentStatus: String(current.status) }));
    }
    return current;
  }

  /** Whoever writes a line that moves stock must be someone who may see the company's stock, in a company that has the stock module. */
  function refuseStockLines(request: FastifyRequest, body: InvoiceDraft) {
    if (!body.lines.some((l) => l.warehouseId)) return;
    if (request.user!.modulesOff?.includes('inventory')) throw new Refusal(403, moduleOffRefusal('inventory'));
    if (!request.user!.permissions.includes('inventory.item.read')) {
      throw new Refusal(403, refusal('invoice_stock_not_allowed', 'You may not choose a warehouse on an invoice: it needs access to the stock'));
    }
  }

  async function createInvoice(kind: 'ar' | 'ap', request: FastifyRequest, reply: FastifyReply) {
    // Checked against Ar/ApInvoiceSchema by the route.
    const body = request.body as InvoiceDraft & { idempotencyKey: string };
    return refusing(reply, async () => {
      refuseStockLines(request, body);
      const invoice = await createInvoiceDraft(fastify, kind,
        { tenantId: request.tenantContext!.tenantId, entityId: paramsOf(request).entityId, userId: request.tenantContext!.userId }, body);
      reply.code(201).send({ id: invoice.id, invoice_number: invoice.invoice_number, status: invoice.status, exchangeRate: invoice.exchange_rate });
    });
  }

  /**
   * Replaces a draft invoice: header and lines, as on create. The editor is
   * recorded (last_edited_by) and can't post it afterwards.
   */
  async function editInvoice(kind: 'ar' | 'ap', request: FastifyRequest, reply: FastifyReply) {
    parseRequest(InvoiceParams, request.params);
    // Checked against EditAr/EditApInvoiceSchema by the route.
    const body = request.body as InvoiceDraft;
    return refusing(reply, async () => {
      refuseStockLines(request, body);
      await checkInvoiceDraft(fastify, kind, request.tenantContext!.tenantId, paramsOf(request).entityId, body, paramsOf(request).id);
      const rate = await documentRate(fastify, paramsOf(request).entityId, body.currency, body.invoiceDate, body, false);
      const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);
      const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
      const invoiceNumber = await fastify.pg.transaction(async (client: PoolClient) => {
        await lockDraftInvoice(client, kind, request);
        await lockReceipts(client, paramsOf(request).entityId, paramsOf(request).id, receiptIds(body.lines));
        if (kind === 'ar') await lockSalesOrderLines(client, paramsOf(request).entityId, paramsOf(request).id, body.customerId, body.currency, body.lines);
        // The number emptied: it keeps the one it has.
        const saved = await client.query(
          `UPDATE ${table} SET ${kind === 'ar' ? 'customer_id' : 'supplier_id'} = $2, invoice_number = COALESCE(NULLIF(btrim($3::text), ''), invoice_number), invoice_date = $4, due_date = $5,
             currency = $6, subtotal = $7, tax_amount = $8, total_amount = $9, tax_account_id = $10,
             exchange_rate = $11, exchange_rate_id = $12, last_edited_by = $13, last_edited_at = NOW(), updated_at = NOW()
             ${kind === 'ap' ? ', supplier_reference = $14' : ''}
           WHERE id = $1 RETURNING invoice_number`,
          [
            paramsOf(request).id, kind === 'ar' ? body.customerId : body.supplierId, body.invoiceNumber, body.invoiceDate, body.dueDate,
            body.currency, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total), body.taxAccountId || null,
            rate.rate, rate.rateId, request.tenantContext!.userId,
            ...(kind === 'ap' ? [body.supplierReference || null] : []),
          ]
        ).catch((error: unknown) => { throw (kind === 'ap' ? duplicateReferenceRefusal(error, body.supplierReference) : null) ?? error; });
        await client.query(`DELETE FROM ${table}_line WHERE invoice_id = $1`, [paramsOf(request).id]);
        await insertInvoiceLines(client, kind, paramsOf(request).id, body.lines, lineAmounts);
        return saved.rows[0].invoice_number as string;
      });
      reply.send({ id: paramsOf(request).id, invoice_number: invoiceNumber, status: 'DRAFT', exchangeRate: rate.rate });
    });
  }

  /** Deletes a draft invoice and its lines (the audit log keeps them). */
  async function deleteInvoice(kind: 'ar' | 'ap', request: FastifyRequest, reply: FastifyReply) {
    parseRequest(InvoiceParams, request.params);
    return refusing(reply, async () => {
      const removeFiles = await fastify.pg.transaction(async (client: PoolClient) => {
        await lockDraftInvoice(client, kind, request);
        await client.query(`DELETE FROM ${kind === 'ar' ? 'ar_invoice' : 'ap_invoice'} WHERE id = $1`, [paramsOf(request).id]);
        // Its attached files go with it.
        return dropAttachments(client, kind === 'ar' ? 'ar_invoice' : 'ap_invoice', paramsOf(request).id);
      });
      await removeFiles();
      reply.code(204).send();
    });
  }

  async function postInvoice(kind: 'ar' | 'ap', request: FastifyRequest, reply: FastifyReply) {
    const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
    // Checked against PostInvoiceSchema by the route (a missing body is {}).
    const given = request.body as z.output<typeof PostInvoiceSchema>;
    const invoiceResult = await fastify.pg.query(
      kind === 'ar'
        ? `SELECT i.*, i.exchange_rate::text AS rate_text, i.updated_at::text AS version, c.account_id AS party_account_id
           FROM ar_invoice i JOIN customer c ON c.id = i.customer_id WHERE i.id = $1 AND i.legal_entity_id = $2`
        : `SELECT i.*, i.exchange_rate::text AS rate_text, i.updated_at::text AS version, s.account_id AS party_account_id
           FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id WHERE i.id = $1 AND i.legal_entity_id = $2`,
      [paramsOf(request).id, paramsOf(request).entityId]
    );
    if (invoiceResult.rows.length === 0) return reply.code(404).send(refusal('invoice_not_found', 'Invoice not found'));
    const invoice = invoiceResult.rows[0];
    if (invoice.status === 'POSTED' || invoice.status === 'PAID') {
      return reply.send({ id: invoice.id, status: invoice.status, journalId: invoice.journal_id, exchangeRate: invoice.rate_text });
    }
    // Segregation of duties (also enforced by a trigger, migration 20261207130000).
    if (invoice.created_by === request.user!.userId) {
      return reply.code(403).send(refusal('sod_own_invoice', 'Segregation of duties: you cannot approve an invoice you created'));
    }
    if (invoice.last_edited_by === request.user!.userId || invoice.edited_by_all.includes(request.user!.userId)) {
      return reply.code(403).send(refusal('sod_edited_invoice', 'Segregation of duties: you cannot approve an invoice you edited'));
    }

    // A draft saved before this was asked for on saving.
    const taxAccount = taxAccountMissing(invoice.tax_amount, invoice.tax_account_id);
    if (taxAccount) return reply.code(400).send(taxAccount);

    return refusing(reply, async () => {
      // The rate stated on the invoice, or given now by the approver; both must agree.
      const stated = invoice.rate_text !== null;
      const givenNow = given.exchangeRate !== undefined || given.exchangeRateId !== undefined;
      const rate = await documentRate(
        fastify, paramsOf(request).entityId, invoice.currency.trim(), invoice.invoice_date,
        stated && !givenNow ? { exchangeRate: invoice.rate_text, exchangeRateId: invoice.exchange_rate_id } : given, true
      );
      if (stated && givenNow && rate.rate !== invoice.rate_text) {
        throw new Refusal(400, refusal('invoice_rate_differs', `This invoice's exchange rate is ${invoice.rate_text}, not ${rate.rate}`, { rate: invoice.rate_text ?? '', given: rate.rate ?? '' }));
      }
      const docRate = rate.rate!;
      const rateId = stated && !givenNow ? invoice.exchange_rate_id : rate.rateId ?? invoice.exchange_rate_id;

      const accountColumn = kind === 'ar' ? 'revenue_account_id' : 'expense_account_id';
      const lines = (await fastify.pg.query(
        `SELECT id, line_number, ${accountColumn} AS account_id, line_total::text AS line_total, tax_amount::text AS tax_amount, project_id,
                item_id, warehouse_id, quantity::text AS quantity FROM ${table}_line WHERE invoice_id = $1 ORDER BY line_number`,
        [invoice.id]
      )).rows;
      // The income/expense side: each line's net amount, then the tax.
      const amounts: Array<{ accountId: string; txn: string; projectId?: string }> = (lines as Array<{ account_id: string; line_total: string; tax_amount: string; project_id: string | null }>).map((l) => ({
        accountId: l.account_id, txn: Money.toString(Money.sub(l.line_total, l.tax_amount)), ...(l.project_id ? { projectId: l.project_id } : {}),
      }));
      if (Money.isPositive(invoice.tax_amount)) {
        amounts.push({ accountId: invoice.tax_account_id, txn: Money.toString(invoice.tax_amount) });
      }
      const valued = invoiceFunctional(amounts, docRate);
      const party = kind === 'ar' ? { customerId: invoice.customer_id } : { supplierId: invoice.supplier_id };
      const control: PostingLine = {
        accountId: invoice.party_account_id, side: kind === 'ar' ? 'debit' : 'credit',
        txn: invoice.total_amount, func: valued.total, ...party,
      };
      // Lines selling from or buying into a warehouse: a supplier's line costs the stock its net amount in the company's currency.
      const stockLines: StockLine[] = (lines as Array<{ id: string; line_number: number; item_id: string; warehouse_id: string | null; quantity: string }>).flatMap((l, index) => (l.warehouse_id
        ? [{ id: l.id, lineNumber: l.line_number, itemId: l.item_id, warehouseId: l.warehouse_id, quantity: l.quantity, cost: Money.toString(valued.lines[index]!) }] : []));
      let others: PostingLine[] = amounts.map((a, index) => ({
        accountId: a.accountId, side: kind === 'ar' ? 'credit' : 'debit', txn: a.txn, func: valued.lines[index]!, ...party,
        ...(a.projectId ? { projectId: a.projectId } : {}),
      }));
      const matchReceipts = async () => {
        // A line matched to a goods receipt clears GRNI at the value received; the rest is price variance.
        const matched = await matchedReceipts(fastify.pg, paramsOf(request).entityId, invoice.id);
        if (matched.byLine.size > 0) {
          others = others.flatMap((line, index) => {
            const received = index < lines.length ? matched.byLine.get(lines[index].line_number) : undefined;
            if (received === undefined) return [line];
            return matchedLinePosting({
              txn: String(line.txn), func: line.func, receiptValue: received, grniAccountId: matched.grniAccountId ?? line.accountId,
              varianceAccountId: matched.varianceAccountId, supplierId: invoice.supplier_id,
            }).map((m) => (line.projectId ? { ...m, projectId: line.projectId } : m));
          });
        }
      };

      // One transaction (the request's queries share a connection), so a
      // rejected status change can't leave a posted journal behind.
      const journal = await fastify.pg.transaction(async () => {
        if (stockLines.length > 0) {
          // Held first: the same invoice posted twice at once would otherwise move its stock twice.
          const held = await fastify.pg.query(`SELECT 1 FROM ${table} WHERE id = $1 AND status = 'DRAFT' AND updated_at::text = $2 FOR UPDATE`, [invoice.id, invoice.version]);
          if (held.rows.length === 0) throw new Refusal(409, refusal('invoice_changed', `Invoice ${invoice.invoice_number} changed while it was being posted: reload it and try again`, { invoice: invoice.invoice_number }));
          await moveInvoiceStock(fastify, request as EntityRequest, kind, invoice, stockLines);
        }
        if (kind === 'ap') await matchReceipts();
        // A customer on sales hold, then the credit limit: checked with the customer locked, so two invoices posted at once can't both pass.
        let creditOverride: Record<string, unknown> | null = null;
        if (kind === 'ar') {
          const held = (await fastify.pg.query('SELECT name, sales_hold_reason FROM customer WHERE id = $1 AND sales_hold FOR UPDATE', [invoice.customer_id])).rows[0];
          if (held) {
            throw new Refusal(409, refusal('customer_sales_hold', `${held.name} is on sales hold: ${held.sales_hold_reason}`, { name: held.name, reason: held.sales_hold_reason }));
          }
          const credit = await customerCredit(fastify.pg, paramsOf(request).entityId, invoice.customer_id, { lock: true });
          const excess = credit ? creditExcess(credit, valued.total) : null;
          if (credit && excess?.over) {
            const over = { after: excess.after, over: excess.over };
            if (!given.overrideCreditLimit) {
              throw new Refusal(422, request.user!.permissions.includes(SEES_CREDIT)
                ? overLimitRefusal(credit.name, credit, Money.toString(valued.total), over) : overHiddenLimitRefusal(credit.name));
            }
            if (!request.user!.permissions.includes(OVERRIDE_PERMISSION)) {
              throw new Refusal(403, refusal('credit_override_not_allowed', 'You may not post an invoice over a customer\'s credit limit'));
            }
            creditOverride = {
              by: request.user!.userId, at: new Date().toISOString(), currency: credit.currency, limit: credit.limit, owed: credit.owed,
              invoice: Money.toString(valued.total), ...over,
            };
          }
        }
        const created = await createPostedJournal(fastify, request, {
          entityId: paramsOf(request).entityId,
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
             ${kind === 'ar' ? ', credit_override = $7' : ''}
           WHERE id = $2 AND status = 'DRAFT' AND updated_at::text = $6`,
          [created.id, invoice.id, docRate, rateId, valued.total, invoice.version,
            ...(kind === 'ar' ? [creditOverride ? JSON.stringify(creditOverride) : null] : [])]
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
    { schema: { body: ArInvoiceSchema, response: { 201: InvoiceSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => createInvoice('ar', request, reply)
  );

  fastify.put(
    '/entities/:entityId/ar-invoices/:id',
    { schema: { body: EditArInvoiceSchema, response: { 200: InvoiceSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => editInvoice('ar', request, reply)
  );

  fastify.delete(
    '/entities/:entityId/ar-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => deleteInvoice('ar', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ar-invoices/:id/post',
    { schema: { body: orEmptyBody(PostInvoiceSchema), response: { 200: InvoicePostedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ar.invoice.approve')] },
    async (request, reply) => postInvoice('ar', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-invoices',
    { schema: { body: ApInvoiceSchema, response: { 201: InvoiceSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => createInvoice('ap', request, reply)
  );

  fastify.put(
    '/entities/:entityId/ap-invoices/:id',
    { schema: { body: EditApInvoiceSchema, response: { 200: InvoiceSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => editInvoice('ap', request, reply)
  );

  fastify.delete(
    '/entities/:entityId/ap-invoices/:id',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => deleteInvoice('ap', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-invoices/:id/post',
    { schema: { body: orEmptyBody(PostInvoiceSchema), response: { 200: InvoicePostedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ap.invoice.approve')] },
    async (request, reply) => postInvoice('ap', request, reply)
  );

  // ==================== RECEIPTS AND PAYMENTS ====================
  //
  // A receipt or payment states its rate (in a foreign currency) and is posted
  // at once, with its allocations, in one transaction. Each invoice it settles
  // is relieved at that invoice's rate; the difference from the document's rate
  // is a realized FX gain or loss (document-fx.ts settle).

  async function settleDocument(kind: 'receipt' | 'payment', request: FastifyRequest, reply: FastifyReply) {
    const ar = kind === 'receipt';
    // Checked against ReceiptSchema / PaymentSchema by the route.
    const body = request.body as z.infer<typeof ReceiptSchema> & z.infer<typeof PaymentSchema>;
    if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
    if (body.cheque && body.paymentMethod !== 'CHEQUE') {
      return reply.code(400).send(refusal('cheque_needs_method', 'Cheque details go only with the cheque payment method', { method: body.paymentMethod }));
    }
    const entityId: string = paramsOf(request).entityId;
    return refusing(reply, async () => {
      const party = await settlementParty(fastify, kind, entityId, ar ? body.customerId : body.supplierId);
      const cashAccount = await settlementCashAccount(fastify, entityId, body.cashAccountId, body.currency);
      const result = await fastify.pg.transaction(async () => recordSettlement(fastify, request, {
        kind, entityId, party, cashAccount,
        number: ar ? body.receiptNumber : body.paymentNumber,
        date: ar ? body.receiptDate : body.paymentDate,
        currency: body.currency,
        amount: String(body.amount),
        paymentMethod: body.paymentMethod,
        reference: body.reference || null,
        cheque: body.cheque ? { number: body.cheque.number, bank: body.cheque.bank || null, dueDate: body.cheque.dueDate ?? null } : null,
        allocations: (body.allocations || []).map((a: { invoiceId: string; amount: string }) => ({ invoiceId: a.invoiceId, amount: String(a.amount) })),
        idempotencyKey: body.idempotencyKey,
        rate: body,
      }));
      reply.code(201).send(result);
    });
  }

  fastify.post(
    '/entities/:entityId/ar-receipts',
    { schema: { body: ReceiptSchema, response: { 200: SettlementSavedOut, 201: SettlementSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ar.receipt.create')] },
    async (request, reply) => settleDocument('receipt', request, reply)
  );

  fastify.post(
    '/entities/:entityId/ap-payments',
    { schema: { body: PaymentSchema, response: { 200: SettlementSavedOut, 201: SettlementSavedOut, ...DocumentRefused } }, preHandler: [requireEntityContext, requirePermission('ap.payment.create')] },
    async (request, reply) => settleDocument('payment', request, reply)
  );

  const arApReconciliationQuery = z.object({ asOfDate: dateSchema.optional() });
  fastify.get(
    '/entities/:entityId/ar-ap-reconciliation',
    { schema: { querystring: arApReconciliationQuery, response: { 200: ArApReconciliationOut } }, preHandler: [requireEntityContext, requirePermission('accounting.reconcile')] },
    async (request) => {
      const { asOfDate } = parseRequest(arApReconciliationQuery, request.query ?? {});
      return reconcileReceivablesAndPayables(fastify.pg, paramsOf(request).entityId, asOfDate ?? businessToday());
    }
  );
}
