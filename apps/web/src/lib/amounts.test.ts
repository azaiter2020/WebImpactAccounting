import { describe, expect, it } from 'vitest';
import { amountString, convert, formatAmount, formatDeducted, parseAmount, parseRate, rateString } from './amounts';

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

describe('rates', () => {
  it('reads rates to eight decimals and refuses the rest', () => {
    expect(parseRate('1.15')).toBe(BigInt(115_000_000));
    expect(parseRate('0.00001111')).toBe(BigInt(1111));
    for (const bad of ['0', '', '-1', '1.123456789', 'x']) expect(parseRate(bad)).toBeNull();
    expect(rateString(BigInt(115_000_000))).toBe('1.15');
    expect(rateString(BigInt(100_000_000))).toBe('1');
  });

  it('converts half-up to ten-thousandths, like the API', () => {
    // 8,950,000 LBP at 0.00001111 = 99.4345 USD
    expect(convert(BigInt(89_500_000_000), BigInt(1111))).toBe(BigInt(994_345));
    expect(convert(BigInt(1), BigInt(50_000_000))).toBe(BigInt(1)); // 0.0001 x 0.5 = 0.00005 -> 0.0001
    expect(convert(BigInt(1), BigInt(49_999_999))).toBe(BigInt(0));
    expect(convert(BigInt(-1), BigInt(50_000_000))).toBe(BigInt(-1));
  });
});

describe('formatDeducted', () => {
  it('shows an amount taken away with the same minus sign as other negative amounts', () => {
    expect(formatDeducted('30.0000')).toBe('-30.00');
    expect(formatDeducted('500000')).toBe('-500,000.00');
    expect(formatDeducted('-12.5')).toBe('12.50');
    expect(formatDeducted('0.0000')).toBe('0.00');
  });
});
