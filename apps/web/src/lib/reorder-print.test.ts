import { describe, expect, it } from 'vitest';
import type { ReorderLine } from './reorder';
import { reorderDocument, reorderPrintHref } from './reorder-print';

const line = (id: string, supplier: ReorderLine['supplier'], suggested: string, lastPrice: ReorderLine['lastPrice'] = null): ReorderLine => ({
  id, itemId: `i-${id}`, itemCode: id, itemName: `${id} name`, itemNameAr: id === 'BOX' ? 'صندوق' : null,
  warehouseId: 'w', warehouseCode: 'MAIN', warehouseName: 'Main', warehouseNameAr: 'الرئيسي',
  reorderPoint: '10.000000', reorderQuantity: '25.000000', supplier, updatedAt: '2026-12-01T00:00:00Z',
  onHand: '4.000000', onOrder: '2.000000', committed: '1.000000', expected: '5.000000', suggested, lastPrice,
});
const acme = { id: 's1', code: 'S01', name: 'Acme', nameAr: 'أكمي' };
const beta = { id: 's2', code: 'S02', name: 'Beta', nameAr: null };
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('reorderDocument', () => {
  it('groups lines by supplier, sorted, with lines without a supplier last', () => {
    const doc = reorderDocument([
      line('TAPE', null, '25.000000'),
      line('BOX', beta, '50.000000', { unitPrice: '2.5000', currency: 'USD', orderDate: '2026-11-02', orderNumber: 'PO-7' }),
      line('GLUE', acme, '0.000000'),
    ], company, '2026-12-25', false);
    expect(doc.groups.map((g) => g.supplier)).toEqual(['S01 Acme', 'S02 Beta', null]);
    expect(doc.groups[2]!.key).toBe('none');
    expect(doc.count).toBe(3);
    expect(doc.company).toEqual({ name: 'Impact SAL', details: ['Tax number: 123'] });
    expect(doc.groups[1]!.rows[0]).toEqual({
      key: 'BOX', item: 'BOX BOX name', warehouse: 'MAIN Main', onHand: '4', onOrder: '2', committed: '1', expected: '5',
      point: '10', lot: '25', suggested: '50', lastPrice: '2.50 USD', lastOrder: 'PO-7 · 2026-11-02',
    });
    expect(doc.groups[0]!.rows[0]).toMatchObject({ suggested: '—', lastPrice: '—', lastOrder: '' });
  });

  it('uses Arabic names and links to the page', () => {
    const doc = reorderDocument([line('BOX', acme, '25.000000')], company, '2026-12-25', true, 'ar');
    expect(doc.groups[0]!.supplier).toBe('S01 أكمي');
    expect(doc.groups[0]!.rows[0]).toMatchObject({ item: 'BOX صندوق', warehouse: 'MAIN الرئيسي' });
    expect(reorderPrintHref(false)).toBe('/inventory/reorder');
    expect(reorderPrintHref(true)).toBe('/inventory/reorder?all=1');
  });
});
