import { describe, expect, it } from 'vitest';
import { addMonths, defaultFiscalYearEnd, fiscalYearDatesProblem, isIsoDate, monthlyPeriods } from './fiscal-calendar.js';

describe('calendar arithmetic', () => {
  it('adds months, keeping the day or the month end', () => {
    expect(addMonths('2026-01-15', 1)).toBe('2026-02-15');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-30', 2)).toBe('2027-01-30');
  });

  it('ends a default fiscal year twelve months later, less a day', () => {
    expect(defaultFiscalYearEnd('2026-01-01')).toBe('2026-12-31');
    expect(defaultFiscalYearEnd('2026-04-06')).toBe('2027-04-05');
    expect(defaultFiscalYearEnd('2027-03-01')).toBe('2028-02-29');
  });

  it('plans calendar months, named after the month', () => {
    const periods = monthlyPeriods('2026-01-01', '2026-12-31');
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({ periodNumber: 1, name: 'January 2026', startDate: '2026-01-01', endDate: '2026-01-31' });
    expect(periods[1]).toEqual({ periodNumber: 2, name: 'February 2026', startDate: '2026-02-01', endDate: '2026-02-28' });
    expect(periods[11]).toEqual({ periodNumber: 12, name: 'December 2026', startDate: '2026-12-01', endDate: '2026-12-31' });
  });

  it('plans months from an odd start day, unnamed, and a short last period', () => {
    const periods = monthlyPeriods('2026-04-06', '2027-04-05');
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({ periodNumber: 1, name: null, startDate: '2026-04-06', endDate: '2026-05-05' });
    expect(periods[11]).toEqual({ periodNumber: 12, name: null, startDate: '2027-03-06', endDate: '2027-04-05' });
    expect(monthlyPeriods('2026-07-01', '2026-09-15').map((p) => [p.startDate, p.endDate, p.name])).toEqual([
      ['2026-07-01', '2026-07-31', 'July 2026'], ['2026-08-01', '2026-08-31', 'August 2026'], ['2026-09-01', '2026-09-15', null],
    ]);
  });

  it('leaves no gap and no overlap from a month-end start', () => {
    const periods = monthlyPeriods('2026-01-31', '2027-01-30');
    for (let i = 1; i < periods.length; i++) {
      const prevEnd = new Date(`${periods[i - 1]!.endDate}T00:00:00Z`);
      prevEnd.setUTCDate(prevEnd.getUTCDate() + 1);
      expect(prevEnd.toISOString().slice(0, 10)).toBe(periods[i]!.startDate);
    }
    expect(periods.at(-1)!.endDate).toBe('2027-01-30');
  });

  it('limits a fiscal year to 13 months', () => {
    expect(fiscalYearDatesProblem('2026-01-01', '2027-01-31')).toBeNull();
    expect(fiscalYearDatesProblem('2026-01-01', '2027-02-01')).toBe('A fiscal year is at most 13 months long');
    expect(fiscalYearDatesProblem('2026-01-02', '2026-01-01')).toBe('endDate must not be before startDate');
  });

  it('accepts only real YYYY-MM-DD dates', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-2-01')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
  });
});
