/**
 * Employee leave (API: employee-leave): days off recorded for an employee, annual, sick, unpaid or
 * other, within one calendar year, approved or refused by someone who neither recorded nor last
 * changed the request. A year's annual balance is the entitlement the company set for the employee
 * less the annual leave approved that year. Nothing is posted and pay is not changed.
 */
import { readApiError } from './api-error';
import { toCsv } from './reports';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

export const LEAVE_TYPES = ['ANNUAL', 'SICK', 'UNPAID', 'MATERNITY', 'OTHER'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export type LeaveStatus = 'DRAFT' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export type Person = { id: string; number: string; name: string; nameAr: string | null };
export type Leave = {
  id: string; employee: Person; leaveType: LeaveType; startDate: string; endDate: string; days: string; note: string | null; status: LeaveStatus;
  createdBy: string; createdAt: string; lastEditedBy: string | null; lastEditedAt: string | null;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
};
export type LeaveBalance = {
  employee: Person; active: boolean; entitlement: string | null; annualTaken: string; annualWaiting: string; annualLeft: string | null;
  sick: string; unpaid: string; other: string;
  /** Older APIs leave it out. */
  maternity?: string;
};

export type LeaveForm = { employeeId: string; leaveType: LeaveType; startDate: string; endDate: string; days: string; note: string };
export type LeaveProblem = 'employee' | 'dates' | 'order' | 'year' | 'days' | 'tooMany';

export const blankLeave = (day: string): LeaveForm => ({ employeeId: '', leaveType: 'ANNUAL', startDate: day, endDate: day, days: '1', note: '' });
export const leaveForm = (l: Leave): LeaveForm => ({
  employeeId: l.employee.id, leaveType: l.leaveType, startDate: l.startDate, endDate: l.endDate, days: String(Number(l.days)), note: l.note ?? '',
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar days from one date to another, both counted; 0 when either is not a date or they are the wrong way round. */
export function calendarDays(start: string, end: string): number {
  if (!DAY.test(start) || !DAY.test(end) || end < start) return 0;
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Monday to Friday between the dates, both counted: a starting point for the days, which the user can change. */
export function weekdays(start: string, end: string): number {
  const span = calendarDays(start, end);
  let n = 0;
  for (let i = 0; i < span; i++) {
    const day = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).getUTCDay();
    if (day !== 0 && day !== 6) n++;
  }
  return n;
}

/** What stops the request being sent; the API checks the contract and other requests. */
export function leaveProblem(f: LeaveForm): LeaveProblem | null {
  if (!f.employeeId) return 'employee';
  if (!DAY.test(f.startDate) || !DAY.test(f.endDate)) return 'dates';
  if (f.endDate < f.startDate) return 'order';
  if (f.startDate.slice(0, 4) !== f.endDate.slice(0, 4)) return 'year';
  const days = f.days.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(days) || Number(days) <= 0) return 'days';
  if (Number(days) > calendarDays(f.startDate, f.endDate)) return 'tooMany';
  return null;
}

export const leaveRequest = (f: LeaveForm) => ({
  leaveType: f.leaveType, startDate: f.startDate, endDate: f.endDate, days: f.days.trim(), note: f.note.trim() || null,
});

/**
 * Annual leave over what is left: how many days approving this request would take the employee
 * past their entitlement for the year, or 0. Nothing when no entitlement is set or it is not annual leave.
 */
export function daysOver(l: Pick<Leave, 'leaveType' | 'days' | 'status'>, b: Pick<LeaveBalance, 'annualLeft'> | undefined): number {
  if (l.leaveType !== 'ANNUAL' || l.status !== 'DRAFT' || !b || b.annualLeft === null) return 0;
  const over = Number(l.days) - Number(b.annualLeft);
  return over > 0 ? Math.round(over * 100) / 100 : 0;
}

/** A days figure for the screen: whole numbers without decimals, halves as 2.5. */
export const dayCount = (v: string | number) => String(Math.round(Number(v) * 100) / 100);

/** Typed text a spreadsheet would run as a formula starts with an apostrophe instead. */
const text = (v: string | null | undefined) => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v ?? '');

export const BALANCE_CSV_COLUMNS = ['number', 'name', 'entitlement', 'taken', 'waiting', 'left', 'sick', 'unpaid', 'maternity', 'other'] as const;
export const REQUEST_CSV_COLUMNS = ['number', 'name', 'type', 'from', 'to', 'days', 'status', 'recordedBy', 'decidedBy', 'note'] as const;

/** The year's balances as CSV; days as plain numbers, an entitlement not set left empty. */
export function leaveBalancesCsv(
  balances: readonly LeaveBalance[], heading: (c: (typeof BALANCE_CSV_COLUMNS)[number]) => string, name: (p: Person) => string,
): string {
  return toCsv([
    BALANCE_CSV_COLUMNS.map(heading),
    ...balances.map((b) => [
      text(b.employee.number), text(name(b.employee)), b.entitlement === null ? '' : dayCount(b.entitlement), dayCount(b.annualTaken),
      dayCount(b.annualWaiting), b.annualLeft === null ? '' : dayCount(b.annualLeft), dayCount(b.sick), dayCount(b.unpaid), dayCount(b.maternity ?? '0'), dayCount(b.other),
    ]),
  ]);
}

/** The year's requests as CSV, in the order listed. */
export function leaveRequestsCsv(
  leave: readonly Leave[], heading: (c: (typeof REQUEST_CSV_COLUMNS)[number]) => string, name: (p: Person) => string,
  typeLabel: (t: LeaveType) => string, statusLabel: (s: LeaveStatus) => string,
): string {
  return toCsv([
    REQUEST_CSV_COLUMNS.map(heading),
    ...leave.map((l) => [
      text(l.employee.number), text(name(l.employee)), typeLabel(l.leaveType), l.startDate, l.endDate, dayCount(l.days), statusLabel(l.status),
      text(l.createdBy), text(l.decidedBy), text(l.note),
    ]),
  ]);
}

async function send<T>(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, { method, headers: headers(token, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listLeave = async (token: string | null, entityId: string, year: number | null, fetcher: Fetch = fetch) =>
  (await send<{ leave: Leave[] }>(token, `${base(entityId)}/employee-leave${year ? `?year=${year}` : ''}`, 'GET', undefined, 'Unable to load the leave', fetcher)).leave;

export const leaveBalances = async (token: string | null, entityId: string, year: number, fetcher: Fetch = fetch) =>
  (await send<{ balances: LeaveBalance[] }>(token, `${base(entityId)}/employee-leave/balances?year=${year}`, 'GET', undefined, 'Unable to load the leave balances', fetcher)).balances;

export const recordLeave = (token: string | null, entityId: string, f: LeaveForm, idempotencyKey: string, fetcher: Fetch = fetch) =>
  send<Leave>(token, `${base(entityId)}/employee-leave`, 'POST', { employeeId: f.employeeId, ...leaveRequest(f), idempotencyKey }, 'Unable to record the leave', fetcher);

export const changeLeave = (token: string | null, entityId: string, id: string, f: LeaveForm, fetcher: Fetch = fetch) =>
  send<Leave>(token, `${base(entityId)}/employee-leave/${encodeURIComponent(id)}`, 'PUT', leaveRequest(f), 'Unable to change the leave', fetcher);

export const leaveStep = (token: string | null, entityId: string, id: string, step: 'approve' | 'reject' | 'cancel', fetcher: Fetch = fetch) =>
  send<Leave>(token, `${base(entityId)}/employee-leave/${encodeURIComponent(id)}/${step}`, 'POST', {}, 'Unable to change the leave', fetcher);

export const setEntitlement = (token: string | null, entityId: string, employeeId: string, days: string | null, fetcher: Fetch = fetch) =>
  send<{ employeeId: string; annualLeaveDays: string | null }>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(employeeId)}/leave-entitlement`, 'PUT',
    { annualLeaveDays: days }, 'Unable to save the entitlement', fetcher);
