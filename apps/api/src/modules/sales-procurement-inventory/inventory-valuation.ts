import { Money, type MoneyInput } from '@impact-erp/domain';

/**
 * Inventory at moving weighted average cost (decided 2026-12-12; migration
 * 20261212120000).
 *
 * A warehouse's stock of an item is a quantity and an exact value; the average
 * cost is value / quantity. A receipt adds at its own cost; anything going out
 * leaves at the average, and the last unit out takes whatever value is left,
 * so a warehouse never holds value without stock. Stock never goes negative.
 *
 * Each movement records what it did to the company's stock (quantity_change,
 * value_change). The inventory reconciliation sums those as of a date and
 * compares them with the ledger.
 */

export const QUANTITY_SCALE = 6;

/** `writtenDown`: how much of the value was written down to net realisable value and still stands. */
export type StockPosition = { quantity: MoneyInput; value: MoneyInput; writtenDown?: MoneyInput };

export type MovementInput =
  | { kind: 'RECEIPT'; quantity: MoneyInput; unitCost: MoneyInput }
  /** A receipt whose whole value is known to the last digit (bought on a supplier invoice). */
  | { kind: 'RECEIPT_VALUE'; quantity: MoneyInput; value: MoneyInput }
  | { kind: 'ISSUE' | 'TRANSFER'; quantity: MoneyInput }
  | { kind: 'ADJUSTMENT'; direction: 'INCREASE' | 'DECREASE'; quantity: MoneyInput; unitCost?: MoneyInput | undefined }
  | { kind: 'COUNT'; counted: MoneyInput; unitCost?: MoneyInput | undefined }
  /** Goods coming back from a customer, at the value they went out at (worked out from the deliveries). */
  | { kind: 'RETURN'; quantity: MoneyInput; value: MoneyInput }
  /**
   * Goods going back to a supplier at the receipt's cost (`value`), never more than is on hand. The stock gives
   * up that value unless it would then hold nothing (it gives up all it holds) or no value for what is left
   * (it gives up the average); the difference from `value` is a price variance.
   */
  | { kind: 'SUPPLIER_RETURN'; quantity: MoneyInput; value: MoneyInput }
  /**
   * Stock written down to its net realisable value (IAS 2.28-33): all of it in
   * the warehouse (`quantity` must be what is on hand), now worth `unitValue`
   * each; no quantity changes. Only ever down.
   */
  | { kind: 'WRITE_DOWN'; quantity: MoneyInput; unitValue: MoneyInput }
  /**
   * A write-down reversed because the value came back (IAS 2.33-34): all the stock in the warehouse, now
   * worth `unitValue` each, never more than the write-down still standing (so never above cost).
   */
  | { kind: 'WRITE_DOWN_REVERSAL'; quantity: MoneyInput; unitValue: MoneyInput };

/** What a movement does to the warehouse it is recorded against (a transfer: the warehouse it leaves). */
export type Valuation =
  /** `writtenDownChange`: what a write-down or its reversal does to the write-down standing. */
  | { quantityChange: string; valueChange: string; writtenDownChange?: string }
  | { refusal: string; status: 400 | 409; code: string; details?: Record<string, string> };

const qty = (m: MoneyInput) => Money.toString(m, QUANTITY_SCALE);
const money = (m: MoneyInput) => Money.toString(m);

/** Taking `quantity` out at the average; refused beyond what is on hand. */
function out(stock: StockPosition, quantity: MoneyInput): Valuation {
  if (Money.gt(Money.round(quantity, QUANTITY_SCALE), Money.round(stock.quantity, QUANTITY_SCALE))) {
    return {
      refusal: `Only ${qty(stock.quantity)} on hand: ${qty(quantity)} cannot be taken out`, status: 409,
      code: 'stock_insufficient', details: { onHand: qty(stock.quantity), quantity: qty(quantity) },
    };
  }
  const value = Money.eq(quantity, stock.quantity)
    ? Money.of(stock.value)
    : Money.round(Money.div(Money.mul(stock.value, quantity), stock.quantity));
  return { quantityChange: qty(Money.neg(quantity)), valueChange: money(Money.neg(value)) };
}

/** Adding `quantity` at `unitCost`, or at the average when none is given. */
function into(stock: StockPosition, quantity: MoneyInput, unitCost: MoneyInput | undefined): Valuation {
  let value;
  if (unitCost !== undefined) {
    value = Money.round(Money.mul(quantity, unitCost));
  } else if (Money.isPositive(stock.quantity)) {
    value = Money.round(Money.div(Money.mul(stock.value, quantity), stock.quantity));
  } else {
    return { refusal: 'There is none of this item here to take an average cost from: give the unit cost', status: 400, code: 'no_average_cost' };
  }
  return { quantityChange: qty(quantity), valueChange: money(value) };
}

/** Value brought back to `worth`, never more than the write-down standing. */
function reversal(stock: StockPosition, worth: ReturnType<typeof Money.round>, unitValue: MoneyInput): Valuation {
  const standing = Money.round(stock.writtenDown ?? 0);
  if (!Money.isPositive(standing)) {
    return { refusal: 'No write-down of this stock still stands: there is nothing to reverse', status: 409, code: 'write_down_none' };
  }
  const back = Money.sub(worth, stock.value);
  if (!Money.isPositive(back)) {
    const average = Money.toString(Money.div(stock.value, stock.quantity));
    return {
      refusal: `${Money.toString(unitValue)} each is not above the stock's value ${average}: there is nothing to bring back`, status: 400,
      code: 'write_down_reversal_not_above', details: { average, value: Money.toString(unitValue) },
    };
  }
  if (Money.gt(back, standing)) {
    const most = Money.toString(Money.div(Money.add(stock.value, standing), stock.quantity));
    return {
      refusal: `Only ${money(standing)} of write-downs still stands: at most ${most} each`, status: 400,
      code: 'write_down_reversal_too_large', details: { standing: money(standing), most },
    };
  }
  return { quantityChange: qty(0), valueChange: money(back), writtenDownChange: money(Money.neg(back)) };
}

export function valueMovement(stock: StockPosition, movement: MovementInput): Valuation {
  switch (movement.kind) {
    case 'RECEIPT':
      return into(stock, movement.quantity, movement.unitCost);
    case 'ISSUE':
    case 'TRANSFER':
      return out(stock, movement.quantity);
    case 'RETURN':
    case 'RECEIPT_VALUE':
      return { quantityChange: qty(movement.quantity), valueChange: money(Money.round(movement.value)) };
    case 'SUPPLIER_RETURN': {
      const atAverage = out(stock, movement.quantity);
      if ('refusal' in atAverage) return atAverage;
      const emptied = Money.eq(Money.round(movement.quantity, QUANTITY_SCALE), Money.round(stock.quantity, QUANTITY_SCALE));
      const fromReceipt = Money.round(movement.value);
      if (emptied || !Money.gt(stock.value, fromReceipt)) return atAverage;
      return { quantityChange: atAverage.quantityChange, valueChange: money(Money.neg(fromReceipt)) };
    }
    case 'ADJUSTMENT':
      return movement.direction === 'INCREASE'
        ? into(stock, movement.quantity, movement.unitCost)
        : out(stock, movement.quantity);
    case 'WRITE_DOWN':
    case 'WRITE_DOWN_REVERSAL': {
      if (!Money.eq(Money.round(movement.quantity, QUANTITY_SCALE), Money.round(stock.quantity, QUANTITY_SCALE)) || !Money.isPositive(stock.quantity)) {
        return {
          refusal: `${qty(stock.quantity)} is on hand, not ${qty(movement.quantity)}: write down what is there`, status: 409,
          code: 'write_down_quantity_changed', details: { onHand: qty(stock.quantity), quantity: qty(movement.quantity) },
        };
      }
      const worth = Money.round(Money.mul(movement.quantity, movement.unitValue));
      if (movement.kind === 'WRITE_DOWN_REVERSAL') return reversal(stock, worth, movement.unitValue);
      if (!Money.gt(stock.value, worth)) {
        const average = Money.toString(Money.div(stock.value, stock.quantity));
        return {
          refusal: `${Money.toString(movement.unitValue)} each is not below the average cost ${average}: there is nothing to write down`, status: 400,
          code: 'write_down_not_below_cost', details: { average, value: Money.toString(movement.unitValue) },
        };
      }
      return { quantityChange: qty(0), valueChange: money(Money.sub(worth, stock.value)), writtenDownChange: money(Money.sub(stock.value, worth)) };
    }
    case 'COUNT': {
      const difference = Money.sub(movement.counted, stock.quantity);
      if (Money.isZero(difference)) return { quantityChange: qty(0), valueChange: money(0) };
      return Money.isPositive(difference)
        ? into(stock, difference, movement.unitCost)
        : out(stock, Money.neg(difference));
    }
  }
}

/** The unit cost a movement went at (shown on it): its value over its quantity. */
export function movementUnitCost(valuation: { quantityChange: string; valueChange: string }): string {
  return Money.isZero(valuation.quantityChange)
    ? money(0)
    : money(Money.abs(Money.div(valuation.valueChange, valuation.quantityChange)));
}

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type InventoryReconciliation = {
  asOfDate: string;
  currency: string;
  /** Stock on the date, from the movements dated on or before it. */
  onHandQuantity: string;
  stockValue: string;
  ledgerBalance: string;
  /** Ledger less stock value. */
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; stockValue: string; ledger: string; difference: string }>;
  /** Stock value of items with no inventory account: it cannot be on the ledger. */
  unassignedStockValue: string;
  /** Ledger entries on the inventory accounts that no stock movement made. */
  otherEntries: Array<{
    journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null;
    accountCode: string; amount: string;
  }>;
  otherEntriesTotal: string;
  /** Difference less the other entries: zero when every movement agrees with its journal. */
  unexplained: string;
};

/**
 * Stock value against the ledger, as of a date, in the company's currency, by
 * inventory account. Mirrors the receivables and payables reconciliation.
 */
export async function reconcileInventory(db: Queryable, entityId: string, asOf: string): Promise<InventoryReconciliation> {
  const entity = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined;

  const stock = (await db.query(
    `SELECT i.inventory_account_id AS account_id, SUM(m.quantity_change)::text AS quantity, SUM(m.value_change)::text AS value
     FROM inventory_movement m JOIN item i ON i.id = m.item_id
     WHERE m.legal_entity_id = $1 AND m.status = 'POSTED' AND m.movement_date <= $2::date
     GROUP BY i.inventory_account_id`,
    [entityId, asOf]
  )).rows as Array<{ account_id: string | null; quantity: string; value: string }>;

  const accounts = (await db.query(
    `SELECT a.id, a.code, a.name_en FROM account a
     WHERE a.id IN (SELECT inventory_account_id FROM item WHERE legal_entity_id = $1 AND inventory_account_id IS NOT NULL)
     ORDER BY a.code`,
    [entityId]
  )).rows as Array<{ id: string; code: string; name_en: string }>;
  const ids = accounts.map((a) => a.id);

  const ledger = (await db.query(
    `SELECT l.account_id, SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
     GROUP BY l.account_id`,
    [entityId, asOf, ids]
  )).rows as Array<{ account_id: string; amount: string }>;

  const others = (await db.query(
    `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description, a.code,
            SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id JOIN account a ON a.id = l.account_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
       AND h.source NOT IN ('INVENTORY', 'PRODUCTION', 'OPENING_BALANCE')
     GROUP BY h.id, a.code
     ORDER BY h.accounting_date, h.journal_number, a.code`,
    [entityId, asOf, ids]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; code: string; amount: string }>;

  const valueOf = new Map(stock.map((s) => [s.account_id, s.value]));
  const ledgerOf = new Map(ledger.map((l) => [l.account_id, l.amount]));
  const accountRows = accounts.map((a) => {
    const value = Money.orZero(valueOf.get(a.id));
    const led = Money.orZero(ledgerOf.get(a.id));
    return {
      accountId: a.id, code: a.code, name: a.name_en,
      stockValue: money(value), ledger: money(led), difference: money(Money.sub(led, value)),
    };
  });
  const stockValue = Money.sum(stock.map((s) => s.value));
  const unassigned = Money.orZero(valueOf.get(null));
  const ledgerBalance = Money.sum(accountRows.map((a) => a.ledger));
  const difference = Money.sub(ledgerBalance, stockValue);
  const otherEntries = others.map((o) => ({
    journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source,
    description: o.description, accountCode: o.code, amount: money(o.amount),
  }));
  const otherEntriesTotal = Money.sum(otherEntries.map((o) => o.amount));
  return {
    asOfDate: asOf,
    currency: String(entity?.base_currency ?? '').trim(),
    onHandQuantity: qty(Money.sum(stock.map((s) => s.quantity))),
    stockValue: money(stockValue),
    ledgerBalance: money(ledgerBalance),
    difference: money(difference),
    accounts: accountRows,
    unassignedStockValue: money(unassigned),
    otherEntries,
    otherEntriesTotal: money(otherEntriesTotal),
    unexplained: money(Money.sub(difference, otherEntriesTotal)),
  };
}
