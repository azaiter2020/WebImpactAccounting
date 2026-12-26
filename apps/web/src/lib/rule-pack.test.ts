import { describe, expect, it } from 'vitest';
import { loadPayrollSettings, savePayrollSettings, typedMinimumWage } from './payroll';
import { lbpRateProblem, loadLebanonAnnualLeave, loadLebanonMinimumWage, loadLebanonPayrollItems } from './rule-pack';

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
