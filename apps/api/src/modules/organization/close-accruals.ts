import { Money } from '@impact-erp/domain';
import { reconcileGrni } from '../ar-ap-cash/goods-receipt-matching.js';

/**
 * For the period close: the cut-off a reviewer checks for accruals. Goods
 * received by the period's end but not yet invoiced by the supplier (already
 * accrued, on the goods received not invoiced account), and goods delivered to
 * customers by the period's end but not yet invoiced (revenue not yet
 * recognised: a cut-off question). Accruals of services, rent and the like
 * are the accountant's to judge; nothing here is refused.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** At most this many orders are listed; `deliveredOrderCount` says how many there are. */
export const ORDERS_LISTED = 10;

export type AccrualFacts = {
  /** Receipts not matched by an invoice posted by the period's end, and their value (the GRNI register). */
  receivedNotInvoiced: number;
  receivedValue: string;
  /** Sales order lines delivered by the period's end beyond what posted invoices billed, valued at the order's price. */
  deliveredNotInvoiced: number;
  deliveredValue: string;
  deliveredOrders: string[];
  deliveredOrderCount: number;
};

export async function accrualFacts(db: Queryable, entityId: string, endDate: string): Promise<AccrualFacts> {
  const [grni, delivered] = await Promise.all([
    reconcileGrni(db, entityId, endDate),
    db.query(
      `WITH lines AS (
         SELECT o.order_number, l.unit_price,
           (SELECT COALESCE(SUM(CASE WHEN m.movement_type = 'RETURN' THEN -m.quantity ELSE m.quantity END), 0) FROM inventory_movement m
            WHERE m.reference_type = 'sales_order_line' AND m.reference_id = l.id AND m.movement_type IN ('ISSUE', 'RETURN')
              AND m.status = 'POSTED' AND m.movement_date <= $2::date) AS delivered,
           (SELECT COALESCE(SUM(il.quantity), 0) FROM ar_invoice_line il JOIN ar_invoice i ON i.id = il.invoice_id
            WHERE il.sales_order_line_id = l.id AND i.status IN ('POSTED', 'PAID') AND i.invoice_date <= $2::date) AS invoiced
         FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id
         WHERE o.legal_entity_id = $1
       )
       SELECT order_number, ((delivered - invoiced) * unit_price)::numeric(19,4)::text AS value
       FROM lines WHERE delivered > invoiced
       ORDER BY order_number`,
      [entityId, endDate]
    ),
  ]);
  const rows = delivered.rows as Array<{ order_number: string; value: string }>;
  const orders = [...new Set(rows.map((r) => r.order_number))];
  return {
    receivedNotInvoiced: grni.openReceipts.length,
    receivedValue: grni.register,
    deliveredNotInvoiced: rows.length,
    deliveredValue: Money.toString(Money.sum(rows.map((r) => r.value))),
    deliveredOrders: orders.slice(0, ORDERS_LISTED),
    deliveredOrderCount: orders.length,
  };
}
