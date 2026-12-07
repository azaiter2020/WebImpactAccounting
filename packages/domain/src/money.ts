import { Decimal } from 'decimal.js';

/**
 * Money is an exact decimal amount, never a binary float.
 *
 * Amounts are stored in Postgres as NUMERIC(19,4), so MONEY_SCALE is 4 and
 * rounding is half-up (away from zero for negatives), which is also what
 * Postgres does when it rounds a NUMERIC. Arithmetic is exact; call round()
 * where a value is about to be stored or compared at storage precision.
 *
 * Build values from strings when you have them (pg returns NUMERIC columns as
 * strings). A JS number is converted through its shortest decimal form, so
 * 0.1 becomes exactly 0.1, not 0.1000000000000000055511151231257827.
 */
export const MONEY_SCALE = 4;

// A private Decimal constructor so the global Decimal settings are never changed.
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

declare const _moneyBrand: unique symbol;
export type Money = Decimal & { readonly [_moneyBrand]: 'Money' };

export type MoneyInput = Money | Decimal | number | string;

function of(value: MoneyInput): Money {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`Not a finite amount: ${value}`);
  }
  if (typeof value === 'string' && value.trim() === '') {
    throw new Error('Empty amount');
  }
  const d = new D(value);
  if (!d.isFinite()) throw new Error(`Not a finite amount: ${String(value)}`);
  return d as unknown as Money;
}

const wrap = (d: Decimal): Money => d as unknown as Money;

export const Money = {
  ZERO: of(0),

  /** Build Money from a number, a decimal string, or a Decimal. Throws on NaN/Infinity/garbage. */
  of,

  /** Null, undefined and '' become ZERO; anything else goes through of(). */
  orZero(value: MoneyInput | null | undefined): Money {
    if (value === null || value === undefined || value === '') return Money.ZERO;
    return of(value);
  },

  fromDecimal(d: Decimal): Money {
    return of(d);
  },

  toDecimal(m: Money): Decimal {
    return m;
  },

  fromString(s: string): Money {
    return of(s);
  },

  /** Fixed-point string, rounded half-up. Use this to send a value to a NUMERIC column. */
  toString(m: MoneyInput, decimalPlaces = MONEY_SCALE): string {
    return of(m).toFixed(decimalPlaces, Decimal.ROUND_HALF_UP);
  },

  /** For JSON responses that still carry numbers. Round first; the result is display-only. */
  toNumber(m: MoneyInput, decimalPlaces = MONEY_SCALE): number {
    return Number(Money.toString(m, decimalPlaces));
  },

  add(a: MoneyInput, b: MoneyInput): Money {
    return wrap(of(a).plus(of(b)));
  },

  sub(a: MoneyInput, b: MoneyInput): Money {
    return wrap(of(a).minus(of(b)));
  },

  mul(a: MoneyInput, b: MoneyInput): Money {
    return wrap(of(a).times(of(b)));
  },

  div(a: MoneyInput, b: MoneyInput): Money {
    const divisor = of(b);
    if (divisor.isZero()) throw new Error('Division by zero');
    return wrap(of(a).dividedBy(divisor));
  },

  sum(values: Iterable<MoneyInput>): Money {
    let total: Decimal = Money.ZERO;
    for (const v of values) total = total.plus(of(v));
    return wrap(total);
  },

  cmp(a: MoneyInput, b: MoneyInput): number {
    return of(a).comparedTo(of(b));
  },

  eq(a: MoneyInput, b: MoneyInput): boolean {
    return of(a).equals(of(b));
  },

  gt(a: MoneyInput, b: MoneyInput): boolean {
    return of(a).greaterThan(of(b));
  },

  lt(a: MoneyInput, b: MoneyInput): boolean {
    return of(a).lessThan(of(b));
  },

  abs(m: MoneyInput): Money {
    return wrap(of(m).abs());
  },

  neg(m: MoneyInput): Money {
    return wrap(of(m).negated());
  },

  isZero(m: MoneyInput): boolean {
    return of(m).isZero();
  },

  isPositive(m: MoneyInput): boolean {
    return of(m).greaterThan(0);
  },

  isNegative(m: MoneyInput): boolean {
    return of(m).lessThan(0);
  },

  max(a: MoneyInput, b: MoneyInput): Money {
    return Money.cmp(a, b) >= 0 ? of(a) : of(b);
  },

  min(a: MoneyInput, b: MoneyInput): Money {
    return Money.cmp(a, b) <= 0 ? of(a) : of(b);
  },

  /** Round half-up to storage precision (or the given number of places). */
  round(m: MoneyInput, decimalPlaces = MONEY_SCALE): Money {
    return wrap(of(m).toDecimalPlaces(decimalPlaces, Decimal.ROUND_HALF_UP));
  },

  toFixed(m: MoneyInput, decimalPlaces = MONEY_SCALE): string {
    return Money.toString(m, decimalPlaces);
  },

  /** True when the value has no more than `decimalPlaces` digits after the point. */
  hasScale(m: MoneyInput, decimalPlaces = MONEY_SCALE): boolean {
    return of(m).decimalPlaces() <= decimalPlaces;
  },
};

export function createMoney(amount: MoneyInput): Money {
  return Money.of(amount);
}

export function assertMoney(value: unknown, fieldName: string): Money {
  if (typeof value === 'number' && Number.isFinite(value)) return Money.of(value);
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Money.of(value.trim());
  if (Decimal.isDecimal(value) && (value as Decimal).isFinite()) return Money.of(value);
  throw new Error(`${fieldName} must be a valid finite amount`);
}
