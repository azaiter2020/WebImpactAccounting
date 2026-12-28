import { describe, expect, it, vi } from 'vitest';
import {
  bounceCheque, bounceProblem, chequeDue, chequeOutstanding, chequeWindow, chequesCsv, depositCheques, depositFormProblem, depositHolding, depositable, getCheques,
  type Cheque, type ChequeRegister,
} from './cheques';

const register: ChequeRegister = {
  kind: 'received', from: '2027-01-01', to: '2027-01-31',
  cheques: [{
    documentId: 'd1', documentNumber: 'R-1', documentDate: '2026-12-20', dueDate: '2027-01-15', postDated: true, chequeNumber: '=100234', bank: 'Bank Audi',
    party: { id: 'c1', code: 'C1', name: 'Cedar', nameAr: 'الأرز' }, amount: '500.0000', currency: 'USD', cashAccount: { id: 'a', code: 'CHQ', name: 'Cheques on hand' },
  }],
  totals: [{ currency: 'USD', count: 1, amount: '500.0000' }],
};

describe('cheque register', () => {
  it('opens on this month and the next', () => {
    expect(chequeWindow('2026-12-23')).toEqual({ from: '2026-12-01', to: '2027-01-31' });
    expect(chequeWindow('2027-01-31')).toEqual({ from: '2027-01-01', to: '2027-02-28' });
  });

  it('knows when a cheque can be banked', () => {
    expect(chequeDue({ dueDate: '2027-01-15' }, '2027-01-14')).toBe(false);
    expect(chequeDue({ dueDate: '2027-01-15' }, '2027-01-15')).toBe(true);
  });

  it('writes the CSV in the reader\'s words, defusing formulas', () => {
    const headings = { dueDate: 'Due', chequeNumber: 'Cheque', bank: 'Bank', party: 'Customer', document: 'Receipt', date: 'Date', amount: 'Amount', currency: 'Currency', account: 'Account', bounced: 'Bounced', deposited: 'Deposited', cleared: 'Cleared' };
    expect(chequesCsv(register, headings, true).split('\r\n').slice(0, 2)).toEqual([
      'Due,Cheque,Bank,Customer,Receipt,Date,Amount,Currency,Account,Bounced,Deposited,Cleared',
      "2027-01-15,'=100234,Bank Audi,C1 الأرز,R-1,2026-12-20,500.0000,USD,CHQ Cheques on hand,,,",
    ]);
    const bounced = { ...register, cheques: [{ ...register.cheques[0]!, bouncedOn: '2027-01-20' }] };
    expect(chequesCsv(bounced, headings).split('\r\n')[1]).toMatch(/,2027-01-20,,$/);
    const deposited = { ...register, cheques: [{ ...register.cheques[0]!, deposit: { id: 'x', number: 'DEP-1', date: '2027-01-16', account: { id: 'b', code: 'BANK', name: 'Bank' } } }] };
    expect(chequesCsv(deposited, headings).split('\r\n')[1]).toMatch(/,,2027-01-16 BANK DEP-1,$/);
    const cleared = { ...register, cheques: [{ ...register.cheques[0]!, clearedOn: '2027-01-18' }] };
    expect(chequesCsv(cleared, headings).split('\r\n')[1]).toMatch(/,2027-01-18$/);
  });

  it('needs a day for a bounce, not before the receipt', () => {
    expect(bounceProblem({ date: '', reason: '' }, '2026-12-03')).toBe('chq.bounceNeedsDate');
    expect(bounceProblem({ date: '2026-12-02', reason: '' }, '2026-12-03')).toBe('chq.bounceEarly');
    expect(bounceProblem({ date: '2026-12-03', reason: '' }, '2026-12-03')).toBeNull();
    expect(bounceProblem({ date: '2026-12-02', reason: '' }, '2026-12-03', 'ap')).toBe('chq.voidEarly');
    expect(bounceProblem({ date: '', reason: '' }, '2026-12-03', 'ap')).toBe('chq.voidNeedsDate');
  });

  it('records a bounce with its reason, leaving out an empty one', async () => {
    const fetcher = vi.fn(async (_url: string, _init: { body?: unknown }) => new Response(JSON.stringify({ id: 'b1' }), { status: 201 }));
    await bounceCheque('t', 'e1', 'r1', { date: '2026-12-10', reason: ' Insufficient funds ' }, 'k1', fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/ar-receipts/r1/bounce');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ date: '2026-12-10', reason: 'Insufficient funds', idempotencyKey: 'k1' });
    await bounceCheque('t', 'e1', 'r1', { date: '2026-12-10', reason: '  ' }, 'k2', fetcher as unknown as typeof fetch);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1].body))).toEqual({ date: '2026-12-10', idempotencyKey: 'k2' });
    await bounceCheque('t', 'e1', 'p1', { date: '2026-12-10', reason: '' }, 'k3', fetcher as unknown as typeof fetch, 'ap');
    expect(fetcher.mock.calls[2]![0]).toBe('/api/v1/entities/e1/ap-payments/p1/void');
  });

  it('counts a cheque outstanding until it clears or bounces', () => {
    const c = register.cheques[0]!;
    expect(chequeOutstanding(c)).toBe(true);
    expect(chequeOutstanding({ ...c, clearedOn: '2027-01-18' })).toBe(false);
    expect(chequeOutstanding({ ...c, bouncedOn: '2027-01-18' })).toBe(false);
  });

  it('offers due cheques not yet banked or bounced for deposit, held together', () => {
    const c = register.cheques[0]!;
    expect(depositable(c, '2027-01-14')).toBe(false);
    expect(depositable(c, '2027-01-15')).toBe(true);
    expect(depositable({ ...c, bouncedOn: '2027-01-16' }, '2027-01-20')).toBe(false);
    expect(depositable({ ...c, cashAccount: null }, '2027-01-20')).toBe(false);
    const other: Cheque = { ...c, documentId: 'd2', amount: '20.5000' };
    expect(depositHolding([c, other])).toEqual({ accountId: 'a', currency: 'USD', total: '520.5' });
    expect(depositHolding([c, { ...other, currency: 'EUR' }])).toBeNull();
    expect(depositHolding([])).toBeNull();
    const form = { toAccountId: 'b', depositNumber: 'DEP-1', date: '2027-01-15', reference: '' };
    expect(depositFormProblem(form, [c])).toBeNull();
    expect(depositFormProblem({ ...form, toAccountId: '' }, [c])).toBe('chq.depositNeedsAccount');
    expect(depositFormProblem({ ...form, depositNumber: ' ' }, [c])).toBe('chq.depositNeedsNumber');
    expect(depositFormProblem({ ...form, depositNumber: ' ' }, [c], true)).toBeNull();
    expect(depositFormProblem({ ...form, date: '2027-01-14' }, [c])).toBe('chq.depositNotDue');
  });

  it('deposits the chosen receipts in one request', async () => {
    const fetcher = vi.fn(async (_url: string, _init: { body?: unknown }) => new Response(JSON.stringify({ id: 'x', count: 1 }), { status: 201 }));
    await depositCheques('t', 'e1', ['r1', 'r2'], { toAccountId: 'b', depositNumber: ' DEP-1 ', date: '2027-01-15', reference: '' }, 'k', fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/cheques/deposit');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ receiptIds: ['r1', 'r2'], toAccountId: 'b', depositNumber: 'DEP-1', date: '2027-01-15', idempotencyKey: 'k' });
  });

  it('asks the API for one side and a window', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(register), { status: 200 }));
    await getCheques('t', 'e1', 'issued', '2026-12-01', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/cheques/issued?from=2026-12-01&to=2026-12-31', expect.anything());
  });
});
