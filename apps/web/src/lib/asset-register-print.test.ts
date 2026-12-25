import { describe, expect, it } from 'vitest';
import type { AssetSchedule, ScheduleFigures } from './assets';
import { assetRegisterDocument, assetRegisterHref } from './asset-register-print';

const f = (n: number): ScheduleFigures => ({
  costOpening: `${n * 1000}`, additions: `${n * 100}`, costDisposals: `${n * 50}`, costClosing: `${n * 1050}`,
  depreciationOpening: `${n * 200}`, charge: `${n * 80}`, impairment: '0', reversal: '0', depreciationDisposals: `${n * 20}`,
  depreciationClosing: `${n * 260}`, netBookValueOpening: `${n * 800}`, netBookValueClosing: `${n * 790}`,
});
const s: AssetSchedule = {
  fromDate: '2026-01-01', toDate: '2026-12-25', currency: 'USD ',
  categories: [
    { categoryId: 'c1', code: 'VEH', name: 'Vehicles', ...f(1), assets: [{ assetId: 'a1', assetNumber: 'FA-1', name: 'Van', acquisitionDate: '2024-03-01', disposalDate: '2026-06-30', ...f(1) }] },
    { categoryId: 'c2', code: 'IT', name: '', ...f(2), assets: [] },
  ],
  totals: f(3),
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('assetRegisterDocument', () => {
  it('lays out the movement schedule with a column per category and the total', () => {
    const doc = assetRegisterDocument(s, company);
    expect(doc).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-25', currency: 'USD', heads: ['Vehicles', 'IT', 'Total'] });
    expect(doc.schedule[0]).toEqual({ key: 0, label: 'p4.sch.cost', kind: 'heading', values: [] });
    expect(doc.schedule[1]).toEqual({ key: 1, label: 'p4.sch.atStart', kind: 'row', values: ['1,000.00', '2,000.00', '3,000.00'] });
    expect(doc.schedule.filter((r) => r.kind === 'total').map((r) => r.values[2])).toEqual(['3,150.00', '780.00', '2,370.00']);
  });

  it('lists each asset by category with the carrying amount disposed of, subtotals and the total', () => {
    const doc = assetRegisterDocument(s, company);
    expect(doc.groups.map((g) => g.title)).toEqual(['VEH Vehicles', 'IT']);
    expect(doc.groups[0]!.assets[0]).toEqual({
      key: 'a1', number: 'FA-1', name: 'Van', acquired: '2024-03-01', disposedOn: '2026-06-30',
      opening: '800.00', additions: '100.00', charge: '80.00', disposed: '30.00', closing: '790.00',
    });
    expect(doc.groups[1]!.subtotal.disposed).toBe('60.00');
    expect(doc.total).toEqual({ opening: '2,400.00', additions: '300.00', charge: '240.00', disposed: '90.00', closing: '2,370.00' });
    expect(assetRegisterHref('2026-01-01', '2026-12-25')).toBe('/phase4/asset-register?from=2026-01-01&to=2026-12-25');
  });
});
