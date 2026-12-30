import { describe, expect, it, vi } from 'vitest';
import {
  advanceActions, advanceForm, advanceFormProblem, advanceRequest, advanceStep, listAdvances, newAdvanceForm, payAdvance, returnAdvance,
  type Advance, type AdvanceForm,
} from './employee-advances';

const filled = (): AdvanceForm => ({ employeeId: 'e1', advanceDate: '2026-12-10', description: ' Trip to Tripoli ', advanceAccountId: 'a1', amount: '200', instalment: '' });
const person = (id: string) => ({ id, name: id });

describe('the advance form', () => {
  it('starts today and takes the only advances account', () => {
    expect(newAdvanceForm('2026-12-23', [{ id: 'a1' }])).toEqual({ employeeId: '', advanceDate: '2026-12-23', description: '', advanceAccountId: 'a1', amount: '', instalment: '' });
    expect(newAdvanceForm('2026-12-23', [{ id: 'a1' }, { id: 'a2' }]).advanceAccountId).toBe('');
  });

  it('names the first thing missing', () => {
    expect(advanceFormProblem(filled())).toBeNull();
    expect(advanceFormProblem({ ...filled(), employeeId: '' })?.text).toBe('Choose the employee.');
    expect(advanceFormProblem({ ...filled(), description: ' ' })?.text).toBe('Say what the advance is for.');
    expect(advanceFormProblem({ ...filled(), advanceAccountId: '' })?.text).toBe('Choose the advances account.');
    expect(advanceFormProblem({ ...filled(), amount: '0' }, 'ar')?.text).toBe('أدخل مبلغاً أكبر من صفر.');
    expect(advanceFormProblem({ ...filled(), instalment: '50' })).toBeNull();
    expect(advanceFormProblem({ ...filled(), instalment: '200.01' })?.text).toBe('The instalment must be above zero and not more than the advance.');
    expect(advanceFormProblem({ ...filled(), instalment: '0' })?.text).toBe('The instalment must be above zero and not more than the advance.');
  });

  it('trims what it sends and reads a saved advance back', () => {
    expect(advanceRequest(filled())).toEqual({ ...filled(), description: 'Trip to Tripoli', instalment: null });
    expect(advanceRequest({ ...filled(), instalment: ' 50 ' }).instalment).toBe('50');
    const saved = { employeeId: 'e1', advanceDate: '2026-12-10', description: 'Trip', advanceAccountId: 'a1', amount: '200.5000', instalment: '50.0000' } as Advance;
    expect(advanceForm(saved)).toMatchObject({ amount: '200.5', instalment: '50' });
    expect(advanceForm({ ...saved, instalment: null }).instalment).toBe('');
  });
});

describe('what may be done with an advance', () => {
  const all = { create: true, approve: true, pay: true };
  const advance = (status: Advance['status'], by = 'alice') => ({ status, createdBy: person(by), lastEditedBy: null });
  it('lets someone other than its preparer approve it, then pay it', () => {
    expect(advanceActions(advance('DRAFT'), all, 'alice')).toEqual(['edit', 'cancel']);
    expect(advanceActions(advance('DRAFT'), all, 'bob')).toEqual(['edit', 'approve', 'cancel']);
    expect(advanceActions({ ...advance('DRAFT'), lastEditedBy: person('bob') }, all, 'bob')).toEqual(['edit', 'cancel']);
    expect(advanceActions({ ...advance('DRAFT'), editedByIds: ['bob', 'alice'] }, all, 'bob')).toEqual(['edit', 'cancel']);
    expect(advanceActions(advance('APPROVED'), all, 'alice')).toEqual(['pay', 'cancel']);
    expect(advanceActions(advance('PAID'), all, 'bob')).toEqual(['return']);
    expect(advanceActions(advance('PAID'), { ...all, pay: false }, 'bob')).toEqual([]);
    expect(advanceActions(advance('SETTLED'), all, 'bob')).toEqual([]);
  });
});

describe('calls', () => {
  it('lists open advances for one employee and posts the steps', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ advances: [] }), { status: 200 }));
    const f = fetcher as unknown as typeof fetch;
    await listAdvances('tok', 'ent', { employeeId: 'e1', open: true }, f);
    await advanceStep('tok', 'ent', 'a1', 'approve', { expectedVersion: 1 }, f);
    await payAdvance('tok', 'ent', 'a1', { expectedVersion: 2, cashAccountId: 'c', date: '2026-12-12', paymentNumber: 'P', idempotencyKey: 'k' }, f);
    await returnAdvance('tok', 'ent', 'a1', { expectedVersion: 3, cashAccountId: 'c', date: '2026-12-15', receiptNumber: 'R', amount: '20', idempotencyKey: 'k2' }, f);
    const calls = fetcher.mock.calls as unknown as Array<[string, NonNullable<Parameters<typeof fetch>[1]>]>;
    expect(calls.map(([url, init]) => [url, init.method ?? 'GET'])).toEqual([
      ['/api/v1/entities/ent/employee-advances?employeeId=e1&open=true', 'GET'],
      ['/api/v1/entities/ent/employee-advances/a1/approve', 'POST'],
      ['/api/v1/entities/ent/employee-advances/a1/pay', 'POST'],
      ['/api/v1/entities/ent/employee-advances/a1/return', 'POST'],
    ]);
  });
});
