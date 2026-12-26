import { describe, expect, it, vi } from 'vitest';
import { blankLeave, calendarDays, dayCount, daysOver, leaveBalancesCsv, leaveProblem, leaveRequestsCsv, leaveStep, recordLeave, weekdays, type LeaveForm } from './employee-leave';

const form = (over: Partial<LeaveForm>): LeaveForm => ({ ...blankLeave('2026-03-02'), employeeId: 'e1', ...over });

describe('employee leave', () => {
  it('counts calendar days and weekdays', () => {
    expect(calendarDays('2026-03-02', '2026-03-08')).toBe(7);
    expect(calendarDays('2026-03-08', '2026-03-02')).toBe(0);
    // Monday 2 March to Sunday 8 March: five weekdays.
    expect(weekdays('2026-03-02', '2026-03-08')).toBe(5);
    expect(weekdays('2026-03-07', '2026-03-08')).toBe(0);
  });

  it('says what stops a request', () => {
    expect(leaveProblem(form({}))).toBeNull();
    expect(leaveProblem(form({ employeeId: '' }))).toBe('employee');
    expect(leaveProblem(form({ endDate: '' }))).toBe('dates');
    expect(leaveProblem(form({ endDate: '2026-03-01' }))).toBe('order');
    expect(leaveProblem(form({ startDate: '2026-12-31', endDate: '2027-01-01' }))).toBe('year');
    expect(leaveProblem(form({ days: '0' }))).toBe('days');
    expect(leaveProblem(form({ days: 'x' }))).toBe('days');
    expect(leaveProblem(form({ days: '0.5' }))).toBeNull();
    expect(leaveProblem(form({ days: '2' }))).toBe('tooMany');
  });

  it('says how far annual leave waiting would go over what is left', () => {
    const waiting = { leaveType: 'ANNUAL' as const, days: '5.00', status: 'DRAFT' as const };
    expect(daysOver(waiting, { annualLeft: '3.00' })).toBe(2);
    expect(daysOver(waiting, { annualLeft: '5.00' })).toBe(0);
    expect(daysOver(waiting, { annualLeft: null })).toBe(0);
    expect(daysOver({ ...waiting, leaveType: 'SICK' }, { annualLeft: '0' })).toBe(0);
    expect(daysOver({ ...waiting, status: 'APPROVED' }, { annualLeft: '-5' })).toBe(0);
    expect([dayCount('5.00'), dayCount('2.50'), dayCount(0)]).toEqual(['5', '2.5', '0']);
  });

  it('sends the request with its key, and the steps', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: { method?: string; body?: unknown }) => new Response(JSON.stringify({ id: 'l1' }), { status: 201 }));
    await recordLeave('tok', 'ent', form({ note: '  ' }), 'k1', fetcher as unknown as typeof fetch);
    await leaveStep('tok', 'ent', 'l1', 'approve', fetcher as unknown as typeof fetch);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1]?.method, c[1]?.body])).toEqual([
      ['/api/v1/entities/ent/employee-leave', 'POST', JSON.stringify({ employeeId: 'e1', leaveType: 'ANNUAL', startDate: '2026-03-02', endDate: '2026-03-02', days: '1', note: null, idempotencyKey: 'k1' })],
      ['/api/v1/entities/ent/employee-leave/l1/approve', 'POST', '{}'],
    ]);
  });
});

describe('leave as CSV', () => {
  const E = { id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: null };
  it('writes balances with days as numbers and an entitlement not set left empty', () => {
    const csv = leaveBalancesCsv([
      { employee: E, active: true, entitlement: '15.00', annualTaken: '4.50', annualWaiting: '0', annualLeft: '10.50', sick: '2.00', unpaid: '0', maternity: '0', other: '0' },
      { employee: { ...E, id: 'e2', number: 'E-2', name: 'Sami, Jr' }, active: false, entitlement: null, annualTaken: '0', annualWaiting: '0', annualLeft: null, sick: '0', unpaid: '1.00', other: '0' },
    ], (c) => c, (p) => p.name);
    expect(csv.split('\r\n')).toEqual([
      'number,name,entitlement,taken,waiting,left,sick,unpaid,maternity,other',
      'E-1,Rana Haddad,15,4.5,0,10.5,2,0,0,0',
      'E-2,"Sami, Jr",,0,0,,0,1,0,0',
    ]);
  });
  it('writes requests with words for type and status, and guards typed text a spreadsheet would run', () => {
    const csv = leaveRequestsCsv([{
      id: 'l1', employee: E, leaveType: 'UNPAID', startDate: '2026-12-01', endDate: '2026-12-02', days: '2.00', note: '=HYPERLINK(1)', status: 'APPROVED',
      createdBy: 'Officer', createdAt: '', lastEditedBy: null, lastEditedAt: null, decidedBy: 'Chief', decidedAt: null, decisionNote: null,
    }], (c) => c, (p) => p.name, (t) => t.toLowerCase(), (s) => s.toLowerCase());
    expect(csv.split('\r\n')[1]).toBe("E-1,Rana Haddad,unpaid,2026-12-01,2026-12-02,2,approved,Officer,Chief,'=HYPERLINK(1)");
  });
});
