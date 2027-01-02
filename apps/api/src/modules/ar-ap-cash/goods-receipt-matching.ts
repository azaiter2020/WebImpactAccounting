import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { refusal, type Refusal as Refused } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { GrniReconciliationOut, ReturnableReceiptsOut, ReturnsToCreditOut, UnmatchedReceiptsOut } from './ledger-schemas.js';
import { Refusal, type PostingLine } from './document-posting.js';
import { businessToday } from '../../utils/business-day.js';
import { SEES_COST } from '../../services/field-access.js';

/**
 * Supplier invoices matched to goods receipts (migration 20261214180000).
 *
 * A receipt credits the company's goods received not invoiced (GRNI) account
 * with the value received. The invoice line that names it debits GRNI with
 * exactly that value, and the difference between what is invoiced and what
 * was received goes to the purchase price variance account. A receipt is
 * invoiced in full, by one line; a line coded to GRNI must name its receipt,
 * so GRNI is cleared only by matching.
 *
 * Goods sent back to the supplier before the receipt is invoiced (SUPPLIER_RETURN, at the receipt's cost,
 * debiting GRNI) leave less to invoice: the line invoices what was kept, at its value. Goods sent back after
 * a posted invoice matched the receipt wait on GRNI for the supplier's credit note.
 */

/** SQL: what goods receipt `m` has left once returns before invoicing are taken off (`extra`: further conditions on them). */
const keptQuantity = (m: string, extra = '') => `(${m}.quantity - (SELECT COALESCE(SUM(r.quantity), 0) FROM inventory_movement r WHERE r.reference_type = 'goods_receipt' AND r.reference_id = ${m}.id AND r.movement_type = 'SUPPLIER_RETURN' AND r.returned_after_invoice_id IS NULL${extra}))`;
const keptValue = (m: string, extra = '') => `(${m}.value_change - (SELECT COALESCE(SUM(r.receipt_value), 0) FROM inventory_movement r WHERE r.reference_type = 'goods_receipt' AND r.reference_id = ${m}.id AND r.movement_type = 'SUPPLIER_RETURN' AND r.returned_after_invoice_id IS NULL${extra}))`;

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type MatchLine = { accountId: string; quantity: number | string; goodsReceiptId?: string | undefined };

type Receipt = {
  id: string; movement_number: string; movement_type: string; quantity: string; value_change: string; item_code: string;
  /** The purchase order it was received against, if any, and that order's supplier. */
  order_number: string | null; order_supplier_id: string | null; order_supplier: string | null;
};

async function grniAccount(pg: Queryable, entityId: string) {
  return (await pg.query(
    `SELECT i.grni_account_id, i.price_variance_account_id, a.code AS grni_code
     FROM inventory_accounts i JOIN account a ON a.id = i.grni_account_id WHERE i.legal_entity_id = $1`,
    [entityId]
  )).rows[0] as { grni_account_id: string; price_variance_account_id: string | null; grni_code: string } | undefined;
}

/**
 * Why the lines' receipts cannot be matched as given, or null. Checks what is known before the invoice is saved.
 * A receipt recorded against a purchase order is invoiced by that order's supplier only.
 */
export async function goodsReceiptProblem(pg: Queryable, entityId: string, lines: MatchLine[], supplierId?: string): Promise<Refused | null> {
  const setup = await grniAccount(pg, entityId);
  const matched = lines.filter((l) => l.goodsReceiptId);
  const ids = matched.map((l) => l.goodsReceiptId!);
  if (new Set(ids).size !== ids.length) return refusal('goods_receipt_repeated', 'A goods receipt is on the invoice more than once');
  if (matched.length > 0 && !setup) return refusal('grni_account_missing', 'This company has no goods received not invoiced account: set the inventory accounts first');
  for (const [index, line] of lines.entries()) {
    if (!line.goodsReceiptId && setup && line.accountId === setup.grni_account_id) {
      return refusal('grni_line_needs_receipt', `Line ${index + 1} is coded to goods received not invoiced (${setup.grni_code}): name the goods receipt it invoices`,
        { line: index + 1, account: setup.grni_code });
    }
  }
  if (matched.length === 0) return null;
  const receipts = new Map(((await pg.query(
    `SELECT m.id, m.movement_number, m.movement_type, ${keptQuantity('m')}::text AS quantity, ${keptValue('m')}::text AS value_change, i.code AS item_code,
            po.order_number, po.supplier_id AS order_supplier_id, s.name AS order_supplier
     FROM inventory_movement m JOIN item i ON i.id = m.item_id
     LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
     LEFT JOIN purchase_order po ON po.id = pl.order_id
     LEFT JOIN supplier s ON s.id = po.supplier_id
     WHERE m.legal_entity_id = $1 AND m.id = ANY($2::uuid[])`,
    [entityId, ids]
  )).rows as Receipt[]).map((r) => [r.id, r]));
  for (const [index, line] of lines.entries()) {
    if (!line.goodsReceiptId) continue;
    const receipt = receipts.get(line.goodsReceiptId);
    if (!receipt) return refusal('goods_receipt_other_company', `Line ${index + 1}: the goods receipt is not one of this company's`, { line: index + 1 });
    if (receipt.movement_type !== 'RECEIPT') {
      return refusal('goods_receipt_not_receipt', `Line ${index + 1}: ${receipt.movement_number} is not a goods receipt`, { line: index + 1, movement: receipt.movement_number });
    }
    if (supplierId && receipt.order_supplier_id && receipt.order_supplier_id !== supplierId) {
      return refusal('goods_receipt_other_supplier',
        `Line ${index + 1}: goods receipt ${receipt.movement_number} was received on order ${receipt.order_number} from ${receipt.order_supplier}`,
        { line: index + 1, movement: receipt.movement_number, order: receipt.order_number ?? '', supplier: receipt.order_supplier ?? '' });
    }
    if (line.accountId !== setup!.grni_account_id) {
      return refusal('goods_receipt_wrong_account',
        `Line ${index + 1} invoices goods receipt ${receipt.movement_number}: code it to goods received not invoiced (${setup!.grni_code})`,
        { line: index + 1, movement: receipt.movement_number, account: setup!.grni_code });
    }
    if (!Money.isPositive(receipt.quantity)) {
      return refusal('goods_receipt_returned', `Line ${index + 1}: everything on goods receipt ${receipt.movement_number} went back to the supplier`,
        { line: index + 1, movement: receipt.movement_number });
    }
    if (!Money.eq(line.quantity, receipt.quantity)) {
      return refusal('goods_receipt_partial',
        `Line ${index + 1}: goods receipt ${receipt.movement_number} was for ${Number(receipt.quantity)} of ${receipt.item_code}; invoice the whole receipt`,
        { line: index + 1, movement: receipt.movement_number, quantity: Number(receipt.quantity), item: receipt.item_code });
    }
  }
  return null;
}

/**
 * Inside the invoice's transaction: holds each receipt until the end, and
 * refuses one another invoice already matches (409).
 */
export async function lockReceipts(pg: Queryable, entityId: string, invoiceId: string | null, receiptIds: string[]) {
  for (const id of [...receiptIds].sort()) await lockIdempotencyKey(pg, 'goods-receipt-match', entityId, id);
  if (receiptIds.length === 0) return;
  const taken = (await pg.query(
    `SELECT m.movement_number, i.invoice_number FROM ap_invoice_line l JOIN ap_invoice i ON i.id = l.invoice_id
     JOIN inventory_movement m ON m.id = l.goods_receipt_id
     WHERE l.goods_receipt_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR l.invoice_id <> $2::uuid) LIMIT 1`,
    [receiptIds, invoiceId]
  )).rows[0] as { movement_number: string; invoice_number: string } | undefined;
  if (taken) throw new Refusal(409, refusal('goods_receipt_matched', `Goods receipt ${taken.movement_number} is already matched to invoice ${taken.invoice_number}`,
    { movement: taken.movement_number, invoice: taken.invoice_number }));
}

/**
 * A matched line's debit side: GRNI at the value received, and the rest of
 * the line's company-currency amount to price variance (either side).
 */
export function matchedLinePosting(input: {
  txn: string; func: MoneyInput; receiptValue: MoneyInput; grniAccountId: string; varianceAccountId: string | null; supplierId: string;
}): PostingLine[] {
  const received = Money.round(input.receiptValue);
  const variance = Money.sub(Money.round(input.func), received);
  const lines: PostingLine[] = [{ accountId: input.grniAccountId, side: 'debit', txn: input.txn, func: Money.toString(received), supplierId: input.supplierId }];
  if (!Money.eq(variance, 0)) {
    if (!input.varianceAccountId) {
      throw new Refusal(422, {
        ...refusal('price_variance_account_missing', 'The invoiced price differs from the value received: set the purchase price variance account first'),
        missingInventoryAccount: 'priceVariance',
      });
    }
    lines.push({
      accountId: input.varianceAccountId, side: Money.isNegative(variance) ? 'credit' : 'debit',
      func: Money.toString(Money.abs(variance)), supplierId: input.supplierId,
    });
  }
  return lines;
}

/** Each matched line's receipt value and the variance account, for posting an invoice. */
export async function matchedReceipts(pg: Queryable, entityId: string, invoiceId: string) {
  const rows = (await pg.query(
    `SELECT l.line_number, ${keptValue('m')}::text AS value FROM ap_invoice_line l JOIN inventory_movement m ON m.id = l.goods_receipt_id
     WHERE l.invoice_id = $1 ORDER BY l.line_number`,
    [invoiceId]
  )).rows as Array<{ line_number: number; value: string }>;
  const setup = rows.length > 0 ? await grniAccount(pg, entityId) : undefined;
  return { byLine: new Map(rows.map((r) => [r.line_number, r.value])), varianceAccountId: setup?.price_variance_account_id ?? null, grniAccountId: setup?.grni_account_id ?? null };
}

export type ReturnCreditLine = { accountId: string; quantity: number | string; goodsReturnId?: string | undefined };

/**
 * Why a supplier credit note's lines cannot credit the returns they name, or null. A return is credited on
 * the invoice that had matched its receipt, coded to GRNI, for the whole quantity sent back. A line coded to
 * GRNI must name a return: GRNI is cleared only by matching.
 */
export async function goodsReturnProblem(pg: Queryable, entityId: string, invoiceId: string, creditDate: string, lines: ReturnCreditLine[]): Promise<Refused | null> {
  const setup = await grniAccount(pg, entityId);
  const named = lines.filter((l) => l.goodsReturnId);
  const ids = named.map((l) => l.goodsReturnId!);
  if (new Set(ids).size !== ids.length) return refusal('goods_return_repeated', 'A return is on the credit note more than once');
  if (named.length > 0 && !setup) return refusal('grni_account_missing', 'This company has no goods received not invoiced account: set the inventory accounts first');
  for (const [index, line] of lines.entries()) {
    if (!line.goodsReturnId && setup && line.accountId === setup.grni_account_id) {
      return refusal('grni_line_needs_return', `Line ${index + 1} is coded to goods received not invoiced (${setup.grni_code}): name the goods sent back it credits`,
        { line: index + 1, account: setup.grni_code });
    }
  }
  if (named.length === 0) return null;
  const returns = new Map(((await pg.query(
    `SELECT r.id, r.movement_number, r.movement_type, r.quantity::text AS quantity, r.movement_date::text AS movement_date, r.returned_after_invoice_id, inv.invoice_number
     FROM inventory_movement r LEFT JOIN ap_invoice inv ON inv.id = r.returned_after_invoice_id
     WHERE r.legal_entity_id = $1 AND r.id = ANY($2::uuid[])`,
    [entityId, ids]
  )).rows as Array<{ id: string; movement_number: string; movement_type: string; quantity: string; movement_date: string; returned_after_invoice_id: string | null; invoice_number: string | null }>)
    .map((r) => [r.id, r]));
  for (const [index, line] of lines.entries()) {
    if (!line.goodsReturnId) continue;
    const r = returns.get(line.goodsReturnId);
    if (!r || r.movement_type !== 'SUPPLIER_RETURN') return refusal('goods_return_not_found', `Line ${index + 1}: the goods sent back are not found`, { line: index + 1 });
    if (!r.returned_after_invoice_id) {
      return refusal('goods_return_not_invoiced', `Line ${index + 1}: ${r.movement_number} went back before its receipt was invoiced, so the invoice already left it out`,
        { line: index + 1, movement: r.movement_number });
    }
    if (r.returned_after_invoice_id !== invoiceId) {
      return refusal('goods_return_other_invoice', `Line ${index + 1}: ${r.movement_number} is credited on invoice ${r.invoice_number}`,
        { line: index + 1, movement: r.movement_number, invoice: r.invoice_number ?? '' });
    }
    if (creditDate < r.movement_date) {
      return refusal('credit_before_return', `Line ${index + 1}: ${r.movement_number} went back on ${r.movement_date}: the credit note cannot be dated before it`,
        { line: index + 1, movement: r.movement_number, date: r.movement_date });
    }
    if (line.accountId !== setup!.grni_account_id) {
      return refusal('goods_return_wrong_account', `Line ${index + 1} credits ${r.movement_number}: code it to goods received not invoiced (${setup!.grni_code})`,
        { line: index + 1, movement: r.movement_number, account: setup!.grni_code });
    }
    if (!Money.eq(line.quantity, r.quantity)) {
      return refusal('goods_return_partial', `Line ${index + 1}: ${r.movement_number} sent back ${Number(r.quantity)}; credit all of it`,
        { line: index + 1, movement: r.movement_number, quantity: Number(r.quantity) });
    }
  }
  return null;
}

/** Inside the credit note's transaction: holds each return, and refuses one another credit note already names (409). */
export async function lockReturns(pg: Queryable, entityId: string, returnIds: string[]) {
  for (const id of [...returnIds].sort()) await lockIdempotencyKey(pg, 'goods-return-credit', entityId, id);
  if (returnIds.length === 0) return;
  const taken = (await pg.query(
    `SELECT m.movement_number, c.credit_number FROM ap_credit_note_line l JOIN ap_credit_note c ON c.id = l.credit_note_id
     JOIN inventory_movement m ON m.id = l.goods_return_id WHERE l.goods_return_id = ANY($1::uuid[]) LIMIT 1`,
    [returnIds]
  )).rows[0] as { movement_number: string; credit_number: string } | undefined;
  if (taken) throw new Refusal(409, refusal('goods_return_credited', `${taken.movement_number} is already on credit note ${taken.credit_number}`,
    { movement: taken.movement_number, credit: taken.credit_number }));
}

/**
 * A return line's credit side: GRNI at what the return took off it, the rest of the line's company-currency
 * amount to price variance (the supplier crediting more than the goods cost us is a gain).
 */
export function returnCreditPosting(input: Parameters<typeof matchedLinePosting>[0]): PostingLine[] {
  return matchedLinePosting(input).map((l) => ({ ...l, side: l.side === 'debit' ? 'credit' : 'debit' }));
}

/** Each return line's value on GRNI and the variance account, for posting a supplier credit note. */
export async function creditedReturns(pg: Queryable, entityId: string, creditNoteId: string) {
  const rows = (await pg.query(
    `SELECT l.line_number, r.receipt_value::text AS value FROM ap_credit_note_line l JOIN inventory_movement r ON r.id = l.goods_return_id
     WHERE l.credit_note_id = $1 ORDER BY l.line_number`,
    [creditNoteId]
  )).rows as Array<{ line_number: number; value: string }>;
  const setup = rows.length > 0 ? await grniAccount(pg, entityId) : undefined;
  return { byLine: new Map(rows.map((r) => [r.line_number, r.value])), varianceAccountId: setup?.price_variance_account_id ?? null, grniAccountId: setup?.grni_account_id ?? null };
}

export type GrniReconciliation = {
  asOfDate: string;
  currency: string;
  grniAccount: { id: string; code: string; name: string; nameAr: string | null } | null;
  /** Receipts on or before the date not matched by an invoice posted on or before it. */
  openReceipts: Array<{ receiptId: string; movementNumber: string; movementDate: string; itemCode: string; quantity: string; value: string; matchedBy: string | null }>;
  /** Goods sent back after the receipt was invoiced, on GRNI (a debit) until the supplier's credit note clears them. */
  returnsAwaitingCredit: Array<{ returnId: string; movementNumber: string; movementDate: string; itemCode: string; quantity: string; value: string; receiptNumber: string; invoiceNumber: string }>;
  register: string;
  ledgerBalance: string;
  difference: string;
  /** Entries on the GRNI account no receipt or matched invoice made (a manual journal, an invoice coded there before matching). */
  otherEntries: Array<{ journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null; accountCode: string; amount: string }>;
  otherEntriesTotal: string;
  unexplained: string;
};

/** Receipts not yet invoiced against the GRNI account's balance, as of a date, in the company currency. */
export async function reconcileGrni(db: Queryable, entityId: string, asOf: string): Promise<GrniReconciliation> {
  const entity = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined;
  const currency = String(entity?.base_currency ?? '').trim();
  const setup = await grniAccount(db, entityId);
  const zero = Money.toString(Money.ZERO);
  if (!setup) {
    return { asOfDate: asOf, currency, grniAccount: null, openReceipts: [], returnsAwaitingCredit: [], register: zero, ledgerBalance: zero, difference: zero, otherEntries: [], otherEntriesTotal: zero, unexplained: zero };
  }
  const account = (await db.query('SELECT id, code, name_en, name_ar FROM account WHERE id = $1', [setup.grni_account_id])).rows[0] as { id: string; code: string; name_en: string; name_ar: string | null };
  const open = ((await db.query(
    `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code,
            ${keptQuantity('m', " AND r.movement_date <= $2::date")}::text AS quantity,
            ${keptValue('m', " AND r.movement_date <= $2::date")}::text AS value, draft.invoice_number AS matched_by
     FROM inventory_movement m JOIN item i ON i.id = m.item_id
     LEFT JOIN LATERAL (
       SELECT inv.invoice_number, inv.status, inv.invoice_date FROM ap_invoice_line l JOIN ap_invoice inv ON inv.id = l.invoice_id
       WHERE l.goods_receipt_id = m.id LIMIT 1
     ) draft ON true
     WHERE m.legal_entity_id = $1 AND m.movement_type = 'RECEIPT' AND m.journal_id IS NOT NULL AND m.movement_date <= $2::date
       -- COALESCE: a receipt on no invoice line has no row here, and is open.
       AND NOT COALESCE(draft.status IN ('POSTED', 'PAID') AND draft.invoice_date <= $2::date, false)
     ORDER BY m.movement_date, m.movement_number`,
    [entityId, asOf]
  )).rows as Array<{ id: string; movement_number: string; movement_date: string; item_code: string; quantity: string; value: string; matched_by: string | null }>)
    // Sent back in full before invoicing: nothing left on GRNI.
    .filter((r) => !(Money.isZero(r.quantity) && Money.isZero(r.value)));
  const awaiting = (await db.query(
    `SELECT r.id, r.movement_number, r.movement_date::text AS movement_date, i.code AS item_code, r.quantity::text AS quantity,
            r.receipt_value::text AS value, m.movement_number AS receipt_number, inv.invoice_number
     FROM inventory_movement r JOIN inventory_movement m ON m.id = r.reference_id JOIN item i ON i.id = r.item_id
     JOIN ap_invoice inv ON inv.id = r.returned_after_invoice_id
     WHERE r.legal_entity_id = $1 AND r.movement_type = 'SUPPLIER_RETURN' AND r.journal_id IS NOT NULL AND r.movement_date <= $2::date
       AND NOT EXISTS (SELECT 1 FROM ap_credit_note_line cl JOIN ap_credit_note c ON c.id = cl.credit_note_id
                        WHERE cl.goods_return_id = r.id AND c.status = 'POSTED' AND c.credit_date <= $2::date)
     ORDER BY r.movement_date, r.movement_number`,
    [entityId, asOf]
  )).rows as Array<{ id: string; movement_number: string; movement_date: string; item_code: string; quantity: string; value: string; receipt_number: string; invoice_number: string }>;
  const ledger = (await db.query(
    `SELECT COALESCE(SUM(l.credit_func - l.debit_func), 0)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = $3`,
    [entityId, asOf, setup.grni_account_id]
  )).rows[0] as { amount: string };
  // Own entries: receipts' journals, and the journals of invoices that matched a receipt.
  const others = (await db.query(
    `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description,
            SUM(l.credit_func - l.debit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = $3
       AND h.id NOT IN (SELECT journal_id FROM inventory_movement WHERE legal_entity_id = $1 AND movement_type IN ('RECEIPT', 'SUPPLIER_RETURN') AND journal_id IS NOT NULL)
       AND h.id NOT IN (SELECT i.journal_id FROM ap_invoice i WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL
                          AND EXISTS (SELECT 1 FROM ap_invoice_line l2 WHERE l2.invoice_id = i.id AND l2.goods_receipt_id IS NOT NULL))
       AND h.id NOT IN (SELECT c.journal_id FROM ap_credit_note c WHERE c.legal_entity_id = $1 AND c.journal_id IS NOT NULL
                          AND EXISTS (SELECT 1 FROM ap_credit_note_line l3 WHERE l3.credit_note_id = c.id AND l3.goods_return_id IS NOT NULL))
     GROUP BY h.id
     ORDER BY h.accounting_date, h.journal_number`,
    [entityId, asOf, setup.grni_account_id]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; amount: string }>;
  const money = (m: MoneyInput) => Money.toString(m);
  const register = Money.sub(Money.sum(open.map((r) => r.value)), Money.sum(awaiting.map((r) => r.value)));
  const difference = Money.sub(ledger.amount, register);
  const otherEntries = others.map((o) => ({
    journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source,
    description: o.description, accountCode: account.code, amount: money(o.amount),
  }));
  const otherEntriesTotal = Money.sum(otherEntries.map((o) => o.amount));
  return {
    asOfDate: asOf,
    currency,
    grniAccount: { id: account.id, code: account.code, name: account.name_en, nameAr: account.name_ar },
    openReceipts: open.map((r) => ({
      receiptId: r.id, movementNumber: r.movement_number, movementDate: r.movement_date, itemCode: r.item_code,
      quantity: r.quantity, value: money(r.value), matchedBy: r.matched_by,
    })),
    returnsAwaitingCredit: awaiting.map((r) => ({
      returnId: r.id, movementNumber: r.movement_number, movementDate: r.movement_date, itemCode: r.item_code,
      quantity: r.quantity, value: money(r.value), receiptNumber: r.receipt_number, invoiceNumber: r.invoice_number,
    })),
    register: money(register),
    ledgerBalance: money(ledger.amount),
    difference: money(difference),
    otherEntries,
    otherEntriesTotal: money(otherEntriesTotal),
    unexplained: money(Money.sub(difference, otherEntriesTotal)),
  };
}

export async function goodsReceiptRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;

  // Receipts an invoice line can still name: not matched by any invoice line (a draft holds its receipt too),
  // except the lines of ?invoiceId (the draft being edited). Also the GRNI account a matched line is coded to.
  const unmatchedQuery = z.object({ invoiceId: z.string().uuid().optional() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/goods-receipts/unmatched',
    { schema: { querystring: unmatchedQuery, response: { 200: UnmatchedReceiptsOut } }, preHandler: [requireEntityContext, requirePermission('ap.invoice.read')] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const query = parseRequest(unmatchedQuery, request.query ?? {}, 'query');
      const setup = await grniAccount(pg, request.params.entityId);
      const rows = (await pg.query(
        `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code, i.name AS item_name,
                ${keptQuantity('m')}::text AS quantity, m.unit_cost::text AS unit_cost, ${keptValue('m')}::text AS value,
                po.order_number, po.supplier_id AS order_supplier_id
         FROM inventory_movement m JOIN item i ON i.id = m.item_id
         LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
         LEFT JOIN purchase_order po ON po.id = pl.order_id
         WHERE m.legal_entity_id = $1 AND m.movement_type = 'RECEIPT'
           AND NOT EXISTS (SELECT 1 FROM ap_invoice_line l WHERE l.goods_receipt_id = m.id AND l.invoice_id IS DISTINCT FROM $2::uuid)
           AND ${keptQuantity('m')} > 0
         ORDER BY m.movement_date, m.movement_number`,
        [request.params.entityId, query.invoiceId ?? null]
      )).rows;
      return { receipts: rows, grniAccountId: setup?.grni_account_id ?? null };
    }
  );

  // Goods sent back after an invoice, not yet on a supplier credit note: what a credit note on that invoice can name.
  const toCreditQuery = z.object({ invoiceId: z.string().uuid() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/goods-returns/to-credit',
    { schema: { querystring: toCreditQuery, response: { 200: ReturnsToCreditOut } }, preHandler: [requireEntityContext, requirePermission('ap.invoice.read')] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const query = parseRequest(toCreditQuery, request.query ?? {}, 'query');
      const rows = (await pg.query(
        `SELECT r.id, r.movement_number, r.movement_date::text AS movement_date, i.code AS item_code, i.name AS item_name,
                r.quantity::text AS quantity, r.receipt_value::text AS value, m.movement_number AS receipt_number, il.unit_price::text AS invoice_unit_price
         FROM inventory_movement r JOIN inventory_movement m ON m.id = r.reference_id JOIN item i ON i.id = r.item_id
         LEFT JOIN ap_invoice_line il ON il.goods_receipt_id = m.id AND il.invoice_id = r.returned_after_invoice_id
         WHERE r.legal_entity_id = $1 AND r.movement_type = 'SUPPLIER_RETURN' AND r.returned_after_invoice_id = $2
           AND NOT EXISTS (SELECT 1 FROM ap_credit_note_line cl WHERE cl.goods_return_id = r.id)
         ORDER BY r.movement_date, r.movement_number`,
        [request.params.entityId, query.invoiceId]
      )).rows;
      const account = (await pg.query(
        'SELECT a.id, a.code, a.name_en, a.name_ar FROM inventory_accounts i JOIN account a ON a.id = i.grni_account_id WHERE i.legal_entity_id = $1',
        [request.params.entityId]
      )).rows[0] as { id: string; code: string; name_en: string; name_ar: string | null } | undefined;
      return {
        returns: rows, grniAccountId: account?.id ?? null,
        grniAccount: account ? { id: account.id, code: account.code, nameEn: account.name_en, nameAr: account.name_ar } : null,
      };
    }
  );

  // Receipts with goods that can still go back to the supplier, and the invoice (if any) that holds each.
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/goods-receipts/returnable',
    { schema: { response: { 200: ReturnableReceiptsOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const rows = (await pg.query(
        `SELECT * FROM (
           SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, m.item_id, i.code AS item_code, i.name AS item_name,
                  m.to_warehouse_id AS warehouse_id, m.unit_cost::text AS unit_cost,
                  (m.quantity - (SELECT COALESCE(SUM(r.quantity), 0) FROM inventory_movement r
                                  WHERE r.reference_type = 'goods_receipt' AND r.reference_id = m.id AND r.movement_type = 'SUPPLIER_RETURN'))::text AS returnable,
                  COALESCE(inv.supplier_name, po_s.name) AS supplier_name, inv.invoice_number, inv.status AS invoice_status
           FROM inventory_movement m JOIN item i ON i.id = m.item_id
           LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
           LEFT JOIN purchase_order po ON po.id = pl.order_id
           LEFT JOIN supplier po_s ON po_s.id = po.supplier_id
           LEFT JOIN LATERAL (
             SELECT a.invoice_number, a.status, s.name AS supplier_name FROM ap_invoice_line l JOIN ap_invoice a ON a.id = l.invoice_id
             JOIN supplier s ON s.id = a.supplier_id WHERE l.goods_receipt_id = m.id LIMIT 1
           ) inv ON true
           WHERE m.legal_entity_id = $1 AND m.movement_type = 'RECEIPT' AND m.journal_id IS NOT NULL
         ) x WHERE x.returnable::numeric > 0
         ORDER BY x.movement_date DESC, x.movement_number`,
        [request.params.entityId]
      )).rows;
      return { receipts: rows };
    }
  );

  const grniReconciliationQuery = z.object({ asOfDate: isoDate.optional() });
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/grni-reconciliation',
    { schema: { querystring: grniReconciliationQuery, response: { 200: GrniReconciliationOut } }, preHandler: [requireEntityContext, requirePermission('inventory.item.read'), requirePermission(SEES_COST)] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const query = parseRequest(grniReconciliationQuery, request.query ?? {}, 'query');
      return reconcileGrni(pg, request.params.entityId, query.asOfDate ?? businessToday());
    }
  );
}
