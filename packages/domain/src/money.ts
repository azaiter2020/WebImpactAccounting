import Decimal from 'decimal.js';

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -7,
  toExpPos: 21,
  minE: -999999,
  maxE: 999999,
  crypto: false,
});

declare const _moneyBrand: unique symbol;
export type Money = number & { readonly [_moneyBrand]: 'Money' };

export const Money = {
  ZERO: 0 as Money,

  fromDecimal(d: Decimal): Money {
    return d.toNumber() as Money;
  },

  toDecimal(m: Money): Decimal {
    return new Decimal(m);
  },

  fromString(s: string): Money {
    return new Decimal(s).toNumber() as Money;
  },

  toString(m: Money, decimalPlaces = 4): string {
    return Money.toDecimal(m).toFixed(decimalPlaces);
  },

  add(a: Money, b: Money): Money {
    return Money.fromDecimal(Money.toDecimal(a).plus(Money.toDecimal(b)));
  },

  sub(a: Money, b: Money): Money {
    return Money.fromDecimal(Money.toDecimal(a).minus(Money.toDecimal(b)));
  },

  mul(a: Money, b: Money): Money {
    return Money.fromDecimal(Money.toDecimal(a).times(Money.toDecimal(b)));
  },

  div(a: Money, b: Money): Money {
    return Money.fromDecimal(Money.toDecimal(a).dividedBy(Money.toDecimal(b)));
  },

  cmp(a: Money, b: Money): number {
    return Money.toDecimal(a).cmp(Money.toDecimal(b));
  },

  abs(m: Money): Money {
    return Money.fromDecimal(Money.toDecimal(m).abs());
  },

  isZero(m: Money): boolean {
    return Money.toDecimal(m).isZero();
  },

  isPositive(m: Money): boolean {
    return Money.toDecimal(m).isPositive();
  },

  isNegative(m: Money): boolean {
    return Money.toDecimal(m).isNegative();
  },

  max(a: Money, b: Money): Money {
    return Money.cmp(a, b) >= 0 ? a : b;
  },

  min(a: Money, b: Money): Money {
    return Money.cmp(a, b) <= 0 ? a : b;
  },

  round(m: Money, decimalPlaces = 4): Money {
    return Money.fromDecimal(Money.toDecimal(m).toDecimalPlaces(decimalPlaces, Decimal.ROUND_HALF_UP));
  },

  toFixed(m: Money, decimalPlaces = 4): string {
    return Money.toDecimal(m).toFixed(decimalPlaces);
  },
};

export function createMoney(amount: number | string | Decimal): Money {
  if (amount instanceof Decimal) {
    return Money.fromDecimal(amount);
  }
  if (typeof amount === 'string') {
    return Money.fromString(amount);
  }
  return amount as Money;
}

export function assertMoney(value: unknown, fieldName: string): Money {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value)) {
    throw new Error(`${fieldName} must be a valid finite number`);
  }
  return value as Money;
}