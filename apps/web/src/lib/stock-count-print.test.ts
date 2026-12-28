import { describe, expect, it } from 'vitest';
import { stockCountDocument, stockCountPrintHref } from './stock-count-print';
import type { StockCount, StockCountLine } from './stock-counts';

const line = (n: number, code: string, expected: string, counted: string | null, extra: Partial<StockCountLine> = {}): StockCountLine => ({
  lineNumber: n, itemId: code, itemCode: code, itemName: `Item ${code}`, itemNameAr: null, uom: 'pcs', expected, onHand: expected, counted,
  unitCost: null, difference: counted === null ? null : (Number(counted) - Number(expected)).toFixed(6), differenceValue: null, movementNumber: null, ...extra,
});
const count: StockCount = {
  id: 'c1', countNumber: 'SC-3', countDate: '2026-12-24', status: 'DRAFT', note: ' Year end ',
  warehouse: { id: 'w', code: 'MAIN', name: 'Main store', nameAr: 'المستودع الرئيسي' },
  createdBy: 'Rana', createdAt: '2026-12-23T09:00:00.000Z', countedBy: null, countedAt: null, postedBy: null, postedAt: null,
  lines: [line(1, 'A-1', '12.000000', null, { itemNameAr: 'صنف أ' }), line(2, 'B-2', '3.500000', '3.000000', { uom: null })],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('stockCountDocument', () => {
  it('leaves expected quantities off an open count unless asked, with the counted space to write in', () => {
    const doc = stockCountDocument(count, company);
    expect(doc).toMatchObject({ number: 'SC-3', status: 'Draft', warehouse: 'MAIN Main store', note: 'Year end', open: true, showExpected: false, stamp: null });
    expect(doc.lines.map((l) => [l.code, l.name, l.unit, l.expected, l.counted, l.difference])).toEqual([
      ['A-1', 'Item A-1', 'pcs', '', '', ''],
      ['B-2', 'Item B-2', '', '', '3', ''],
    ]);
    expect(stockCountDocument(count, company, 'en', true).lines.map((l) => l.expected)).toEqual(['12', '3.5']);
    expect(doc.steps).toEqual([{ label: 'stcprint.madeBy', name: 'Rana', on: '2026-12-23' }]);
    expect(stockCountPrintHref('a b')).toBe('/inventory/stock-count?id=a%20b');
  });

  it('shows expected, counted and the difference once posted, in Arabic names', () => {
    const posted = { ...count, status: 'POSTED' as const, countedBy: 'Omar', countedAt: '2026-12-24T08:00:00.000Z', postedBy: 'Chief', postedAt: '2026-12-24T10:00:00.000Z',
      lines: [line(1, 'A-1', '12.000000', '10.000000', { itemNameAr: 'صنف أ' })] };
    const doc = stockCountDocument(posted, company, 'ar');
    expect(doc).toMatchObject({ open: false, showExpected: true, warehouse: 'MAIN المستودع الرئيسي', status: 'مُرحَّل' });
    expect(doc.lines[0]).toMatchObject({ name: 'صنف أ', expected: '12', counted: '10', difference: '-2' });
    expect(doc.steps.map((s) => s.label)).toEqual(['stcprint.madeBy', 'stcprint.countedBy', 'stcprint.postedBy']);
  });

  it('stamps a cancelled count', () => {
    expect(stockCountDocument({ ...count, status: 'CANCELLED' }, company).stamp).toBe('stcprint.stamp.cancelled');
  });
});
