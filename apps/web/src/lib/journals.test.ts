import { describe, expect, it, vi } from 'vitest';
import type { Access } from './access';
import {
  VersionConflictError, controlKind, createJournal, describeTags, hasDimensions, describeSource, describeStatus, editableHere, emptyLine, firstOfNextMonth, formTotals, getJournal, journalAction,
  journalActions, journalForm, journalFormProblem, journalRequest, journalsHref, filterFromAddress, listJournals, newJournalForm, reverseJournal,
  suggestRate, updateJournal,
  type Journal, type JournalForm,
} from './journals';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const journal = (over: Partial<Journal> = {}): Journal => ({
  id: 'j1', journalNumber: 'JE-000001', accountingDate: '2026-12-07', documentDate: '2026-12-07', periodId: 'p1',
  transactionCurrency: 'USD', exchangeRate: '1.00000000', functionalCurrency: 'USD', description: 'Rent', status: 'DRAFT', source: 'MANUAL',
  createdBy: 'maker', createdAt: '2026-12-07T10:00:00Z', submittedBy: null, submittedAt: null, approvedBy: null, approvedAt: null,
  postedBy: null, postedAt: null, reversedAt: null, reversalJournalId: null, reversalReason: null, reversesJournalId: null,
  rejectedBy: null, rejectedAt: null, rejectionReason: null, cancelledAt: null, cancellationReason: null, lastEditedBy: null,
  lastEditedAt: null, version: 3,
  lines: [
    { id: 'l1', lineNumber: 1, accountId: 'a1', accountCode: '6000', accountNameEn: 'Rent', debitTxn: null, creditTxn: null,
      debitFunc: '1250.5000', creditFunc: '0.0000', currency: 'USD', exchangeRate: '1.00000000', description: 'Rent' },
    { id: 'l2', lineNumber: 2, accountId: 'a2', accountCode: '1000', accountNameEn: 'Cash', debitTxn: null, creditTxn: null,
      debitFunc: '0.0000', creditFunc: '1250.5000', currency: 'USD', exchangeRate: '1.00000000', description: 'Paid' },
  ],
  ...over,
});

const everything: Access = {
  roles: ['tenant_admin'],
  permissions: ['create', 'update', 'submit', 'approve', 'delete', 'post', 'reverse'].map((p) => `accounting.journal.${p}`),
};
const only = (...actions: string[]): Access => ({ roles: [], permissions: actions.map((p) => `accounting.journal.${p}`) });

describe('API calls', () => {
  it('lists a page with the filter and cursor', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, { journals: [], nextCursor: null }));
    await listJournals('tok', 'e1', { status: 'POSTED', from: '2026-12-01', to: undefined }, 'c1', fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/journals?limit=50&status=POSTED&accountingDateFrom=2026-12-01&cursor=c1');
    fetcher.mockResolvedValue(reply(200, { journals: [], nextCursor: null }));
    await listJournals('tok', 'e1', { files: 'without' }, null, fetcher);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/journals?limit=50&files=without');
    fetcher.mockResolvedValue(reply(200, { journals: [], nextCursor: null }));
    await listJournals('tok', 'e1', { source: 'MANUAL' }, null, fetcher);
    expect(fetcher.mock.calls[2]![0]).toBe('/api/v1/entities/e1/journals?limit=50&source=MANUAL');
  });

  it('writes a filter into the address and reads it back, leaving out what it does not understand', () => {
    const filter = { status: 'POSTED', from: '2026-12-01', to: '2026-12-31', files: 'without' as const, source: 'MANUAL' };
    const href = journalsHref(filter);
    expect(href).toBe('/journals?status=POSTED&from=2026-12-01&to=2026-12-31&files=without&source=MANUAL');
    expect(filterFromAddress(href.slice('/journals'.length))).toEqual(filter);
    expect(journalsHref({})).toBe('/journals');
    expect(filterFromAddress('?status=NOPE&from=12/01&files=maybe&source=x;y&id=abc')).toEqual({});
  });

  it('reads, creates and edits journals', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, journal()));
    await getJournal('tok', 'j1', fetcher);
    const body = journalRequest(journalForm(journal()), 'USD');
    await createJournal('tok', 'e1', body, 'key-1', fetcher);
    await updateJournal('tok', 'j1', body, 3, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[1]?.method ?? 'GET', c[0]])).toEqual([
      ['GET', '/api/v1/journals/j1'],
      ['POST', '/api/v1/entities/e1/journals'],
      ['PUT', '/api/v1/journals/j1'],
    ]);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toMatchObject({ idempotencyKey: 'key-1', transactionCurrency: 'USD' });
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toMatchObject({ expectedVersion: 3 });
  });

  it('sends workflow steps at the loaded version, with a reason only where one is taken', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, {}));
    await journalAction('tok', 'j1', 'submit', 3, 'ignored', fetcher);
    await journalAction('tok', 'j1', 'reject', 4, '  wrong account ', fetcher);
    await journalAction('tok', 'j1', 'cancel', 5, '   ', fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].body])).toEqual([
      ['/api/v1/journals/j1/submit', '{"expectedVersion":3}'],
      ['/api/v1/journals/j1/reject', '{"expectedVersion":4,"reason":"wrong account"}'],
      ['/api/v1/journals/j1/cancel', '{"expectedVersion":5}'],
    ]);
  });

  it('reports a version conflict apart from other refusals', async () => {
    const conflict = vi.fn().mockResolvedValue(reply(409, { error: 'The journal has changed', currentVersion: 5 }));
    const error = await journalAction('tok', 'j1', 'approve', 4, undefined, conflict).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VersionConflictError);
    expect(error).toMatchObject({ currentVersion: 5 });
    const sod = vi.fn().mockResolvedValue(reply(403, { error: 'Segregation of duties: you cannot approve a journal you created or submitted' }));
    await expect(journalAction('tok', 'j1', 'approve', 4, undefined, sod)).rejects.toThrow('Segregation of duties');
  });

  it('drafts a full reversal', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(201, { id: 'r1', journalNumber: 'REV-1' }));
    expect(await reverseJournal('tok', 'j1', '2026-12-08', ' duplicate ', fetcher)).toMatchObject({ id: 'r1' });
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ reversalDate: '2026-12-08', reversalReason: 'duplicate', reversalType: 'FULL' });
  });
});

describe('journalActions', () => {
  it('says why a posted journal is not reversible here, to those who may reverse', () => {
    const blocked = (source: string, over: Partial<Journal> = {}, access = everything) =>
      journalActions(journal({ status: 'POSTED', source, ...over }), access, 'checker').reverseBlocked;
    expect(blocked('MANUAL')).toBeNull();
    expect(blocked('PAYROLL')).toBe('document');
    expect(blocked('INVENTORY')).toBe('document');
    expect(blocked('REVERSAL')).toBe('reversal');
    expect(blocked('YEAR_END_CLOSE')).toBe('yearEnd');
    expect(blocked('PAYROLL', { reversalJournalId: 'r1' })).toBeNull();
    expect(blocked('PAYROLL', {}, only('read'))).toBeNull();
  });

  it('follows the status', () => {
    const on = (status: string, over: Partial<Journal> = {}) => {
      const a = journalActions(journal({ status, ...over }), everything, 'checker');
      return Object.entries(a).filter(([k, v]) => k !== 'approveBlocked' && k !== 'reverseBlocked' && v).map(([k]) => k);
    };
    expect(on('DRAFT')).toEqual(['edit', 'submit', 'cancel']);
    expect(on('REJECTED')).toEqual(['edit', 'submit', 'cancel']);
    expect(on('SUBMITTED')).toEqual(['approve', 'reject', 'cancel']);
    expect(on('APPROVED')).toEqual(['reject', 'post']);
    expect(on('POSTED')).toEqual(['reverse']);
    expect(on('POSTED', { reversalJournalId: 'r1' })).toEqual([]);
    expect(on('POSTED', { source: 'YEAR_END_CLOSE' })).toEqual([]);
    expect(on('POSTED', { source: 'FX_REVALUATION' })).toEqual(['reverse']);
    expect(on('POSTED', { source: 'AP_INVOICE' })).toEqual([]);
    expect(on('POSTED', { source: 'REVERSAL' })).toEqual([]);
    expect(on('CANCELLED')).toEqual([]);
    expect(on('DRAFT', { source: 'FX_REVALUATION' })).toEqual(['submit', 'cancel']);
  });

  it('hides approve from whoever created, submitted or edited the journal', () => {
    for (const over of [{ createdBy: 'me' }, { submittedBy: 'me' }, { lastEditedBy: 'me' }, { editedByIds: ['me', 'maker'] }]) {
      const a = journalActions(journal({ status: 'SUBMITTED', ...over }), everything, 'me');
      expect(a.approve).toBe(false);
      expect(a.approveBlocked).toMatch(/someone else must approve/);
    }
    expect(journalActions(journal({ status: 'SUBMITTED' }), everything, null).approve).toBe(true);
  });

  it('shows only what the permissions allow', () => {
    const a = journalActions(journal({ status: 'SUBMITTED' }), only('read', 'submit'), 'checker');
    expect(a).toMatchObject({ approve: false, reject: false, cancel: false, approveBlocked: null });
    expect(journalActions(journal({ status: 'APPROVED' }), only('post'), 'x').post).toBe(true);
    expect(journalActions(journal({ status: 'APPROVED' }), null, 'x').post).toBe(true);
  });
});

describe('the journal form', () => {
  type Row = [accountId: string, debit: string, credit: string, base?: boolean];
  const form = (lines: Row[], over: Partial<JournalForm> = {}): JournalForm => ({
    accountingDate: '2026-12-08', description: 'Accrual', currency: 'USD', rate: '',
    lines: lines.map(([accountId, debit, credit, base = false]) => ({ ...emptyLine(base), accountId, debit, credit })),
    ...over,
  });
  const eur = (lines: Row[], rate = '1.15') => form(lines, { currency: 'EUR', rate });

  it('starts with two empty lines, today and the entity currency', () => {
    const f = newJournalForm('2026-12-08', 'USD');
    expect(f).toMatchObject({ accountingDate: '2026-12-08', currency: 'USD', rate: '' });
    expect(new Set(f.lines.map((l) => l.key)).size).toBe(2);
  });

  it('loads a journal for editing', () => {
    expect(journalForm(journal()).lines.map((l) => [l.accountId, l.debit, l.credit, l.base])).toEqual([
      ['a1', '1250.5', '', false], ['a2', '', '1250.5', false],
    ]);
  });

  it('loads a foreign journal with its foreign amounts, and its own-currency lines as such', () => {
    const j = journal({
      transactionCurrency: 'EUR', exchangeRate: '1.15000000',
      lines: [
        { ...journal().lines[0]!, currency: 'EUR', exchangeRate: '1.15000000', debitTxn: '1000.000000', debitFunc: '1150.0000' },
        { ...journal().lines[1]!, currency: 'USD', exchangeRate: '1.00000000', creditFunc: '1150.0000' },
      ],
    });
    expect(editableHere(j)).toBe(true);
    const f = journalForm(j);
    expect(f).toMatchObject({ currency: 'EUR', rate: '1.15' });
    expect(f.lines.map((l) => [l.debit, l.credit, l.base])).toEqual([['1000', '', false], ['', '1150', true]]);
  });

  it('edits here only lines in the journal currency at its rate, or the entity currency at 1', () => {
    expect(editableHere(journal())).toBe(true);
    const line = journal().lines[0]!;
    expect(editableHere(journal({ transactionCurrency: 'EUR', exchangeRate: '1.15', lines: [{ ...line, currency: 'EUR', exchangeRate: '1.2' }] }))).toBe(false);
    expect(editableHere(journal({ transactionCurrency: 'EUR', exchangeRate: '1.15', lines: [{ ...line, currency: 'GBP', exchangeRate: '1.15' }] }))).toBe(false);
  });

  it('reverses an accrual itself on a later day, the first of the next month by default', () => {
    expect(firstOfNextMonth('2026-11-30')).toBe('2026-12-01');
    expect(firstOfNextMonth('2026-12-08')).toBe('2027-01-01');
    const rows: Row[] = [['a', '10', ''], ['b', '', '10']];
    expect(journalFormProblem(form(rows, { reverseOn: '2026-12-08' }), 'USD')?.text).toBe('The reversal day must come after the accounting date.');
    expect(journalFormProblem(form(rows, { reverseOn: '2026-12' }), 'USD')?.text).toBe('Give the day the journal reverses itself.');
    expect(journalFormProblem(form(rows, { reverseOn: '2027-01-01' }), 'USD')).toBeNull();
    expect(journalRequest(form(rows, { reverseOn: '2027-01-01' }), 'USD').reverseOn).toBe('2027-01-01');
    expect(journalRequest(form(rows, { reverseOn: '' }), 'USD')).not.toHaveProperty('reverseOn');
    expect(journalForm(journal({ reverseOn: '2027-01-01' })).reverseOn).toBe('2027-01-01');
    expect(journalForm(journal()).reverseOn).toBe('');
  });

  it('asks lines on a customer or supplier control account for the party, and sends it', () => {
    const party = (id: string, account: string) => ({ id, code: id, name: id, account_id: account, is_active: true });
    const parties = { customers: [party('c1', 'ar'), party('c2', 'both')], suppliers: [party('s1', 'ap'), party('s2', 'both')] };
    expect(['ar', 'ap', 'both', 'cash', ''].map((a) => controlKind(a, parties))).toEqual(['customer', 'supplier', 'party', null, null]);
    expect(controlKind('ar', null)).toBeNull();

    const f = form([['cash', '10', ''], ['ar', '', '10']]);
    expect(journalFormProblem(f, 'USD', 'en', parties)?.text).toBe('Line 2: customers post to this account. Choose the customer.');
    // Without the lists (not readable), the API is left to say so.
    expect(journalFormProblem(f, 'USD')).toBeNull();
    const withSupplier = { ...f, lines: [f.lines[0]!, { ...f.lines[1]!, supplierId: 's1' }] };
    expect(journalFormProblem(withSupplier, 'USD', 'en', parties)?.text).toMatch(/Choose the customer/);
    const named = { ...f, lines: [f.lines[0]!, { ...f.lines[1]!, customerId: 'c1' }] };
    expect(journalFormProblem(named, 'USD', 'en', parties)).toBeNull();
    expect(journalRequest(named, 'USD').lines[1]).toMatchObject({ accountId: 'ar', customerId: 'c1' });
    expect(journalRequest(named, 'USD').lines[0]).not.toHaveProperty('customerId');

    expect(journalFormProblem(form([['cash', '10', ''], ['ap', '', '10']]), 'USD', 'ar', parties)?.text).toBe('السطر 2: يُرحَّل الموردون إلى هذا الحساب. اختر المورد.');
    const both = form([['cash', '10', ''], ['both', '', '10']]);
    expect(journalFormProblem(both, 'USD', 'en', parties)?.text).toMatch(/Choose the customer or supplier/);
    expect(journalFormProblem({ ...both, lines: [both.lines[0]!, { ...both.lines[1]!, supplierId: 's2' }] }, 'USD', 'en', parties)).toBeNull();

    const line = journal().lines[0]!;
    expect(journalForm(journal({ lines: [{ ...line, customerId: 'c1' }] })).lines[0]).toMatchObject({ customerId: 'c1', supplierId: '' });
  });

  it('accepts a balanced journal, to the ten-thousandth', () => {
    const f = form([['a', '0.1', ''], ['b', '0.2', ''], ['c', '', '0.3']]);
    expect(journalFormProblem(f, 'USD')).toBeNull();
    expect(formTotals(f, 'USD')).toMatchObject({ debit: BigInt(3000), credit: BigInt(3000), difference: BigInt(0) });
  });

  it('names what is wrong', () => {
    const problem = (f: JournalForm) => journalFormProblem(f, 'USD')?.text;
    expect(problem(form([['a', '10', ''], ['b', '', '9.99']]))).toBe('Debits and credits differ by 0.01 USD.');
    expect(problem(form([['a', '10', '10'], ['b', '', '0']]))).toMatch(/Line 1: give a debit or a credit, not both/);
    expect(problem(form([['a', '10', ''], ['b', '', '']]))).toMatch(/Line 2: give a debit or a credit amount/);
    expect(problem(form([['a', '10', ''], ['', '', '10']]))).toMatch(/Line 2: choose an account/);
    expect(problem(form([['a', '-10', ''], ['b', '', '10']]))).toMatch(/Line 1: amounts are positive/);
    expect(problem(form([['a', '10', '']]))).toMatch(/at least two lines/);
    expect(problem(form([['a', '1', ''], ['b', '', '1']], { description: ' ' }))).toMatch(/description/);
    // And which field it is in, so the message can point to it; none when the whole entry is off.
    const field = (f: JournalForm) => journalFormProblem(f, 'USD')?.field;
    expect(field(form([['a', '10', ''], ['', '', '10']]))).toBe('line-2-account');
    expect(field(form([['a', '1', ''], ['b', '', '1']], { description: ' ' }))).toBe('description');
    expect(field(form([['a', '10', ''], ['b', '', '9.99']]))).toBeUndefined();
  });

  it('converts foreign lines at the rate, rounding half-up to 0.0001', () => {
    const f = eur([['bank', '1000', ''], ['rev', '', '1000']]);
    expect(journalFormProblem(f, 'USD')).toBeNull();
    expect(formTotals(f, 'USD')).toEqual({
      debit: BigInt(11_500_000), credit: BigInt(11_500_000), difference: BigInt(0), foreignDebit: BigInt(10_000_000), foreignCredit: BigInt(10_000_000),
    });
    // 0.0001 x 0.5 = 0.00005 -> 0.0001
    expect(formTotals(eur([['a', '0.0001', ''], ['b', '', '0.0001']], '0.5'), 'USD').debit).toBe(BigInt(1));
  });

  it('asks for a rate for a foreign journal', () => {
    expect(journalFormProblem(eur([['a', '1', ''], ['b', '', '1']], ''), 'USD')?.text).toMatch(/Give the rate: how many USD one EUR is worth/);
    expect(journalFormProblem(eur([['a', '1', ''], ['b', '', '1']], '0'), 'USD')?.text).toMatch(/Give the rate/);
    expect(journalFormProblem(eur([['a', '1', ''], ['b', '', '1']], '1.12345678901234567'), 'USD')?.text).toMatch(/Give the rate/);
  });

  it('points out a rounding difference, which a line in the entity currency settles', () => {
    // 3 x 0.3333 EUR at 1.5 = 3 x 0.49995 -> 0.5000 each = 1.5000; 0.9999 EUR -> 1.49985 -> 1.4999.
    const rows: Row[] = [['a', '0.3333', ''], ['b', '0.3333', ''], ['c', '0.3333', ''], ['d', '', '0.9999']];
    expect(journalFormProblem(eur(rows, '1.5'), 'USD')?.text)
      .toBe('The EUR amounts balance, but rounding to USD leaves 0.0001 USD: add a USD line for it.');
    expect(journalFormProblem(eur([...rows, ['fx', '', '0.0001', true]], '1.5'), 'USD')).toBeNull();
  });

  it('refuses a foreign amount too small to show in the entity currency', () => {
    expect(journalFormProblem(eur([['a', '0.0001', ''], ['b', '', '0.0001']], '0.1'), 'USD')?.text).toMatch(/less than 0.0001 USD/);
  });

  it('sends a large amount with every digit (decimal strings, gap G-14)', () => {
    const body = journalRequest(form([['a', '123,456,789,012,345.1234', ''], ['b', '', '123456789012345.1234']]), 'USD');
    expect(body.lines.map((l) => l.debitFunc ?? l.creditFunc)).toEqual(['123456789012345.1234', '123456789012345.1234']);
  });

  it('builds the request in the entity currency, lines describing themselves or the journal', () => {
    const f = form([['a', '1,000.25', ''], ['b', '', '1000.25']]);
    f.lines[0]!.description = ' Office rent ';
    expect(journalRequest(f, 'USD')).toEqual({
      accountingDate: '2026-12-08', transactionCurrency: 'USD', exchangeRate: '1', description: 'Accrual',
      lines: [
        { accountId: 'a', debitFunc: '1000.25', currency: 'USD', exchangeRate: '1', description: 'Office rent' },
        { accountId: 'b', creditFunc: '1000.25', currency: 'USD', exchangeRate: '1', description: 'Accrual' },
      ],
    });
  });

  it('builds a foreign request with both amounts on foreign lines and rate 1 on own-currency lines', () => {
    expect(journalRequest(eur([['bank', '1000', ''], ['rev', '', '1150', true]], '1.150'), 'USD')).toEqual({
      accountingDate: '2026-12-08', transactionCurrency: 'EUR', exchangeRate: '1.15', description: 'Accrual',
      lines: [
        { accountId: 'bank', debitTxn: '1000', debitFunc: '1150', currency: 'EUR', exchangeRate: '1.15', description: 'Accrual' },
        { accountId: 'rev', creditFunc: '1150', currency: 'USD', exchangeRate: '1', description: 'Accrual' },
      ],
    });
  });

  it('keeps a line\'s branch and dimensions through editing, and sends only the ones chosen', () => {
    const tagged = journal({ lines: [{ ...journal().lines[0]!, branchId: 'br1', costCenterId: 'cc1', departmentId: null, projectId: 'p1' }, journal().lines[1]!] });
    expect(hasDimensions(tagged.lines)).toBe(true);
    expect(hasDimensions(journal().lines)).toBe(false);
    const lists = { branches: [{ id: 'br1', name: 'Beirut', nameAr: 'بيروت', code: null, departmentId: null, isActive: true }] };
    expect(describeTags(tagged.lines[0]!, lists, 'en', (k) => k)).toBe('branches: Beirut · cost_centers: … · projects: …');
    expect(describeTags({ branchId: 'br1' }, lists, 'ar', (k) => k)).toBe('branches: بيروت');
    const f = journalForm(tagged);
    expect(f.lines[0]!.dimensions).toEqual({ branchId: 'br1', departmentId: '', costCenterId: 'cc1', profitCenterId: '', projectId: 'p1' });
    f.lines[1]!.dimensions.profitCenterId = 'pc1';
    const lines = journalRequest(f, 'USD').lines;
    expect(lines[0]).toMatchObject({ branchId: 'br1', costCenterId: 'cc1', projectId: 'p1' });
    expect(lines[0]).not.toHaveProperty('departmentId');
    expect(lines[1]).toEqual({ accountId: 'a2', creditFunc: '1250.5', currency: 'USD', exchangeRate: '1', description: 'Paid', profitCenterId: 'pc1' });
  });
});

describe('rates', () => {
  it('suggests the latest spot rate on or before the date, else any type, else none', async () => {
    const rate = { rate: 1.15, rateType: 'CLOSING', effectiveAt: '2026-12-01T00:00:00Z', source: 'ECB' };
    const fallback = vi.fn().mockImplementation(async (url: string) => reply(200, { rates: url.includes('fromCurrency=EUR') && !url.includes('rateType') ? [rate] : [] }));
    expect(await suggestRate('tok', 'EUR', 'USD', '2026-12-08', fallback)).toEqual(rate);
    expect(fallback.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/exchange-rates?fromCurrency=EUR&toCurrency=USD&effectiveTo=2026-12-08T23%3A59%3A59.999Z&limit=1&rateType=SPOT',
      '/api/v1/exchange-rates?fromCurrency=USD&toCurrency=EUR&effectiveTo=2026-12-08T23%3A59%3A59.999Z&limit=1&rateType=SPOT',
      '/api/v1/exchange-rates?fromCurrency=EUR&toCurrency=USD&effectiveTo=2026-12-08T23%3A59%3A59.999Z&limit=1',
      '/api/v1/exchange-rates?fromCurrency=USD&toCurrency=EUR&effectiveTo=2026-12-08T23%3A59%3A59.999Z&limit=1',
    ]);
    const none = vi.fn().mockImplementation(async () => reply(200, { rates: [] }));
    expect(await suggestRate('tok', 'EUR', 'USD', '2026-12-08', none)).toBeNull();
  });

  it('takes a rate recorded the other way round, when it is the only one or the newer', async () => {
    const at = (day: string, rate: number, id: string) => ({ id, rate, rateType: 'SPOT', effectiveAt: `${day}T00:00:00Z`, source: 'MANUAL' });
    const recorded = (lbp: object[], usd: object[]) => vi.fn().mockImplementation(async (url: string) => reply(200, { rates: url.includes('fromCurrency=LBP') ? lbp : usd }));
    const suggest = (lbp: object[], usd: object[]) => suggestRate('tok', 'LBP', 'USD', '2026-12-08', recorded(lbp, usd));
    expect(await suggest([], [at('2026-12-01', 89500, 'usd')])).toMatchObject({ id: 'usd', rate: 0.0000111731843575, inverseOf: 89500 });
    expect(await suggest([at('2026-11-01', 0.00001111, 'lbp')], [at('2026-12-01', 89500, 'usd')])).toMatchObject({ id: 'usd' });
    // On the same day the one recorded this way round stands.
    expect(await suggest([at('2026-12-01', 0.00001111, 'lbp')], [at('2026-12-01', 89500, 'usd')])).toMatchObject({ id: 'lbp', rate: 0.00001111 });
  });
});

describe('words', () => {
  it('describes statuses and sources', () => {
    expect(describeStatus('SUBMITTED')).toBe('Waiting for approval');
    expect(describeStatus('constructor')).toBe('constructor');
    expect(describeSource('AR_INVOICE')).toBe('Customer invoice');
    expect(describeSource('ASSET_ACQUISITION')).toBe('Asset acquisition');
  });
});
