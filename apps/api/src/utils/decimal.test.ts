import { describe, expect, it } from 'vitest';
import { decimal } from './decimal.js';

describe('decimal', () => {
  it('refuses a positive value the database would store as zero', () => {
    const amount = decimal('positive');
    expect(amount.parse('0.0001')).toBe('0.0001');
    expect(amount.parse(1250.5)).toBe('1250.5');
    for (const v of ['0', '0.00001', 0.00001, '-1']) expect(amount.safeParse(v).success, String(v)).toBe(false);
  });

  it('counts the places of what it is for', () => {
    expect(decimal('positive', 8).parse('0.00001117')).toBe('0.00001117');
    expect(decimal('positive', 6).safeParse('0.000001').success).toBe(true);
    expect(decimal('positive', 2).safeParse('0.004').success).toBe(false);
  });

  it('leaves other values alone', () => {
    expect(decimal().parse('-0.00001')).toBe('-0.00001');
    expect(decimal('nonnegative').parse('-0.00')).toBe('0.00');
  });
});
