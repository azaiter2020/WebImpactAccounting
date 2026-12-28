import { describe, expect, it } from 'vitest';
import type { SlowStock } from './inventory';
import { slowStockDocument, slowStockPrintHref } from './slow-stock-print';

const line = (itemId: string, lastOut: string | null, firstIn: string | null, writtenDown: string) => ({
  warehouseId: 'w', warehouseCode: 'MAIN', warehouseName: 'Main', warehouseNameAr: 'الرئيسي', itemId, code: itemId, name: `${itemId} name`, nameAr: null,
  quantity: '12.5000', value: '1250.0000', averageCost: '100.0000', writtenDown, lastOut, firstIn, idleDays: 120,
});
const slow: SlowStock = {
  asOfDate: '2026-12-25', days: 90, currency: 'USD', totalValue: '3750.0000', totalWrittenDown: '50.0000',
  lines: [line('BOX', '2026-08-01', '2026-01-01', '0.0000'), line('TAPE', null, '2026-02-01', '50.0000'), line('GLUE', null, null, '0')],
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('slowStockDocument', () => {
  it('lists each idle item and warehouse with its value, write-down and when it last went out', () => {
    const doc = slowStockDocument(slow, company);
    expect(doc).toMatchObject({ asOf: '2026-12-25', days: '90', currency: 'USD', totalValue: '3,750.00', totalWrittenDown: '50.00', company: { name: 'Impact', details: [] } });
    expect(doc.rows[0]).toEqual({
      key: 'w:BOX', item: 'BOX BOX name', warehouse: 'MAIN Main', quantity: '12.5', average: '100.00', value: '1,250.00', writtenDown: '—',
      lastOut: { date: '2026-08-01', never: false }, idleDays: '120',
    });
    expect(doc.rows.map((r) => [r.writtenDown, r.lastOut])).toEqual([
      ['—', { date: '2026-08-01', never: false }], ['50.00', { date: '2026-02-01', never: true }], ['—', null],
    ]);
  });

  it('names warehouses in Arabic and links to the page', () => {
    expect(slowStockDocument(slow, company, 'ar').rows[0]!.warehouse).toBe('MAIN الرئيسي');
    expect(slowStockPrintHref('2026-12-25', 90)).toBe('/inventory/slow-stock?asOf=2026-12-25&days=90');
  });
});
