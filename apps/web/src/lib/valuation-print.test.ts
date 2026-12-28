import { describe, expect, it } from 'vitest';
import type { StockValuation } from './inventory';
import { valuationDocument, valuationPrintHref } from './valuation-print';

const item = (code: string, nameAr: string | null, average: string | null) => ({
  itemId: code, code, name: `${code} name`, nameAr, averageCost: average,
  openingQuantity: '10.0000', inQuantity: '5.0000', outQuantity: '2.5000', closingQuantity: '12.5000',
  openingValue: '1000.0000', inValue: '500.0000', outValue: '250.0000', closingValue: '1250.0000',
});
const valuation: StockValuation = {
  fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD ',
  accounts: [
    { accountId: 'a', code: '1300', name: 'Inventory', items: [item('BOX', 'علبة', '100.0000')], openingValue: '1000.0000', inValue: '500.0000', outValue: '250.0000', closingValue: '1250.0000' },
    { accountId: null, code: null, name: null, items: [item('TAPE', null, null)], openingValue: '1000.0000', inValue: '500.0000', outValue: '250.0000', closingValue: '1250.0000' },
  ],
  totals: { openingValue: '2000.0000', inValue: '1000.0000', outValue: '500.0000', closingValue: '2500.0000' },
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: 'R-9' };

describe('valuationDocument', () => {
  it('lays the valuation out by inventory account with formatted quantities and values', () => {
    const doc = valuationDocument(valuation, company);
    expect(doc).toMatchObject({ from: '2026-12-01', to: '2026-12-31', currency: 'USD', itemCount: 2, company: { name: 'Impact SAL' } });
    expect(doc.company.details).toHaveLength(1);
    expect(doc.accounts.map((a) => [a.key, a.label])).toEqual([['a', '1300 Inventory'], ['none', null]]);
    expect(doc.accounts[0]!.rows[0]).toEqual({
      code: 'BOX', name: 'BOX name',
      quantity: { opening: '10', in: '5', out: '2.5', closing: '12.5' },
      value: { opening: '1,000.00', in: '500.00', out: '250.00', closing: '1,250.00' }, average: '100.00',
    });
    expect(doc.accounts[1]!.rows[0]!.average).toBe('—');
    expect(doc.total).toEqual({ opening: '2,000.00', in: '1,000.00', out: '500.00', closing: '2,500.00' });
    expect(doc.signatures).toEqual(['valprint.sign.prepared', 'valprint.sign.reviewed']);
  });

  it('names items in Arabic where they have an Arabic name', () => {
    expect(valuationDocument(valuation, company, 'ar').accounts.map((a) => a.rows[0]!.name)).toEqual(['علبة', 'TAPE name']);
    expect(valuationPrintHref('2026-12-01', '2026-12-31')).toBe('/inventory/valuation?from=2026-12-01&to=2026-12-31');
  });
});
