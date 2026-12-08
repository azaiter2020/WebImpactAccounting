import { describe, expect, it, vi } from 'vitest';
import {
  MissingRateError, MissingRealizedAccountsError, autoAllocate, canPostInvoice, createSettlement, functionalTotal, invoiceFormProblem,
  invoiceRequest, invoiceTotals, listInvoices, listOpenInvoices, listSettlements, newInvoiceForm, newSettlementForm, noRate, postInvoice,
  settlementFormProblem, settlementPreview, settlementRequest, statedRate,
  type CashAccount, type Invoice, type InvoiceForm, type Party,
} from './ar-ap';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const parties: Party[] = [
  { id: 'c1', code: 'C1', name: 'Euro customer', currency: 'EUR', account_id: 'recv', is_active: true },
  { id: 'c2', code: 'C2', name: 'No account', currency: null, account_id: null, is_active: true },
];
const invoice = (id: string, over: Partial<Invoice> = {}): Invoice => ({
  id, invoiceNumber: id.toUpperCase(), partyId: 'c1', partyName: 'Euro customer', supplierReference: null, invoiceDate: '2026-12-01',
  dueDate: '2026-12-31', currency: 'EUR', subtotal: '1000.0000', taxAmount: '0.0000', total: '1000.0000', paid: '0.0000', open: '1000.0000',
  status: 'POSTED', exchangeRate: '1.10000000', exchangeRateId: null, totalFunc: '1100.0000', journalId: 'j', taxAccountId: null,
  createdBy: 'alice', createdAt: '2026-12-01T00:00:00Z', ...over,
});
const eurBank: CashAccount = { id: 'bank', code: 'BANK-EUR', name: 'Euro bank', accountType: 'BANK', currency: 'EUR', isActive: true };

const filled = (over: Partial<InvoiceForm> = {}): InvoiceForm => ({
  ...newInvoiceForm('2026-12-08', 'EUR'),
  partyId: 'c1', invoiceNumber: ' INV-1 ',
  lines: [
    { description: 'Consulting', quantity: '3', unitPrice: '0.3333', taxAmount: '', accountId: 'rev' },
    { description: '', quantity: '1.5', unitPrice: '200', taxAmount: '33', accountId: 'rev' },
  ],
  taxAccountId: 'vat',
  ...over,
});

describe('invoices', () => {
  it('totals lines exactly, rounding each line half-up as the API does', () => {
    const totals = invoiceTotals(filled());
    // 3 x 0.3333 = 0.9999; 1.5 x 200 = 300; tax 33.
    expect(totals.subtotal).toBe(BigInt(3009999));
    expect(totals.tax).toBe(BigInt(330000));
    expect(totals.total).toBe(BigInt(3339999));
    expect(functionalTotal(totals.total, { currency: 'EUR', rate: { ...noRate(), rate: '1.1' } }, 'USD')).toBe(BigInt(3673999));
    expect(functionalTotal(totals.total, { currency: 'EUR', rate: noRate() }, 'USD')).toBeNull();
  });

  it('checks the form, allowing the rate to wait for the approver', () => {
    expect(invoiceFormProblem(filled(), 'ar', parties, 'USD')).toBeNull();
    expect(invoiceFormProblem(filled({ partyId: 'c2' }), 'ar', parties, 'USD')).toBe('No account has no receivable account: set one on the customer first.');
    expect(invoiceFormProblem(filled({ dueDate: '2026-12-01' }), 'ar', parties, 'USD')).toMatch(/due date/);
    expect(invoiceFormProblem(filled({ taxAccountId: '' }), 'ar', parties, 'USD')).toMatch(/tax account/);
    expect(invoiceFormProblem(filled({ rate: { ...noRate(), rate: '-1' } }), 'ar', parties, 'USD')).toMatch(/positive number/);
    expect(invoiceFormProblem(filled({ lines: [{ description: '', quantity: '1', unitPrice: '10', taxAmount: '', accountId: '' }] }), 'ap', parties, 'USD'))
      .toBe('Line 1: choose the expense account.');
  });

  it('builds the request with the stated rate, and the recorded rate id only when left as offered', () => {
    const offered = { rate: '1.08', rateId: 'rate-1', recordedRate: '1.08' };
    const body = invoiceRequest(filled({ rate: offered }), 'ar', parties, 'USD', 'key-1');
    expect(body).toEqual({
      customerId: 'c1', arAccountId: 'recv', invoiceNumber: 'INV-1', invoiceDate: '2026-12-08', dueDate: '2027-01-07', currency: 'EUR',
      taxAccountId: 'vat', idempotencyKey: 'key-1', exchangeRate: 1.08, exchangeRateId: 'rate-1',
      lines: [
        { description: 'Consulting', quantity: 3, unitPrice: 0.3333, taxAmount: 0, accountId: 'rev' },
        { quantity: 1.5, unitPrice: 200, taxAmount: 33, accountId: 'rev' },
      ],
    });
    expect(statedRate({ ...offered, rate: '1.09' }, 'EUR', 'USD')).toEqual({ exchangeRate: 1.09 });
    expect(statedRate(offered, 'USD', 'USD')).toEqual({});
    expect(statedRate(noRate(), 'EUR', 'USD')).toEqual({});
  });

  it('lets only someone other than the creator post a draft', () => {
    expect(canPostInvoice(invoice('a', { status: 'DRAFT' }), 'bob')).toBe(true);
    expect(canPostInvoice(invoice('a', { status: 'DRAFT' }), 'alice')).toBe(false);
    expect(canPostInvoice(invoice('a'), 'bob')).toBe(false);
  });

  it('calls the API and says when a rate is missing', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { invoices: [invoice('b', { dueDate: '2027-01-15' }), invoice('a')], nextCursor: null }))
      .mockResolvedValueOnce(reply(422, { error: 'Give the exchange rate of this EUR document', missingRate: { fromCurrency: 'EUR', toCurrency: 'USD' } }))
      .mockResolvedValueOnce(reply(200, { invoices: [], nextCursor: 'x' }));
    expect((await listOpenInvoices('tok', 'e1', 'ar', 'c1', 'EUR', fetcher)).map((i) => i.id)).toEqual(['a', 'b']);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ar-invoices?open=true&partyId=c1&currency=EUR&limit=200');
    await expect(postInvoice('tok', 'e1', 'ar', 'a', {}, fetcher)).rejects.toBeInstanceOf(MissingRateError);
    await listInvoices('tok', 'e1', 'ap', { status: 'DRAFT' }, 'cur', fetcher);
    expect(fetcher.mock.calls[2]![0]).toBe('/api/v1/entities/e1/ap-invoices?limit=50&status=DRAFT&cursor=cur');
  });
});

describe('receipts and payments', () => {
  const open = [invoice('a', { open: '600.0000' }), invoice('b', { open: '1000.0000', exchangeRate: '1.20000000' })];

  it('allocates oldest due first, up to the amount', () => {
    expect(autoAllocate('1000', open)).toEqual({ a: '600', b: '400' });
    expect(autoAllocate('100', open)).toEqual({ a: '100' });
    expect(autoAllocate('2000', open)).toEqual({ a: '600', b: '1000' });
  });

  it('previews the realized gain or loss against each invoice rate', () => {
    const form = { ...newSettlementForm('2026-12-20'), amount: '1000', rate: { ...noRate(), rate: '1.15' }, allocations: { a: '600', b: '400' } };
    const ar = settlementPreview('ar', form, open, 'EUR', 'USD');
    // a: 600 x (1.15 - 1.10) = +30; b: 400 x (1.15 - 1.20) = -20.
    expect(ar.realized).toEqual([{ invoiceId: 'a', realized: BigInt(300000) }, { invoiceId: 'b', realized: BigInt(-200000) }]);
    expect(ar.realizedTotal).toBe(BigInt(100000));
    expect(ar.amountFunc).toBe(BigInt(11500000));
    expect(settlementPreview('ap', form, open, 'EUR', 'USD').realizedTotal).toBe(BigInt(-100000));
    expect(settlementPreview('ar', { ...form, rate: noRate() }, open, 'EUR', 'USD').realizedTotal).toBeNull();
  });

  it('checks the form and builds the request in the cash account currency', () => {
    const form = { ...newSettlementForm('2026-12-20'), partyId: 'c1', number: 'R-1', cashAccountId: 'bank', amount: '1000', allocations: { a: '600', b: '400' } };
    expect(settlementFormProblem('ar', form, open, eurBank, 'USD')).toBe('Give the exchange rate: how much 1 EUR is in USD.');
    const rated = { ...form, rate: { ...noRate(), rate: '1.15' } };
    expect(settlementFormProblem('ar', rated, open, eurBank, 'USD')).toBeNull();
    expect(settlementFormProblem('ar', { ...rated, allocations: { a: '700' } }, open, eurBank, 'USD')).toMatch(/more than it still owes/);
    expect(settlementFormProblem('ar', { ...rated, amount: '500' }, open, eurBank, 'USD')).toMatch(/add up to more/);
    expect(settlementRequest('ap', rated, eurBank, 'USD', 'k')).toEqual({
      supplierId: 'c1', paymentNumber: 'R-1', paymentDate: '2026-12-20', currency: 'EUR', amount: 1000, paymentMethod: 'BANK_TRANSFER',
      cashAccountId: 'bank', allocations: [{ invoiceId: 'a', amount: 600 }, { invoiceId: 'b', amount: 400 }], idempotencyKey: 'k', exchangeRate: 1.15,
    });
  });

  it('lists and records them, and says when realized FX accounts are missing', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { payments: [{ id: 'p1' }], nextCursor: null }))
      .mockResolvedValueOnce(reply(422, { error: 'set the realized FX accounts first', missingRealizedFxAccounts: true }));
    expect((await listSettlements('tok', 'e1', 'ap', null, fetcher)).settlements).toEqual([{ id: 'p1' }]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ap-payments?limit=50');
    await expect(createSettlement('tok', 'e1', 'ar', {}, fetcher)).rejects.toBeInstanceOf(MissingRealizedAccountsError);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/ar-receipts');
  });
});
