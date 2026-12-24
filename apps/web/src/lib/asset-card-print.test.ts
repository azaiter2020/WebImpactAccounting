import { describe, expect, it } from 'vitest';
import { assetCardDocument, assetCardPrintHref } from './asset-card-print';
import type { AssetDetail, AssetPlacement, Impairment } from './assets';

const asset: AssetDetail = {
  id: 'a1', number: 'FA-7', name: 'Delivery van', description: ' Blue ', status: 'ACTIVE', acquisitionDate: '2026-11-01', inServiceDate: '2026-11-01',
  cost: '3600.0000', residualValue: '0.0000', accumulatedDepreciation: '200.0000', accumulatedImpairment: '0.0000', bookValue: '3400.0000', totalUnits: null,
  category: { id: 'c', code: 'VEH', name: 'Vehicles', method: 'STRAIGHT_LINE', usefulLifeMonths: 36, decliningFactor: null },
  journalNumber: 'JE-1', disposal: null, createdByName: 'Rana', createdAt: '2026-11-01T08:00:00.000Z',
  depreciation: [
    { period: 'Nov', periodEnd: '2026-11-30', runDate: '2026-11-30', amount: '100.0000', opening: '3600.0000', closing: '3500.0000', journalNumber: 'JE-2' },
    { period: 'Dec', periodEnd: '2026-12-31', runDate: '2026-12-31', amount: '100.0000', opening: '3500.0000', closing: '3400.0000', journalNumber: null },
  ],
};
const place = (effectiveDate: string, branch: string, custodian: string | null): AssetPlacement => ({
  id: effectiveDate, effectiveDate, note: null, createdAt: effectiveDate, createdBy: null,
  branch: { id: 'b', code: null, name: branch, nameAr: null }, department: null, costCenter: null,
  custodian: custodian ? { id: 'e', number: 'E1', name: custodian } : null,
});
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('assetCardDocument', () => {
  it('lays out the register entry, where the asset is today, and every month charged', () => {
    const doc = assetCardDocument(asset, [], [place('2026-11-01', 'Head office', null), place('2026-12-10', 'Tripoli', 'Omar'), place('2027-02-01', 'Later', null)],
      company, 'USD', '2026-12-25');
    expect(doc).toMatchObject({
      number: 'FA-7', name: 'Delivery van', description: 'Blue', status: 'Active', category: 'VEH Vehicles', method: 'Straight line · 36 months',
      where: 'Tripoli', custodian: 'Omar', acquisitionJournal: 'JE-1', disposal: null, depreciationTotal: '200.00', recordedBy: 'Rana',
    });
    expect(doc.figures.map((f) => [f.label, f.value])).toEqual([
      ['p4.cost', '3,600.00'], ['p4.view.residual', '0.00'], ['acard.accumulated', '200.00'], ['p4.bookValue', '3,400.00'],
    ]);
    expect(doc.depreciation[1]).toEqual({ period: 'Dec', periodEnd: '2026-12-31', amount: '100.00', closing: '3,400.00', journal: '' });
    expect(assetCardPrintHref('a b')).toBe('/phase4/asset-card?id=a%20b');
  });

  it('shows impairments, a declining-balance factor and a disposal at a loss, in Arabic', () => {
    const impairment: Impairment = {
      id: 'i', asset_id: 'a1', kind: 'IMPAIRMENT', impairment_date: '2026-12-20', amount: '400.0000', book_value_before: '3400.0000', book_value_after: '3000.0000',
      reason: 'Damaged', journal_id: 'j', journal_number: 'JE-5', created_by: 'u', created_by_email: null, created_at: '2026-12-20',
    };
    const doc = assetCardDocument({
      ...asset, status: 'DISPOSED', accumulatedImpairment: '400.0000',
      category: { ...asset.category, method: 'DECLINING_BALANCE', decliningFactor: '2' },
      disposal: { date: '2026-12-31', proceeds: '2500.0000', gainLoss: '-500.0000', journalNumber: 'JE-9' },
    }, [impairment], [], company, 'USD', '2026-12-25', 'ar');
    expect(doc.method).toBe('القسط المتناقص · 36 شهراً · المعامل 2');
    expect(doc.figures.map((f) => f.label)).toContain('p4.imp.accumulated');
    expect(doc.impairments).toEqual([{ date: '2026-12-20', kind: 'acard.impairment', amount: '400.00', after: '3,000.00', reason: 'Damaged', journal: 'JE-5' }]);
    expect(doc.disposal).toMatchObject({ date: '2026-12-31', proceeds: '2,500.00', journal: 'JE-9' });
    expect(doc.where).toBeNull();
  });
});
