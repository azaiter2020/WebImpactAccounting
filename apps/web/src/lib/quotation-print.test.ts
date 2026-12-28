import { describe, expect, it } from 'vitest';
import { quotationDocument, quotationMailState, quotationPrintHref } from './quotation-print';
import type { QuotationDetail } from './quotations';

const q = {
  id: 'q', quotation_number: 'Q-7', quotation_date: '2026-12-10', valid_until: '2026-12-31', currency: 'USD ', note: ' Within a week ',
  subtotal: '19.0000', tax_amount: '1.9000', total_amount: '20.9000', status: 'SENT', expired: false, party_id: 'c', party_name: 'Cedar Foods', email: null,
  lines: [
    { line_number: 1, item_id: 'i', item_code: 'BOX', item_name: 'Box', warehouse_id: null, quantity: '2.000000', unit_price: '10.0000',
      discount_amount: '1.0000', tax_amount: '1.9000', line_total: '20.9000' },
  ],
} as unknown as QuotationDetail;
const seller = { name: 'Impact', legalName: 'Impact Trading SAL', taxId: '123', registrationNumber: null };

describe('printable quotation', () => {
  it('lays out the offer with its lines, discount, totals, words and note', () => {
    const doc = quotationDocument(q, seller, { id: 'c', code: 'C-1', name: 'Cedar Foods', name_ar: 'سيدر', email: 'buy@example.test' }, 'en');
    expect(doc).toMatchObject({
      number: 'Q-7', validUntil: '2026-12-31', currency: 'USD', discounts: true, total: '20.90', note: 'Within a week', stamp: null,
      seller: { name: 'Impact Trading SAL', details: ['Tax number: 123'] }, buyer: { name: 'Cedar Foods', details: ['buy@example.test'] },
    });
    expect(doc.lines[0]).toEqual({ number: 1, description: 'BOX Box', quantity: '2', unitPrice: '10.00', discount: '1.00', tax: '1.90', total: '20.90' });
    expect(doc.totalInWords).toBeTruthy();
    expect(quotationDocument(q, seller, { id: 'c', code: 'C-1', name: 'Cedar Foods', name_ar: 'سيدر' }, 'ar').buyer.name).toBe('سيدر');
  });

  it('stamps an offer that no longer stands', () => {
    expect(quotationDocument({ ...q, status: 'DECLINED' }, seller, null).stamp).toBe('qprint.stamp.declined');
    expect(quotationDocument({ ...q, status: 'CANCELLED' }, seller, null).stamp).toBe('qprint.stamp.cancelled');
    expect(quotationDocument({ ...q, expired: true }, seller, null).stamp).toBe('qprint.stamp.expired');
    expect(quotationDocument({ ...q, lines: [{ ...q.lines[0]!, discount_amount: '0.0000' }] }, seller, null).discounts).toBe(false);
  });

  it('emails only an open quotation, to an address, one at a time', () => {
    expect(quotationMailState(q, 'a@b.test')).toBe('ready');
    expect(quotationMailState(q, ' ')).toBe('noAddress');
    expect(quotationMailState({ ...q, status: 'ACCEPTED' }, 'a@b.test')).toBe('draft');
    expect(quotationMailState({ ...q, email: { to: 'a@b.test', at: '', by: { id: 'u', name: 'U' }, language: 'en', status: 'PENDING' } }, 'a@b.test')).toBe('pending');
    expect(quotationPrintHref('a b')).toBe('/ar/quotations/print?id=a%20b');
  });
});
