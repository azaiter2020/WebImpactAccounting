import { describe, expect, it, vi } from 'vitest';
import { blankLeave, calendarDays, dayCount, daysOver, leaveProblem, leaveStep, recordLeave, weekdays, type LeaveForm } from './employee-leave';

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
