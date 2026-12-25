import { describe, expect, it } from 'vitest';
import type { Account, Run } from './fx-revaluation';
import { fxRunDocument, fxRunPrintHref } from './fx-run-print';
import type { Period } from './periods';

const line = (accountId: string, currency: string, balanceTxn: string, carryingFunc: string, rate: string, revaluedFunc: string, difference: string) =>
  ({ accountId, currency, balanceTxn, carryingFunc, exchangeRateId: 'r', rate, revaluedFunc, difference });
const run: Run = {
  id: 'run-1', periodId: 'p12', revaluationDate: '2026-12-31', journalId: 'j1', journalStatus: 'DRAFT', journalNumber: 'JV-0042',
  rateType: 'CLOSING', rateSource: 'BDL', officialRatesOnly: true, approvalReference: 'Board minutes 2026-03',
  totalGain: '30.5700', totalLoss: '5.0000', createdBy: 'u1', createdByName: 'Chief Accountant', createdAt: '2027-01-02T08:00:00.000Z',
  lines: [
    line('a1', 'EUR', '1000.000000', '1080.0000', '1.11000000', '1110.0000', '30.0000'),
    line('a2', 'EUR', '200.000000', '221.0000', '1.08000000', '216.0000', '-5.0000'),
    line('a3', 'LBP', '-8950000.000000', '-100.5700', '0.00001117', '-100.0000', '0.5700'),
  ],
};
const accounts: Account[] = [
  { id: 'a1', code: '1100', nameEn: 'Bank EUR', nameAr: 'مصرف يورو', accountType: 'ASSET', isActive: true },
  { id: 'a3', code: '2100', nameEn: 'Suppliers LBP', accountType: 'LIABILITY', isActive: true },
];
const period = { id: 'p12', name: 'December', periodNumber: 12, fiscalYear: '2026', startDate: '2026-12-01', endDate: '2026-12-31', state: 'OPEN' } as unknown as Period;
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('fxRunDocument', () => {
  it('groups the revalued balances by currency with subtotals, and the gain, loss and net', () => {
    const doc = fxRunDocument(run, accounts, period, company, 'USD ');
    expect(doc).toMatchObject({ date: '2026-12-31', baseCurrency: 'USD', totalGain: '30.57', totalLoss: '5.00', net: '25.57' });
    expect(doc.groups.map((g) => [g.currency, g.carrying, g.revalued, g.difference])).toEqual([
      ['EUR', '1,301.00', '1,326.00', '25.00'], ['LBP', '-100.57', '-100.00', '0.57'],
    ]);
    expect(doc.groups[0]!.rows[0]).toEqual({ key: 'a1-EUR', account: '1100 Bank EUR', balance: '1,000.00', carrying: '1,080.00', rate: '1.11', revalued: '1,110.00', difference: '30.00' });
    // An account the reader cannot see keeps its id rather than vanishing.
    expect(doc.groups[0]!.rows[1]!.account).toBe('a2');
    expect(doc.groups[1]!.rows[0]!.rate).toBe('0.00001117');
  });

  it('records the rate basis, approval, journal and who ran it as the run holds them', () => {
    const doc = fxRunDocument(run, accounts, period, company, 'USD');
    expect(doc.period).toContain('2026-12-31');
    expect(doc.facts.map((f) => f.value)).toEqual(['Closing rate, BDL, official only', 'Board minutes 2026-03', 'JV-0042 · Draft', 'Chief Accountant · 2027-01-02']);
  });

  it('copes with an older run without names, and links to the page', () => {
    const { journalNumber: _n, createdByName: _c, ...older } = run;
    const doc = fxRunDocument({ ...older, rateSource: null, officialRatesOnly: false }, accounts, null, company, 'USD', 'ar');
    expect(doc.period).toBe('');
    expect(doc.facts[3]!.value).toBe('2027-01-02');
    expect(doc.groups[0]!.rows[0]!.account).toBe('1100 مصرف يورو');
    expect(fxRunPrintHref('run 1')).toBe('/fx-revaluation/print?id=run%201');
  });
});
