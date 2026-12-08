import { describe, expect, it, vi } from 'vitest';
import type { Access } from './access';
import {
  VersionConflictError, createJournal, describeSource, describeStatus, editableHere, emptyLine, formTotals, getJournal, journalAction,
  journalActions, journalForm, journalFormProblem, journalRequest, listJournals, newJournalForm, reverseJournal, updateJournal,
  type Journal, type JournalForm,
} from './journals';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const journal = (over: Partial<Journal> = {}): Journal => ({
  id: 'j1', journalNumber: 'JE-000001', accountingDate: '2026-12-07', documentDate: '2026-12-07', periodId: 'p1',
  transactionCurrency: 'USD', exchangeRate: 1, functionalCurrency: 'USD', description: 'Rent', status: 'DRAFT', source: 'MANUAL',
  createdBy: 'maker', createdAt: '2026-12-07T10:00:00Z', submittedBy: null, submittedAt: null, approvedBy: null, approvedAt: null,
  postedBy: null, postedAt: null, reversedAt: null, reversalJournalId: null, reversalReason: null, reversesJournalId: null,
  rejectedBy: null, rejectedAt: null, rejectionReason: null, cancelledAt: null, cancellationReason: null, lastEditedBy: null,
  lastEditedAt: null, version: 3,
  lines: [
    { id: 'l1', lineNumber: 1, accountId: 'a1', accountCode: '6000', accountNameEn: 'Rent', debitTxn: null, creditTxn: null,
      debitFunc: 1250.5, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'Rent' },
    { id: 'l2', lineNumber: 2, accountId: 'a2', accountCode: '1000', accountNameEn: 'Cash', debitTxn: null, creditTxn: null,
      debitFunc: 0, creditFunc: 1250.5, currency: 'USD', exchangeRate: 1, description: 'Paid' },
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
  it('follows the status', () => {
    const on = (status: string, over: Partial<Journal> = {}) => {
      const a = journalActions(journal({ status, ...over }), everything, 'checker');
      return Object.entries(a).filter(([k, v]) => k !== 'approveBlocked' && v).map(([k]) => k);
    };
    expect(on('DRAFT')).toEqual(['edit', 'submit', 'cancel']);
    expect(on('REJECTED')).toEqual(['edit', 'submit', 'cancel']);
    expect(on('SUBMITTED')).toEqual(['approve', 'reject', 'cancel']);
    expect(on('APPROVED')).toEqual(['reject', 'post']);
    expect(on('POSTED')).toEqual(['reverse']);
    expect(on('POSTED', { reversalJournalId: 'r1' })).toEqual([]);
    expect(on('POSTED', { source: 'YEAR_END_CLOSE' })).toEqual([]);
    expect(on('CANCELLED')).toEqual([]);
    expect(on('DRAFT', { source: 'FX_REVALUATION' })).toEqual(['submit', 'cancel']);
  });

  it('hides approve from whoever created, submitted or edited the journal', () => {
    for (const over of [{ createdBy: 'me' }, { submittedBy: 'me' }, { lastEditedBy: 'me' }]) {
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
  const form = (lines: Array<[string, string, string]>, over: Partial<JournalForm> = {}): JournalForm => ({
    accountingDate: '2026-12-08', description: 'Accrual',
    lines: lines.map(([accountId, debit, credit]) => ({ ...emptyLine(), accountId, debit, credit })),
    ...over,
  });

  it('starts with two empty lines and today', () => {
    const f = newJournalForm('2026-12-08');
    expect(f.lines).toHaveLength(2);
    expect(f.accountingDate).toBe('2026-12-08');
    expect(new Set(f.lines.map((l) => l.key)).size).toBe(2);
  });

  it('loads a journal for editing', () => {
    expect(journalForm(journal()).lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['a1', '1250.5', ''], ['a2', '', '1250.5']]);
  });

  it('accepts a balanced journal, to the ten-thousandth', () => {
    const f = form([['a', '0.1', ''], ['b', '0.2', ''], ['c', '', '0.3']]);
    expect(journalFormProblem(f)).toBeNull();
    expect(formTotals(f)).toEqual({ debit: BigInt(3000), credit: BigInt(3000), difference: BigInt(0) });
  });

  it('names what is wrong', () => {
    expect(journalFormProblem(form([['a', '10', ''], ['b', '', '9.99']]))).toBe('Debits and credits differ by 0.01.');
    expect(journalFormProblem(form([['a', '10', '10'], ['b', '', '0']]))).toMatch(/Line 1: give a debit or a credit, not both/);
    expect(journalFormProblem(form([['a', '10', ''], ['b', '', '']]))).toMatch(/Line 2: give a debit or a credit amount/);
    expect(journalFormProblem(form([['a', '10', ''], ['', '', '10']]))).toMatch(/Line 2: choose an account/);
    expect(journalFormProblem(form([['a', '-10', ''], ['b', '', '10']]))).toMatch(/Line 1: amounts are positive/);
    expect(journalFormProblem(form([['a', '10', '']]))).toMatch(/at least two lines/);
    expect(journalFormProblem(form([['a', '1', ''], ['b', '', '1']], { description: ' ' }))).toMatch(/description/);
  });

  it('builds the request in the entity currency, lines describing themselves or the journal', () => {
    const f = form([['a', '1,000.25', ''], ['b', '', '1000.25']]);
    f.lines[0]!.description = ' Office rent ';
    expect(journalRequest(f, 'LBP')).toEqual({
      accountingDate: '2026-12-08', transactionCurrency: 'LBP', exchangeRate: 1, description: 'Accrual',
      lines: [
        { accountId: 'a', debitFunc: 1000.25, currency: 'LBP', exchangeRate: 1, description: 'Office rent' },
        { accountId: 'b', creditFunc: 1000.25, currency: 'LBP', exchangeRate: 1, description: 'Accrual' },
      ],
    });
  });

  it('edits here only journals in the entity currency', () => {
    expect(editableHere(journal())).toBe(true);
    expect(editableHere(journal({ transactionCurrency: 'EUR' }))).toBe(false);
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
