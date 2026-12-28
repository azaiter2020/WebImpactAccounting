import { describe, expect, it } from 'vitest';
import { priceListDocument, priceListPrintHref } from './price-list-print';
import type { PriceListDetail } from './price-lists';

const price = (id: string, code: string, from: string, amount: string, current: boolean, nameAr: string | null = null) => ({
  id, item_id: code, item_code: code, item_name: `${code} name`, item_name_ar: nameAr, uom: code === 'BOX' ? 'PCS' : null, valid_from: from, unit_price: amount, current,
});
const list: PriceListDetail = {
  id: 'l', code: 'RETAIL', name: 'Retail', currency: 'USD ', is_active: true, date: '2026-08-01', customers: [],
  prices: [price('1', 'TAPE', '2026-03-01', '2.0000', true), price('2', 'BOX', '2026-09-01', '14.0000', false, 'علبة'),
    price('3', 'BOX', '2026-07-01', '13.0000', true, 'علبة'), price('4', 'BOX', '2026-01-01', '10.0000', false, 'علبة')],
};
const company = { name: 'Impact', legalName: '', taxId: '123', registrationNumber: null };

describe('priceListDocument', () => {
  it('prints the price each item has on the day, by item, and the changes already set for later', () => {
    const doc = priceListDocument(list, company);
    expect(doc).toMatchObject({ code: 'RETAIL', name: 'Retail', currency: 'USD', date: '2026-08-01', inactive: false, company: { name: 'Impact' } });
    expect(doc.company.details).toHaveLength(1);
    expect(doc.current).toEqual([
      { item: 'BOX', name: 'BOX name', unit: 'PCS', price: '13.00', from: '2026-07-01' },
      { item: 'TAPE', name: 'TAPE name', unit: null, price: '2.00', from: '2026-03-01' },
    ]);
    expect(doc.upcoming).toEqual([{ item: 'BOX', name: 'BOX name', unit: 'PCS', price: '14.00', from: '2026-09-01' }]);
  });

  it('names items in Arabic where they have an Arabic name, and says when the list is no longer used', () => {
    const doc = priceListDocument({ ...list, is_active: false }, company, 'ar');
    expect(doc.current.map((l) => l.name)).toEqual(['علبة', 'TAPE name']);
    expect(doc.inactive).toBe(true);
    expect(priceListPrintHref('a b', '2026-08-01')).toBe('/ar/price-lists/print?id=a%20b&date=2026-08-01');
  });
});
