/**
 * Stock sold or bought straight on an invoice (migration 20270105090000), with no order, delivery or goods receipt
 * before it: an invoice line that names a stock item (a finished good, a raw material or any other) and a warehouse.
 *
 * Posting a customer invoice takes the goods out of the warehouse at their average cost (Dr cost of sales, Cr inventory).
 * Posting a supplier invoice brings them in at exactly what the line costs the company, tax left out (Dr inventory,
 * Cr goods received not invoiced), and the invoice then clears that receipt, so what comes after (sending goods back,
 * the supplier's credit note, the GRNI reconciliation) is as for goods received before their invoice.
 *
 * A line without a warehouse moves nothing: a service, or goods delivered or received separately.
 */
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { refusal, type Refusal as Refused } from '../../utils/refusal.js';
import { recordMovementIn, type EntityRequest } from '../sales-procurement-inventory/inventory-routes.js';
import { Refusal } from './document-posting.js';
import { takeSeriesNumber } from './document-series.js';
import type { InvoiceKind, InvoiceLine } from './invoice-drafts.js';
import type { Queryable } from '../../plugins/queryable.js';

type StockItem = { id: string; code: string; item_type: string; inventory_account_id: string | null; cogs_account_id: string | null; inventory_account: string | null };

/** Why the lines naming a warehouse cannot move the stock they name, or null. */
export async function stockLineProblem(db: Queryable, kind: InvoiceKind, entityId: string, lines: InvoiceLine[]): Promise<Refused | null> {
  const moving = lines.map((line, index) => ({ line, n: index + 1 })).filter(({ line }) => line.warehouseId);
  if (moving.length === 0) return null;
  const warehouses = new Map((await db.query(
    'SELECT id, code, is_active FROM warehouse WHERE legal_entity_id = $1 AND id = ANY($2::uuid[])', [entityId, moving.map(({ line }) => line.warehouseId)]
  )).rows.map((w) => [String(w.id), w as { code: string; is_active: boolean }]));
  const items = new Map((await db.query(
    `SELECT i.id, i.code, i.item_type, i.inventory_account_id, i.cogs_account_id, a.code AS inventory_account
     FROM item i LEFT JOIN account a ON a.id = i.inventory_account_id WHERE i.legal_entity_id = $1 AND i.id = ANY($2::uuid[])`,
    [entityId, moving.flatMap(({ line }) => (line.itemId ? [line.itemId] : []))]
  )).rows.map((i) => [String(i.id), i as StockItem]));
  for (const { line, n } of moving) {
    if (line.salesOrderLineId || line.goodsReceiptId) {
      return refusal('invoice_stock_linked', `Line ${n}: its goods move with the order or goods receipt it names, not with the invoice`, { line: n });
    }
    const item = line.itemId ? items.get(line.itemId) : undefined;
    if (!item) return refusal('invoice_stock_needs_item', `Line ${n}: choose the item that leaves or enters the warehouse`, { line: n });
    if (item.item_type !== 'STOCK') return refusal('item_not_stock', `Item ${item.code} is not a stock item: it has no stock to move`, { item: item.code });
    const warehouse = warehouses.get(line.warehouseId!);
    if (!warehouse) return refusal('warehouse_not_found', 'Warehouse not found');
    if (!warehouse.is_active) return refusal('warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code });
    if (!item.inventory_account_id) return refusal('item_no_inventory_account', `Item ${item.code} has no inventory account`, { item: item.code });
    if (kind === 'ar' && !item.cogs_account_id) return refusal('item_no_cogs_account', `Item ${item.code} has no cost of sales account`, { item: item.code });
    if (kind === 'ap' && line.accountId !== item.inventory_account_id) {
      return refusal('invoice_stock_account', `Line ${n} brings ${item.code} into stock: its account is the item's inventory account (${item.inventory_account})`,
        { line: n, item: item.code, account: item.inventory_account ?? '' });
    }
  }
  if (kind === 'ap' && (await db.query('SELECT 1 FROM inventory_accounts WHERE legal_entity_id = $1', [entityId])).rows.length === 0) {
    return refusal('inventory_accounts_missing', 'Set the company\'s goods received not invoiced and stock adjustment accounts first');
  }
  return null;
}

/** What posting needs of a line: `cost` is a supplier invoice line's net amount in the company's currency. */
export type StockLine = { id: string; lineNumber: number; itemId: string; warehouseId: string; quantity: string; cost: string };

/**
 * Moves the stock of an invoice being posted, inside its transaction. Each movement is dated the invoice date and
 * numbered from the company's stock movement series (else the invoice's number and the line's). A supplier invoice's
 * lines are then matched to the receipts made. Items are taken in one order, so two invoices posted at once wait for each other.
 */
export async function moveInvoiceStock(
  fastify: FastifyInstance, request: EntityRequest, kind: InvoiceKind, invoice: { invoice_number: string; invoice_date: string }, lines: StockLine[],
): Promise<void> {
  const { entityId } = request.params;
  const ordered = [...lines].sort((a, b) => a.itemId.localeCompare(b.itemId) || a.lineNumber - b.lineNumber);
  for (const line of ordered) {
    const movementNumber = await takeSeriesNumber(fastify.pg as never, entityId, 'STOCK_MOVEMENT', invoice.invoice_date) ?? `${invoice.invoice_number}-${line.lineNumber}`;
    let movement: { id: string };
    try {
      movement = await recordMovementIn(fastify, request, {
        movementNumber, movementDate: invoice.invoice_date, warehouseId: line.warehouseId, itemId: line.itemId, quantity: line.quantity,
        idempotencyKey: `${kind}-invoice-line:${line.id}`, referenceId: line.id,
        ...(kind === 'ar' ? { movementType: 'ISSUE', referenceType: 'ar_invoice_line' } : { movementType: 'RECEIPT', referenceType: 'ap_invoice_line', value: line.cost }),
      });
    } catch (error) {
      if (!(error instanceof Refusal) || error.body['code'] !== 'stock_insufficient') throw error;
      const place = (await fastify.pg.query(
        'SELECT i.code AS item, w.code AS warehouse FROM item i, warehouse w WHERE i.id = $1 AND w.id = $2', [line.itemId, line.warehouseId]
      )).rows[0];
      const { onHand } = error.body['details'] as { onHand: string };
      const plain = (quantity: string) => Money.toString(quantity, 6).replace(/\.?0+$/, '');
      throw new Refusal(409, refusal('invoice_stock_insufficient',
        `Line ${line.lineNumber}: ${place.warehouse} has ${plain(onHand)} of ${place.item}, not ${plain(line.quantity)}`,
        { line: line.lineNumber, warehouse: place.warehouse, item: place.item, onHand: plain(onHand), quantity: plain(line.quantity) }));
    }
    if (kind === 'ap') {
      await fastify.pg.query(
        `UPDATE ap_invoice_line SET goods_receipt_id = $1, expense_account_id = (SELECT grni_account_id FROM inventory_accounts WHERE legal_entity_id = $2) WHERE id = $3`,
        [movement.id, entityId, line.id]
      );
    }
  }
}
