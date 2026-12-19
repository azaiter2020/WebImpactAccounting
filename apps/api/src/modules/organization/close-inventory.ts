import { Money } from '@impact-erp/domain';
import { reconcileInventory } from '../sales-procurement-inventory/inventory-valuation.js';

/**
 * For the period close: inventory valuation and counts. The stock value at the
 * period's end against the inventory accounts (the same reconciliation the
 * inventory screen shows), the stock counts recorded in the period and what
 * they changed, and the items in stock that no count in the period covered.
 * Whether every item must be counted every period is the company's policy
 * (cycle counts are common), so uncounted items are shown, not refused.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** At most this many uncounted items are listed; `notCountedCount` says how many there are. */
export const NOT_COUNTED_LISTED = 10;

export type InventoryFacts = {
  /** Items with stock at the period's end, and its value (weighted average). */
  itemsInStock: number;
  stockValue: string;
  /** Stock value less the inventory accounts' balance, after entries made by hand; zero when the valuation is all posted. */
  unexplained: string;
  posted: boolean;
  /** Stock counts dated in the period, how many found a difference, and the value they changed. */
  counts: number;
  countsWithDifference: number;
  countValueChange: string;
  /** Items in stock at the period's end with no count in the period. */
  notCounted: string[];
  notCountedCount: number;
};

export async function inventoryFacts(db: Queryable, entityId: string, startDate: string, endDate: string): Promise<InventoryFacts> {
  const [reconciliation, stock, counts] = await Promise.all([
    reconcileInventory(db, entityId, endDate),
    db.query(
      `WITH held AS (
         SELECT m.item_id, SUM(m.quantity_change) AS quantity
         FROM inventory_movement m
         WHERE m.legal_entity_id = $1 AND m.status = 'POSTED' AND m.movement_date <= $3::date
         GROUP BY m.item_id HAVING SUM(m.quantity_change) <> 0
       )
       SELECT i.code,
         EXISTS (SELECT 1 FROM inventory_movement c WHERE c.item_id = held.item_id AND c.legal_entity_id = $1 AND c.status = 'POSTED'
                 AND c.movement_type = 'COUNT' AND c.movement_date BETWEEN $2::date AND $3::date) AS counted
       FROM held JOIN item i ON i.id = held.item_id
       ORDER BY i.code`,
      [entityId, startDate, endDate]
    ),
    db.query(
      `SELECT count(*)::int AS counts, count(*) FILTER (WHERE quantity_change <> 0)::int AS with_difference,
         COALESCE(SUM(value_change), 0)::text AS value_change
       FROM inventory_movement
       WHERE legal_entity_id = $1 AND status = 'POSTED' AND movement_type = 'COUNT' AND movement_date BETWEEN $2::date AND $3::date`,
      [entityId, startDate, endDate]
    ),
  ]);
  const held = stock.rows as Array<{ code: string; counted: boolean }>;
  const notCounted = held.filter((h) => !h.counted).map((h) => h.code);
  const c = counts.rows[0] as { counts: number; with_difference: number; value_change: string };
  return {
    itemsInStock: held.length,
    stockValue: reconciliation.stockValue,
    unexplained: reconciliation.unexplained,
    posted: Money.eq(reconciliation.unexplained, '0'),
    counts: c.counts,
    countsWithDifference: c.with_difference,
    countValueChange: c.value_change,
    notCounted: notCounted.slice(0, NOT_COUNTED_LISTED),
    notCountedCount: notCounted.length,
  };
}
