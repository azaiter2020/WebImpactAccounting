import { describe, expect, it, vi } from 'vitest';
import {
  downloadInvoicePdf, emailInvoice, invoiceEmailState,
  MissingRateError, MissingRealizedAccountsError, autoAllocate, canPostInvoice, createSettlement, deleteInvoice, functionalTotal,
  invoiceEditForm, invoiceFormProblem, isEditableInvoice, listUnmatchedReceipts, matchLineToReceipt, updateInvoice,
  invoiceRequest, invoiceTotals, listInvoices, listOpenInvoices, listSettlements, newInvoiceForm, newSettlementForm, noRate, postInvoice,
  settlementFormProblem, settlementPreview, settlementRequest, statedRate,
  type CashAccount, type Invoice, type InvoiceDetail, type InvoiceForm, type Party, type UnmatchedReceipt,
  receiptsForSupplier, cashAccountProblem, createCashAccount, type CashAccountForm,
  cashAccountActivity, getCustomerCredit, heldReason, paymentTerms, termsDueDate,
} from './ar-ap';
import { invoicesNamedIn, partyNamedIn, settlementFromAddress, settlementHref } from './ar-ap';
import { fillInvoicePrices, invoiceFilterFromAddress, invoicesHref, lineWithItem, type InvoiceLineForm, type LineItem } from './ar-ap';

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
    { description: 'Consulting', quantity: '3', unitPrice: '0.3333', taxAmount: '', accountId: 'rev', goodsReceiptId: '' },
    { description: '', quantity: '1.5', unitPrice: '200', taxAmount: '33', accountId: 'rev', goodsReceiptId: '' },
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
    expect(invoiceFormProblem(filled({ partyId: 'c2' }), 'ar', parties, 'USD')?.text).toBe('No account has no receivable account: set one on the customer first.');
    expect(invoiceFormProblem(filled({ dueDate: '2026-12-01' }), 'ar', parties, 'USD')?.text).toMatch(/due date/);
    expect(invoiceFormProblem(filled({ taxAccountId: '' }), 'ar', parties, 'USD')?.text).toMatch(/tax account/);
    expect(invoiceFormProblem(filled({ rate: { ...noRate(), rate: '-1' } }), 'ar', parties, 'USD')?.text).toMatch(/positive number/);
    expect(invoiceFormProblem(filled({ lines: [{ description: '', quantity: '1', unitPrice: '10', taxAmount: '', accountId: '', goodsReceiptId: '' }] }), 'ap', parties, 'USD')?.text)
      .toBe('Line 1: choose the expense account.');
  });

  it('sends a line\'s project only when one is chosen, and keeps it through editing', () => {
    const form = filled();
    form.lines = [{ ...form.lines[0]!, projectId: 'p1' }, { ...form.lines[1]!, projectId: '' }];
    const lines = invoiceRequest(form, 'ap', parties, 'USD', null).lines;
    expect(lines[0]).toMatchObject({ projectId: 'p1' });
    expect(lines[1]).not.toHaveProperty('projectId');
    const detail = { lines: [{ lineNumber: 1, description: null, quantity: '1', unitPrice: '5', taxAmount: '0', lineTotal: '5', accountId: 'rev', projectId: 'p1' }] };
    expect(invoiceEditForm({ ...detail } as never).lines[0]!.projectId).toBe('p1');
  });

  it('takes a customer line\'s discount off quantity x price, and sends it only on customer invoices', () => {
    const form = filled();
    form.lines = [{ ...form.lines[0]!, quantity: '4', unitPrice: '50', discount: '20', taxAmount: '18' }];
    const totals = invoiceTotals(form);
    expect(totals.lines[0]).toMatchObject({ gross: BigInt(2000000), discount: BigInt(200000), net: BigInt(1800000) });
    expect(totals.total).toBe(BigInt(1980000));
    expect(invoiceFormProblem(form, 'ar', parties, 'USD')).toBeNull();
    expect(invoiceRequest(form, 'ar', parties, 'USD', null).lines[0]).toMatchObject({ discountAmount: '20' });
    expect(invoiceRequest({ ...form, lines: [{ ...form.lines[0]!, discount: '0' }] }, 'ar', parties, 'USD', null).lines[0]).not.toHaveProperty('discountAmount');
    expect(invoiceFormProblem({ ...form, lines: [{ ...form.lines[0]!, discount: '200.01' }] }, 'ar', parties, 'USD')?.text).toMatch(/Line 1: the discount/);
    expect(invoiceFormProblem({ ...form, lines: [{ ...form.lines[0]!, discount: 'x' }] }, 'ar', parties, 'USD')?.text).toMatch(/Line 1: the discount/);
    const detail = { lines: [{ lineNumber: 1, description: null, quantity: '4', unitPrice: '50', discountAmount: '20.0000', taxAmount: '18', lineTotal: '198', accountId: 'rev' },
      { lineNumber: 2, description: null, quantity: '1', unitPrice: '5', discountAmount: '0.0000', taxAmount: '0', lineTotal: '5', accountId: 'rev' }] };
    const edit = invoiceEditForm(detail as never);
    expect([edit.lines[0]!.discount, edit.lines[1]!.discount]).toEqual(['20', undefined]);
  });

  it('builds the request with the stated rate, and the recorded rate id only when left as offered', () => {
    const offered = { rate: '1.08', rateId: 'rate-1', recordedRate: '1.08' };
    const body = invoiceRequest(filled({ rate: offered }), 'ar', parties, 'USD', 'key-1');
    expect(body).toEqual({
      customerId: 'c1', arAccountId: 'recv', invoiceNumber: 'INV-1', invoiceDate: '2026-12-08', dueDate: '2027-01-07', currency: 'EUR',
      taxAccountId: 'vat', idempotencyKey: 'key-1', exchangeRate: '1.08', exchangeRateId: 'rate-1',
      lines: [
        { description: 'Consulting', quantity: '3', unitPrice: '0.3333', taxAmount: '0', accountId: 'rev' },
        { quantity: '1.5', unitPrice: '200', taxAmount: '33', accountId: 'rev' },
      ],
    });
    expect(statedRate({ ...offered, rate: '1.09' }, 'EUR', 'USD')).toEqual({ exchangeRate: '1.09' });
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
    await listInvoices('tok', 'e1', 'ap', { files: 'without' }, null, fetcher).catch(() => undefined);
    expect(fetcher.mock.calls[3]![0]).toBe('/api/v1/entities/e1/ap-invoices?limit=50&files=without');
    fetcher.mockResolvedValueOnce(reply(200, { invoices: [], nextCursor: null }));
    await listInvoices('tok', 'e1', 'ap', { booked: true, from: '2026-01-01', to: '2026-01-31' }, null, fetcher);
    expect(fetcher.mock.calls[4]![0]).toBe('/api/v1/entities/e1/ap-invoices?limit=50&booked=true&from=2026-01-01&to=2026-01-31');
  });

  it('writes an invoice filter into the address and reads it back, leaving out what it does not understand', () => {
    const filter = { files: 'without' as const, booked: true as const, from: '2026-01-01', to: '2026-01-31' };
    const href = invoicesHref('ap', filter);
    expect(href).toBe('/ap/invoices?files=without&booked=true&from=2026-01-01&to=2026-01-31');
    expect(invoiceFilterFromAddress(href.slice('/ap/invoices'.length))).toEqual(filter);
    expect(invoicesHref('ar', {})).toBe('/ar/invoices');
    expect(invoiceFilterFromAddress('?files=some&booked=yes&from=1/1/2026&id=abc')).toEqual({});
  });
});

describe('an item on an invoice line', () => {
  const items: LineItem[] = [{ id: 'jar', name: 'Jar', sales_account_id: 'sales-jars' }, { id: 'lid', name: 'Lid', sales_account_id: null }, { id: 'box', name: 'Box', sales_account_id: 'sales-boxes' }];
  const empty: InvoiceLineForm = { description: '', quantity: '1', unitPrice: '', taxAmount: '', accountId: '', goodsReceiptId: '' };
  const prices = { jar: '12.5', box: '3' };

  it('fills the description, sales account and list price of a customer line', () => {
    expect(lineWithItem(empty, 'jar', items, 'ar', prices)).toMatchObject({ itemId: 'jar', description: 'Jar', accountId: 'sales-jars', unitPrice: '12.5' });
  });

  it('replaces what the previous item filled in, never what was typed', () => {
    const jar = lineWithItem(empty, 'jar', items, 'ar', prices);
    expect(lineWithItem(jar, 'box', items, 'ar', prices)).toMatchObject({ description: 'Box', accountId: 'sales-boxes', unitPrice: '3' });
    const typed = { ...jar, description: 'Gift jar', accountId: 'other', unitPrice: '11' };
    expect(lineWithItem(typed, 'box', items, 'ar', prices)).toMatchObject({ itemId: 'box', description: 'Gift jar', accountId: 'other', unitPrice: '11' });
    // An item without a sales account leaves the account as it was; no item clears what the item filled.
    expect(lineWithItem(jar, 'lid', items, 'ar', prices)).toMatchObject({ description: 'Lid', accountId: 'sales-jars', unitPrice: '' });
    expect(lineWithItem(jar, '', items, 'ar', prices)).toMatchObject({ itemId: '', description: '', accountId: '', unitPrice: '' });
  });

  it('on a supplier line takes the last price paid but leaves the account, and leaves a matched receipt\'s price', () => {
    expect(lineWithItem({ ...empty, accountId: 'stationery' }, 'jar', items, 'ap', prices)).toEqual({ ...empty, accountId: 'stationery', itemId: 'jar', description: 'Jar', unitPrice: '12.5' });
    expect(lineWithItem({ ...empty, accountId: 'stationery' }, 'lid', items, 'ap')).toEqual({ ...empty, accountId: 'stationery', itemId: 'lid', description: 'Lid' });
    expect(lineWithItem({ ...empty, goodsReceiptId: 'g1', unitPrice: '7' }, 'jar', items, 'ap', prices).unitPrice).toBe('7');
  });

  it('gives late list prices to lines with an item and no price yet', () => {
    const lines = [{ ...empty, itemId: 'jar' }, { ...empty, itemId: 'box', unitPrice: '9' }, { ...empty }];
    expect(fillInvoicePrices(lines, prices).map((l) => l.unitPrice)).toEqual(['12.5', '9', '']);
  });
});

describe('payment terms', () => {
  it('sets the due date from the party\'s terms, when they have any', () => {
    expect(paymentTerms({ payment_term_days: 45 })).toBe(45);
    const party = { id: 'p', code: 'C1', name: 'Cedar', currency: null, account_id: null, is_active: true };
    expect(heldReason({ ...party, sales_hold: true, sales_hold_reason: 'Disputed' }, 'ar')).toBe('Disputed');
    expect(heldReason({ ...party, sales_hold: true, sales_hold_reason: 'Disputed' }, 'ap')).toBeNull();
    expect(heldReason({ ...party, payment_hold: true, payment_hold_reason: 'Bank check' }, 'ap')).toBe('Bank check');
    expect(heldReason(party, 'ar')).toBeNull();
    expect(heldReason(undefined, 'ap')).toBeNull();
    expect(paymentTerms({ payment_term_days: 0 })).toBeNull();
    expect(paymentTerms(undefined)).toBeNull();
    expect(termsDueDate('2026-12-20', { payment_term_days: 45 })).toBe('2027-02-03');
    expect(termsDueDate('2026-12-20', { payment_term_days: 0 })).toBeNull();
    expect(termsDueDate('', { payment_term_days: 10 })).toBeNull();
  });
});

describe('credit limits', () => {
  it('asks for a post over the limit only when told to, and reads the customer\'s position', async () => {
    const fetcher = vi.fn(async () => reply(200, { id: 'a', status: 'POSTED', journalId: 'j', exchangeRate: '1' }));
    await postInvoice('tok', 'e1', 'ar', 'a', {}, fetcher as unknown as typeof fetch, { overrideCreditLimit: true });
    await postInvoice('tok', 'e1', 'ar', 'b', {}, fetcher as unknown as typeof fetch);
    const bodies = (fetcher.mock.calls as unknown as Array<[string, { body: string }]>).map(([, init]) => JSON.parse(init.body));
    expect(bodies).toEqual([{ overrideCreditLimit: true }, {}]);
    const position = { currency: 'USD', limit: '1000.0000', owed: '600.0000', available: '400.0000' };
    const read = vi.fn(async () => reply(200, position));
    expect(await getCustomerCredit('tok', 'e1', 'c1', read as unknown as typeof fetch)).toEqual(position);
    expect((read.mock.calls as unknown as Array<[string]>)[0]![0]).toBe('/api/v1/entities/e1/customers/c1/credit');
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
    expect(settlementFormProblem('ar', form, open, eurBank, 'USD')?.text).toBe('Give the exchange rate: how much 1 EUR is in USD.');
    const rated = { ...form, rate: { ...noRate(), rate: '1.15' } };
    expect(settlementFormProblem('ar', rated, open, eurBank, 'USD')).toBeNull();
    // A number left empty: asked for, unless the company numbers receipts.
    expect(settlementFormProblem('ar', { ...rated, number: ' ' }, open, eurBank, 'USD')?.text).toBe('Give the receipt number.');
    expect(settlementFormProblem('ar', { ...rated, number: '' }, open, eurBank, 'USD', 'en', true)).toBeNull();
    expect(settlementFormProblem('ar', { ...rated, allocations: { a: '700' } }, open, eurBank, 'USD')?.text).toMatch(/more than it still owes/);
    expect(settlementFormProblem('ar', { ...rated, amount: '500' }, open, eurBank, 'USD')?.text).toMatch(/add up to more/);
    expect(settlementRequest('ap', rated, eurBank, 'USD', 'k')).toEqual({
      supplierId: 'c1', paymentNumber: 'R-1', paymentDate: '2026-12-20', currency: 'EUR', amount: '1000', paymentMethod: 'BANK_TRANSFER',
      cashAccountId: 'bank', allocations: [{ invoiceId: 'a', amount: '600' }, { invoiceId: 'b', amount: '400' }], idempotencyKey: 'k', exchangeRate: '1.15',
    });
  });

  it('needs a cheque number for a cheque, and sends the cheque only with that method', () => {
    const form = { ...newSettlementForm('2026-12-20'), partyId: 'c1', number: 'R-1', cashAccountId: 'bank', amount: '100', rate: { ...noRate(), rate: '1.15' }, paymentMethod: 'CHEQUE' };
    expect(settlementFormProblem('ar', form, open, eurBank, 'USD')?.text).toBe('Enter the cheque number.');
    const cheque = { ...form, chequeNumber: ' 100234 ', chequeBank: ' ', chequeDueDate: '2027-01-15' };
    expect(settlementFormProblem('ar', cheque, open, eurBank, 'USD')).toBeNull();
    expect(settlementRequest('ar', cheque, eurBank, 'USD', 'k')).toMatchObject({ cheque: { number: '100234', dueDate: '2027-01-15' } });
    expect(settlementRequest('ar', cheque, eurBank, 'USD', 'k').cheque).not.toHaveProperty('bank');
    expect(settlementRequest('ar', { ...cheque, paymentMethod: 'CASH' }, eurBank, 'USD', 'k')).not.toHaveProperty('cheque');
  });

  it('lists and records them, and says when realized FX accounts are missing', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { payments: [{ id: 'p1' }], nextCursor: null }))
      .mockResolvedValueOnce(reply(422, { error: 'set the realized FX accounts first', missingRealizedFxAccounts: true }));
    expect((await listSettlements('tok', 'e1', 'ap', null, fetcher)).settlements).toEqual([{ id: 'p1' }]);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ap-payments?limit=50');
    const filtered = vi.fn().mockResolvedValue(reply(200, { receipts: [], nextCursor: null }));
    await listSettlements('tok', 'e1', 'ar', 'c1', filtered, { files: 'without' });
    expect(filtered.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ar-receipts?limit=50&files=without&cursor=c1');
    await expect(createSettlement('tok', 'e1', 'ar', {}, fetcher)).rejects.toBeInstanceOf(MissingRealizedAccountsError);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/ar-receipts');
  });
});

describe('matching supplier invoice lines to goods receipts', () => {
  const receipt: UnmatchedReceipt = {
    id: 'grn-1', movement_number: 'GRN-1', movement_date: '2026-12-01', item_code: 'W', item_name: 'Widget',
    quantity: '10.000000', unit_cost: '5.000000', value: '50.0000',
  };
  const blank = { description: '', quantity: '1', unitPrice: '', taxAmount: '', accountId: 'exp', goodsReceiptId: '' };

  it('codes the line to GRNI for the whole quantity, keeping a typed price', () => {
    expect(matchLineToReceipt(blank, receipt, 'grni')).toEqual({
      description: 'GRN-1 Widget', quantity: '10', unitPrice: '5', taxAmount: '', accountId: 'grni', goodsReceiptId: 'grn-1',
    });
    expect(matchLineToReceipt({ ...blank, unitPrice: '5.2', description: 'Widgets' }, receipt, 'grni'))
      .toMatchObject({ unitPrice: '5.2', description: 'Widgets', quantity: '10' });
    // Unmatching clears the GRNI account so another is chosen; an unmatched line keeps its own.
    expect(matchLineToReceipt(matchLineToReceipt(blank, receipt, 'grni'), null, 'grni')).toMatchObject({ goodsReceiptId: '', accountId: '' });
    expect(matchLineToReceipt(blank, null, 'grni')).toEqual(blank);
  });

  it('sends the receipt on supplier lines only, and refuses one receipt twice', () => {
    const line = matchLineToReceipt(blank, receipt, 'grni');
    const form = filled({ lines: [line], taxAccountId: '' });
    expect(invoiceRequest(form, 'ap', parties, 'USD', null).lines[0]).toMatchObject({ goodsReceiptId: 'grn-1', quantity: '10', accountId: 'grni' });
    expect(invoiceRequest(form, 'ar', parties, 'USD', null).lines[0]).not.toHaveProperty('goodsReceiptId');
    // A matched line takes the receipt's item: one chosen before is dropped.
    expect(matchLineToReceipt({ ...blank, itemId: 'i1' }, receipt, 'grni')).not.toHaveProperty('itemId');
    expect(invoiceRequest(filled({ lines: [{ ...blank, quantity: '1', unitPrice: '2', accountId: 'rev', itemId: 'i1' }], taxAccountId: '' }), 'ar', parties, 'USD', null).lines[0])
      .toMatchObject({ itemId: 'i1' });
    expect(invoiceRequest(filled({ lines: [{ ...blank, quantity: '1', unitPrice: '2', accountId: 'rev', itemId: 'i1', salesOrderLineId: 'sol-1' }], taxAccountId: '' }), 'ar', parties, 'USD', null).lines[0])
      .not.toHaveProperty('itemId');
    expect(invoiceFormProblem(filled({ lines: [line, line], taxAccountId: '' }), 'ap', parties, 'USD')?.text).toBe('Line 2: that goods receipt is already on line 1 or above; a receipt is invoiced once.');
  });

  it('reads receipts and edits from the draft being edited', async () => {
    const fetcher = vi.fn(async () => reply(200, { receipts: [receipt], grniAccountId: 'grni' }));
    expect(await listUnmatchedReceipts('tok', 'e1', 'inv 1', fetcher)).toEqual({ receipts: [receipt], grniAccountId: 'grni' });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/goods-receipts/unmatched?invoiceId=inv%201', expect.anything());
    const matched = invoiceEditForm({ ...invoice('d2', { status: 'DRAFT' }), settlements: [], lines: [
      { lineNumber: 1, description: null, quantity: '10.000000', unitPrice: '5.0000', taxAmount: '0.0000', lineTotal: '50.0000', accountId: 'grni', goodsReceiptId: 'grn-1', goodsReceiptNumber: 'GRN-1' },
    ] });
    expect(matched.lines[0]?.goodsReceiptId).toBe('grn-1');
  });
});

describe('receipts a supplier can invoice', () => {
  const receipt = (id: string, supplier: string | null): UnmatchedReceipt => ({
    id, movement_number: id, movement_date: '2026-12-01', item_code: 'B', item_name: 'Box', quantity: '1', unit_cost: '1', value: '1',
    order_number: supplier ? 'PO-' + id : null, order_supplier_id: supplier,
  });
  const all = [receipt('a', 's1'), receipt('b', 's2'), receipt('c', null)];

  it('offers the supplier its own orders\' receipts and those received without an order', () => {
    expect(receiptsForSupplier(all, 's1').map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('offers every receipt until a supplier is chosen', () => {
    expect(receiptsForSupplier(all, '')).toHaveLength(3);
  });
});

describe('editing draft invoices', () => {
  const draft: InvoiceDetail = {
    ...invoice('d1', { status: 'DRAFT', journalId: null, totalFunc: null, exchangeRate: '1.08500000', exchangeRateId: 'rate-7', taxAccountId: 'vat' }),
    lines: [
      { lineNumber: 1, description: 'Consulting', quantity: '2.500000', unitPrice: '400.0000', taxAmount: '0.0000', lineTotal: '1000.0000', accountId: 'rev' },
      { lineNumber: 2, description: null, quantity: '1.000000', unitPrice: '0.0000', taxAmount: '11.0000', lineTotal: '11.0000', accountId: 'rev' },
    ],
    settlements: [],
  };

  it('fills the form from the draft, keeping its recorded rate', () => {
    const form = invoiceEditForm(draft);
    expect(form).toMatchObject({
      partyId: 'c1', invoiceNumber: 'D1', currency: 'EUR', taxAccountId: 'vat',
      rate: { rate: '1.085', rateId: 'rate-7', recordedRate: '1.085' },
    });
    expect(form.lines).toEqual([
      { description: 'Consulting', quantity: '2.5', unitPrice: '400', taxAmount: '', accountId: 'rev', goodsReceiptId: '' },
      { description: '', quantity: '1', unitPrice: '0', taxAmount: '11', accountId: 'rev', goodsReceiptId: '' },
    ]);
    const body = invoiceRequest(form, 'ar', parties, 'USD', null);
    expect(body).not.toHaveProperty('idempotencyKey');
    expect(body).toMatchObject({ customerId: 'c1', exchangeRate: '1.085', exchangeRateId: 'rate-7', taxAccountId: 'vat' });
    // A changed rate is the user's own: the recorded rate's id is dropped.
    expect(invoiceRequest({ ...form, rate: { ...form.rate, rate: '1.09' } }, 'ar', parties, 'USD', null)).not.toHaveProperty('exchangeRateId');
  });

  it('edits only drafts, and the last editor does not post', () => {
    expect(isEditableInvoice(draft)).toBe(true);
    expect(isEditableInvoice(invoice('p'))).toBe(false);
    expect(canPostInvoice({ ...draft, lastEditedBy: 'bob' }, 'bob')).toBe(false);
    expect(canPostInvoice({ ...draft, lastEditedBy: 'bob' }, 'carol')).toBe(true);
    expect(canPostInvoice({ ...draft, lastEditedBy: 'dina', editedByIds: ['bob', 'dina'] }, 'bob')).toBe(false);
    expect(canPostInvoice(draft, 'alice')).toBe(false);
  });

  it('sends the edit and the deletion', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { id: 'd1', invoice_number: 'D1', status: 'DRAFT', exchangeRate: null }))
      .mockResolvedValueOnce(reply(204))
      .mockResolvedValueOnce(reply(409, { error: 'Invoice D1 is posted: only a draft can be changed or deleted' }));
    expect((await updateInvoice('tok', 'e1', 'ar', 'd1', { invoiceNumber: 'D1' }, fetcher)).status).toBe('DRAFT');
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/ar-invoices/d1', expect.objectContaining({ method: 'PUT' }));
    await deleteInvoice('tok', 'e1', 'ap', 'd1', fetcher);
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/ap-invoices/d1', expect.objectContaining({ method: 'DELETE' }));
    await expect(deleteInvoice('tok', 'e1', 'ar', 'd1', fetcher)).rejects.toThrow('only a draft can be changed or deleted');
  });
});

describe('in Arabic', () => {
  it('explains invoice and settlement problems and names statuses and methods in Arabic; English unchanged', async () => {
    const lib = await import('./ar-ap');
    const form = { ...lib.newInvoiceForm('2026-12-10', 'LBP'), partyId: '' };
    expect(lib.invoiceFormProblem(form, 'ar', [], 'LBP', 'ar')?.text).toBe('اختر العميل.');
    expect(lib.invoiceFormProblem(form, 'ap', [], 'LBP', 'ar')?.text).toBe('اختر المورد.');
    expect(lib.invoiceFormProblem(form, 'ar', [], 'LBP')?.text).toBe('Choose the customer.');
    expect(lib.rateProblem({ rate: '', rateId: null, recordedRate: null }, 'USD', 'LBP', true, 'ar')?.text).toBe('أدخل سعر الصرف: كم تساوي وحدة USD بـLBP.');
    expect(lib.settlementFormProblem('ap', lib.newSettlementForm('2026-12-10'), [], undefined, 'LBP', 'ar')?.text).toBe('اختر المورد.');
    expect(lib.invoiceStatusLabel('PAID', 'ar')).toBe('مدفوعة');
    expect(lib.paymentMethodLabel('CHEQUE', 'ar')).toBe('شيك');
    expect(lib.paymentMethodLabel('BARTER', 'ar')).toBe('BARTER');
  });
});

describe('cash and bank accounts', () => {
  const form = (over: Partial<CashAccountForm> = {}): CashAccountForm =>
    ({ code: ' BANK-2 ', name: ' Second bank ', accountType: 'BANK', currency: 'USD', glAccountId: 'g1', bankName: ' Byblos ', iban: '', ...over });

  it('asks for the ledger account; a code left empty is given by its series', () => {
    expect(cashAccountProblem(form())).toBeNull();
    expect(cashAccountProblem(form({ code: ' ' }))).toBeNull();
    expect(cashAccountProblem(form({ glAccountId: '' }))).toBe('ledger');
  });

  it('sends the account trimmed, without blank bank details', async () => {
    const fetcher = vi.fn(async () => new globalThis.Response(JSON.stringify({ id: 'c1', code: 'BANK-2' }), { status: 201 }));
    await createCashAccount('t', 'e1', form(), fetcher as unknown as typeof fetch);
    const [, init] = fetcher.mock.calls[0] as unknown as [string, { body?: unknown }];
    expect(JSON.parse(String(init.body))).toEqual({ code: 'BANK-2', name: 'Second bank', accountType: 'BANK', currency: 'USD', glAccountId: 'g1', bankName: 'Byblos' });
  });
});

describe('cash account activity', () => {
  it('asks for one account between the dates given, leaving open ends out', async () => {
    const body = { cashAccount: { id: 'b 1', code: 'B', name: 'Bank', currency: 'USD', bankName: null }, from: null, to: null,
      broughtForward: '0', totalIn: '0', totalOut: '0', closing: '0', count: 0, entries: [], more: false };
    const fetcher = vi.fn().mockImplementation(async () => reply(200, body));
    expect((await cashAccountActivity('tok', 'e1', 'b 1', {}, fetcher)).cashAccount.code).toBe('B');
    await cashAccountActivity('tok', 'e1', 'b 1', { from: '2026-12-01', to: undefined }, fetcher);
    await cashAccountActivity('tok', 'e1', 'b 1', { from: '2026-12-01', to: '2026-12-31' }, fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/e1/cash-accounts/b%201/activity',
      '/api/v1/entities/e1/cash-accounts/b%201/activity?from=2026-12-01',
      '/api/v1/entities/e1/cash-accounts/b%201/activity?from=2026-12-01&to=2026-12-31',
    ]);
    fetcher.mockImplementationOnce(async () => reply(400, { code: 'activity_dates_reversed', error: 'x' }));
    await expect(cashAccountActivity('tok', 'e1', 'b 1', { from: '2026-12-31', to: '2026-12-01' }, fetcher)).rejects.toMatchObject({ code: 'activity_dates_reversed' });
  });
});

describe('emailing a customer invoice', () => {
  const sent = (status: string) => ({ to: 'a@example.test', at: '2026-12-20T09:00:00Z', by: { id: 'u', name: 'Clerk' }, language: 'en' as const, status });

  it('can be sent once posted, to a customer with an address, while no email is waiting to go', () => {
    expect(invoiceEmailState({ status: 'DRAFT' }, 'a@example.test')).toBe('draft');
    expect(invoiceEmailState({ status: 'POSTED', email: null }, ' ')).toBe('noAddress');
    expect(invoiceEmailState({ status: 'POSTED' }, 'a@example.test')).toBe('ready');
    expect(invoiceEmailState({ status: 'PAID', email: sent('PENDING') }, 'a@example.test')).toBe('pending');
    expect(invoiceEmailState({ status: 'POSTED', email: sent('SENT') }, 'a@example.test')).toBe('ready');
    expect(invoiceEmailState({ status: 'POSTED', email: sent('FAILED') }, null)).toBe('noAddress');
  });

  it('asks the API to email it in the language chosen', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(sent('PENDING')), { status: 200 }));
    const email = await emailInvoice('tok', 'e 1', 'i/1', 'ar', fetcher as unknown as typeof fetch);
    expect(email.status).toBe('PENDING');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/entities/e%201/ar-invoices/i%2F1/email');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ language: 'ar' });
  });

  it('fetches the PDF the API prints, in the language asked, and says why it could not', async () => {
    const fetcher = vi.fn(async () => new Response('%PDF-1.4', { status: 200, headers: { 'Content-Type': 'application/pdf' } }));
    const pdf = await downloadInvoicePdf('tok', 'e 1', 'i/1', 'ar', fetcher as unknown as typeof fetch);
    expect(await pdf.text()).toBe('%PDF-1.4');
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e%201/ar-invoices/i%2F1/pdf?language=ar');
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'no browser', code: 'pdf_unavailable' }), { status: 503 }));
    await expect(downloadInvoicePdf('tok', 'e', 'i', 'en', refused as unknown as typeof fetch)).rejects.toMatchObject({ code: 'pdf_unavailable' });
  });
});

describe('recording a bank statement line as a receipt or payment', () => {
  const cash = '516456c0-aad4-4983-864f-fad1182d1b7f';
  it('sends money in to a receipt and money out to a payment, filled in from the line', () => {
    expect(settlementHref(cash, { lineNumber: 2, date: '2026-12-15', reference: 'TRF-1', amount: '500000.5000' }))
      .toBe(`/ar/receipts?new=1&cashAccountId=${cash}&amount=500000.5&date=2026-12-15&line=2&reference=TRF-1`);
    expect(settlementHref(cash, { lineNumber: 3, date: '2026-12-16', reference: null, amount: '-750000.0000' }))
      .toBe(`/ap/payments?new=1&cashAccountId=${cash}&amount=750000&date=2026-12-16&line=3`);
  });

  it('reads the form back from the address, keeping only well-formed values', () => {
    const statement = 'ca62f07d-e5de-4186-b60b-25aa091456ea';
    const href = settlementHref(cash, { lineNumber: 2, date: '2026-12-15', reference: 'TRF-1', amount: '500000.5000' }, statement);
    const read = settlementFromAddress(href.slice(href.indexOf('?')), '2026-12-26');
    expect(read?.line).toBe(2);
    expect(settlementFromAddress(settlementHref(cash, { lineNumber: 1, date: '2026-12-15', reference: null, amount: '5', description: 'Ali Zaiter transfer' }).split('?')[1]!, '2026-12-26')?.text).toBe('Ali Zaiter transfer');
    expect(settlementFromAddress(settlementHref(cash, { id: statement, lineNumber: 1, date: '2026-12-15', reference: null, amount: '5' }).split('?')[1]!, '2026-12-26')?.lineId).toBe(statement);
    expect(read?.back).toBe(`/cash/bank?account=${cash}&statement=${statement}`);
    expect(settlementFromAddress(`?new=1&cashAccountId=${cash}&statement=javascript:alert(1)`, '2026-12-26')?.back).toBeNull();
    expect(read?.form).toMatchObject({ cashAccountId: cash, amount: '500000.5', date: '2026-12-15', reference: 'TRF-1', partyId: '', paymentMethod: 'BANK_TRANSFER' });
    expect(settlementFromAddress('?cashAccountId=x', '2026-12-26')).toBeNull();
    expect(settlementFromAddress('?new=1&cashAccountId=nope&amount=1e5&date=15/12/2026&line=-1', '2026-12-26')).toEqual({
      form: expect.objectContaining({ cashAccountId: '', amount: '', date: '2026-12-26', reference: '' }), line: null, back: null, text: '', lineId: null,
    });
  });
});

describe('partyNamedIn', () => {
  const party = (id: string, name: string, is_active = true): Party => ({ id, code: id, name, currency: null, account_id: null, is_active });
  const parties = [party('1', 'Ali Zaiter'), party('2', 'Cedar Shop'), party('3', 'Cedar Shop Beirut'), party('4', 'Bo'), party('5', 'Old Name', false), party('6', 'شركة الأرز')];

  it('finds the one active party whose whole name the description holds', () => {
    expect(partyNamedIn(parties, 'TRF from ALI ZAITER / inv 12')?.id).toBe('1');
    expect(partyNamedIn(parties, 'حوالة من شركة الأرز')?.id).toBe('6');
  });

  it('guesses nothing when no name, several names, a short name or an inactive party matches', () => {
    expect(partyNamedIn(parties, 'Alizaiter transfer')).toBeNull();
    expect(partyNamedIn(parties, 'Cedar Shop Beirut payment')).toBeNull();
    expect(partyNamedIn(parties, 'Bo transfer')).toBeNull();
    expect(partyNamedIn(parties, 'Old Name')).toBeNull();
    expect(partyNamedIn(parties, '')).toBeNull();
  });
});

describe('invoicesNamedIn', () => {
  const invoice = (id: string, invoiceNumber: string, open: string, supplierReference: string | null = null) => ({
    id, invoiceNumber, open, supplierReference, partyId: 'p', partyName: 'P', invoiceDate: '2026-11-01', dueDate: '2026-11-30', currency: 'USD',
    subtotal: open, taxAmount: '0', total: open, paid: '0', status: 'POSTED' as const, exchangeRate: null, exchangeRateId: null,
  }) as unknown as Parameters<typeof invoicesNamedIn>[0][number];
  const open = [invoice('a', 'INV-0007', '300'), invoice('b', 'INV-0012', '200', 'SUP/88'), invoice('c', 'INV-0020', '500')];

  it('sets the amount against the invoices the line names, by number or supplier reference', () => {
    expect(invoicesNamedIn(open, 'Transfer for inv-0012, INV-0007', '400')).toMatchObject({ allocations: { a: '300', b: '100' }, why: 'named' });
    expect(invoicesNamedIn(open, 'pay SUP/88', '200')).toMatchObject({ allocations: { b: '200' }, why: 'named' });
  });

  it('falls back to the only open invoice of exactly the amount, else nothing', () => {
    expect(invoicesNamedIn(open, 'Ali Zaiter transfer', '500')).toMatchObject({ allocations: { c: '500' }, why: 'amount' });
    expect(invoicesNamedIn([...open, invoice('d', 'INV-0030', '500')], 'transfer', '500')).toBeNull();
    expect(invoicesNamedIn(open, 'transfer', '450')).toBeNull();
    expect(invoicesNamedIn(open, 'INV-0007', '')).toBeNull();
  });
});
