import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Money, assertMoney, createMoney } from './money.js';

const m = (n: number | string) => createMoney(n);
const str = (x: Money) => Money.toString(x);

describe('Money', () => {
  it('does basic arithmetic', () => {
    expect(str(Money.add(m(10), m(2.5)))).toBe('12.5000');
    expect(str(Money.sub(m(10), m(2.5)))).toBe('7.5000');
    expect(str(Money.mul(m(4), m(2.5)))).toBe('10.0000');
    expect(str(Money.div(m(10), m(4)))).toBe('2.5000');
    expect(() => Money.div(m(1), Money.ZERO)).toThrow('Division by zero');
  });

  it('is exact where binary floats are not', () => {
    // 0.1 + 0.2 === 0.30000000000000004 as floats.
    expect(Money.eq(Money.add(m(0.1), m(0.2)), m('0.3'))).toBe(true);
    // Summing 0.1 ten times gives 0.9999999999999999 as floats.
    expect(Money.eq(Money.sum(Array(10).fill(m(0.1))), m(1))).toBe(true);
    // 1.005 * 100 is 100.49999999999999 as floats, so float rounding goes the wrong way.
    expect(str(Money.round(m('1.005'), 2))).toBe('1.0100');
    // Large amounts (LBP) keep every digit; floats lose them past 2^53.
    expect(str(Money.add(m('9007199254740993'), m('0.0001')))).toBe('9007199254740993.0001');
  });

  it('compares and classifies amounts', () => {
    expect(Money.cmp(m(1), m(2))).toBe(-1);
    expect(Money.cmp(m(2), m(1))).toBe(1);
    expect(Money.cmp(m(2), m('2.0000'))).toBe(0);
    expect(Money.gt(m(2), m(1))).toBe(true);
    expect(Money.lt(m(2), m(1))).toBe(false);
    expect(Money.isZero(Money.ZERO)).toBe(true);
    expect(Money.isPositive(m(0.01))).toBe(true);
    expect(Money.isNegative(m(-0.01))).toBe(true);
    expect(str(Money.abs(m(-3)))).toBe('3.0000');
    expect(str(Money.neg(m(3)))).toBe('-3.0000');
    expect(str(Money.max(m(1), m(3)))).toBe('3.0000');
    expect(str(Money.min(m(1), m(3)))).toBe('1.0000');
  });

  it('rounds half-up (away from zero) to 4 decimal places by default', () => {
    expect(str(Money.round(m(1.23456)))).toBe('1.2346');
    expect(str(Money.round(m('1.00005')))).toBe('1.0001');
    expect(str(Money.round(m('-1.00005')))).toBe('-1.0001');
    expect(str(Money.round(m(1.25), 1))).toBe('1.3000');
    expect(Money.toString(m(1.5))).toBe('1.5000');
    expect(Money.toFixed(m(1.5), 2)).toBe('1.50');
    expect(Money.toNumber(m('1.23456'))).toBe(1.2346);
    expect(Money.hasScale(m('1.2345'))).toBe(true);
    expect(Money.hasScale(m('1.23456'))).toBe(false);
  });

  it('creates from numbers, strings and pg NUMERIC strings', () => {
    expect(str(createMoney('12.75'))).toBe('12.7500');
    expect(str(Money.fromString('0.1'))).toBe('0.1000');
    expect(Money.of(0.1).toString()).toBe('0.1');
    expect(str(Money.orZero(null))).toBe('0.0000');
    expect(str(Money.orZero(''))).toBe('0.0000');
    expect(str(Money.orZero('5.5000'))).toBe('5.5000');
    expect(() => Money.of(Number.NaN)).toThrow();
    expect(() => Money.of(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => Money.of('abc')).toThrow();
    expect(() => Money.of('')).toThrow();
  });

  it('assertMoney accepts finite numbers and decimal strings only', () => {
    expect(str(assertMoney(5, 'amount'))).toBe('5.0000');
    expect(str(assertMoney('5.25', 'amount'))).toBe('5.2500');
    expect(() => assertMoney('5e3', 'amount')).toThrow('amount must be a valid finite amount');
    expect(() => assertMoney('abc', 'amount')).toThrow();
    expect(() => assertMoney(Number.NaN, 'amount')).toThrow();
    expect(() => assertMoney(Number.POSITIVE_INFINITY, 'amount')).toThrow();
    expect(() => assertMoney(null, 'amount')).toThrow();
  });

  const cents = fc.integer({ min: -1e12, max: 1e12 }).map((n) => m(n / 100));

  it('add/sub are exact inverses', () => {
    fc.assert(fc.property(cents, cents, (a, b) => Money.eq(Money.sub(Money.add(a, b), b), a)));
  });

  it('addition is associative (it is not for floats)', () => {
    fc.assert(
      fc.property(cents, cents, cents, (a, b, c) =>
        Money.eq(Money.add(Money.add(a, b), c), Money.add(a, Money.add(b, c)))
      )
    );
  });

  it('a sum of 4-dp amounts never needs rounding', () => {
    const amount = fc.integer({ min: 0, max: 1e12 }).map((n) => m(n / 10000));
    fc.assert(fc.property(fc.array(amount, { maxLength: 50 }), (xs) => Money.hasScale(Money.sum(xs))));
  });
});
