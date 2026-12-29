import { describe, expect, it } from 'vitest';
import { decimal, inverseRateText, rateDecimal, rateText } from './decimal.js';

describe('decimal', () => {
  it('refuses a positive value the database would store as zero', () => {
    const amount = decimal('positive');
    expect(amount.parse('0.0001')).toBe('0.0001');
    expect(amount.parse(1250.5)).toBe('1250.5');
    for (const v of ['0', '0.00001', 0.00001, '-1']) expect(amount.safeParse(v).success, String(v)).toBe(false);
  });

  it('counts the places of what it is for', () => {
    expect(decimal('positive', 6).safeParse('0.000001').success).toBe(true);
    expect(decimal('positive', 2).safeParse('0.004').success).toBe(false);
  });

  it('keeps a rate exactly, with 8 to 16 decimals', () => {
    expect(rateDecimal().parse(1.1)).toBe('1.10000000');
    expect(rateDecimal().parse('0.0000111731843575')).toBe('0.0000111731843575');
    expect(rateDecimal().parse(0.0000111731843575)).toBe('0.0000111731843575');
    expect(rateText('0.00001117')).toBe('0.00001117');
    for (const v of ['0', '-1', '0.000000009', 1e-12, '100000000000', 1e20, 'x', Number.NaN]) expect(rateDecimal().safeParse(v).success, String(v)).toBe(false);
  });

  it('turns a rate round to 12 significant digits', () => {
    expect(inverseRateText('89500')).toBe('0.0000111731843575');
    expect(inverseRateText('0.9')).toBe('1.11111111111');
    expect(inverseRateText('0.00001')).toBe('100000.00000000');
  });

  it('leaves other values alone', () => {
    expect(decimal().parse('-0.00001')).toBe('-0.00001');
    expect(decimal('nonnegative').parse('-0.00')).toBe('0.00');
  });
});
