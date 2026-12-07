import { describe, expect, it } from 'vitest';
import {
  createCurrencyCode,
  formatCurrencyAmount,
  getCurrencyInfo,
  getCurrencyMinorUnits,
  getCurrencyName,
  getCurrencyPrecision,
  getCurrencySymbol,
  isValidCurrencyCode,
  listActiveCurrencies,
  parseCurrencyAmount,
  type CurrencyCode,
} from './currency.js';

const USD = 'USD' as CurrencyCode;

describe('currency codes', () => {
  it('normalizes supported codes to upper case', () => {
    expect(createCurrencyCode('usd')).toBe('USD');
    expect(createCurrencyCode('LBP')).toBe('LBP');
  });

  it('rejects unsupported codes', () => {
    expect(() => createCurrencyCode('XYZ')).toThrow('Unsupported currency code');
    expect(isValidCurrencyCode('XYZ')).toBe(false);
    expect(isValidCurrencyCode('eur')).toBe(true);
  });

  it('exposes currency metadata', () => {
    expect(getCurrencyInfo(createCurrencyCode('KWD')).minorUnits).toBe(3);
    expect(getCurrencyMinorUnits(createCurrencyCode('LBP'))).toBe(0);
    expect(getCurrencyPrecision(createCurrencyCode('BHD'))).toBe(6);
    expect(getCurrencySymbol(USD)).toBe('$');
    expect(getCurrencyName(createCurrencyCode('LBP'), 'ar')).toBe('ليرة لبنانية');
    expect(getCurrencyName(createCurrencyCode('LBP'))).toBe('Lebanese Pound');
    expect(() => getCurrencyInfo('XYZ' as CurrencyCode)).toThrow('Currency not found');
  });

  it('falls back sensibly for unknown codes', () => {
    const unknown = 'XYZ' as CurrencyCode;
    expect(getCurrencyPrecision(unknown)).toBe(4);
    expect(getCurrencyMinorUnits(unknown)).toBe(2);
    expect(getCurrencySymbol(unknown)).toBe('XYZ');
    expect(getCurrencyName(unknown)).toBe('XYZ');
  });

  it('lists only active currencies, including the base ones', () => {
    const codes = listActiveCurrencies().map((c) => c.code);
    expect(codes).toContain('USD');
    expect(codes).toContain('LBP');
    expect(listActiveCurrencies().every((c) => c.isActive)).toBe(true);
  });
});

describe('formatCurrencyAmount', () => {
  it('uses the currency minor units', () => {
    expect(formatCurrencyAmount(1234.5, USD)).toBe('$1,234.50');
    expect(formatCurrencyAmount(1234.5678, createCurrencyCode('KWD'))).toContain('1,234.568');
    expect(formatCurrencyAmount(1500000.4, createCurrencyCode('LBP'))).toContain('1,500,000');
    expect(formatCurrencyAmount(1500000.4, createCurrencyCode('LBP'))).not.toContain('.4');
  });
});

describe('parseCurrencyAmount', () => {
  it.each([
    ['1234.56', 1234.56],
    ['1,234.56', 1234.56],
    ['1,234,567.89', 1234567.89],
    ['1.234,56', 1234.56],
    ['1.234.567,89', 1234567.89],
    ['1.234.567', 1234567],
    ['12,5', 12.5],
    ['1,234', 1234],
    ['$ 1 234.50', 1234.5],
    ['.75', 0.75],
    ['0', 0],
    ['-12.5', -12.5],
    ['(1,000.00)', -1000],
    ['USD -42', -42],
  ])('parses %j as %d', (input, expected) => {
    expect(parseCurrencyAmount(input, USD)).toBe(expected);
  });

  it.each(['', 'abc', '1.2.3,4.5', '12,34,56'])('rejects %j', (input) => {
    expect(() => parseCurrencyAmount(input, USD)).toThrow('Invalid currency amount');
  });
});
