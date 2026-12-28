/**
 * Project hours (API: project-time): hours an employee worked on a project, and one of its tasks, on a
 * day. Someone who neither recorded nor changed an entry approves it (several at once) or refuses it
 * with a reason. Hours are counted, not costed: no labour rate is assumed and nothing is posted.
 */
import { readApiError } from './api-error';
import { toCsv } from './reports';

type Fetch = typeof fetch;
type Ref = { id: string; code: string; name: string };
export type TimePerson = { id: string; number: string; name: string; nameAr: string | null };
export type TimeStatus = 'DRAFT' | 'APPROVED' | 'REJECTED';
export type TimeEntry = {
  id: string; project: Ref; task: Ref | null; employee: TimePerson; workDate: string; hours: string; note: string | null; status: TimeStatus;
  createdBy: string | null; createdById: string; edited: boolean; lastEditedById: string | null; editedByIds?: string[]; decidedBy: string | null; decisionNote: string | null;
};
export type TimeSummaryRow = { project: Ref; task: Ref | null; employee: TimePerson; approved: string; waiting: string };
export type Worker = TimePerson & { start: string; end: string | null };
export type TimeForm = { projectId: string; taskId: string; employeeId: string; workDate: string; hours: string; note: string };
export type TimeProblem = 'project' | 'employee' | 'date' | 'hours' | 'notEmployed';

export const blankTime = (day: string, projectId = ''): TimeForm => ({ projectId, taskId: '', employeeId: '', workDate: day, hours: '', note: '' });
export const timeForm = (e: TimeEntry): TimeForm => ({
  projectId: e.project.id, taskId: e.task?.id ?? '', employeeId: e.employee.id, workDate: e.workDate, hours: String(Number(e.hours)), note: e.note ?? '',
});

/** What stops the form being sent, or null. */
export function timeProblem(f: TimeForm, workers: readonly Worker[]): TimeProblem | null {
  if (!f.projectId) return 'project';
  if (!f.employeeId) return 'employee';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.workDate)) return 'date';
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(f.hours.trim()) || Number(f.hours) <= 0 || Number(f.hours) > 24) return 'hours';
  const w = workers.find((x) => x.id === f.employeeId);
  if (w && (f.workDate < w.start || (w.end !== null && f.workDate > w.end))) return 'notEmployed';
  return null;
}

export const timeRequest = (f: TimeForm) => ({
  projectId: f.projectId, taskId: f.taskId || null, employeeId: f.employeeId, workDate: f.workDate, hours: f.hours.trim(), note: f.note.trim() || null,
});

/** Entries the user may approve: waiting, and neither recorded nor changed by them. */
export const approvable = (e: Pick<TimeEntry, 'status' | 'createdById' | 'lastEditedById' | 'editedByIds'>, userId: string | null) =>
  e.status === 'DRAFT' && userId !== null && e.createdById !== userId && e.lastEditedById !== userId
  && !e.editedByIds?.includes(userId);

/** Hours as written for people: up to two decimals, no trailing zeros. */
export const hoursText = (v: string | number) => String(Math.round(Number(v) * 100) / 100);

/** Totals of approved and waiting hours. */
export const summaryTotals = (rows: readonly Pick<TimeSummaryRow, 'approved' | 'waiting'>[]) => ({
  approved: Math.round(rows.reduce((s, r) => s + Number(r.approved), 0) * 100) / 100,
  waiting: Math.round(rows.reduce((s, r) => s + Number(r.waiting), 0) * 100) / 100,
});

/** The first and last day of the month of a date. */
export function monthOf(day: string): { from: string; to: string } {
  const [y, m] = day.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

/**
 * The range shown when opened from the approvals inbox: from the earliest day waiting to today, or (to stay
 * within the year the list allows) to 365 days after it.
 */
export function waitingRange(from: string, today: string): { from: string; to: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return monthOf(today);
  const last = new Date(Date.parse(`${from}T00:00:00Z`) + 365 * 86_400_000).toISOString().slice(0, 10);
  const to = today < from ? from : today > last ? last : today;
  return { from, to };
}

export const SUMMARY_CSV_COLUMNS = ['project', 'task', 'number', 'employee', 'approved', 'waiting'] as const;
const guard = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
export function timeSummaryCsv(rows: readonly TimeSummaryRow[], heading: (c: (typeof SUMMARY_CSV_COLUMNS)[number]) => string, name: (p: TimePerson) => string): string {
  return toCsv([
    SUMMARY_CSV_COLUMNS.map(heading),
    ...rows.map((r) => [
      guard(`${r.project.code} ${r.project.name}`.trim()), r.task ? guard(`${r.task.code} ${r.task.name}`) : '', guard(r.employee.number), guard(name(r.employee)),
      hoursText(r.approved), hoursText(r.waiting),
    ]),
  ]);
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/project-time`;
async function send<T>(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T | null> {
  const response = await fetcher(url, {
    method, cache: 'no-store',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? null : (response.json() as Promise<T>);
}
const range = (from: string, to: string, projectId: string) =>
  `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`;

export const listTime = async (token: string | null, entityId: string, from: string, to: string, projectId: string, fetcher: Fetch = fetch) =>
  (await send<{ entries: TimeEntry[]; more: boolean }>(token, `${base(entityId)}${range(from, to, projectId)}`, 'GET', undefined, 'Unable to load the hours', fetcher))!;
export const timeSummary = async (token: string | null, entityId: string, from: string, to: string, projectId: string, fetcher: Fetch = fetch) =>
  (await send<{ rows: TimeSummaryRow[] }>(token, `${base(entityId)}/summary${range(from, to, projectId)}`, 'GET', undefined, 'Unable to load the hours', fetcher))!.rows;
export const listWorkers = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ people: Worker[] }>(token, `${base(entityId)}/people`, 'GET', undefined, 'Unable to load the employees', fetcher))!.people;
export const recordTime = (token: string | null, entityId: string, f: TimeForm, idempotencyKey: string, fetcher: Fetch = fetch) =>
  send<TimeEntry>(token, base(entityId), 'POST', { ...timeRequest(f), idempotencyKey }, 'Unable to record the hours', fetcher);
export const changeTime = (token: string | null, entityId: string, id: string, f: TimeForm, fetcher: Fetch = fetch) =>
  send<TimeEntry>(token, `${base(entityId)}/${encodeURIComponent(id)}`, 'PUT', timeRequest(f), 'Unable to change the hours', fetcher);
export const removeTime = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<null>(token, `${base(entityId)}/${encodeURIComponent(id)}`, 'DELETE', undefined, 'Unable to remove the hours', fetcher);
export const approveTime = (token: string | null, entityId: string, ids: readonly string[], fetcher: Fetch = fetch) =>
  send<{ approved: number }>(token, `${base(entityId)}/approve`, 'POST', { ids }, 'Unable to approve the hours', fetcher);
export const rejectTime = (token: string | null, entityId: string, id: string, note: string, fetcher: Fetch = fetch) =>
  send<TimeEntry>(token, `${base(entityId)}/${encodeURIComponent(id)}/reject`, 'POST', { note }, 'Unable to refuse the hours', fetcher);
