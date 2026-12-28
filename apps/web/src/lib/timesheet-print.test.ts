import { describe, expect, it } from 'vitest';
import type { TimeEntry, TimePerson } from './project-time';
import { timesheetDocument, timesheetPrintHref } from './timesheet-print';

const rana: TimePerson = { id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: 'رنا حداد' };
const sami = { id: 'e2', number: 'E-2', name: 'Sami Khoury', nameAr: null };
const p1 = { id: 'p1', code: 'P-1', name: 'Fit-out' };
const p2 = { id: 'p2', code: 'P-2', name: 'Audit' };
const entry = (id: string, employee: typeof rana, project: typeof p1, workDate: string, hours: string, status: TimeEntry['status'], decidedBy: string | null = null): TimeEntry => ({
  id, project, task: id === 'a' ? { id: 't', code: 'T-1', name: 'Design' } : null, employee, workDate, hours, note: id === 'b' ? ' site visit ' : null, status,
  createdBy: 'Clerk', createdById: 'u1', edited: false, lastEditedById: null, decidedBy, decisionNote: null,
});
const entries = [
  entry('b', rana, p2, '2026-12-03', '2.50', 'DRAFT'),
  entry('a', rana, p1, '2026-12-02', '6.00', 'APPROVED', 'Chief'),
  entry('c', rana, p1, '2026-12-03', '4.25', 'APPROVED', 'Chief'),
  entry('d', rana, p1, '2026-12-04', '8.00', 'REJECTED', 'Chief'),
  entry('e', sami, p1, '2026-12-02', '3.00', 'DRAFT'),
];
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };
const range = { from: '2026-12-01', to: '2026-12-31' };

describe('timesheetDocument', () => {
  it('gives one sheet per employee, by day, leaving refused hours out', () => {
    const doc = timesheetDocument(entries, range, company);
    expect(doc.sheets.map((s) => s.employee)).toEqual(['E-1 Rana Haddad', 'E-2 Sami Khoury']);
    const [first] = doc.sheets;
    expect(first!.lines).toEqual([
      { date: '2026-12-02', project: 'P-1 Fit-out', task: 'T-1 Design', hours: '6', waiting: false, note: null },
      { date: '2026-12-03', project: 'P-1 Fit-out', task: null, hours: '4.25', waiting: false, note: null },
      { date: '2026-12-03', project: 'P-2 Audit', task: null, hours: '2.5', waiting: true, note: 'site visit' },
    ]);
    expect(first).toMatchObject({ approved: '10.25', waiting: '2.5', total: '12.75', approvedBy: ['Chief'] });
    expect(doc).toMatchObject({ from: '2026-12-01', to: '2026-12-31', project: null, signatures: ['tsprint.sign.employee', 'tsprint.sign.approver'] });
  });

  it('keeps to one employee or one project when asked, and names people in Arabic', () => {
    expect(timesheetDocument(entries, range, company, { employeeId: 'e2' }).sheets.map((s) => s.employee)).toEqual(['E-2 Sami Khoury']);
    const doc = timesheetDocument(entries, range, company, { projectId: 'p2' }, 'ar');
    expect(doc.project).toBe('P-2 Audit');
    expect(doc.sheets.map((s) => [s.employee, s.total])).toEqual([['E-1 رنا حداد', '2.5']]);
  });

  it('links to the page with the range and any filter', () => {
    expect(timesheetPrintHref(range)).toBe('/phase4/timesheet?from=2026-12-01&to=2026-12-31');
    expect(timesheetPrintHref(range, 'p1', 'e1')).toBe('/phase4/timesheet?from=2026-12-01&to=2026-12-31&project=p1&employee=e1');
  });
});
