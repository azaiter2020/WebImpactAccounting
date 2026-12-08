import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  createBusinessDate,
  createUtcDateTime,
  diffBusinessDays,
  endOfMonth,
  isAfter,
  isBefore,
  isSameDay,
  parseBusinessDate,
  parseUtcDateTime,
  startOfMonth,
  type BusinessDate,
} from './date.js';

const d = (s: string) => parseBusinessDate(s);

describe('business dates', () => {
  it('creates a YYYY-MM-DD date from a string or Date (in UTC)', () => {
    expect(createBusinessDate('2026-12-07')).toBe('2026-12-07');
    expect(createBusinessDate(new Date('2026-12-07T23:30:00Z'))).toBe('2026-12-07');
    expect(() => createBusinessDate('not a date')).toThrow('Invalid date');
  });

  it('parses only strict ISO dates', () => {
    expect(parseBusinessDate('2024-02-29')).toBe('2024-02-29');
    expect(() => parseBusinessDate('2026-1-7')).toThrow('Expected YYYY-MM-DD');
    expect(() => parseBusinessDate('07/12/2026')).toThrow('Expected YYYY-MM-DD');
    expect(() => parseBusinessDate('2026-13-01')).toThrow('Invalid business date');
  });

  it('adds days across month and year boundaries', () => {
    expect(addBusinessDays(d('2026-12-30'), 3)).toBe('2027-01-02');
    expect(addBusinessDays(d('2024-03-01'), -1)).toBe('2024-02-29');
  });

  it('diffs days, including across DST changes', () => {
    expect(diffBusinessDays(d('2026-01-01'), d('2026-12-31'))).toBe(364);
    expect(diffBusinessDays(d('2026-03-28'), d('2026-03-30'))).toBe(2);
    expect(diffBusinessDays(d('2026-02-10'), d('2026-02-01'))).toBe(-9);
  });

  it('compares dates', () => {
    expect(isBefore(d('2026-01-31'), d('2026-02-01'))).toBe(true);
    expect(isAfter(d('2026-01-31'), d('2026-02-01'))).toBe(false);
    expect(isSameDay(d('2026-02-01'), d('2026-02-01'))).toBe(true);
  });

  it.each([
    ['2026-02-15', '2026-02-01', '2026-02-28'],
    ['2024-02-15', '2024-02-01', '2024-02-29'],
    ['2026-12-31', '2026-12-01', '2026-12-31'],
    ['2026-01-01', '2026-01-01', '2026-01-31'],
  ])('month bounds of %s', (date, start, end) => {
    expect(startOfMonth(date as BusinessDate)).toBe(start);
    expect(endOfMonth(date as BusinessDate)).toBe(end);
  });
});

describe('UTC date-times', () => {
  it('normalizes to ISO-8601 UTC with milliseconds', () => {
    expect(createUtcDateTime('2026-12-07T10:00:00+02:00')).toBe('2026-12-07T08:00:00.000Z');
    expect(parseUtcDateTime('2026-12-07T08:00:00.000Z')).toBe('2026-12-07T08:00:00.000Z');
    expect(() => parseUtcDateTime('2026-12-07 08:00')).toThrow('Expected');
    expect(() => createUtcDateTime('nope')).toThrow('Invalid date');
  });
});
