import { describe, expect, it, vi } from 'vitest';
import { getCashForecast, goesNegative, hasRecurring, isQuiet, payrollOwed, type CashForecast, type ForecastBucket } from './cash-forecast';

const bucket = (over: Partial<ForecastBucket> = {}): ForecastBucket => ({
  kind: 'week', from: '2026-12-20', to: '2026-12-26', receipts: '0.0000', payments: '0.0000', paymentRuns: '0.0000', net: '0.0000', closing: '0.0000',
  receiptCount: 0, paymentCount: 0, ...over,
});
const forecast = (lowest: string): CashForecast => ({
  asOf: '2026-12-20', currency: 'USD', baseCurrency: 'USD', weeks: 1, currencies: ['USD'], opening: { total: '0', accounts: [] },
  buckets: [bucket()], lowest: { closing: lowest, from: null },
});

describe('cash forecast', () => {
  it('says when the balance goes below zero and which periods are quiet', () => {
    expect(goesNegative(forecast('-0.0100'))).toBe(true);
    expect(goesNegative(forecast('0.0000'))).toBe(false);
    expect(isQuiet(bucket())).toBe(true);
    expect(isQuiet(bucket({ paymentCount: 1 }))).toBe(false);
  });

  it('shows the recurring part only when there is one', () => {
    expect(hasRecurring('211.0000')).toBe(true);
    expect(hasRecurring('0.0000')).toBe(false);
    expect(hasRecurring(undefined)).toBe(false);
  });

  it('mentions what payroll owes the authorities only when something is owed', () => {
    expect(payrollOwed(forecast('0'))).toBeNull();
    expect(payrollOwed({ ...forecast('0'), payrollOwed: null })).toBeNull();
    expect(payrollOwed({ ...forecast('0'), payrollOwed: { deductions: '0.0000', contributions: '0.0000' } })).toBeNull();
    expect(payrollOwed({ ...forecast('0'), payrollOwed: { deductions: '230.0000', contributions: '0.0000' } })).toEqual({ deductions: '230.0000', contributions: '0.0000' });
  });

  it('asks for the date, weeks and currency', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(forecast('0')), { status: 200 }));
    await getCashForecast('tok', 'e1', { asOf: '2026-12-20', weeks: 13, currency: 'EUR' }, fetcher as unknown as typeof fetch);
    await getCashForecast('tok', 'e1', { asOf: '2026-12-20', weeks: 4 }, fetcher as unknown as typeof fetch);
    const urls = fetcher.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(urls).toEqual([
      '/api/v1/entities/e1/reports/cash-forecast?asOf=2026-12-20&weeks=13&currency=EUR',
      '/api/v1/entities/e1/reports/cash-forecast?asOf=2026-12-20&weeks=4',
    ]);
  });
});
