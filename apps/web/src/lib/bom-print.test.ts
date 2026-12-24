import { describe, expect, it } from 'vitest';
import { bomDocument, bomPrintHref, bomQuantity } from './bom-print';
import type { BomDetail } from './manufacturing';

const bom: BomDetail = {
  id: 'b', code: 'BOM-CAKE', name: 'Cake', finished_item_id: 'f', item_code: 'FG-CAKE', item_name: 'Cake', item_name_ar: 'كعكة', output_quantity: '10.0000',
  is_active: true, used: false,
  lines: [
    { line_number: 1, item_id: 'flour', item_code: 'RM-FLOUR', item_name: 'Flour', item_name_ar: 'طحين', uom: 'KG ', quantity: '2.0000', scrap_percent: '0.0000' },
    { line_number: 2, item_id: 'egg', item_code: 'RM-EGG', item_name: 'Eggs', item_name_ar: null, uom: 'EA', quantity: '9.0000', scrap_percent: '10.0000' },
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('bomDocument', () => {
  it('prints the recipe for the bill\'s own output, with what to issue allowing for scrap', () => {
    const doc = bomDocument(bom, company, null);
    expect(doc).toMatchObject({ code: 'BOM-CAKE', name: 'Cake', inactive: false, makes: { quantity: '10', item: 'FG-CAKE Cake' }, forQuantity: '10', scaled: false });
    expect(doc.lines).toEqual([
      { number: 1, code: 'RM-FLOUR', name: 'Flour', unit: 'KG', quantity: '2', scrap: '0%', toIssue: '2' },
      { number: 2, code: 'RM-EGG', name: 'Eggs', unit: 'EA', quantity: '9', scrap: '10%', toIssue: '10' },
    ]);
  });

  it('scales what to issue to another quantity and names items in Arabic', () => {
    const doc = bomDocument({ ...bom, is_active: false }, company, '25', 'ar');
    expect(doc).toMatchObject({ forQuantity: '25', scaled: true, inactive: true, makes: { item: 'FG-CAKE كعكة' } });
    expect(doc.lines.map((l) => [l.name, l.toIssue])).toEqual([['طحين', '5'], ['Eggs', '25']]);
  });

  it('ignores a quantity that is not a positive number', () => {
    expect(bomQuantity(bom, '-3')).toBe('10');
    expect(bomQuantity(bom, 'abc')).toBe('10');
    expect(bomQuantity(bom, ' 2.5 ')).toBe('2.5');
    expect(bomPrintHref('a b')).toBe('/manufacturing/bom?id=a%20b');
    expect(bomPrintHref('a', '5')).toBe('/manufacturing/bom?id=a&quantity=5');
  });
});
