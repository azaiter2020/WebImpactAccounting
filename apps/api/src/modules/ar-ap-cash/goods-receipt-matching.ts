import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { refusal, type Refusal as Refused } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { Refusal, type PostingLine } from './document-posting.js';

/**
 * Supplier invoices matched to goods receipts (migration 20261214180000).
 *
 * A receipt credits the company's goods received not invoiced (GRNI) account
 * with the value received. The invoice line that names it debits GRNI with
 * exactly that value, and the difference between what is invoiced and what
 * was received goes to the purchase price variance account. A receipt is
 * invoiced in full, by one line; a line coded to GRNI must name its receipt,
 * so GRNI is cleared only by matching.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type MatchLine = { accountId: string; quantity: number; goodsReceiptId?: string | undefined };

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
    `SELECT m.id, m.movement_number, m.movement_type, m.quantity::text AS quantity, m.value_change::text AS value_change, i.code AS item_code,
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
    `SELECT l.line_number, m.value_change::text AS value FROM ap_invoice_line l JOIN inventory_movement m ON m.id = l.goods_receipt_id
     WHERE l.invoice_id = $1 ORDER BY l.line_number`,
    [invoiceId]
  )).rows as Array<{ line_number: number; value: string }>;
  const setup = rows.length > 0 ? await grniAccount(pg, entityId) : undefined;
  return { byLine: new Map(rows.map((r) => [r.line_number, r.value])), varianceAccountId: setup?.price_variance_account_id ?? null };
}

export type GrniReconciliation = {
  asOfDate: string;
  currency: string;
  grniAccount: { id: string; code: string; name: string; nameAr: string | null } | null;
  /** Receipts on or before the date not matched by an invoice posted on or before it. */
  openReceipts: Array<{ receiptId: string; movementNumber: string; movementDate: string; itemCode: string; quantity: string; value: string; matchedBy: string | null }>;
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
    return { asOfDate: asOf, currency, grniAccount: null, openReceipts: [], register: zero, ledgerBalance: zero, difference: zero, otherEntries: [], otherEntriesTotal: zero, unexplained: zero };
  }
  const account = (await db.query('SELECT id, code, name_en, name_ar FROM account WHERE id = $1', [setup.grni_account_id])).rows[0] as { id: string; code: string; name_en: string; name_ar: string | null };
  const open = (await db.query(
    `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code, m.quantity::text AS quantity,
            m.value_change::text AS value, draft.invoice_number AS matched_by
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
  )).rows as Array<{ id: string; movement_number: string; movement_date: string; item_code: string; quantity: string; value: string; matched_by: string | null }>;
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
       AND h.id NOT IN (SELECT journal_id FROM inventory_movement WHERE legal_entity_id = $1 AND movement_type = 'RECEIPT' AND journal_id IS NOT NULL)
       AND h.id NOT IN (SELECT i.journal_id FROM ap_invoice i WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL
                          AND EXISTS (SELECT 1 FROM ap_invoice_line l2 WHERE l2.invoice_id = i.id AND l2.goods_receipt_id IS NOT NULL))
     GROUP BY h.id
     ORDER BY h.accounting_date, h.journal_number`,
    [entityId, asOf, setup.grni_account_id]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; amount: string }>;
  const money = (m: MoneyInput) => Money.toString(m);
  const register = Money.sum(open.map((r) => r.value));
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
  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/goods-receipts/unmatched',
    { preHandler: [requireEntityContext, requirePermission('ap.invoice.read')] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const query = parseRequest(z.object({ invoiceId: z.string().uuid().optional() }), request.query ?? {}, 'query');
      const setup = await grniAccount(pg, request.params.entityId);
      const rows = (await pg.query(
        `SELECT m.id, m.movement_number, m.movement_date::text AS movement_date, i.code AS item_code, i.name AS item_name,
                m.quantity::text AS quantity, m.unit_cost::text AS unit_cost, m.value_change::text AS value,
                po.order_number, po.supplier_id AS order_supplier_id
         FROM inventory_movement m JOIN item i ON i.id = m.item_id
         LEFT JOIN purchase_order_line pl ON m.reference_type = 'purchase_order_line' AND pl.id = m.reference_id
         LEFT JOIN purchase_order po ON po.id = pl.order_id
         WHERE m.legal_entity_id = $1 AND m.movement_type = 'RECEIPT'
           AND NOT EXISTS (SELECT 1 FROM ap_invoice_line l WHERE l.goods_receipt_id = m.id AND l.invoice_id IS DISTINCT FROM $2::uuid)
         ORDER BY m.movement_date, m.movement_number`,
        [request.params.entityId, query.invoiceId ?? null]
      )).rows;
      return { receipts: rows, grniAccountId: setup?.grni_account_id ?? null };
    }
  );

  fastify.get<{ Params: { entityId: string } }>(
    '/entities/:entityId/grni-reconciliation',
    { preHandler: [requireEntityContext, requirePermission('inventory.item.read')] },
    async (request: FastifyRequest<{ Params: { entityId: string } }>) => {
      const query = parseRequest(z.object({ asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), request.query ?? {}, 'query');
      return reconcileGrni(pg, request.params.entityId, query.asOfDate ?? new Date().toISOString().slice(0, 10));
    }
  );
}
