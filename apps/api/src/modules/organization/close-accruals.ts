import { Money } from '@impact-erp/domain';
import { reconcileGrni } from '../ar-ap-cash/goods-receipt-matching.js';

/**
 * For the period close: the cut-off a reviewer checks for accruals. Goods
 * received by the period's end but not yet invoiced by the supplier (already
 * accrued, on the goods received not invoiced account), and goods delivered to
 * customers by the period's end but not yet invoiced (revenue not yet
 * recognised: a cut-off question). Accruals of services, rent and the like
 * are the accountant's to judge; nothing here is refused. Also what the system itself releases or
 * undoes by the period's end and has not: prepayment / deferred income months due but not posted (or
 * schedules not approved yet), and accruals whose automatic reversal is due but waiting. And employee
 * expense claims dated by the period end not yet approved (their expenses are not in the books yet).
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
  /** Months of running prepayment / deferred income schedules due by the period end and not posted, by schedule code. */
  amortizationMonthsDue: number;
  amortizationSchedules: string[];
  /** Schedules starting by the period end still waiting for approval. */
  amortizationAwaitingApproval: number;
  /** Posted journals due to reverse themselves by the period end whose reversal is not posted. */
  reversalsWaiting: number;
  reversalJournals: string[];
  /** Expense claims dated by the period end still draft, submitted or sent back, and what they total. */
  claimsNotPosted: number;
  claimsNotPostedValue: string;
};

export async function accrualFacts(db: Queryable, entityId: string, endDate: string): Promise<AccrualFacts> {
  const [grni, delivered, amortization, awaiting, reversals, claims] = await Promise.all([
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
    db.query(
      `SELECT s.code, count(*)::int AS due
       FROM amortization_schedule s CROSS JOIN LATERAL generate_series(1, s.months) AS n
       WHERE s.legal_entity_id = $1 AND s.status = 'ACTIVE'
         AND (s.start_month + make_interval(months => n) - interval '1 day')::date <= $2::date
         AND NOT EXISTS (SELECT 1 FROM amortization_posting p WHERE p.schedule_id = s.id AND p.instalment = n)
       GROUP BY s.code ORDER BY s.code`,
      [entityId, endDate]
    ),
    db.query(
      `SELECT count(*)::int AS n FROM amortization_schedule WHERE legal_entity_id = $1 AND status = 'DRAFT' AND start_month <= $2::date`,
      [entityId, endDate]
    ),
    db.query(
      `SELECT j.journal_number FROM journal_header j
       WHERE j.legal_entity_id = $1 AND j.status = 'POSTED' AND j.reverse_on IS NOT NULL AND j.reverse_on <= $2::date
         AND NOT EXISTS (SELECT 1 FROM journal_header r WHERE r.legal_entity_id = j.legal_entity_id AND r.idempotency_key = 'auto-reversal:' || j.id::text)
       ORDER BY j.reverse_on, j.journal_number`,
      [entityId, endDate]
    ),
    db.query(
      `SELECT count(*)::int AS n, COALESCE(SUM(total), 0)::text AS value FROM expense_claim
       WHERE legal_entity_id = $1 AND status IN ('DRAFT', 'SUBMITTED', 'REJECTED') AND claim_date <= $2::date`,
      [entityId, endDate]
    ),
  ]);
  const claimed = claims.rows[0] as { n: number; value: string };
  const rows = delivered.rows as Array<{ order_number: string; value: string }>;
  const orders = [...new Set(rows.map((r) => r.order_number))];
  const due = amortization.rows as Array<{ code: string; due: number }>;
  const waiting = (reversals.rows as Array<{ journal_number: string }>).map((r) => r.journal_number);
  return {
    receivedNotInvoiced: grni.openReceipts.length,
    receivedValue: grni.register,
    deliveredNotInvoiced: rows.length,
    deliveredValue: Money.toString(Money.sum(rows.map((r) => r.value))),
    deliveredOrders: orders.slice(0, ORDERS_LISTED),
    deliveredOrderCount: orders.length,
    amortizationMonthsDue: due.reduce((sum, d) => sum + d.due, 0),
    amortizationSchedules: due.map((d) => d.code).slice(0, ORDERS_LISTED),
    amortizationAwaitingApproval: (awaiting.rows[0] as { n: number }).n,
    reversalsWaiting: waiting.length,
    reversalJournals: waiting.slice(0, ORDERS_LISTED),
    claimsNotPosted: claimed.n,
    claimsNotPostedValue: Money.toString(claimed.value),
  };
}
