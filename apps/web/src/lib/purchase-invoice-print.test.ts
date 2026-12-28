import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import { invoiceStatusLabel, type InvoiceDetail } from './ar-ap';
import { purchaseVoucher, purchaseVoucherHref } from './purchase-invoice-print';

const invoice: InvoiceDetail = {
  id: 'i1', invoiceNumber: 'AP-7', partyId: 's', partyName: 'Cedar Supplies', supplierReference: ' INV-991 ', invoiceDate: '2026-12-10', dueDate: '2027-01-09',
  currency: 'USD', subtotal: '200.0000', taxAmount: '22.0000', total: '222.0000', paid: '0.0000', open: '222.0000', status: 'POSTED',
  exchangeRate: null, exchangeRateId: null, totalFunc: null, journalId: 'j', taxAccountId: null, createdBy: 'u1', createdAt: '2026-12-10T09:00:00.000Z',
  journalNumber: 'JE-40', createdByName: 'Rana', lastEditedByName: null, postedByName: 'Sami', postedAt: '2026-12-11T09:00:00.000Z',
  lines: [
    { lineNumber: 1, description: 'Paper', quantity: '10.0000', unitPrice: '20.0000', taxAmount: '22.0000', lineTotal: '222.0000', accountId: 'a',
      account: { code: '6100', name: 'Office supplies', nameAr: 'لوازم مكتبية' }, itemCode: 'PAP', goodsReceiptNumber: 'GR-3' },
  ],
  settlements: [],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('purchaseVoucher', () => {
  it('lays out the bill with each line\'s account, the total in words, the journal and who entered and posted it', () => {
    const doc = purchaseVoucher(invoice, company, 'USD');
    expect(doc).toMatchObject({
      number: 'AP-7', supplierReference: 'INV-991', supplier: 'Cedar Supplies', status: invoiceStatusLabel('POSTED'), total: '222.00',
      inWords: amountInWords('222.0000', 'USD'), paid: null, balance: '222.00', inBase: null, journal: 'JE-40', stamp: null,
    });
    expect(doc.lines[0]).toEqual({ number: 1, item: 'PAP', description: 'Paper', account: '6100 Office supplies', receipt: 'GR-3', quantity: '10', unitPrice: '20.00', tax: '22.00', total: '222.00' });
    expect(doc.steps).toEqual([
      { label: 'apvprint.enteredBy', name: 'Rana', on: '2026-12-10' },
      { label: 'apvprint.postedBy', name: 'Sami', on: '2026-12-11' },
    ]);
    expect(purchaseVoucherHref('a b')).toBe('/ap/invoices/print?id=a%20b');
  });

  it('stamps a draft, names who changed it, states the company-currency total, and uses Arabic account names', () => {
    const doc = purchaseVoucher({ ...invoice, status: 'DRAFT', postedByName: null, lastEditedByName: 'Omar', lastEditedAt: '2026-12-12T09:00:00.000Z',
      currency: 'EUR', exchangeRate: '1.1', totalFunc: '244.2000', paid: '22.0000', open: '200.0000' }, company, 'USD', 'ar');
    expect(doc).toMatchObject({ stamp: 'apvprint.stamp.draft', paid: '22.00', inBase: { amount: '244.20', currency: 'USD', rate: '1.1' } });
    expect(doc.lines[0]!.account).toBe('6100 لوازم مكتبية');
    expect(doc.steps.map((s) => s.label)).toEqual(['apvprint.enteredBy', 'apvprint.editedBy']);
  });
});
