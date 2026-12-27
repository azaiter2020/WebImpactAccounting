import { describe, expect, it, vi } from 'vitest';
import type { Settlement } from './ar-ap';
import { downloadReceiptPdf, getReceipt, receiptDocument, receiptPrintHref, emailReceipt, receiptEmailState } from './receipt-print';

const receipt = (over: Partial<Settlement> = {}): Settlement => ({
  id: 'r1', number: 'RC-7', partyId: 'c1', partyName: 'Cedar Foods', date: '2026-12-14', currency: 'USD',
  amount: '1500.0000', unapplied: '0.0000', paymentMethod: 'CHEQUE', reference: 'CHQ 0042', exchangeRate: null,
  realizedFx: '0.0000', journalId: 'j1', createdAt: '2026-12-14T09:00:00Z',
  allocations: [
    { invoiceId: 'i1', invoiceNumber: 'INV-1', amount: '1000.0000', realizedFx: '0' },
    { invoiceId: 'i2', invoiceNumber: 'INV-2', amount: '500.0000', realizedFx: '0' },
  ],
  ...over,
});
const seller = { name: 'Integration', legalName: 'Integration Entity SAL', taxId: '12345' };
const party = { id: 'c1', code: 'C1', name: 'Cedar Foods', name_ar: 'أغذية الأرز', tax_id: '998' };

describe('receiptDocument', () => {
  it('says how much, from whom, how, and which invoices it paid', () => {
    expect(receiptDocument(receipt(), seller, party)).toEqual({
      number: 'RC-7', date: '2026-12-14', currency: 'USD', amount: '1,500.00', inWords: 'One thousand five hundred US dollars only', method: 'Cheque', reference: 'CHQ 0042', cheque: null, account: null,
      seller: { name: 'Integration Entity SAL', details: ['Tax number: 12345'] },
      party: { name: 'Cedar Foods', details: ['Tax number: 998'] },
      settles: [{ invoice: 'INV-1', amount: '1,000.00' }, { invoice: 'INV-2', amount: '500.00' }],
      onAccount: null, returned: null,
    });
  });

  it('marks a receipt whose cheque bounced', () => {
    const bounce = { date: '2026-12-20', reason: 'Insufficient funds', id: 'b', number: 'RC-7-B', journalId: null };
    expect(receiptDocument(receipt({ bounce }), seller, party).returned).toEqual({ date: '2026-12-20', reason: 'Insufficient funds' });
    expect(receiptDocument(receipt({ bounce: { ...bounce, reason: ' ' } }), seller, party).returned).toEqual({ date: '2026-12-20', reason: null });
  });

  it('names the cheque: its number, bank and date', () => {
    const cheque = { number: '100234', bank: 'Bank Audi', dueDate: '2027-01-15' };
    expect(receiptDocument(receipt({ cheque }), seller, party).cheque).toBe('No. 100234, Bank Audi, dated 2027-01-15');
    expect(receiptDocument(receipt({ cheque: { ...cheque, bank: null } }), seller, party, 'ar').cheque).toBe('رقم 100234، بتاريخ \u20662027-01-15\u2069'); // the date kept left-to-right
  });

  it('shows what was kept on account, in Arabic with the Arabic names', () => {
    const doc = receiptDocument(receipt({ unapplied: '250.0000', allocations: [], reference: ' ', paymentMethod: 'CASH' }), seller, party, 'ar');
    expect(doc).toMatchObject({ onAccount: '250.00', settles: [], reference: null, method: 'نقداً' });
    expect(doc.party.name).toBe('أغذية الأرز');
    expect(doc.inWords).toBe('فقط ألف وخمسمئة دولار أمريكي لا غير');
  });

  it('names the account the money went into, with its bank', () => {
    expect(receiptDocument(receipt({ cashAccount: { id: 'b', code: 'BANK-1', name: 'Main bank', bankName: 'Byblos Bank' } }), seller, party).account).toBe('Main bank (Byblos Bank)');
    expect(receiptDocument(receipt({ cashAccount: { id: 'c', code: 'CASH', name: 'Till', bankName: null } }), seller, party).account).toBe('Till');
  });

  it('falls back to the name on the receipt when the customer is not listed', () => {
    expect(receiptDocument(receipt(), { name: 'Shop', legalName: '' }, null).party).toEqual({ name: 'Cedar Foods', details: [] });
    expect(receiptDocument(receipt(), { name: 'Shop', legalName: '' }, null).seller.name).toBe('Shop');
  });
});

describe('getReceipt', () => {
  it('reads one receipt, and passes on a refusal', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(receipt())))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Receipt not found' }), { status: 404 }));
    expect((await getReceipt('tok', 'e1', 'r1', fetcher)).number).toBe('RC-7');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ar-receipts/r1');
    await expect(getReceipt('tok', 'e1', 'nope', fetcher)).rejects.toThrow('Receipt not found');
    expect(receiptPrintHref('a b')).toBe('/ar/receipts/print?id=a%20b');
    expect(receiptPrintHref('p1', 'ap')).toBe('/ap/payments/print?id=p1');
  });

  it('reads a supplier payment from the payments', async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify(receipt({ number: 'PV-1' }))));
    expect((await getReceipt('tok', 'e1', 'p1', fetcher, 'ap')).number).toBe('PV-1');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ap-payments/p1');
  });
});

describe('emailing a receipt', () => {
  const sent = (status: string) => ({ to: 'a@example.test', at: '2026-12-20T09:00:00Z', by: { id: 'u', name: 'Clerk' }, language: 'en' as const, status });

  it('can be sent to a customer with an address while no email is waiting to go', () => {
    expect(receiptEmailState({}, 'a@example.test')).toBe('ready');
    expect(receiptEmailState({ email: sent('SENT') }, 'a@example.test')).toBe('ready');
    expect(receiptEmailState({ email: sent('PENDING') }, 'a@example.test')).toBe('pending');
    expect(receiptEmailState({ email: null }, ' ')).toBe('noAddress');
  });

  it('asks the API to email it in the language chosen', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(sent('PENDING')), { status: 200 }));
    expect((await emailReceipt('tok', 'e 1', 'r/1', 'ar', fetcher as unknown as typeof fetch)).status).toBe('PENDING');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/entities/e%201/ar-receipts/r%2F1/email');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ language: 'ar' });
  });


  it('fetches the voucher PDF the API prints, and says why it could not', async () => {
    const fetcher = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    expect(await (await downloadReceiptPdf('tok', 'e 1', 'r/1', 'en', fetcher as unknown as typeof fetch)).text()).toBe('%PDF-1.4');
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e%201/ar-receipts/r%2F1/pdf?language=en');
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'no browser', code: 'pdf_unavailable' }), { status: 503 }));
    await expect(downloadReceiptPdf('tok', 'e', 'r', 'ar', refused as unknown as typeof fetch)).rejects.toMatchObject({ code: 'pdf_unavailable' });
    const payment = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    await downloadReceiptPdf('tok', 'e', 'p/1', 'ar', payment as unknown as typeof fetch, 'ap');
    expect((payment.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e/ap-payments/p%2F1/pdf?language=ar');
  });
});
