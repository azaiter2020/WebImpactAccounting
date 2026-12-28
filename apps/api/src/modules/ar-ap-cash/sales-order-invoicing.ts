import { Money } from '@impact-erp/domain';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from './document-posting.js';

/**
 * Customer invoice lines that bill sales order lines (migration 20261218110000).
 *
 * A line names the order line it bills. The order must be the company's, still
 * open, for the invoice's customer and in its currency, and an order line is
 * never billed for more than was ordered: what other invoices' lines (drafts
 * included) already bill is counted. The orders are locked until the invoice's
 * transaction ends, as cancelling or changing an order locks them, so two
 * invoices, or an invoice and a change, cannot cross.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type OrderLineBilling = { quantity: number | string; salesOrderLineId?: string | undefined };

type OrderLine = {
  id: string; line_number: number; quantity: string; order_number: string; status: string; customer_id: string; currency: string; billed: string;
};

/** Inside the invoice's transaction: throws a Refusal when a line cannot bill the order line it names. */
export async function lockSalesOrderLines(
  db: Queryable, entityId: string, invoiceId: string | null, customerId: string, currency: string, lines: OrderLineBilling[],
): Promise<void> {
  const named = lines.flatMap((l, index) => (l.salesOrderLineId ? [{ ...l, id: l.salesOrderLineId, index }] : []));
  if (named.length === 0) return;
  const repeated = named.find((l, i) => named.findIndex((m) => m.id === l.id) !== i);
  if (repeated) {
    throw new Refusal(400, refusal('sales_order_line_repeated', `Line ${repeated.index + 1} bills an order line another line of this invoice already bills`,
      { line: repeated.index + 1 }));
  }
  // Lock the orders first, in a fixed order, then read what their lines have billed.
  await db.query(
    `SELECT o.id FROM sales_order o WHERE o.legal_entity_id = $2
       AND o.id IN (SELECT order_id FROM sales_order_line WHERE id = ANY($1::uuid[]))
     ORDER BY o.id FOR UPDATE`,
    [named.map((l) => l.id), entityId]
  );
  const found = new Map(((await db.query(
    `SELECT l.id, l.line_number, l.quantity::text AS quantity, o.order_number, o.status, o.customer_id, o.currency,
            COALESCE((SELECT SUM(b.quantity) FROM ar_invoice_line b
                       WHERE b.sales_order_line_id = l.id AND b.invoice_id IS DISTINCT FROM $3::uuid), 0)::text AS billed
       FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id
      WHERE l.id = ANY($1::uuid[]) AND o.legal_entity_id = $2`,
    [named.map((l) => l.id), entityId, invoiceId]
  )).rows as OrderLine[]).map((r) => [r.id, r]));

  for (const line of named) {
    const n = line.index + 1;
    const ordered = found.get(line.id);
    if (!ordered) throw new Refusal(404, refusal('order_line_not_found', `Line ${n}: the sales order line is not one of this company's`, { line: n }));
    const where = { line: n, order: ordered.order_number };
    if (ordered.status !== 'DRAFT') {
      throw new Refusal(409, refusal('order_not_open', `Order ${ordered.order_number} is ${ordered.status.toLowerCase()}: nothing more is billed on it`,
        { number: ordered.order_number, status: ordered.status }));
    }
    if (ordered.customer_id !== customerId) {
      throw new Refusal(400, refusal('sales_order_other_customer', `Line ${n}: order ${ordered.order_number} is another customer's`, where));
    }
    if (ordered.currency.trim() !== currency) {
      throw new Refusal(400, refusal('sales_order_other_currency', `Line ${n}: order ${ordered.order_number} is in ${ordered.currency.trim()}`,
        { ...where, currency: ordered.currency.trim() }));
    }
    const remaining = Money.sub(ordered.quantity, ordered.billed);
    if (Money.gt(line.quantity, remaining)) {
      const left = Money.toString(remaining, 6).replace(/\.?0+$/, '') || '0';
      throw new Refusal(409, refusal('sales_order_over_invoiced',
        `Line ${n}: order ${ordered.order_number} line ${ordered.line_number} has ${left} left to invoice`,
        { ...where, orderLine: ordered.line_number, remaining: left }));
    }
  }
}

/** Whether any invoice line bills a line of this sales order (then it is no longer changed or cancelled). */
export async function salesOrderInvoiced(db: Queryable, orderId: string): Promise<boolean> {
  return (await db.query(
    `SELECT EXISTS (SELECT 1 FROM ar_invoice_line b JOIN sales_order_line l ON l.id = b.sales_order_line_id WHERE l.order_id = $1) AS any`,
    [orderId]
  )).rows.some((r) => (r as { any: boolean }).any);
}
