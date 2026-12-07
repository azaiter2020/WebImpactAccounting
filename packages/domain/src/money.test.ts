import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Money, assertMoney, createMoney } from './money.js';

const m = (n: number) => createMoney(n);

describe('Money', () => {
  it('does basic arithmetic', () => {
    expect(Money.add(m(10), m(2.5))).toBe(12.5);
    expect(Money.sub(m(10), m(2.5))).toBe(7.5);
    expect(Money.mul(m(4), m(2.5))).toBe(10);
    expect(Money.div(m(10), m(4))).toBe(2.5);
  });

  it('compares and classifies amounts', () => {
    expect(Money.cmp(m(1), m(2))).toBe(-1);
    expect(Money.cmp(m(2), m(1))).toBe(1);
    expect(Money.cmp(m(2), m(2))).toBe(0);
    expect(Money.isZero(Money.ZERO)).toBe(true);
    expect(Money.isPositive(m(0.01))).toBe(true);
    expect(Money.isNegative(m(-0.01))).toBe(true);
    expect(Money.abs(m(-3))).toBe(3);
    expect(Money.max(m(1), m(3))).toBe(3);
    expect(Money.min(m(1), m(3))).toBe(1);
  });

  it('rounds and formats to 4 decimal places by default', () => {
    expect(Money.round(m(1.23456))).toBe(1.2346);
    expect(Money.round(m(1.25), 1)).toBe(1.3);
    expect(Money.toString(m(1.5))).toBe('1.5000');
    expect(Money.toFixed(m(1.5), 2)).toBe('1.50');
  });

  it('creates from numbers and strings', () => {
    expect(createMoney('12.75')).toBe(12.75);
    expect(Money.fromString('0.1')).toBe(0.1);
    expect(Money.toDecimal(Money.fromDecimal(3))).toBe(3);
  });

  it('assertMoney rejects non-finite or non-numeric values', () => {
    expect(assertMoney(5, 'amount')).toBe(5);
    expect(() => assertMoney('5', 'amount')).toThrow('amount must be a valid finite number');
    expect(() => assertMoney(Number.NaN, 'amount')).toThrow();
    expect(() => assertMoney(Number.POSITIVE_INFINITY, 'amount')).toThrow();
  });

  it('add/sub are inverse within 4-dp rounding', () => {
    const amount = fc.integer({ min: -1e9, max: 1e9 }).map((n) => m(n / 100));
    fc.assert(
      fc.property(amount, amount, (a, b) => Money.round(Money.sub(Money.add(a, b), b)) === Money.round(a))
    );
  });
});
