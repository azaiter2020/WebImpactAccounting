import { describe, expect, it } from 'vitest';
import { assetCountDocument, assetCountPrintHref } from './asset-count-print';
import type { Verification } from './asset-verification';

const branch = { id: 'b', name: 'Beirut', nameAr: 'بيروت' };
const base: Verification = {
  id: 'v1', number: 'AV-20261220', date: '2026-12-20', status: 'DRAFT', note: ' Year end ', branch,
  createdBy: 'Rana Haddad', createdAt: '2026-12-19T08:00:00Z', countedBy: 'Omar Nasser', countedAt: '2026-12-20T10:00:00Z', completedBy: null, completedAt: null,
  lines: [
    { lineNumber: 1, assetId: 'a1', assetNumber: 'FA-1', name: 'Laptop', assetStatus: 'ACTIVE', bookValue: '900.0000', branch, custodian: { number: 'E007', name: 'Maya Saad' }, result: 'FOUND', note: null },
    { lineNumber: 2, assetId: 'a2', assetNumber: 'FA-2', name: 'Printer', assetStatus: 'ACTIVE', bookValue: '100.0000', branch: null, custodian: null, result: null, note: ' Behind desk ' },
  ],
  totals: { assets: 2, found: 1, missing: 0, damaged: 0, open: 1 },
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('assetCountDocument', () => {
  it('lists each asset with where it should be and who holds it, its result or boxes to tick, and who made and filled it in', () => {
    const doc = assetCountDocument(base, company);
    expect(doc).toMatchObject({
      number: 'AV-20261220', date: '2026-12-20', status: 'Open', branch: 'Beirut', note: 'Year end', stamp: null,
      company: { name: 'Impact SAL', details: [] }, tally: '1 found, 0 missing, 0 damaged, 1 not checked',
    });
    expect(doc.lines).toEqual([
      { number: 1, asset: 'FA-1', name: 'Laptop', expectedAt: 'Beirut', custodian: 'E007 Maya Saad', result: 'Found', note: '' },
      { number: 2, asset: 'FA-2', name: 'Printer', expectedAt: '—', custodian: '—', result: null, note: 'Behind desk' },
    ]);
    expect(doc.steps).toEqual([
      { label: 'acprint.madeBy', name: 'Rana Haddad', on: '2026-12-19' },
      { label: 'acprint.countedBy', name: 'Omar Nasser', on: '2026-12-20' },
    ]);
    expect(assetCountPrintHref('a b')).toBe('/phase4/asset-count?id=a%20b');
  });

  it('names branches in Arabic, a sheet for every asset, and stamps a cancelled count', () => {
    expect(assetCountDocument(base, company, 'ar')).toMatchObject({ branch: 'بيروت', lines: [{ expectedAt: 'بيروت', result: 'موجود' }, {}] });
    expect(assetCountDocument({ ...base, branch: null }, company).branch).toBe('Every asset');
    expect(assetCountDocument({ ...base, status: 'CANCELLED', note: null }, company)).toMatchObject({ stamp: 'acprint.stamp.cancelled', note: null, status: 'Cancelled' });
  });
});
