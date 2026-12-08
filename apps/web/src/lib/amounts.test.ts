import { describe, expect, it } from 'vitest';
import { amountString, formatAmount, parseAmount } from './amounts';

describe('parseAmount', () => {
  it('reads typed amounts as ten-thousandths', () => {
    expect(parseAmount('1,234.5')).toBe(BigInt(12_345_000));
    expect(parseAmount(' 0.0001 ')).toBe(BigInt(1));
    expect(parseAmount('.5')).toBe(BigInt(5000));
    expect(parseAmount('7.')).toBe(BigInt(70_000));
    expect(parseAmount('')).toBe(BigInt(0));
  });

  it('refuses negatives, five decimals and text', () => {
    for (const bad of ['-1', '1.00001', 'abc', '.', '1,,000', '1e3']) expect(parseAmount(bad)).toBeNull();
  });

  it('adds exactly where floats do not', () => {
    const sum = parseAmount('0.1')! + parseAmount('0.2')!;
    expect(amountString(sum)).toBe('0.3');
  });
});

describe('amountString', () => {
  it('writes plain decimals for the API', () => {
    expect(amountString(BigInt(12_345_000))).toBe('1234.5');
    expect(amountString(BigInt(1))).toBe('0.0001');
    expect(amountString(BigInt(-50_000))).toBe('-5');
    expect(amountString(BigInt(0))).toBe('0');
  });
});

describe('formatAmount', () => {
  it('formats exact amounts with separators, rounding half away from zero', () => {
    expect(formatAmount('1234567.891')).toBe('1,234,567.89');
    expect(formatAmount('-1234.005')).toBe('-1,234.01');
    expect(formatAmount('0.004')).toBe('0.00');
    expect(formatAmount('-0.004')).toBe('0.00');
    expect(formatAmount('999.995')).toBe('1,000.00');
    expect(formatAmount('89500', 0)).toBe('89,500');
    expect(formatAmount('abc')).toBe('abc');
  });

  it('formats numbers from the API without exponents', () => {
    expect(formatAmount(1500.25)).toBe('1,500.25');
    expect(formatAmount(0.0000001)).toBe('0.00');
    expect(formatAmount(123456789012.5, 0)).toBe('123,456,789,013');
  });
});
