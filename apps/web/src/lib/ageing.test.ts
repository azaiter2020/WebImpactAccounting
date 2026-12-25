import { describe, expect, it, vi } from 'vitest';
import { ageingCsv, bandLabel, getAgeing, getAgeingInvoices, overdueShare, parseEdges, type AgeingAmounts, type AgeingReport } from './ageing';
import { translate } from './i18n';

const amounts = (over: Partial<AgeingAmounts> = {}): AgeingAmounts => ({
  current: '0', days1to30: '0', days31to60: '0', days61to90: '0', over90: '0', unapplied: '0', total: '0', byBand: [], ...over,
});

describe('overdueShare', () => {
  it('is the part more than 30 days late, of what is owed', () => {
    expect(overdueShare(amounts({ current: '50', days1to30: '25', days31to60: '15', over90: '10', total: '100' }))).toBe(25);
    expect(overdueShare(amounts({ current: '200', days61to90: '40', unapplied: '30', total: '210' }))).toBe(19);
    // Exact on amounts too large for a JSON number.
    expect(overdueShare(amounts({ over90: '123456789012345.0000', total: '123456789012345.0000' }))).toBe(100);
  });
  it('has nothing to say when nothing is owed', () => {
    expect(overdueShare(amounts())).toBeNull();
    expect(overdueShare(amounts({ unapplied: '5', total: '-5' }))).toBeNull();
  });
});

describe('age bands', () => {
  it('takes up to six increasing day counts, and nothing else', () => {
    expect(parseEdges('30,60,90')).toEqual([30, 60, 90]);
    expect(parseEdges(' 15, 45 ')).toEqual([15, 45]);
    for (const bad of ['', '60,30', '0,30', '30,30', '1,2,3,4,5,6,7', '30;60', '-5']) expect(parseEdges(bad)).toBeNull();
  });

  it('names each band in the language', () => {
    const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
    const ar = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ar', key, vars);
    expect([{ from: null, to: 0 }, { from: 1, to: 30 }, { from: 91, to: null }].map((b) => bandLabel(b, en))).toEqual(['Not yet due', '1–30 days', 'Over 90 days']);
    expect(bandLabel({ from: 0, to: 30 }, en)).toBe('0–30 days');
    expect(bandLabel({ from: null, to: 0 }, ar)).toBe('غير مستحق بعد');
  });
});

describe('ageingCsv', () => {
  it('lists each party per currency in the bands, then the totals, quoting what needs it and defusing formulas', () => {
    const report: AgeingReport = {
      asOf: '2026-12-15', basis: 'DUE_DATE', bands: [{ from: null, to: 0 }, { from: 1, to: 30 }, { from: 31, to: null }],
      rows: [{ partyId: 'p', code: 'C1', name: 'Cedar, "Foods"', nameAr: null, currency: 'USD', ...amounts({ current: '200.0000', total: '200.0000', byBand: ['200.0000', '0.0000', '0.0000'] }) },
        { partyId: 'q', code: 'C2', name: '=HYPERLINK("x")', nameAr: null, currency: 'USD', ...amounts({ current: '-5.0000', total: '-5.0000', byBand: ['-5.0000', '0.0000', '0.0000'] }) }],
      totals: [{ currency: 'USD', ...amounts({ current: '200.0000', total: '200.0000', byBand: ['200.0000', '0.0000', '0.0000'] }) }],
    };
    const csv = ageingCsv(report, {
      party: 'Customer', code: 'Code', currency: 'Currency', unapplied: 'Unapplied', total: 'Balance', totals: 'Total',
      bands: ['Not yet due', '1-30', 'Over 30'],
    });
    expect(csv.split('\r\n')).toEqual([
      'Code,Customer,Currency,Not yet due,1-30,Over 30,Unapplied,Balance',
      'C1,"Cedar, ""Foods""",USD,200.0000,0.0000,0.0000,0,200.0000',
      // A name a spreadsheet would run is defused; a negative amount stays a number.
      "C2,\"'=HYPERLINK(\"\"x\"\")\",USD,-5.0000,0.0000,0.0000,0,-5.0000",
      ',Total,USD,200.0000,0.0000,0.0000,0,200.0000',
      '',
    ]);
  });
});

describe('getAgeing', () => {
  it('asks customers or suppliers for the date, currency, basis and bands', async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ asOf: '2026-12-15', rows: [], totals: [] })));
    await getAgeing('tok', 'e1', 'ar', { asOf: '2026-12-15' }, fetcher);
    await getAgeing('tok', 'e1', 'ap', { asOf: '2026-12-15', currency: 'EUR', basis: 'INVOICE_DATE', edges: '15, 45' }, fetcher);
    // Bands that are not valid are left out, so the API's default applies.
    await getAgeing('tok', 'e1', 'ar', { asOf: '2026-12-15', edges: '60,30' }, fetcher);
    await getAgeingInvoices('tok', 'e1', 'ar', 'p1', { asOf: '2026-12-15', basis: 'DUE_DATE', edges: '30' }, fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/e1/customers/ageing?asOf=2026-12-15',
      '/api/v1/entities/e1/suppliers/ageing?asOf=2026-12-15&currency=EUR&basis=INVOICE_DATE&bands=15%2C45',
      '/api/v1/entities/e1/customers/ageing?asOf=2026-12-15',
      '/api/v1/entities/e1/customers/ageing/invoices?asOf=2026-12-15&basis=DUE_DATE&bands=30&partyId=p1',
    ]);
  });
});
