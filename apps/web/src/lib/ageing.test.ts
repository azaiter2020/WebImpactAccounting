import { describe, expect, it, vi } from 'vitest';
import { ageingCsv, getAgeing, overdueShare, type AgeingAmounts, type AgeingReport } from './ageing';

const amounts = (over: Partial<AgeingAmounts> = {}): AgeingAmounts => ({
  current: '0', days1to30: '0', days31to60: '0', days61to90: '0', over90: '0', unapplied: '0', total: '0', ...over,
});

describe('overdueShare', () => {
  it('is the part more than 30 days late, of what is owed', () => {
    expect(overdueShare(amounts({ current: '50', days1to30: '25', days31to60: '15', over90: '10', total: '100' }))).toBe(25);
    expect(overdueShare(amounts({ current: '200', days61to90: '40', unapplied: '30', total: '210' }))).toBe(19);
  });
  it('has nothing to say when nothing is owed', () => {
    expect(overdueShare(amounts())).toBeNull();
    expect(overdueShare(amounts({ unapplied: '5', total: '-5' }))).toBeNull();
  });
});

describe('ageingCsv', () => {
  it('lists each party per currency, then the totals, quoting what needs it', () => {
    const report: AgeingReport = {
      asOf: '2026-12-15',
      rows: [{ partyId: 'p', code: 'C1', name: 'Cedar, "Foods"', nameAr: null, currency: 'USD', ...amounts({ current: '200.0000', total: '200.0000' }) }],
      totals: [{ currency: 'USD', ...amounts({ current: '200.0000', total: '200.0000' }) }],
    };
    const csv = ageingCsv(report, {
      party: 'Customer', code: 'Code', currency: 'Currency', unapplied: 'Unapplied', total: 'Balance', totals: 'Total',
      buckets: { current: 'Current', days1to30: '1-30', days31to60: '31-60', days61to90: '61-90', over90: '90+' },
    });
    expect(csv.split('\r\n')).toEqual([
      'Code,Customer,Currency,Current,1-30,31-60,61-90,90+,Unapplied,Balance',
      'C1,"Cedar, ""Foods""",USD,200.0000,0,0,0,0,0,200.0000',
      ',Total,USD,200.0000,0,0,0,0,0,200.0000',
      '',
    ]);
  });
});

describe('getAgeing', () => {
  it('asks customers or suppliers for the date and currency', async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ asOf: '2026-12-15', rows: [], totals: [] })));
    await getAgeing('tok', 'e1', 'ar', '2026-12-15', undefined, fetcher);
    await getAgeing('tok', 'e1', 'ap', '2026-12-15', 'EUR', fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/e1/customers/ageing?asOf=2026-12-15',
      '/api/v1/entities/e1/suppliers/ageing?asOf=2026-12-15&currency=EUR',
    ]);
  });
});
