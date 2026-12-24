/**
 * Printable timesheets: for each employee, the hours recorded on projects between two days, by day,
 * with what is approved and what is still waiting, and lines for the employee and the approver to
 * sign. Refused entries are left out, since they are not hours worked. Hours only: no labour rate.
 * Worked out from the entries GET project-time gives; the page (app/phase4/timesheet) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { hoursText, type TimeEntry, type TimePerson } from './project-time';

export type TimesheetLine = { date: string; project: string; task: string | null; hours: string; waiting: boolean; note: string | null };
export type Timesheet = {
  employeeId: string; employee: string; lines: TimesheetLine[];
  approved: string; waiting: string; total: string; approvedBy: string[];
};
export type TimesheetDocument = {
  from: string; to: string; project: string | null;
  company: { name: string; details: string[] };
  sheets: Timesheet[]; signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const hundredths = (v: string) => Math.round(Number(v) * 100);

export function timesheetDocument(
  entries: readonly TimeEntry[], range: { from: string; to: string }, company: PrintSeller,
  only: { employeeId?: string | null; projectId?: string | null } = {}, locale: Locale = 'en',
): TimesheetDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const person = (p: TimePerson) => `${p.number} ${locale === 'ar' && present(p.nameAr) ? p.nameAr : p.name}`;
  const kept = entries.filter((e) => e.status !== 'REJECTED' && (!only.employeeId || e.employee.id === only.employeeId) && (!only.projectId || e.project.id === only.projectId));
  const byEmployee = new Map<string, TimeEntry[]>();
  for (const e of kept) byEmployee.set(e.employee.id, [...(byEmployee.get(e.employee.id) ?? []), e]);
  const sheets = [...byEmployee.values()].map((rows): Timesheet => {
    const sorted = [...rows].sort((a, b) => a.workDate.localeCompare(b.workDate) || a.project.code.localeCompare(b.project.code));
    const approved = sorted.filter((e) => e.status === 'APPROVED').reduce((s, e) => s + hundredths(e.hours), 0);
    const waiting = sorted.filter((e) => e.status === 'DRAFT').reduce((s, e) => s + hundredths(e.hours), 0);
    return {
      employeeId: rows[0]!.employee.id, employee: person(rows[0]!.employee),
      lines: sorted.map((e) => ({
        date: e.workDate, project: `${e.project.code} ${e.project.name}`, task: e.task ? `${e.task.code} ${e.task.name}` : null,
        hours: hoursText(e.hours), waiting: e.status === 'DRAFT', note: present(e.note) ? e.note.trim() : null,
      })),
      approved: hoursText(approved / 100), waiting: hoursText(waiting / 100), total: hoursText((approved + waiting) / 100),
      approvedBy: [...new Set(sorted.filter((e) => e.status === 'APPROVED' && present(e.decidedBy)).map((e) => e.decidedBy!.trim()))],
    };
  }).sort((a, b) => a.employee.localeCompare(b.employee));
  const project = only.projectId ? kept.find((e) => e.project.id === only.projectId)?.project : undefined;
  return {
    from: range.from, to: range.to, project: project ? `${project.code} ${project.name}` : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    sheets, signatures: ['tsprint.sign.employee', 'tsprint.sign.approver'],
  };
}

export function timesheetPrintHref(range: { from: string; to: string }, projectId?: string | null, employeeId?: string | null): string {
  const q = new globalThis.URLSearchParams({ from: range.from, to: range.to });
  if (projectId) q.set('project', projectId);
  if (employeeId) q.set('employee', employeeId);
  return `/phase4/timesheet?${q.toString()}`;
}
