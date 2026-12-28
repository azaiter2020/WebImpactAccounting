import { Money, type MoneyInput } from '@impact-erp/domain';
import { QUANTITY_SCALE } from './inventory-valuation.js';

/**
 * Manufacturing arithmetic (migration 20261220170000), kept pure so it can be
 * tested without a database.
 *
 * A bill of materials makes `output` of a finished good from each line's
 * quantity, plus its scrap allowance. An order for `planned` needs each line
 * scaled to it. Materials returned from an order go back at what they were
 * issued at on that order (their share of the line's issued value), so the
 * order's work in progress is always exactly what it still holds.
 */

const qty = (m: MoneyInput) => Money.toString(Money.round(m, QUANTITY_SCALE), QUANTITY_SCALE);

/** How much of a material an order for `planned` needs: quantity / (1 - scrap%) scaled from the bill's output. */
export function requiredQuantity(line: { quantity: MoneyInput; scrapPercent: MoneyInput }, output: MoneyInput, planned: MoneyInput): string {
  const scaled = Money.div(Money.mul(line.quantity, planned), output);
  const kept = Money.sub(1, Money.div(line.scrapPercent, 100));
  return qty(Money.div(scaled, kept));
}

/** The value of `quantity` going back from an order line that holds `issuedQuantity` worth `issuedValue`. */
export function returnedValue(issuedQuantity: MoneyInput, issuedValue: MoneyInput, quantity: MoneyInput): { value: string } | { code: string; problem: string } {
  if (!Money.isPositive(quantity)) return { code: 'validation_quantity_positive', problem: 'The quantity must be more than zero' };
  if (Money.gt(Money.round(quantity, QUANTITY_SCALE), Money.round(issuedQuantity, QUANTITY_SCALE))) {
    return { code: 'production_return_exceeds', problem: `Only ${qty(issuedQuantity)} was issued to the order` };
  }
  if (Money.eq(Money.round(quantity, QUANTITY_SCALE), Money.round(issuedQuantity, QUANTITY_SCALE))) return { value: Money.toString(issuedValue) };
  return { value: Money.toString(Money.round(Money.div(Money.mul(issuedValue, quantity), issuedQuantity))) };
}

/** What completing an order puts into finished goods: the materials it holds plus the conversion cost applied. */
export function finishedCost(lines: Array<{ issuedValue: MoneyInput }>, conversionCost: MoneyInput, produced: MoneyInput) {
  const material = Money.sum(lines.map((l) => l.issuedValue));
  const value = Money.add(material, conversionCost);
  return {
    material: Money.toString(material),
    conversion: Money.toString(Money.round(conversionCost)),
    value: Money.toString(value),
    unitCost: Money.isPositive(produced) ? Money.toString(Money.div(value, produced)) : Money.toString(0),
  };
}
