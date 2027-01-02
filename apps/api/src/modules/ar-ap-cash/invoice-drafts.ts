/**
 * Customer and supplier invoices as drafts: what one is (the shape the invoice form sends), the
 * checks it must pass, and saving a new one. Used by the invoice routes (routes.ts) and by
 * recurring invoices (recurring-invoices.ts), so an invoice made from a template passes exactly
 * the checks of one typed in. Problems are thrown as Refusal (status and body).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { decimal, rateDecimal } from '../../utils/decimal.js';
import { refusal } from '../../utils/refusal.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { foreignRecordProblem, taxCodeDateProblem, type CompanyReference } from '../../services/company-records.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { Refusal, documentRate } from './document-posting.js';
import { goodsReceiptProblem, lockReceipts } from './goods-receipt-matching.js';
import { stockLineProblem } from './invoice-stock.js';
import { lockSalesOrderLines } from './sales-order-invoicing.js';
import { takeSeriesNumber } from './document-series.js';
import { isoDate } from '../../utils/request-validation.js';
import type { Queryable as Client } from '../../plugins/queryable.js';

const dateSchema = isoDate;

/** A foreign-currency document's rate: typed, or a recorded rate (exchange_rate.id), or both if they agree. */
export const RateFields = {
  exchangeRate: rateDecimal().optional(),
  exchangeRateId: z.string().uuid().optional(),
};

export const InvoiceLineSchema = z.object({
  description: z.string().optional(),
  quantity: decimal('positive', 6).default('1'),
  unitPrice: decimal('nonnegative'),
  /** Customer invoice lines only: an amount off quantity x unit price, before tax (never more than that). */
  discountAmount: decimal('nonnegative').optional(),
  taxCodeId: z.string().uuid().optional(),
  taxAmount: decimal('nonnegative').default('0'),
  accountId: z.string().uuid(),
  /** A supplier invoice line: the goods receipt it invoices, in full (its account is then goods received not invoiced). */
  goodsReceiptId: z.string().uuid().optional(),
  /** A customer invoice line: the sales order line it bills (see sales-order-invoicing.ts). */
  salesOrderLineId: z.string().uuid().optional(),
  /** The company's project the line is income or cost of; posting carries it onto the journal line. */
  projectId: z.string().uuid().optional(),
  /** The company's item the line sells or buys (for sales and purchases by item). A line billing a sales order line or goods receipt takes that item. */
  itemId: z.string().uuid().optional(),
  /** The warehouse the line's stock item leaves (customer) or enters (supplier) when the invoice is posted; none: no stock moves (invoice-stock.ts). */
  warehouseId: z.string().uuid().optional(),
});

export const ArInvoiceSchema = z.object({
  customerId: z.string().uuid(),
  /** Left empty: the next number of the company's customer invoice series (document-series.ts). */
  invoiceNumber: z.string().trim().max(100).default(''),
  invoiceDate: dateSchema,
  dueDate: dateSchema,
  currency: z.string().length(3).toUpperCase(),
  ...RateFields,
  lines: z.array(InvoiceLineSchema).min(1),
  arAccountId: z.string().uuid(),
  taxAccountId: z.string().uuid().optional(),
  idempotencyKey: z.string().min(1).max(255),
});

export const ApInvoiceSchema = z.object({
  supplierId: z.string().uuid(),
  invoiceNumber: z.string().trim().max(100).default(''),
  supplierReference: z.string().trim().max(255).optional(),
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
export const EditArInvoiceSchema = ArInvoiceSchema.omit({ idempotencyKey: true });
export const EditApInvoiceSchema = ApInvoiceSchema.omit({ idempotencyKey: true });

export type InvoiceKind = 'ar' | 'ap';
export type InvoiceLine = z.infer<typeof InvoiceLineSchema>;
/** A draft of either kind: the customer's or the supplier's fields, as sent. */
export type InvoiceDraft = z.infer<typeof EditArInvoiceSchema> & z.infer<typeof EditApInvoiceSchema>;

/**
 * Invoice totals in exact decimal arithmetic. Each line's net amount
 * (quantity x unit price, less any discount) and tax are rounded to storage precision first, so
 * the header totals equal the sum of the stored line totals to the last digit.
 */
export function invoiceTotals(lines: Array<{ quantity: MoneyInput; unitPrice: MoneyInput; discountAmount?: MoneyInput | undefined; taxAmount: MoneyInput }>) {
  const lineAmounts = lines.map((line) => {
    const gross = Money.round(Money.mul(line.quantity, line.unitPrice));
    const discount = Money.round(line.discountAmount ?? '0');
    const net = Money.sub(gross, discount);
    const tax = Money.round(line.taxAmount);
    return { gross, discount, net, tax, total: Money.add(net, tax) };
  });
  const subtotal = Money.sum(lineAmounts.map((l) => l.net));
  const taxAmount = Money.sum(lineAmounts.map((l) => l.tax));
  return { lineAmounts, subtotal, taxAmount, total: Money.add(subtotal, taxAmount) };
}

/** Tax without an account to post it to; it would otherwise count as income or expense. */
export const taxAccountMissing = (taxAmount: MoneyInput, taxAccountId: string | null | undefined) =>
  Money.isPositive(taxAmount) && !taxAccountId ? refusal('invoice_tax_account_missing', 'Choose the tax account for the tax amounts') : null;

/**
 * Throws Refusal when the draft can't be saved: a currency the company does not use, a customer or
 * supplier missing (404) or inactive, an account or tax code not the company's or a tax code not
 * in effect on the invoice date, a line naming a goods receipt or sales order line it can't.
 */
/** The refusal for a supplier's own invoice number already on another of its invoices. */
const referenceUsed = (reference: string, number?: string) =>
  refusal('ap_invoice_reference_used', `The supplier's invoice ${reference} is already entered${number ? ` as ${number}` : ''}`, { reference, number: number ?? '' });

/** The unique index on a supplier's own invoice numbers refused a second one (two saves at once). */
export function duplicateReferenceRefusal(error: unknown, reference: string | undefined): Refusal | null {
  const failure = error as { code?: string; constraint?: string } | null;
  return failure?.code === '23505' && failure.constraint === 'ap_invoice_supplier_reference_once' ? new Refusal(409, referenceUsed(reference ?? '')) : null;
}

/**
 * Whether a draft (`exceptId`: the invoice being changed) can be saved. A supplier invoice whose
 * supplier's own number is already on another invoice from the same supplier is refused.
 */
export async function checkInvoiceDraft(fastify: FastifyInstance, kind: InvoiceKind, tenantId: string, entityId: string, body: InvoiceDraft, exceptId?: string): Promise<void> {
  const notInUse = await currenciesNotInUse(fastify.pg, tenantId, [body.currency]);
  if (notInUse.length > 0) throw new Refusal(400, refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));

  const partyId = kind === 'ar' ? body.customerId : body.supplierId;
  const party = (await fastify.pg.query(
    `SELECT name, is_active FROM ${kind === 'ar' ? 'customer' : 'supplier'} WHERE id = $1 AND legal_entity_id = $2`, [partyId, entityId]
  )).rows[0];
  if (!party) throw new Refusal(404, refusal(`${kind === 'ar' ? 'customer' : 'supplier'}_not_found`, kind === 'ar' ? 'Customer not found' : 'Supplier not found'));
  if (!party.is_active) throw new Refusal(400, refusal('party_inactive', `${party.name} is inactive`, { name: party.name }));
  const reference = kind === 'ap' ? body.supplierReference?.trim() : '';
  if (reference) {
    const other = (await fastify.pg.query(
      `SELECT invoice_number FROM ap_invoice WHERE legal_entity_id = $1 AND supplier_id = $2 AND lower(btrim(supplier_reference)) = lower($3)
         AND ($4::uuid IS NULL OR id <> $4) LIMIT 1`,
      [entityId, body.supplierId, reference, exceptId ?? null]
    )).rows[0];
    if (other) throw new Refusal(409, referenceUsed(reference, other.invoice_number));
  }

  const records = await foreignRecordProblem(fastify.pg, entityId, [
    ['account', kind === 'ar' ? body.arAccountId : body.apAccountId],
    ['account', body.taxAccountId],
    ...body.lines.flatMap((line): CompanyReference[] => [['account', line.accountId], ['taxCode', line.taxCodeId], ['project', line.projectId], ['item', line.itemId]]),
  ]) ?? await taxCodeDateProblem(fastify.pg, entityId, body.lines.map((line) => line.taxCodeId), body.invoiceDate);
  if (records) throw new Refusal(400, records as unknown as Record<string, unknown>);

  const lines = body.lines;
  const discount = discountProblem(kind, lines);
  if (discount) throw new Refusal(400, discount as unknown as Record<string, unknown>);
  const taxAccount = taxAccountMissing(invoiceTotals(lines).taxAmount, body.taxAccountId);
  if (taxAccount) throw new Refusal(400, taxAccount as unknown as Record<string, unknown>);
  const linked = kind === 'ar'
    ? (lines.some((l) => l.goodsReceiptId) ? refusal('goods_receipt_supplier_only', 'Only a supplier invoice line can name a goods receipt') : null)
    : lines.some((l) => l.salesOrderLineId)
      ? refusal('sales_order_customer_only', 'Only a customer invoice line can name a sales order line')
      : await goodsReceiptProblem(fastify.pg, entityId, lines, body.supplierId);
  if (linked) throw new Refusal(400, linked as unknown as Record<string, unknown>);
  const itemProblem = await lineItemProblem(fastify.pg, kind, lines);
  if (itemProblem) throw new Refusal(400, itemProblem as unknown as Record<string, unknown>);
  const stockProblem = await stockLineProblem(fastify.pg, kind, entityId, lines);
  if (stockProblem) throw new Refusal(400, stockProblem as unknown as Record<string, unknown>);
}

/** A discount only on a customer invoice line, and never more than the line's quantity x unit price. */
export function discountProblem(kind: InvoiceKind, lines: Array<Pick<InvoiceLine, 'quantity' | 'unitPrice' | 'discountAmount'>>) {
  const index = lines.findIndex((l) => l.discountAmount !== undefined && Money.isPositive(l.discountAmount));
  if (index < 0) return null;
  if (kind === 'ap') return refusal('invoice_discount_customer_only', `Line ${index + 1}: a supplier invoice takes the net price, not a discount`, { line: index + 1 });
  const { lineAmounts } = invoiceTotals(lines.map((l) => ({ ...l, taxAmount: '0' })));
  const over = lineAmounts.findIndex((a) => Money.isNegative(a.net));
  return over < 0 ? null : refusal('invoice_discount_exceeds_line', `Line ${over + 1}: the discount is more than quantity x unit price`, { line: over + 1 });
}

/**
 * A line's item must be active, and a line billing a sales order line or goods receipt may only
 * name the item that order line or receipt is of (lines without an item take it when saved).
 */
export async function lineItemProblem(db: Client, kind: InvoiceKind, lines: Array<Pick<InvoiceLine, 'itemId' | 'salesOrderLineId' | 'goodsReceiptId'>>) {
  const ids = [...new Set(lines.flatMap((l) => (l.itemId ? [l.itemId] : [])))];
  if (ids.length === 0) return null;
  const items = new Map((await db.query('SELECT id, code, is_active FROM item WHERE id = ANY($1::uuid[])', [ids])).rows.map((r) => [String(r.id), r]));
  for (const id of ids) {
    const item = items.get(id);
    if (item && !item.is_active) return refusal('item_inactive', `Item ${item.code} is not active`, { item: item.code });
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const source = kind === 'ar' ? line.salesOrderLineId : line.goodsReceiptId;
    if (!line.itemId || !source) continue;
    const row = (await db.query(
      kind === 'ar' ? 'SELECT item_id FROM sales_order_line WHERE id = $1' : 'SELECT item_id FROM inventory_movement WHERE id = $1', [source]
    )).rows[0];
    if (row?.item_id && String(row.item_id) !== line.itemId) {
      return refusal('invoice_line_other_item', `Line ${index + 1} names an item other than the one its ${kind === 'ar' ? 'sales order line' : 'goods receipt'} is of`, { line: index + 1 });
    }
  }
  return null;
}

export const receiptIds = (lines: Array<{ goodsReceiptId?: string | undefined }>) => lines.flatMap((l) => (l.goodsReceiptId ? [l.goodsReceiptId] : []));

export async function insertInvoiceLines(
  client: Client, kind: InvoiceKind, invoiceId: string, lines: InvoiceLine[], lineAmounts: ReturnType<typeof invoiceTotals>['lineAmounts'],
) {
  const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    await client.query(
      `INSERT INTO ${table}_line (
        invoice_id, line_number, description, quantity, unit_price,
        tax_code_id, tax_amount, line_total, ${kind === 'ar' ? 'revenue_account_id, sales_order_line_id' : 'expense_account_id, goods_receipt_id'}, project_id, item_id, warehouse_id
        ${kind === 'ar' ? ', discount_amount' : ''}
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
        COALESCE($12::uuid, (SELECT item_id FROM ${kind === 'ar' ? 'sales_order_line' : 'inventory_movement'} WHERE id = $10)), $13
        ${kind === 'ar' ? ', $14' : ''})`,
      [
        invoiceId, index + 1, line.description || null, line.quantity,
        line.unitPrice, line.taxCodeId || null, Money.toString(lineAmounts[index]!.tax),
        Money.toString(lineAmounts[index]!.total), line.accountId,
        kind === 'ar' ? line.salesOrderLineId ?? null : line.goodsReceiptId ?? null,
        line.projectId ?? null, line.itemId ?? null, line.warehouseId ?? null,
        ...(kind === 'ar' ? [Money.toString(lineAmounts[index]!.discount)] : []),
      ]
    );
  }
}

export type SavedInvoice = { id: string; invoice_number: string; status: string; exchange_rate: string | null };

/**
 * Saves a new invoice as a DRAFT prepared by `userId` after the checks above, or finds the one
 * saved with the idempotency key. A foreign-currency invoice states its rate now or, at the latest,
 * when the approver posts it: none is looked up. Throws Refusal (an invoice number already used: 409).
 */
export async function createInvoiceDraft(
  fastify: FastifyInstance, kind: InvoiceKind, context: { tenantId: string; entityId: string; userId: string },
  body: InvoiceDraft & { idempotencyKey: string },
): Promise<SavedInvoice> {
  const { tenantId, entityId, userId } = context;
  await checkInvoiceDraft(fastify, kind, tenantId, entityId, body);
  const rate = await documentRate(fastify, entityId, body.currency, body.invoiceDate, body, false);
  const { lineAmounts, subtotal, taxAmount, total } = invoiceTotals(body.lines);
  const table = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
  try {
    return await fastify.pg.transaction(async (client: Client) => {
      await lockIdempotencyKey(client, table, entityId, body.idempotencyKey);
      const existing = await client.query(
        `SELECT id, invoice_number, status, exchange_rate::text AS exchange_rate FROM ${table} WHERE legal_entity_id = $1 AND idempotency_key = $2`,
        [entityId, body.idempotencyKey]
      );
      if (existing.rows.length > 0) return existing.rows[0] as SavedInvoice;
      await lockReceipts(client, entityId, null, receiptIds(body.lines));
      if (kind === 'ar') await lockSalesOrderLines(client, entityId, null, body.customerId, body.currency, body.lines);
      const invoiceNumber = body.invoiceNumber.trim() || await takeSeriesNumber(client, entityId, kind === 'ar' ? 'AR_INVOICE' : 'AP_INVOICE', body.invoiceDate);
      if (!invoiceNumber) {
        throw new Refusal(400, refusal('invoice_number_needed', 'Give the invoice a number: its numbering series is stopped'));
      }
      const header = kind === 'ar'
        ? await client.query(
          `INSERT INTO ar_invoice (
            tenant_id, legal_entity_id, customer_id, invoice_number, invoice_date, due_date,
            currency, subtotal, tax_amount, total_amount, status, tax_account_id, idempotency_key, created_by,
            exchange_rate, exchange_rate_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'DRAFT',$11,$12,$13,$14,$15)
          RETURNING id, invoice_number, status, exchange_rate::text AS exchange_rate`,
          [
            tenantId, entityId, body.customerId, invoiceNumber, body.invoiceDate, body.dueDate, body.currency,
            Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total), body.taxAccountId || null,
            body.idempotencyKey, userId, rate.rate, rate.rateId,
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
            tenantId, entityId, body.supplierId, invoiceNumber, body.supplierReference || null, body.invoiceDate, body.dueDate,
            body.currency, Money.toString(subtotal), Money.toString(taxAmount), Money.toString(total),
            body.taxAccountId || null, body.idempotencyKey, userId, rate.rate, rate.rateId,
          ]
        );
      await insertInvoiceLines(client, kind, header.rows[0].id, body.lines, lineAmounts);
      return header.rows[0] as SavedInvoice;
    });
  } catch (error) {
    const duplicate = kind === 'ap' ? duplicateReferenceRefusal(error, body.supplierReference) : null;
    if (duplicate) throw duplicate;
    // A number the company already used (the database's unique key decides).
    if ((error as { code?: string })?.code === '23505' && /invoice_number/.test(String((error as { constraint?: string })?.constraint ?? ''))) {
      throw new Refusal(409, refusal('invoice_number_used', 'That invoice number is already used'));
    }
    throw error;
  }
}
