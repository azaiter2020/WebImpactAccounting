import { describe, expect, it, vi } from 'vitest';
import { approvable, approveTime, blankTime, hoursText, monthOf, summaryTotals, timeProblem, timeRequest, timeSummaryCsv, waitingRange, type Worker } from './project-time';

const workers: Worker[] = [{ id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: null, start: '2026-03-01', end: '2026-06-30' }];
const form = (over: Record<string, string>) => ({ ...blankTime('2026-06-01', 'p1'), employeeId: 'e1', hours: '7.5', ...over });

describe('project hours', () => {
  it('needs a project, an employee employed that day, and 0 to 24 hours', () => {
    expect(timeProblem(form({}), workers)).toBeNull();
    expect(timeProblem(form({ projectId: '' }), workers)).toBe('project');
    expect(timeProblem(form({ employeeId: '' }), workers)).toBe('employee');
    expect(timeProblem(form({ workDate: '' }), workers)).toBe('date');
    for (const h of ['0', '24.5', '7.555', 'x', '']) expect(timeProblem(form({ hours: h }), workers)).toBe('hours');
    expect(timeProblem(form({ hours: '24' }), workers)).toBeNull();
    expect(timeProblem(form({ workDate: '2026-07-01' }), workers)).toBe('notEmployed');
    expect(timeRequest(form({ note: '  ' }))).toEqual({ projectId: 'p1', taskId: null, employeeId: 'e1', workDate: '2026-06-01', hours: '7.5', note: null });
  });

  it('offers for approval only what someone else recorded and left unchanged', () => {
    const e = { status: 'DRAFT' as const, createdById: 'u1', lastEditedById: null };
    expect(approvable(e, 'u2')).toBe(true);
    expect(approvable(e, 'u1')).toBe(false);
    expect(approvable({ ...e, lastEditedById: 'u2' }, 'u2')).toBe(false);
    expect(approvable({ ...e, lastEditedById: 'u1', editedByIds: ['u2', 'u1'] }, 'u2')).toBe(false);
    expect(approvable({ ...e, status: 'APPROVED' }, 'u2')).toBe(false);
    expect(approvable(e, null)).toBe(false);
  });

  it('gives the month, totals and CSV', () => {
    expect(monthOf('2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    // From the approvals inbox: the earliest day waiting to today, within a year.
    expect(waitingRange('2026-06-01', '2026-12-25')).toEqual({ from: '2026-06-01', to: '2026-12-25' });
    expect(waitingRange('2025-01-10', '2026-12-25')).toEqual({ from: '2025-01-10', to: '2026-01-10' });
    expect(waitingRange('2026-12-30', '2026-12-25')).toEqual({ from: '2026-12-30', to: '2026-12-30' });
    expect(waitingRange('', '2026-12-25')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthOf('2028-02-03')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(hoursText('7.50')).toBe('7.5');
    const rows = [
      { project: { id: 'p', code: 'P-1', name: 'Tower' }, task: null, employee: { id: 'e', number: 'E-1', name: '=Rana', nameAr: null }, approved: '7.50', waiting: '0' },
      { project: { id: 'p', code: 'P-1', name: 'Tower' }, task: { id: 't', code: 'DES', name: 'Design' }, employee: { id: 'e', number: 'E-1', name: 'Rana', nameAr: null }, approved: '1.25', waiting: '2.00' },
    ];
    expect(summaryTotals(rows)).toEqual({ approved: 8.75, waiting: 2 });
    expect(timeSummaryCsv(rows, (c) => c, (p) => p.name).split('\r\n')).toEqual([
      'project,task,number,employee,approved,waiting',
      "P-1 Tower,,E-1,'=Rana,7.5,0",
      'P-1 Tower,DES Design,E-1,Rana,1.25,2',
    ]);
  });

  it('approves several at once', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: { method?: string; body?: unknown }) => new Response(JSON.stringify({ approved: 2 }), { status: 200 }));
    expect(await approveTime('tok', 'ent', ['a', 'b'], fetcher as unknown as typeof fetch)).toEqual({ approved: 2 });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/ent/project-time/approve');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ ids: ['a', 'b'] });
  });
});
