import { describe, expect, it, vi } from 'vitest';
import {
  cashLeft, claimActions, claimRangeFromAddress, claimsHref, listClaims, claimForm, claimFormProblem, claimRequest, claimStep, formTotal, newClaimForm, newLine, payClaim, payFormProblem, payRequest, suggestAdvances,
  type Claim, type ClaimChoices, type ClaimForm, type PayForm,
} from './expense-claims';

describe('claims by range', () => {
  it('asks for a range and writes it into the address and back', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ claims: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await listClaims('tok', 'e1', 'APPROVED', { booked: true, from: '2026-12-01', to: '2026-12-31', files: 'without' }, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/expense-claims?booked=true&from=2026-12-01&to=2026-12-31&files=without&status=APPROVED');
    const range = { booked: true as const, from: '2026-12-01', to: '2026-12-31', files: 'without' as const };
    const href = claimsHref(range);
    expect(href).toBe('/ap/expense-claims?booked=true&from=2026-12-01&to=2026-12-31&files=without');
    expect(claimRangeFromAddress(href.slice('/ap/expense-claims'.length))).toEqual(range);
    expect(claimsHref({})).toBe('/ap/expense-claims');
    expect(claimRangeFromAddress('?id=abc&from=1/12/2026&files=maybe&booked=1')).toEqual({});
  });
});

const choices: ClaimChoices = {
  baseCurrency: 'USD', employees: [{ id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: null }], projects: [],
  expenseAccounts: [{ id: 'x1', code: '6300', nameEn: 'Travel', nameAr: null }], payableAccounts: [{ id: 'p1', code: '2150', nameEn: 'Claims payable', nameAr: null }],
  cashAccounts: [{ id: 'c1', code: 'BANK', name: 'Bank' }],
};
const filled = (): ClaimForm => ({
  employeeId: 'e1', claimDate: '2026-12-10', description: 'Site visit', payableAccountId: 'p1',
  lines: [
    { expenseDate: '2026-12-05', accountId: 'x1', description: ' Taxi ', amount: '40.5', projectId: 'pr1' },
    { expenseDate: '2026-12-06', accountId: 'x1', description: 'Lunch', amount: '25', projectId: '' },
  ],
});
const person = (id: string) => ({ id, name: id });

describe('a new claim form', () => {
  it('starts today with one line, taking the only employee and payable account', () => {
    expect(newClaimForm('2026-12-23', choices)).toEqual({
      employeeId: 'e1', claimDate: '2026-12-23', description: '', payableAccountId: 'p1', lines: [newLine('2026-12-23')],
    });
    expect(newClaimForm('2026-12-23', { ...choices, employees: [...choices.employees, { id: 'e2', number: 'E-2', name: 'B', nameAr: null }] }).employeeId).toBe('');
  });
});

describe('checking the form', () => {
  it('names the first thing missing, line by line', () => {
    expect(claimFormProblem(filled())).toBeNull();
    expect(claimFormProblem({ ...filled(), employeeId: '' })?.text).toBe('Choose the employee.');
    expect(claimFormProblem({ ...filled(), payableAccountId: '' })?.text).toBe('Choose the claims payable account.');
    expect(claimFormProblem({ ...filled(), lines: [] })?.text).toBe('Add at least one expense.');
    const f = filled();
    f.lines[1]!.expenseDate = '2026-12-11';
    expect(claimFormProblem(f)?.text).toBe('Expense 2 is dated after the claim.');
    const g = filled();
    g.lines[0]!.amount = '0';
    expect(claimFormProblem(g, 'ar')?.text).toBe('المصروف 1: أدخل مبلغاً أكبر من صفر.');
  });

  it('totals the readable amounts and sends trimmed lines with no project as null', () => {
    expect(formTotal(filled())).toBe('65.5');
    expect(formTotal({ ...filled(), lines: [{ ...newLine('2026-12-01'), amount: 'abc' }] })).toBe('0');
    expect(claimRequest(filled()).lines).toEqual([
      { expenseDate: '2026-12-05', accountId: 'x1', description: 'Taxi', amount: '40.5', projectId: 'pr1' },
      { expenseDate: '2026-12-06', accountId: 'x1', description: 'Lunch', amount: '25', projectId: null },
    ]);
  });

  it('reads a saved claim back into the form', () => {
    const claim = {
      employeeId: 'e1', claimDate: '2026-12-10', description: 'Site visit', payableAccountId: 'p1',
      lines: [{ expenseDate: '2026-12-05', accountId: 'x1', description: 'Taxi', amount: '40.5000', projectId: null }],
    } as unknown as Claim;
    expect(claimForm(claim).lines).toEqual([{ expenseDate: '2026-12-05', accountId: 'x1', description: 'Taxi', amount: '40.5', projectId: '' }]);
  });
});

describe('what may be done with a claim', () => {
  const all = { create: true, approve: true, pay: true };
  const claim = (status: Claim['status'], by = 'alice') => ({ status, createdBy: person(by), lastEditedBy: null, submittedBy: status === 'DRAFT' ? null : person(by) });
  it('lets its preparer change, submit or cancel it, and only someone else approve or send it back', () => {
    expect(claimActions(claim('DRAFT'), all, 'alice')).toEqual(['edit', 'submit', 'cancel']);
    expect(claimActions(claim('SUBMITTED'), all, 'alice')).toEqual([]);
    expect(claimActions(claim('SUBMITTED'), all, 'bob')).toEqual(['approve', 'reject']);
    expect(claimActions({ ...claim('SUBMITTED'), submittedBy: person('bob') }, all, 'bob')).toEqual([]);
    expect(claimActions({ ...claim('SUBMITTED'), editedByIds: ['bob', 'alice'] }, all, 'bob')).toEqual([]);
    expect(claimActions(claim('REJECTED'), { ...all, create: false }, 'bob')).toEqual([]);
    expect(claimActions(claim('APPROVED'), all, 'alice')).toEqual(['pay']);
    expect(claimActions(claim('APPROVED'), { ...all, pay: false }, 'bob')).toEqual([]);
    expect(claimActions(claim('PAID'), all, 'bob')).toEqual([]);
  });

  it('checks the payment', () => {
    const pay: PayForm = { cashAccountId: 'c1', date: '2026-12-12', paymentNumber: 'EC-PAY-1', reference: '', advances: [] };
    const claim = { claimDate: '2026-12-10', total: '65.5000' };
    expect(payFormProblem(pay, claim)).toBeNull();
    expect(payFormProblem({ ...pay, date: '2026-12-09' }, claim)?.text).toBe("The payment can't be dated before the claim.");
    expect(payFormProblem({ ...pay, paymentNumber: ' ' }, claim)?.text).toBe('Enter the payment number.');
    // With an employee cash series the number may be left empty: the next one is taken.
    expect(payFormProblem({ ...pay, paymentNumber: ' ' }, claim, 'en', true)).toBeNull();
  });
});

describe('setting advances against a claim', () => {
  const open = [{ id: 'a1', number: 'EA-000001', open: '50.0000' }, { id: 'a2', number: 'EA-000002', open: '30.0000' }];
  const claim = { claimDate: '2026-12-10', total: '65.5000', version: 4 };
  const pay = (advances: PayForm['advances']): PayForm => ({ cashAccountId: '', date: '2026-12-12', paymentNumber: '', reference: '', advances });

  it('uses the oldest advances first, up to what the claim needs', () => {
    expect(suggestAdvances(open, '65.5000')).toEqual([
      { advanceId: 'a1', number: 'EA-000001', open: '50.0000', amount: '50' },
      { advanceId: 'a2', number: 'EA-000002', open: '30.0000', amount: '15.5' },
    ]);
    expect(suggestAdvances(open, '20').map((a) => a.amount)).toEqual(['20', '']);
    expect(cashLeft('65.5000', suggestAdvances(open, '65.5000'))).toBe(BigInt(0));
  });

  it('needs no cash account when the advances cover the claim, and one when cash is left', () => {
    const covered = pay(suggestAdvances(open, '65.5000'));
    expect(payFormProblem(covered, claim)).toBeNull();
    expect(payRequest(covered, claim, 'k')).toEqual({
      expectedVersion: 4, date: '2026-12-12', idempotencyKey: 'k',
      advances: [{ advanceId: 'a1', amount: '50' }, { advanceId: 'a2', amount: '15.5' }],
    });
    const partly = pay(suggestAdvances(open.slice(0, 1), '65.5000'));
    expect(payFormProblem(partly, claim)?.text).toBe('Choose the cash or bank account.');
    const withCash = { ...partly, cashAccountId: 'c1', paymentNumber: ' P-1 ' };
    expect(payRequest(withCash, claim, 'k')).toEqual({
      expectedVersion: 4, date: '2026-12-12', idempotencyKey: 'k', advances: [{ advanceId: 'a1', amount: '50' }], cashAccountId: 'c1', paymentNumber: 'P-1',
    });
  });

  it('refuses more than an advance has open, or more than the claim', () => {
    expect(payFormProblem(pay([{ advanceId: 'a1', number: 'EA-000001', open: '50.0000', amount: '50.01' }]), claim)?.text).toBe("Advance EA-000001 doesn't have that much open.");
    expect(payFormProblem(pay([{ advanceId: 'a1', number: 'EA-000001', open: '50.0000', amount: '-1' }]), claim)?.text).toBe('Advance EA-000001: enter zero or more.');
    expect(payFormProblem(pay([{ advanceId: 'a1', number: 'EA-000001', open: '90.0000', amount: '70' }]), claim, 'ar')?.text).toBe('مجموع السلف أكثر من المطالبة.');
  });
});

describe('calls', () => {
  it('posts each step and the payment to the claim', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'c' }), { status: 200 }));
    await claimStep('tok', 'ent', 'c1', 'reject', { expectedVersion: 2, reason: 'Receipt' }, fetcher as unknown as typeof fetch);
    await payClaim('tok', 'ent', 'c1', { expectedVersion: 3, cashAccountId: 'b', date: '2026-12-12', paymentNumber: 'P', advances: [], idempotencyKey: 'k' }, fetcher as unknown as typeof fetch);
    const calls = fetcher.mock.calls as unknown as Array<[string, NonNullable<Parameters<typeof fetch>[1]>]>;
    expect(calls.map(([url, init]) => [url, init.method, JSON.parse(String(init.body))])).toEqual([
      ['/api/v1/entities/ent/expense-claims/c1/reject', 'POST', { expectedVersion: 2, reason: 'Receipt' }],
      ['/api/v1/entities/ent/expense-claims/c1/pay', 'POST', { expectedVersion: 3, cashAccountId: 'b', date: '2026-12-12', paymentNumber: 'P', advances: [], idempotencyKey: 'k' }],
    ]);
  });
});
