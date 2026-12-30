import { describe, expect, it, vi } from 'vitest';
import {
  accountsFor, createSchedule, newScheduleForm, scheduleActions, scheduleForm, scheduleFormProblem, scheduleRequest, scheduleStep,
  type Schedule,
} from './amortization';
import type { Account } from './fx-revaluation';

const schedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: 's1', code: 'INS', kind: 'PREPAID_EXPENSE', description: 'Insurance',
  balanceAccount: { id: 'b', code: '1400', name: 'Prepaid' }, plAccount: { id: 'p', code: '6200', name: 'Insurance' }, projectId: null,
  amount: '1200.0000', months: 12, startMonth: '2026-11-01', endMonth: '2027-10-01', status: 'DRAFT',
  released: '0', remaining: '1200.0000', monthsPosted: 0, nextDate: null, lastProblem: null,
  createdBy: { id: 'alice', name: 'Alice' }, createdAt: '', lastEditedBy: null, approvedBy: null, approvedAt: null,
  cancelledBy: null, cancelledAt: null, cancelReason: null, version: 1, ...over,
});

describe('the schedule form', () => {
  it('starts this month, twelve months, a prepaid expense', () => {
    expect(newScheduleForm('2026-12-23')).toMatchObject({ kind: 'PREPAID_EXPENSE', months: '12', startMonth: '2026-12' });
  });

  it('says what is missing, and sends the first day of the first month', () => {
    const form = { ...newScheduleForm('2026-12-23'), code: 'INS', description: 'Insurance', balanceAccountId: 'b', plAccountId: 'p', amount: '1,200' };
    expect(scheduleFormProblem(form)).toBeNull();
    expect(scheduleFormProblem({ ...form, plAccountId: '' })?.text).toBe('Choose both accounts.');
    expect(scheduleFormProblem({ ...form, amount: '0' })?.text).toBe('Give the amount, above zero.');
    expect(scheduleFormProblem({ ...form, months: '0' })?.text).toBe('Give the number of months, 1 to 360.');
    expect(scheduleFormProblem({ ...form, months: '1.5' })?.text).toBe('Give the number of months, 1 to 360.');
    expect(scheduleFormProblem({ ...form, code: ' ' }, 'ar')?.text).toBe('أدخل رمز الجدول.');
    expect(scheduleRequest({ ...form, code: ' INS ' })).toMatchObject({ code: 'INS', months: 12, startMonth: '2026-12-01' });
    expect(scheduleForm(schedule())).toMatchObject({ amount: '1200', months: '12', startMonth: '2026-11' });
  });

  it('offers only active accounts of the type the kind needs', () => {
    const accounts = [
      { id: 'a', code: '1400', nameEn: 'Prepaid', accountType: 'ASSET', isActive: true },
      { id: 'b', code: '1410', nameEn: 'Old', accountType: 'ASSET', isActive: false },
      { id: 'c', code: '2400', nameEn: 'Deferred', accountType: 'LIABILITY', isActive: true },
      { id: 'd', code: '4100', nameEn: 'Sales', accountType: 'REVENUE', isActive: true, blockedForPosting: true },
    ] as Account[];
    expect(accountsFor(accounts, 'PREPAID_EXPENSE', 'balance').map((a) => a.id)).toEqual(['a']);
    expect(accountsFor(accounts, 'DEFERRED_INCOME', 'balance').map((a) => a.id)).toEqual(['c']);
    expect(accountsFor(accounts, 'DEFERRED_INCOME', 'pl')).toEqual([]);
  });
});

describe('what may be done', () => {
  const both = { manage: true, approve: true };
  it('lets someone other than the preparer or last changer approve', () => {
    expect(scheduleActions(schedule(), both, 'alice')).toEqual(['edit', 'cancel']);
    expect(scheduleActions(schedule(), both, 'bob')).toEqual(['edit', 'approve', 'cancel']);
    expect(scheduleActions(schedule({ lastEditedBy: { id: 'bob', name: 'Bob' } }), both, 'bob')).toEqual(['edit', 'cancel']);
    expect(scheduleActions(schedule({ editedByIds: ['bob', 'alice'] }), both, 'bob')).toEqual(['edit', 'cancel']);
    expect(scheduleActions(schedule({ status: 'ACTIVE' }), both, 'bob')).toEqual(['cancel']);
    expect(scheduleActions(schedule({ status: 'ENDED' }), both, 'bob')).toEqual([]);
    expect(scheduleActions(schedule(), { manage: false, approve: false }, 'bob')).toEqual([]);
  });
});

describe('API calls', () => {
  it('posts to the company\'s schedules and the step', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 's1' }), { status: 200 }));
    await createSchedule('tok', 'e1', scheduleRequest({ ...newScheduleForm('2026-12-01'), code: 'X' }), fetcher as unknown as typeof fetch);
    await scheduleStep('tok', 'e1', 's1', 'cancel', { expectedVersion: 3, reason: 'Ended' }, fetcher as unknown as typeof fetch);
    const calls = fetcher.mock.calls as unknown as Array<[string, { method: string; body: string }]>;
    expect(calls[0]![0]).toBe('/api/v1/entities/e1/amortization-schedules');
    expect(calls[1]![0]).toBe('/api/v1/entities/e1/amortization-schedules/s1/cancel');
    expect(JSON.parse(calls[1]![1].body)).toEqual({ expectedVersion: 3, reason: 'Ended' });
  });
});
