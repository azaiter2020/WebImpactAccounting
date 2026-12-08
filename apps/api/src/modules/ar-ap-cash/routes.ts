import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { parseRequest } from '../../utils/request-validation.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amountSchema = z.number().positive();

const CustomerSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  taxId: z.string().max(100).optional(),
  email: z.string().email().optional(),
  phone: z.string().max(50).optional(),
  currency: z.string().length(3).toUpperCase().optional(),
  paymentTermDays: z.number().int().min(0).default(0),
  creditLimit: z.number().min(0).default(0),
  accountId: z.string().uuid().optional(),
});

const SupplierSchema = CustomerSchema.extend({
  withholdingTaxRate: z.number().min(0).max(100).default(0),
});

const CashAccountSchema = z.object({
  code: z.string().min(1).max(50),
  name: z.string().min(1).max(255),
  accountType: z.enum(['CASH', 'BANK']),
  currency: z.string().length(3).toUpperCase(),
  glAccountId: z.string().uuid(),
  bankName: z.string().max(255).optional(),
  iban: z.string().max(100).optional(),
});

const InvoiceLineSchema = z.object({
  description: z.string().optional(),
  quantity: z.number().positive().default(1),
  unitPrice: z.number().min(0),
  taxCodeId: z.string().uuid().optional(),
  taxAmount: z.number().min(0).default(0),
  accountId: z.string().uuid(),
});

const ArInvoiceSchema = z.object({
  customerId: z.string().uuid(),
  invoiceNumber: z.string().min(1).max(100),
  invoiceDate: dateSchema,
  dueDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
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
  lines: z.array(InvoiceLineSchema).min(1),
  apAccountId: z.string().uuid(),
  taxAccountId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

const ReceiptSchema = z.object({
  customerId: z.string().uuid(),
  receiptNumber: z.string().min(1).max(100),
  receiptDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: z.number().positive(),
  })).default([]),
  idempotencyKey: z.string().min(1).max(255),
});

const PaymentSchema = z.object({
  supplierId: z.string().uuid(),
  paymentNumber: z.string().min(1).max(100),
  paymentDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  amount: amountSchema,
  paymentMethod: z.string().min(1).max(50),
  cashAccountId: z.string().uuid(),
  reference: z.string().max(255).optional(),
  allocations: z.array(z.object({
    invoiceId: z.string().uuid(),
    amount: z.number().positive(),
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
  reply.code(400).send({ error: `Not a currency this company uses: ${notInUse.join(', ')}` });
  return true;
}

async function createPostedJournal(
  fastify: FastifyInstance,
  request: any,
  params: {
    entityId: string;
    accountingDate: string;
    transactionCurrency: string;
    description: string;
    idempotencyKey: string;
    source: string;
    documentReference: Record<string, unknown>;
    lines: Array<{ accountId: string; debit: MoneyInput; credit: MoneyInput; customerId?: string; supplierId?: string }>;
  }
) {
  const existing = await fastify.pg.query(
    'SELECT id, journal_number, status FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2',
    [params.entityId, params.idempotencyKey]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  const entity = await fastify.pg.query(
    'SELECT base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [params.entityId, request.tenantContext.tenantId]
  );
  if (entity.rows.length === 0) throw new Error('Legal entity not found');

  const period = await fastify.pg.query(
    `SELECT p.id FROM period p
     JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [params.entityId, params.accountingDate]
  );
  if (period.rows.length === 0) throw new Error('No fiscal period covers the accounting date');

  const journalNumber = `${params.source}-${Date.now()}`;
  return fastify.pg.transaction(async (client) => {
    // Round each line to storage precision first, so the check sees exactly what is stored.
    const lines = params.lines.map((line) => ({
      ...line,
      debit: Money.round(line.debit),
      credit: Money.round(line.credit),
    }));
    if (!Money.eq(Money.sum(lines.map((l) => l.debit)), Money.sum(lines.map((l) => l.credit)))) {
      throw new Error('Journal is unbalanced');
    }

    const header = await client.query(
      `INSERT INTO journal_header (
        tenant_id, legal_entity_id, journal_number, source, document_reference,
        accounting_date, document_date, period_id, transaction_currency, exchange_rate,
        functional_currency, description, status, idempotency_key, created_by,
        posted_by, posted_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$6,$7,$8,1,$9,$10,'POSTED',$11,$12,$12,NOW()
      ) RETURNING id, journal_number, status`,
      [
        request.tenantContext.tenantId,
        params.entityId,
        journalNumber,
        params.source,
        JSON.stringify(params.documentReference),
        params.accountingDate,
        period.rows[0].id,
        params.transactionCurrency,
        entity.rows[0].base_currency,
        params.description,
        params.idempotencyKey,
        request.tenantContext.userId,
      ]
    );

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      await client.query(
        `INSERT INTO journal_line (
          journal_id, line_number, account_id, debit_txn, credit_txn,
          debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10)`,
        [
          header.rows[0].id,
          index + 1,
          line.accountId,
          Money.isZero(line.debit) ? null : Money.toString(line.debit),
          Money.isZero(line.credit) ? null : Money.toString(line.credit),
          Money.toString(line.debit),
          Money.toString(line.credit),
          params.transactionCurrency,
          line.customerId || null,
          line.supplierId || null,
        ]
      );
    }
    return header.rows[0];
  });
}

export async function arApCashRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  fastify.post(
    '/entities/:entityId/customers',
    { preHandler: [requireEntityContext, requirePermission('ar.customer.create')] },
    async (request, reply) => {
      const body = parseRequest(CustomerSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const result = await fastify.pg.query(
        `INSERT INTO customer (
          tenant_id, legal_entity_id, code, name, name_ar, tax_id, email, phone,
          currency, payment_term_days, credit_limit, account_id, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)
        RETURNING id, code, name, is_active, created_at`,
        [
          request.tenantContext!.tenantId, request.params.entityId, body.code, body.name,
          body.nameAr || null, body.taxId || null, body.email || null, body.phone || null,
          body.currency || null, body.paymentTermDays, body.creditLimit, body.accountId || null,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/customers',
    { preHandler: [requireEntityContext, requirePermission('ar.customer.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        'SELECT id, code, name, name_ar, email, phone, currency, payment_term_days, credit_limit, is_active FROM customer WHERE legal_entity_id = $1 ORDER BY name',
        [request.params.entityId]
      );
      return { customers: result.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/suppliers',
    { preHandler: [requireEntityContext, requirePermission('ap.supplier.create')] },
    async (request, reply) => {
      const body = parseRequest(SupplierSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const result = await fastify.pg.query(
        `INSERT INTO supplier (
          tenant_id, legal_entity_id, code, name, name_ar, tax_id, email, phone,
          currency, payment_term_days, withholding_tax_rate, account_id, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)
        RETURNING id, code, name, is_active, created_at`,
        [
          request.tenantContext!.tenantId, request.params.entityId, body.code, body.name,
          body.nameAr || null, body.taxId || null, body.email || null, body.phone || null,
          body.currency || null, body.paymentTermDays, body.withholdingTaxRate, body.accountId || null,
        ]
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.get(
    '/entities/:entityId/suppliers',
    { preHandler: [requireEntityContext, requirePermission('ap.supplier.read')] },
    async (request) => {
      const result = await fastify.pg.query(
        'SELECT id, code, name, name_ar, email, phone, currency, payment_term_days, withholding_tax_rate, is_active FROM supplier WHERE legal_entity_id = $1 ORDER BY name',
        [request.params.entityId]
      );
      return { suppliers: result.rows };
    }
  );

  fastify.post(
    '/entities/:entityId/cash-accounts',
    { preHandler: [requireEntityContext, requirePermission('cash.account.manage')] },
    async (request, reply) => {
      const body = parseRequest(CashAccountSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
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
      );
      reply.code(201).send(result.rows[0]);
    }
  );

  fastify.post(
    '/entities/:entityId/ar-invoices',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.create')] },
    async (request, reply) => {
      const body = parseRequest(ArInvoiceSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);

      const invoice = await fastify.pg.transaction(async (client) => {
        const existing = await client.query(
          'SELECT id, invoice_number, status FROM ar_invoice WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];

        const header = await client.query(
          `INSERT INTO ar_invoice (
            tenant_id, legal_entity_id, customer_id, invoice_number, invoice_date, due_date,
            currency, subtotal, tax_amount, total_amount, status, tax_account_id, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'DRAFT',$11,$12,$13)
          RETURNING id, invoice_number, status`,
          [
            request.tenantContext!.tenantId, request.params.entityId, body.customerId,
            body.invoiceNumber, body.invoiceDate, body.dueDate, body.currency,
            Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total), body.taxAccountId || null,
            body.idempotencyKey, request.tenantContext!.userId,
          ]
        );
        for (let index = 0; index < body.lines.length; index++) {
          const line = body.lines[index]!;
          await client.query(
            `INSERT INTO ar_invoice_line (
              invoice_id, line_number, description, quantity, unit_price,
              tax_code_id, tax_amount, line_total, revenue_account_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              header.rows[0].id, index + 1, line.description || null, line.quantity,
              line.unitPrice, line.taxCodeId || null, Money.toString(lineAmounts[index]!.tax),
              Money.toString(lineAmounts[index]!.total), line.accountId,
            ]
          );
        }
        return header.rows[0];
      });
      reply.code(201).send(invoice);
    }
  );

  fastify.post(
    '/entities/:entityId/ar-invoices/:id/post',
    { preHandler: [requireEntityContext, requirePermission('ar.invoice.approve')] },
    async (request, reply) => {
      const invoiceResult = await fastify.pg.query(
        `SELECT i.*, c.account_id AS customer_account_id
         FROM ar_invoice i JOIN customer c ON c.id = i.customer_id
         WHERE i.id = $1 AND i.legal_entity_id = $2`,
        [request.params.id, request.params.entityId]
      );
      if (invoiceResult.rows.length === 0) return reply.code(404).send({ error: 'Invoice not found' });
      const invoice = invoiceResult.rows[0];
      if (invoice.status === 'POSTED') return reply.send({ id: invoice.id, status: invoice.status, journalId: invoice.journal_id });
      // Segregation of duties (also enforced by a trigger, migration 20261207130000).
      if (invoice.created_by === request.user.userId) {
        return reply.code(403).send({ error: 'Segregation of duties: you cannot approve an invoice you created' });
      }

      const lines = await fastify.pg.query(
        'SELECT revenue_account_id, line_total, tax_amount FROM ar_invoice_line WHERE invoice_id = $1',
        [invoice.id]
      );
      const journalLines: Array<{ accountId: string; debit: MoneyInput; credit: MoneyInput; customerId: string }> = [
        {
          accountId: invoice.customer_account_id,
          debit: Money.of(invoice.total_amount),
          credit: 0,
          customerId: invoice.customer_id,
        },
      ];
      for (const line of lines.rows) {
        journalLines.push({ accountId: line.revenue_account_id, debit: 0, credit: Money.sub(line.line_total, line.tax_amount), customerId: invoice.customer_id });
      }
      if (Money.isPositive(invoice.tax_amount) && invoice.tax_account_id) {
        journalLines.push({
          accountId: invoice.tax_account_id,
          debit: 0,
          credit: Money.of(invoice.tax_amount),
          customerId: invoice.customer_id,
        });
      } else if (Money.isPositive(invoice.tax_amount) && lines.rows.length > 0) {
        journalLines.push({
          accountId: lines.rows[0].revenue_account_id,
          debit: 0,
          credit: Money.of(invoice.tax_amount),
          customerId: invoice.customer_id,
        });
      }

      // One transaction (the request's queries share a connection), so a
      // rejected status change can't leave a posted journal behind.
      const journal = await fastify.pg.transaction(async () => {
        const created = await createPostedJournal(fastify, request, {
          entityId: request.params.entityId,
          accountingDate: invoice.invoice_date,
          transactionCurrency: invoice.currency,
          description: `Customer invoice ${invoice.invoice_number}`,
          idempotencyKey: `ar-invoice-post:${invoice.id}`,
          source: 'AR_INVOICE',
          documentReference: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
          lines: journalLines,
        });

        await fastify.pg.query(
          "UPDATE ar_invoice SET status = 'POSTED', journal_id = $1, updated_at = NOW() WHERE id = $2",
          [created.id, invoice.id]
        );
        return created;
      });
      reply.send({ id: invoice.id, status: 'POSTED', journalId: journal.id });
    }
  );

  fastify.post(
    '/entities/:entityId/ap-invoices',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.create')] },
    async (request, reply) => {
      const body = parseRequest(ApInvoiceSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);
      const invoice = await fastify.pg.transaction(async (client) => {
        const existing = await client.query(
          'SELECT id, invoice_number, status FROM ap_invoice WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];
        const header = await client.query(
          `INSERT INTO ap_invoice (
            tenant_id, legal_entity_id, supplier_id, invoice_number, supplier_reference,
            invoice_date, due_date, currency, subtotal, tax_amount, total_amount,
            status, tax_account_id, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12,$13,$14)
          RETURNING id, invoice_number, status`,
          [
            request.tenantContext!.tenantId, request.params.entityId, body.supplierId,
            body.invoiceNumber, body.supplierReference || null, body.invoiceDate, body.dueDate,
            body.currency, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total),
            body.taxAccountId || null,
            body.idempotencyKey, request.tenantContext!.userId,
          ]
        );
        for (let index = 0; index < body.lines.length; index++) {
          const line = body.lines[index]!;
          await client.query(
            `INSERT INTO ap_invoice_line (
              invoice_id, line_number, description, quantity, unit_price,
              tax_code_id, tax_amount, line_total, expense_account_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              header.rows[0].id, index + 1, line.description || null, line.quantity,
              line.unitPrice, line.taxCodeId || null, Money.toString(lineAmounts[index]!.tax),
              Money.toString(lineAmounts[index]!.total), line.accountId,
            ]
          );
        }
        return header.rows[0];
      });
      reply.code(201).send(invoice);
    }
  );

  fastify.post(
    '/entities/:entityId/ap-invoices/:id/post',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.approve')] },
    async (request, reply) => {
      const invoiceResult = await fastify.pg.query(
        `SELECT i.*, s.account_id AS supplier_account_id
         FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id
         WHERE i.id = $1 AND i.legal_entity_id = $2`,
        [request.params.id, request.params.entityId]
      );
      if (invoiceResult.rows.length === 0) return reply.code(404).send({ error: 'Invoice not found' });
      const invoice = invoiceResult.rows[0];
      if (invoice.status === 'POSTED') return reply.send({ id: invoice.id, status: invoice.status, journalId: invoice.journal_id });
      // Segregation of duties (also enforced by a trigger, migration 20261207130000).
      if (invoice.created_by === request.user.userId) {
        return reply.code(403).send({ error: 'Segregation of duties: you cannot approve an invoice you created' });
      }
      const lines = await fastify.pg.query(
        'SELECT expense_account_id, line_total, tax_amount FROM ap_invoice_line WHERE invoice_id = $1',
        [invoice.id]
      );
      const journalLines: Array<{ accountId: string; debit: MoneyInput; credit: MoneyInput; supplierId: string }> = [];
      for (const line of lines.rows) {
        journalLines.push({ accountId: line.expense_account_id, debit: Money.sub(line.line_total, line.tax_amount), credit: 0, supplierId: invoice.supplier_id });
      }
      if (Money.isPositive(invoice.tax_amount) && invoice.tax_account_id) {
        journalLines.push({
          accountId: invoice.tax_account_id,
          debit: Money.of(invoice.tax_amount),
          credit: 0,
          supplierId: invoice.supplier_id,
        });
      } else if (Money.isPositive(invoice.tax_amount) && lines.rows.length > 0) {
        journalLines.push({
          accountId: lines.rows[0].expense_account_id,
          debit: Money.of(invoice.tax_amount),
          credit: 0,
          supplierId: invoice.supplier_id,
        });
      }
      journalLines.push({ accountId: invoice.supplier_account_id, debit: 0, credit: Money.of(invoice.total_amount), supplierId: invoice.supplier_id });
      // One transaction (the request's queries share a connection), so a
      // rejected status change can't leave a posted journal behind.
      const journal = await fastify.pg.transaction(async () => {
        const created = await createPostedJournal(fastify, request, {
          entityId: request.params.entityId,
          accountingDate: invoice.invoice_date,
          transactionCurrency: invoice.currency,
          description: `Supplier invoice ${invoice.invoice_number}`,
          idempotencyKey: `ap-invoice-post:${invoice.id}`,
          source: 'AP_INVOICE',
          documentReference: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
          lines: journalLines,
        });
        await fastify.pg.query(
          "UPDATE ap_invoice SET status = 'POSTED', journal_id = $1, updated_at = NOW() WHERE id = $2",
          [created.id, invoice.id]
        );
        return created;
      });
      reply.send({ id: invoice.id, status: 'POSTED', journalId: journal.id });
    }
  );

  fastify.post(
    '/entities/:entityId/ar-receipts',
    { preHandler: [requireEntityContext, requirePermission('ar.receipt.create')] },
    async (request, reply) => {
      const body = parseRequest(ReceiptSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const allocations = body.allocations || [];
      const allocationTotal = Money.sum(allocations.map((allocation) => Money.round(allocation.amount)));
      const amount = Money.round(body.amount);
      if (Money.gt(allocationTotal, amount)) {
        return reply.code(400).send({ error: 'Allocation total exceeds receipt amount' });
      }

      const customer = await fastify.pg.query(
        'SELECT id, account_id FROM customer WHERE id = $1 AND legal_entity_id = $2',
        [body.customerId, request.params.entityId]
      );
      if (customer.rows.length === 0) return reply.code(404).send({ error: 'Customer not found' });
      if (!customer.rows[0].account_id) return reply.code(400).send({ error: 'Customer has no receivable account' });

      const cashAccount = await fastify.pg.query(
        'SELECT gl_account_id FROM cash_account WHERE id = $1 AND legal_entity_id = $2',
        [body.cashAccountId, request.params.entityId]
      );
      if (cashAccount.rows.length === 0) return reply.code(404).send({ error: 'Cash account not found' });

      const receipt = await fastify.pg.transaction(async (client) => {
        const existing = await client.query(
          'SELECT id, receipt_number, status FROM ar_receipt WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];

        const header = await client.query(
          `INSERT INTO ar_receipt (
            tenant_id, legal_entity_id, customer_id, receipt_number, receipt_date, currency,
            amount, unapplied_amount, payment_method, reference, status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POSTED',$11,$12)
          RETURNING id, receipt_number, status`,
          [
            request.tenantContext!.tenantId, request.params.entityId, body.customerId,
            body.receiptNumber, body.receiptDate, body.currency, Money.toString(amount),
            Money.toString(Money.sub(amount, allocationTotal)), body.paymentMethod, body.reference || null,
            body.idempotencyKey, request.tenantContext!.userId,
          ]
        );

        for (const allocation of allocations) {
          const invoice = await client.query(
            `SELECT id, total_amount, paid_amount FROM ar_invoice
             WHERE id = $1 AND customer_id = $2 AND legal_entity_id = $3`,
            [allocation.invoiceId, body.customerId, request.params.entityId]
          );
          if (invoice.rows.length === 0) throw new Error('Receivable invoice not found');
          const openAmount = Money.sub(invoice.rows[0].total_amount, invoice.rows[0].paid_amount);
          const allocated = Money.round(allocation.amount);
          if (Money.gt(allocated, openAmount)) throw new Error('Receipt allocation exceeds open invoice amount');
          await client.query(
            'INSERT INTO ar_receipt_allocation (receipt_id, invoice_id, amount, created_by) VALUES ($1,$2,$3,$4)',
            [header.rows[0].id, allocation.invoiceId, Money.toString(allocated), request.tenantContext!.userId]
          );
          await client.query(
            'UPDATE ar_invoice SET paid_amount = paid_amount + $1, status = CASE WHEN paid_amount + $1 >= total_amount THEN $$PAID$$ ELSE $$POSTED$$ END, updated_at = NOW() WHERE id = $2',
            [Money.toString(allocated), allocation.invoiceId]
          );
        }
        return header.rows[0];
      });

      const journal = await createPostedJournal(fastify, request, {
        entityId: request.params.entityId,
        accountingDate: body.receiptDate,
        transactionCurrency: body.currency,
        description: `Customer receipt ${body.receiptNumber}`,
        idempotencyKey: `ar-receipt-post:${receipt.id}`,
        source: 'AR_RECEIPT',
        documentReference: { receiptId: receipt.id, receiptNumber: body.receiptNumber },
        lines: [
          { accountId: cashAccount.rows[0].gl_account_id, debit: amount, credit: 0 },
          { accountId: customer.rows[0].account_id, debit: 0, credit: amount, customerId: body.customerId! },
        ],
      });
      await fastify.pg.query('UPDATE ar_receipt SET journal_id = $1 WHERE id = $2', [journal.id, receipt.id]);
      reply.code(201).send({ id: receipt.id, status: receipt.status, journalId: journal.id });
    }
  );

  fastify.post(
    '/entities/:entityId/ap-payments',
    { preHandler: [requireEntityContext, requirePermission('ap.payment.create')] },
    async (request, reply) => {
      const body = parseRequest(PaymentSchema, request.body);
      if (await refuseCurrencyNotInUse(fastify, request, reply, [body.currency])) return;
      const allocations = body.allocations || [];
      const allocationTotal = Money.sum(allocations.map((allocation) => Money.round(allocation.amount)));
      const amount = Money.round(body.amount);
      if (Money.gt(allocationTotal, amount)) {
        return reply.code(400).send({ error: 'Allocation total exceeds payment amount' });
      }

      const supplier = await fastify.pg.query(
        'SELECT id, account_id FROM supplier WHERE id = $1 AND legal_entity_id = $2',
        [body.supplierId, request.params.entityId]
      );
      if (supplier.rows.length === 0) return reply.code(404).send({ error: 'Supplier not found' });
      if (!supplier.rows[0].account_id) return reply.code(400).send({ error: 'Supplier has no payable account' });

      const cashAccount = await fastify.pg.query(
        'SELECT gl_account_id FROM cash_account WHERE id = $1 AND legal_entity_id = $2',
        [body.cashAccountId, request.params.entityId]
      );
      if (cashAccount.rows.length === 0) return reply.code(404).send({ error: 'Cash account not found' });

      const payment = await fastify.pg.transaction(async (client) => {
        const existing = await client.query(
          'SELECT id, payment_number, status FROM ap_payment WHERE legal_entity_id = $1 AND idempotency_key = $2',
          [request.params.entityId, body.idempotencyKey]
        );
        if (existing.rows.length > 0) return existing.rows[0];

        const header = await client.query(
          `INSERT INTO ap_payment (
            tenant_id, legal_entity_id, supplier_id, payment_number, payment_date, currency,
            amount, unapplied_amount, payment_method, reference, status, idempotency_key, created_by
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POSTED',$11,$12)
          RETURNING id, payment_number, status`,
          [
            request.tenantContext!.tenantId, request.params.entityId, body.supplierId,
            body.paymentNumber, body.paymentDate, body.currency, Money.toString(amount),
            Money.toString(Money.sub(amount, allocationTotal)), body.paymentMethod, body.reference || null,
            body.idempotencyKey, request.tenantContext!.userId,
          ]
        );
        for (const allocation of allocations) {
          const invoice = await client.query(
            `SELECT id, total_amount, paid_amount FROM ap_invoice
             WHERE id = $1 AND supplier_id = $2 AND legal_entity_id = $3`,
            [allocation.invoiceId, body.supplierId, request.params.entityId]
          );
          if (invoice.rows.length === 0) throw new Error('Payable invoice not found');
          const openAmount = Money.sub(invoice.rows[0].total_amount, invoice.rows[0].paid_amount);
          const allocated = Money.round(allocation.amount);
          if (Money.gt(allocated, openAmount)) throw new Error('Payment allocation exceeds open invoice amount');
          await client.query(
            'INSERT INTO ap_payment_allocation (payment_id, invoice_id, amount, created_by) VALUES ($1,$2,$3,$4)',
            [header.rows[0].id, allocation.invoiceId, Money.toString(allocated), request.tenantContext!.userId]
          );
          await client.query(
            'UPDATE ap_invoice SET paid_amount = paid_amount + $1, status = CASE WHEN paid_amount + $1 >= total_amount THEN $$PAID$$ ELSE $$POSTED$$ END, updated_at = NOW() WHERE id = $2',
            [Money.toString(allocated), allocation.invoiceId]
          );
        }
        return header.rows[0];
      });

      const journal = await createPostedJournal(fastify, request, {
        entityId: request.params.entityId,
        accountingDate: body.paymentDate,
        transactionCurrency: body.currency,
        description: `Supplier payment ${body.paymentNumber}`,
        idempotencyKey: `ap-payment-post:${payment.id}`,
        source: 'AP_PAYMENT',
        documentReference: { paymentId: payment.id, paymentNumber: body.paymentNumber },
        lines: [
          { accountId: supplier.rows[0].account_id, debit: amount, credit: 0, supplierId: body.supplierId! },
          { accountId: cashAccount.rows[0].gl_account_id, debit: 0, credit: amount },
        ],
      });
      await fastify.pg.query('UPDATE ap_payment SET journal_id = $1 WHERE id = $2', [journal.id, payment.id]);
      reply.code(201).send({ id: payment.id, status: payment.status, journalId: journal.id });
    }
  );

  fastify.get(
    '/entities/:entityId/ar-ap-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('accounting.reconcile')] },
    async (request) => {
      const asOfDate = request.query.asOfDate || new Date().toISOString().slice(0, 10);
      const [ar, ap] = await Promise.all([
        fastify.pg.query(
          `SELECT COUNT(*) AS invoice_count,
                  COALESCE(SUM(total_amount - paid_amount),0) AS open_balance
           FROM ar_invoice
           WHERE legal_entity_id = $1 AND status = 'POSTED' AND invoice_date <= $2::date`,
          [request.params.entityId, asOfDate]
        ),
        fastify.pg.query(
          `SELECT COUNT(*) AS invoice_count,
                  COALESCE(SUM(total_amount - paid_amount),0) AS open_balance
           FROM ap_invoice
           WHERE legal_entity_id = $1 AND status = 'POSTED' AND invoice_date <= $2::date`,
          [request.params.entityId, asOfDate]
        ),
      ]);
      return {
        asOfDate,
        ar: { invoiceCount: Number(ar.rows[0].invoice_count), openBalance: ar.rows[0].open_balance },
        ap: { invoiceCount: Number(ap.rows[0].invoice_count), openBalance: ap.rows[0].open_balance },
      };
    }
  );
}
