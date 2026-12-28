import { describe, expect, it } from 'vitest';
import { loadPayrollSettings, savePayrollSettings, typedMinimumWage } from './payroll';
import { fullMonths, fullYears, indemnityFor, lbpRateProblem, loadLebanonAnnualLeave, loadLebanonMinimumWage, loadLebanonPayrollItems, noticeFor, sickLeaveFor } from './rule-pack';

describe('Lebanon pack', () => {
  it('takes only a typed LBP rate above zero', () => {
    expect(['89500', '89500.5', ' 1 '].map(lbpRateProblem)).toEqual([false, false, false]);
    expect(['', '0', '-1', 'abc', '1e5', '1.123456789'].map(lbpRateProblem)).toEqual([true, true, true, true, true, true]);
  });

  it('sends the rate only when the company does not keep LBP', async () => {
    const sent: unknown[] = [];
    const fetcher = (async (_url: string, init: { body?: string }) => {
      sent.push(JSON.parse(init.body ?? 'null'));
      return new Response(JSON.stringify({ created: [], skipped: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await loadLebanonPayrollItems('t', 'e', null, fetcher);
    await loadLebanonPayrollItems('t', 'e', '89500', fetcher);
    expect(sent).toEqual([{}, { lbpPerUnit: '89500' }]);
  });

  it('sends the date by which employees must have served the minimum', async () => {
    const calls: Array<[string, unknown]> = [];
    const fetcher = (async (url: string, init: { body?: string }) => {
      calls.push([url, JSON.parse(init.body ?? 'null')]);
      return new Response(JSON.stringify({ set: ['E-1'], kept: [], tooNew: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await loadLebanonAnnualLeave('t', 'e', '2026-12-31', fetcher)).toEqual({ set: ['E-1'], kept: [], tooNew: [] });
    expect(calls).toEqual([['/api/v1/entities/e/rule-packs/lebanon/annual-leave', { asOf: '2026-12-31' }]]);
  });

  it('sets the minimum wage from the pack, sending the rate only when needed', async () => {
    const calls: Array<[string, unknown]> = [];
    const fetcher = (async (url: string, init: { body?: string }) => {
      calls.push([url, JSON.parse(init.body ?? 'null')]);
      return new Response(JSON.stringify({ set: true, minimumMonthlyWage: '312.8500', source: 'x' }), { status: 201 });
    }) as unknown as typeof fetch;
    expect((await loadLebanonMinimumWage('t', 'e', '89500', fetcher)).minimumMonthlyWage).toBe('312.8500');
    await loadLebanonMinimumWage('t', 'e', null, fetcher);
    expect(calls).toEqual([
      ['/api/v1/entities/e/rule-packs/lebanon/minimum-wage', { lbpPerUnit: '89500' }],
      ['/api/v1/entities/e/rule-packs/lebanon/minimum-wage', {}],
    ]);
  });
});

describe('the minimum wage setting', () => {
  it('reads a typed minimum wage: empty is no check, commas allowed, nothing negative or odd', () => {
    expect(['', '  ', '28,000,000', '0', '312.85', '1.1234'].map(typedMinimumWage)).toEqual([null, null, '28000000', '0', '312.85', '1.1234']);
    expect(['-1', 'abc', '1e5', '1.12345'].map(typedMinimumWage)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('reads and saves the setting', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fetcher = (async (url: string, init: { method?: string; body?: string }) => {
      calls.push([url, init.method ?? 'GET', JSON.parse(init.body ?? 'null')]);
      return new Response(JSON.stringify({ minimumMonthlyWage: null, source: null }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await loadPayrollSettings('t', 'e', fetcher)).toEqual({ minimumMonthlyWage: null, source: null });
    await savePayrollSettings('t', 'e', null, fetcher);
    expect(calls).toEqual([['/api/v1/entities/e/payroll-settings', 'GET', null], ['/api/v1/entities/e/payroll-settings', 'PUT', { minimumMonthlyWage: null }]]);
  });
});

describe('the Lebanese notice period', () => {
  const rule = { reference: 'Art. 50', scale: [{ serviceYearsBelow: 3, months: 1 }, { serviceYearsBelow: 6, months: 2 }, { serviceYearsBelow: 12, months: 3 }, { serviceYearsBelow: null, months: 4 }] };

  it('counts full years of service, a day short not counting', () => {
    expect(fullYears('2020-03-15', '2023-03-15')).toBe(3);
    expect(fullYears('2020-03-15', '2023-03-14')).toBe(2);
    expect(fullYears('2020-02-29', '2021-02-28')).toBe(0);
    expect(fullYears('2026-05-01', '2026-01-01')).toBe(0);
    expect(fullYears('x', '2026-01-01')).toBeNull();
  });

  it('takes the step for the years served', () => {
    expect(noticeFor('2024-01-01', '2026-12-31', rule)).toEqual({ years: 2, months: 1 });
    expect(noticeFor('2023-01-01', '2026-01-01', rule)).toEqual({ years: 3, months: 2 });
    expect(noticeFor('2015-01-01', '2026-12-31', rule)).toEqual({ years: 11, months: 3 });
    expect(noticeFor('2014-01-01', '2026-01-01', rule)).toEqual({ years: 12, months: 4 });
    expect(noticeFor('', '2026-01-01', rule)).toBeNull();
  });
});

describe('the Lebanese sick leave', () => {
  const rule = { reference: 'Art. 40', scale: [
    { serviceMonthsFrom: 3, fullPayMonths: '0.5', halfPayMonths: '0.5', disputed: false },
    { serviceMonthsFrom: 24, fullPayMonths: '1', halfPayMonths: '1', disputed: false },
    { serviceMonthsFrom: 48, fullPayMonths: '1.5', halfPayMonths: '1.5', disputed: true },
  ] };

  it('counts full months of service', () => {
    expect(fullMonths('2026-01-31', '2026-04-30')).toBe(2);
    expect(fullMonths('2026-01-15', '2026-04-15')).toBe(3);
    expect(fullMonths('2026-05-01', '2026-01-01')).toBe(0);
    expect(fullMonths('2026-01-01', '')).toBeNull();
  });

  it('takes the step for the months served, none before the first', () => {
    expect(sickLeaveFor('2026-01-15', '2026-04-14', rule)).toEqual({ months: 2, step: null });
    expect(sickLeaveFor('2026-01-15', '2026-04-15', rule)?.step?.fullPayMonths).toBe('0.5');
    expect(sickLeaveFor('2022-01-01', '2026-01-01', rule)?.step).toMatchObject({ fullPayMonths: '1.5', disputed: true });
    expect(sickLeaveFor('2024-01-01', '2025-12-31', rule)?.step?.fullPayMonths).toBe('0.5');
  });
});

describe('the Lebanese end-of-service indemnity', () => {
  const rule = { reference: 'SSL', wageMonthsPerYear: 1, earlyLeaving: [
    { serviceYearsUpTo: 5, percent: 50 }, { serviceYearsUpTo: 10, percent: 65 }, { serviceYearsUpTo: 15, percent: 75 }, { serviceYearsUpTo: 20, percent: 85 },
  ] };

  it('pays a month of wage a year, counting full months as twelfths, exactly', () => {
    expect(indemnityFor('2020-01-01', '2026-01-01', '100000000', rule)).toEqual({ months: 72, amount: '600000000', early: { percent: 65, amount: '390000000' } });
    // 11 months of 1,000.01: 916.6758333 rounds to 916.6758.
    expect(indemnityFor('2026-01-01', '2026-12-31', '1000.01', rule)).toMatchObject({ months: 11, amount: '916.6758', early: { percent: 50 } });
    expect(indemnityFor('2021-01-01', '2026-01-01', '1200', rule)?.early).toEqual({ percent: 50, amount: '3000' });
  });

  it('has no early-leaving share past 20 years, and nothing for unreadable input', () => {
    expect(indemnityFor('2000-01-01', '2026-01-01', '1000', rule)).toEqual({ months: 312, amount: '26000', early: null });
    expect(indemnityFor('2020-01-01', '2026-01-01', 'abc', rule)).toBeNull();
    expect(indemnityFor('', '2026-01-01', '1000', rule)).toBeNull();
  });
});
