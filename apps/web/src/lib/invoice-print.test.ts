import { describe, expect, it } from 'vitest';
import type { InvoiceDetail } from './ar-ap';
import { invoiceDocument, invoicePrintHref, type PrintParty, type PrintSeller } from './invoice-print';

const invoice = (over: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  id: 'i1', invoiceNumber: 'INV-0007', partyId: 'c1', partyName: 'Cedar Foods', supplierReference: null,
  invoiceDate: '2026-12-01', dueDate: '2026-12-31', currency: 'USD',
  subtotal: '1000.0000', taxAmount: '110.0000', total: '1110.0000', paid: '0.0000', open: '1110.0000',
  status: 'POSTED', exchangeRate: '89500.00000000', exchangeRateId: null, totalFunc: '99345000.0000',
  journalId: 'j1', taxAccountId: 't1', createdBy: 'u1', createdAt: '2026-12-01T08:00:00Z',
  lines: [
    { lineNumber: 1, description: 'Consulting', quantity: '2.5000', unitPrice: '400.0000', taxAmount: '110.0000', lineTotal: '1110.0000', accountId: 'a1' },
  ],
  settlements: [],
  ...over,
});

const seller: PrintSeller = { name: 'Integration', legalName: 'Integration Entity SAL', taxId: '12345', registrationNumber: '' };
const buyer: PrintParty = { id: 'c1', code: 'C1', name: 'Cedar Foods', name_ar: 'أغذية الأرز', tax_id: '998', email: 'ap@cedar.example', phone: null };

describe('invoiceDocument', () => {
  it('is a tax invoice when tax is charged, with each line net of tax', () => {
    const doc = invoiceDocument(invoice(), seller, buyer, 'LBP');
    expect(doc.title).toBe('print.taxInvoice');
    expect(doc.draft).toBe(false);
    expect(doc.lines).toEqual([{ number: 1, item: '', description: 'Consulting', quantity: '2.5', unitPrice: '400.00', discount: '', net: '1,000.00', tax: '110.00', total: '1,110.00' }]);
    const discounted = invoiceDocument(invoice({ lines: [{ lineNumber: 1, description: 'Cups', quantity: '4.0000', unitPrice: '50.0000', discountAmount: '20.0000', taxAmount: '18.0000', lineTotal: '198.0000', accountId: 'a1' }] }), seller, buyer, 'LBP');
    expect(discounted.lines[0]).toMatchObject({ unitPrice: '50.00', discount: '20.00', net: '180.00', total: '198.00' });
    expect([doc.subtotal, doc.tax, doc.total]).toEqual(['1,000.00', '110.00', '1,110.00']);
  });

  it('is a plain invoice without tax', () => {
    const doc = invoiceDocument(invoice({ taxAmount: '0.0000', total: '1000.0000' }), seller, buyer, 'LBP');
    expect(doc.title).toBe('print.invoice');
  });

  it('names the seller by its legal name and gives only the numbers it has', () => {
    const doc = invoiceDocument(invoice(), seller, buyer, 'LBP');
    expect(doc.seller).toEqual({ name: 'Integration Entity SAL', details: ['Tax number: 12345'] });
    const bare = invoiceDocument(invoice(), { name: 'Shop', legalName: 'Shop' }, null, 'LBP');
    expect(bare.seller).toEqual({ name: 'Shop', details: [] });
  });

  it('gives the customer its Arabic name in Arabic, and falls back to the name on the invoice', () => {
    expect(invoiceDocument(invoice(), seller, buyer, 'LBP', 'ar').buyer.name).toBe('أغذية الأرز');
    expect(invoiceDocument(invoice(), seller, buyer, 'LBP', 'en').buyer).toEqual({ name: 'Cedar Foods', details: ['Tax number: 998', 'ap@cedar.example'] });
    expect(invoiceDocument(invoice(), seller, { ...buyer, name_ar: null }, 'LBP', 'ar').buyer.name).toBe('Cedar Foods');
    expect(invoiceDocument(invoice(), seller, null, 'LBP').buyer).toEqual({ name: 'Cedar Foods', details: [] });
    expect(invoiceDocument(invoice(), seller, buyer, 'LBP', 'ar').buyer.details[0]).toBe('الرقم الضريبي: 998');
  });

  it('shows the total in the company currency only for a foreign invoice with a rate', () => {
    expect(invoiceDocument(invoice(), seller, buyer, 'LBP').inBase).toEqual({ amount: '99,345,000.00', currency: 'LBP', rate: '89500.00000000' });
    expect(invoiceDocument(invoice(), seller, buyer, 'USD').inBase).toBeNull();
    expect(invoiceDocument(invoice({ status: 'DRAFT', exchangeRate: null, totalFunc: null }), seller, buyer, 'LBP').inBase).toBeNull();
  });

  it('marks a draft, and shows what was paid and what is still due', () => {
    expect(invoiceDocument(invoice({ status: 'DRAFT' }), seller, buyer, 'LBP').draft).toBe(true);
    const unpaid = invoiceDocument(invoice(), seller, buyer, 'LBP');
    expect(unpaid.paid).toBeNull();
    const part = invoiceDocument(invoice({ paid: '500.0000', open: '610.0000' }), seller, buyer, 'LBP');
    expect([part.paid, part.balance]).toEqual(['500.00', '610.00']);
  });

  it('keeps whole quantities whole', () => {
    expect(invoiceDocument(invoice({ lines: [{ ...invoice().lines[0]!, itemId: 'i1', itemCode: 'SRV-1' }] }), seller, buyer, 'LBP').lines[0]!.item).toBe('SRV-1');
    const doc = invoiceDocument(invoice({ lines: [{ ...invoice().lines[0]!, quantity: '10.0000' }] }), seller, buyer, 'LBP');
    expect(doc.lines[0]!.quantity).toBe('10');
  });
});

describe('invoicePrintHref', () => {
  it('addresses the print page for one invoice', () => {
    expect(invoicePrintHref('a b')).toBe('/ar/invoices/print?id=a%20b');
  });
});
