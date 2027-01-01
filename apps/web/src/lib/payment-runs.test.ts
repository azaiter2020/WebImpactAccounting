import { describe, expect, it, vi } from 'vitest';
import {
  adviceState, emailPaymentAdvice, bySupplier, payeeWarnings, transferListCsv, changeForm, changeProblem, changeRequest, daysOverdue, getProposal, newRunForm, onAccountPaid, pickAll, pickedLines, pickedTotals, releasePaymentRun, runActions, runFormProblem, runRequest,
  type Payee, type PaymentRun, type PaymentRunDetail, type ProposedInvoice, type RunLine,
} from './payment-runs';

const supplier = (code: string) => ({ id: `s-${code}`, code, name: `Supplier ${code}` });
const invoice = (id: string, code: string, open: string): ProposedInvoice => ({
  invoiceId: id, invoiceNumber: `INV-${id}`, invoiceDate: '2026-12-01', dueDate: '2026-12-10', supplier: supplier(code), total: open, open,
});
const proposal = [invoice('a', 'S1', '100.0000'), invoice('b', 'S1', '50.0000'), invoice('c', 'S2', '80.5000')];

const run = (over: Partial<PaymentRun> = {}): PaymentRun => ({
  id: 'r1', runNumber: 'PR-1', paymentDate: '2026-12-20', dueBy: '2026-12-20', cashAccount: { id: 'b', code: 'BANK', name: 'Bank' },
  currency: 'USD', paymentMethod: 'BANK_TRANSFER', note: null, status: 'DRAFT', total: '200.0000', invoiceCount: 3, supplierCount: 2,
  preparedBy: { id: 'clerk', name: 'Clerk' }, updatedBy: null, releasedBy: null, cancelledBy: null,
  createdAt: '2026-12-20T08:00:00Z', releasedAt: null, cancelledAt: null, exchangeRate: null, version: 1, ...over,
});

describe('a new payment run', () => {
  it('picks every invoice in full, or what is typed, leaving out blanks and zeros', () => {
    const form = { ...newRunForm('2026-12-20'), cashAccountId: 'b', picks: pickAll(proposal) };
    expect(form.runNumber).toBe('PR-2026-12-20');
    expect(pickedLines(form, proposal)).toEqual([
      { invoiceId: 'a', amount: '100' }, { invoiceId: 'b', amount: '50' }, { invoiceId: 'c', amount: '80.5' },
    ]);
    const partial = { ...form, picks: { a: '40', b: '', c: '0' } };
    expect(pickedLines(partial, proposal)).toEqual([{ invoiceId: 'a', amount: '40' }]);
    expect(pickedTotals(form, proposal)).toEqual({ total: '230.5', invoices: 3, suppliers: 2 });
    expect(pickedTotals(partial, proposal)).toEqual({ total: '40', invoices: 1, suppliers: 1 });
  });

  it('says what stops it being saved', () => {
    const form = { ...newRunForm('2026-12-20'), cashAccountId: 'b', picks: pickAll(proposal) };
    expect(runFormProblem(form, proposal)).toBeNull();
    expect(runFormProblem({ ...form, runNumber: ' ' }, proposal)?.text).toMatch(/number/);
    expect(runFormProblem({ ...form, runNumber: ' ' }, proposal, 'en', true)).toBeNull();
    expect(runFormProblem({ ...form, cashAccountId: '' }, proposal)?.text).toMatch(/account/);
    expect(runFormProblem(form, null)?.text).toMatch(/invoices due/);
    expect(runFormProblem({ ...form, picks: {} }, proposal)?.text).toMatch(/at least one/);
    expect(runFormProblem({ ...form, picks: { a: 'ten' } }, proposal)?.text).toMatch(/INV-a is not a number/);
    expect(runFormProblem({ ...form, picks: { c: '80.51' } }, proposal)?.text).toMatch(/INV-c is more than is open/);
    expect(runFormProblem({ ...form, picks: {} }, proposal, 'ar')?.text).toBe('اختر فاتورة واحدة على الأقل لدفعها.');
  });

  it('sends the picked lines with the run', () => {
    const form = { ...newRunForm('2026-12-20'), cashAccountId: 'b', note: '  ', picks: { b: '50' } };
    expect(runRequest(form, proposal, 'key-1')).toEqual({
      runNumber: 'PR-2026-12-20', paymentDate: '2026-12-20', dueBy: '2026-12-20', cashAccountId: 'b', paymentMethod: 'BANK_TRANSFER',
      lines: [{ invoiceId: 'b', amount: '50' }], idempotencyKey: 'key-1',
    });
  });
});

describe('a payment run', () => {
  it('groups its lines by supplier, one payment each', () => {
    const line = (id: string, code: string, amount: string, payment: RunLine['payment'] = null): RunLine => ({
      invoiceId: id, invoiceNumber: id, invoiceDate: '2026-12-01', dueDate: '2026-12-10', supplier: supplier(code), amount, open: '0.0000', invoiceStatus: 'PAID', payment,
    });
    const groups = bySupplier([line('a', 'S1', '100', { id: 'p1', number: 'PR-1-1' }), line('b', 'S1', '20.5', { id: 'p1', number: 'PR-1-1' }), line('c', 'S2', '80')]);
    expect(groups.map((g) => [g.supplier.code, g.total, g.lines.length, g.payment?.number ?? null])).toEqual([
      ['S1', '120.5', 2, 'PR-1-1'], ['S2', '80', 1, null],
    ]);
  });

  it('is released only by someone other than its preparer or last editor', () => {
    expect(runActions(run(), 'cashier', false, true)).toEqual({ actions: ['release', 'cancel'], releaseBlocked: null });
    expect(runActions(run(), 'clerk', true, true)).toEqual({ actions: ['change', 'cancel'], releaseBlocked: 'own' });
    expect(runActions(run({ updatedBy: { id: 'admin', name: 'Admin' } }), 'admin', true, true)).toEqual({ actions: ['change', 'cancel'], releaseBlocked: 'edited' });
    expect(runActions(run({ updatedBy: { id: 'clerk', name: 'Clerk' }, editedByIds: ['admin', 'clerk'] }), 'admin', true, true)).toEqual({ actions: ['change', 'cancel'], releaseBlocked: 'edited' });
    expect(runActions(run(), 'clerk', true, false)).toEqual({ actions: ['change', 'cancel'], releaseBlocked: null });
    expect(runActions(run(), 'reader', false, false)).toEqual({ actions: [], releaseBlocked: null });
    expect(runActions(run({ status: 'RELEASED' }), 'cashier', true, true)).toEqual({ actions: [], releaseBlocked: null });
  });

  it('counts days late from the payment date', () => {
    expect(daysOverdue('2026-12-10', '2026-12-20')).toBe(10);
    expect(daysOverdue('2026-12-20', '2026-12-10')).toBe(0);
  });

  it('asks for the invoices due and releases with the stated rate', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ currency: 'USD', invoices: [], inOtherRuns: 0 }), { status: 200 }));
    await getProposal('tok', 'e1', 'b1', '2026-12-20', fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e1/ap-payment-runs/proposal?cashAccountId=b1&dueBy=2026-12-20');

    const release = vi.fn(async () => new Response('{}', { status: 200 }));
    await releasePaymentRun('tok', 'e1', run({ version: 3 }), { exchangeRate: '1.2' }, release as unknown as typeof fetch);
    const [url, init] = release.mock.calls[0] as unknown as [string, { body?: unknown }];
    expect(url).toBe('/api/v1/entities/e1/ap-payment-runs/r1/release');
    expect(JSON.parse(String(init.body))).toEqual({ expectedVersion: 3, exchangeRate: '1.2' });
  });
});

describe('changing a draft run', () => {
  const line = (id: string, amount: string, open: string): RunLine => ({
    invoiceId: id, invoiceNumber: `INV-${id}`, invoiceDate: '2026-12-01', dueDate: '2026-12-10', supplier: supplier('S1'), amount, open, invoiceStatus: 'POSTED', payment: null,
  });
  const detail: PaymentRunDetail = { ...run(), lines: [line('a', '100.0000', '100.0000'), line('b', '20.0000', '50.0000')] };

  it('starts from the run as it stands and sends nothing when nothing changed', () => {
    const form = changeForm(detail);
    expect(form).toEqual({ paymentDate: '2026-12-20', paymentMethod: 'BANK_TRANSFER', note: '', amounts: { a: '100', b: '20' } });
    expect(changeProblem(form, detail)).toBeNull();
    expect(changeRequest(form, detail)).toEqual({});
  });

  it('sends the changed fields, and all kept lines when an amount changed or one was dropped', () => {
    const form = { ...changeForm(detail), paymentDate: '2026-12-22', note: ' Part only ', amounts: { a: '', b: '35' } };
    expect(changeRequest(form, detail)).toEqual({ paymentDate: '2026-12-22', note: 'Part only', lines: [{ invoiceId: 'b', amount: '35' }] });
  });

  it('refuses more than is open now, and dropping every invoice', () => {
    expect(changeProblem({ ...changeForm(detail), amounts: { a: '100', b: '50.01' } }, detail)?.text).toMatch(/INV-b is more than is open/);
    expect(changeProblem({ ...changeForm(detail), amounts: { a: '0', b: '' } }, detail)?.text).toMatch(/at least one invoice/);
  });
});

describe('money on account', () => {
  it('is named only for suppliers the run would pay', () => {
    const onAccount = [
      { supplier: supplier('S1'), total: '30.0000', documents: [{ type: 'PAYMENT' as const, id: 'p1', number: 'PAY-1', date: '2026-12-18', available: '30.0000' }] },
      { supplier: supplier('S2'), total: '5.0000', documents: [{ type: 'CREDIT_NOTE' as const, id: 'c1', number: 'CN-1', date: '2026-12-18', available: '5.0000' }] },
    ];
    const proposalWith = { currency: 'USD', invoices: proposal, inOtherRuns: 0, onAccount };
    const form = { ...newRunForm('2026-12-20'), cashAccountId: 'b', picks: { a: '100' } };
    expect(onAccountPaid(proposalWith, form).map((o) => o.supplier.code)).toEqual(['S1']);
    expect(onAccountPaid(proposalWith, { ...form, picks: pickAll(proposal) }).map((o) => o.supplier.code)).toEqual(['S1', 'S2']);
    expect(onAccountPaid({ currency: 'USD', invoices: proposal, inOtherRuns: 0 }, form)).toEqual([]);
  });
});

describe('the transfer list', () => {
  const payee = (code: string, over: Partial<Payee> = {}): Payee => ({
    supplier: supplier(code), amount: '100', invoiceCount: 1, bank: null, bankChangedAt: null, bankChangedBy: null, bankChangedRecently: false, payment: null, ...over,
  });
  const bank = { bankName: 'Test Bank', accountName: '=Evil, SAL', accountNumber: null, iban: 'LB62099900000001001901229114', swiftBic: 'BLTDLBBB' };

  it('holds back release from whoever last changed a payee\'s bank details', () => {
    const detail = { ...run(), payees: [payee('S1'), payee('S2', { bank, bankChangedBy: { id: 'admin', name: 'Admin' } })] };
    expect(runActions(detail, 'admin', false, true)).toEqual({ actions: ['cancel'], releaseBlocked: 'bank', bankSupplier: 'Supplier S2' });
    expect(runActions(detail, 'cashier', false, true).actions).toContain('release');
  });

  it('points out suppliers with no bank details or with details changed lately', () => {
    const detail: PaymentRunDetail = { ...run(), lines: [], payees: [payee('S1'), payee('S2', { bank, bankChangedRecently: true }), payee('S3', { bank: { ...bank, iban: null, accountNumber: '123' } })] };
    const warnings = payeeWarnings(detail);
    expect(warnings.noBank.map((p) => p.supplier.code)).toEqual(['S1']);
    expect(warnings.recent.map((p) => p.supplier.code)).toEqual(['S2']);
    expect(payeeWarnings({ ...detail, status: 'CANCELLED' }).noBank).toEqual([]);
    // Someone who may not see bank details is not told they are missing.
    expect(payeeWarnings(detail, false)).toMatchObject({ noBank: [], recent: [{ supplier: { code: 'S2' } }] });
    expect(payeeWarnings({ ...run(), lines: [] })).toEqual({ noBank: [], recent: [] });
  });

  it('writes one row per supplier with a total, safe to open in a spreadsheet', () => {
    const detail: PaymentRunDetail = { ...run({ status: 'RELEASED', total: '300.0000' }), lines: [], payees: [
      payee('S1', { amount: '100.0000', payment: { id: 'p1', number: 'PR-1-1' } }),
      payee('S2', { amount: '200.0000', bank, payment: { id: 'p2', number: 'PR-1-2' } }),
    ] };
    const rows = transferListCsv(detail).split('\r\n');
    expect(rows[0]).toBe('Supplier code,Supplier,Account holder,Bank,IBAN,Account number,SWIFT/BIC,Amount,Currency,Reference');
    expect(rows[1]).toBe('S1,Supplier S1,,,,,,100.0000,USD,PR-1-1');
    expect(rows[2]).toBe(`S2,Supplier S2,"'=Evil, SAL",Test Bank,LB62 0999 0000 0001 0019 0122 9114,,BLTDLBBB,200.0000,USD,PR-1-2`);
    expect(rows[3]).toBe(',Total,,,,,,300.0000,USD,PR-1');
    expect(transferListCsv(detail, 'ar').split('\r\n')[0]).toContain('رمز المورد');
  });
});

describe('payment advice', () => {
  const paid = (code: string, over: Partial<Payee> = {}): Payee => ({
    supplier: supplier(code), amount: '100', invoiceCount: 1, bank: null, bankChangedAt: null, bankChangedBy: null, bankChangedRecently: false,
    payment: { id: `p-${code}`, number: `PR-1-${code}` }, email: `${code.toLowerCase()}@example.test`, advice: null, ...over,
  });
  const sent = (status: string) => ({ to: 'x@example.test', at: '2026-12-20T09:00:00Z', by: { id: 'clerk', name: 'Clerk' }, language: 'en' as const, status });

  it('sorts the suppliers of a released run into those to advise, those advised and those with no address', () => {
    const detail: PaymentRunDetail = { ...run({ status: 'RELEASED' }), lines: [], payees: [
      paid('S1'), paid('S2', { advice: sent('SENT') }), paid('S3', { advice: sent('PENDING') }), paid('S4', { advice: sent('FAILED') }),
      paid('S5', { email: ' ' }), paid('S6', { email: null, advice: sent('CANCELLED') }),
    ] };
    const state = adviceState(detail);
    expect(state.ready.map((p) => p.supplier.code)).toEqual(['S1', 'S4']);
    expect(state.advised.map((p) => p.supplier.code)).toEqual(['S2', 'S3']);
    expect(state.noAddress.map((p) => p.supplier.code)).toEqual(['S5', 'S6']);
    expect(adviceState({ ...detail, status: 'DRAFT' })).toEqual({ ready: [], advised: [], noAddress: [] });
    expect(adviceState({ ...run({ status: 'RELEASED' }), lines: [] }).ready).toEqual([]);
  });

  it('asks the API to email the advice in the language chosen', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ run: {}, queued: 1, alreadySent: 0, noAddress: [] }), { status: 200 }));
    const result = await emailPaymentAdvice('tok', 'e 1', run({ id: 'r/1' }), 'ar', fetcher as unknown as typeof fetch);
    expect(result.queued).toBe(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/entities/e%201/ap-payment-runs/r%2F1/advice-emails');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ language: 'ar' });
  });
});
