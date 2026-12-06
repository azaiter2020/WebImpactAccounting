// For now, use number type with branding for type safety
// Decimal.js integration would require additional configuration

declare const _moneyBrand: unique symbol;
export type Money = number & { readonly [_moneyBrand]: 'Money' };

export const Money = {
  ZERO: 0 as Money,

  fromDecimal(d: number): Money {
    return d as Money;
  },

  toDecimal(m: Money): number {
    return m;
  },

  fromString(s: string): Money {
    return parseFloat(s) as Money;
  },

  toString(m: Money, decimalPlaces = 4): string {
    return m.toFixed(decimalPlaces);
  },

  add(a: Money, b: Money): Money {
    return (a + b) as Money;
  },

  sub(a: Money, b: Money): Money {
    return (a - b) as Money;
  },

  mul(a: Money, b: Money): Money {
    return (a * b) as Money;
  },

  div(a: Money, b: Money): Money {
    return (a / b) as Money;
  },

  cmp(a: Money, b: Money): number {
    return a < b ? -1 : a > b ? 1 : 0;
  },

  abs(m: Money): Money {
    return Math.abs(m) as Money;
  },

  isZero(m: Money): boolean {
    return m === 0;
  },

  isPositive(m: Money): boolean {
    return m > 0;
  },

  isNegative(m: Money): boolean {
    return m < 0;
  },

  max(a: Money, b: Money): Money {
    return a >= b ? a : b;
  },

  min(a: Money, b: Money): Money {
    return a <= b ? a : b;
  },

  round(m: Money, decimalPlaces = 4): Money {
    const factor = Math.pow(10, decimalPlaces);
    return (Math.round(m * factor) / factor) as Money;
  },

  toFixed(m: Money, decimalPlaces = 4): string {
    return m.toFixed(decimalPlaces);
  },
};

export function createMoney(amount: number | string): Money {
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