/**
 * Prepayments and deferred income released month by month (API: amortization-schedules). A
 * schedule is prepared, approved by someone else, then posted by the system each month-end.
 */
import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import type { Account } from './fx-revaluation';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

export const KINDS = ['PREPAID_EXPENSE', 'DEFERRED_INCOME'] as const;
export type Kind = (typeof KINDS)[number];
export type ScheduleStatus = 'DRAFT' | 'ACTIVE' | 'ENDED' | 'CANCELLED';
/** The account types each kind takes: the balance sheet account, and the profit and loss one. */
export const ACCOUNT_TYPES: Record<Kind, { balance: string; pl: string }> = {
  PREPAID_EXPENSE: { balance: 'ASSET', pl: 'EXPENSE' },
  DEFERRED_INCOME: { balance: 'LIABILITY', pl: 'REVENUE' },
};

type Person = { id: string; name: string } | null;
type AccountRef = { id: string; code: string; name: string };
export type ScheduleProblem = { error: string; code?: string; details?: Record<string, string | number> };

export type Schedule = {
  id: string; code: string; kind: Kind; description: string; balanceAccount: AccountRef; plAccount: AccountRef; projectId: string | null;
  amount: string; months: number; startMonth: string; endMonth: string; status: ScheduleStatus;
  released: string; remaining: string; monthsPosted: number; nextDate: string | null; lastProblem: ScheduleProblem | null;
  createdBy: Person; createdAt: string; lastEditedBy: Person; editedByIds?: string[]; approvedBy: Person; approvedAt: string | null;
  cancelledBy: Person; cancelledAt: string | null; cancelReason: string | null; version: number;
};
export type ScheduleDetail = Schedule & {
  plan: Array<{ instalment: number; date: string; amount: string; journal: { id: string; number: string } | null }>;
};

export type ScheduleForm = {
  code: string; kind: Kind; description: string; balanceAccountId: string; plAccountId: string; amount: string; months: string; startMonth: string;
};
export type ScheduleRequest = Omit<ScheduleForm, 'months' | 'startMonth'> & { months: number; startMonth: string };

export const newScheduleForm = (today: string): ScheduleForm => ({
  code: '', kind: 'PREPAID_EXPENSE', description: '', balanceAccountId: '', plAccountId: '', amount: '', months: '12', startMonth: today.slice(0, 7),
});

export const scheduleForm = (s: Schedule): ScheduleForm => ({
  code: s.code, kind: s.kind, description: s.description, balanceAccountId: s.balanceAccount.id, plAccountId: s.plAccount.id,
  amount: s.amount.replace(/\.?0+$/, ''), months: String(s.months), startMonth: s.startMonth.slice(0, 7),
});

/** The accounts a side of the schedule may use: active ones of the type its kind needs. */
export const accountsFor = (accounts: Account[], kind: Kind, side: 'balance' | 'pl') =>
  accounts.filter((a) => a.isActive && !a.blockedForPosting && a.accountType === ACCOUNT_TYPES[kind][side]);

/** What stops the form being saved (the API checks more), or null. */
export function scheduleFormProblem(form: ScheduleForm, locale: Locale = 'en'): Problem | null {
  const T = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  if (!form.code.trim()) return problemIn('code', T('amz.problem.code'));
  if (!form.description.trim()) return problemIn('description', T('amz.problem.description'));
  if (!form.balanceAccountId || !form.plAccountId) return problemIn(form.balanceAccountId ? 'pl' : 'balance', T('amz.problem.accounts'));
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return problemIn('amount', T('amz.problem.amount'));
  if (!/^\d+$/.test(form.months.trim()) || Number(form.months) < 1 || Number(form.months) > 360) return problemIn('months', T('amz.problem.months'));
  if (!/^\d{4}-\d{2}$/.test(form.startMonth)) return problemIn('start', T('amz.problem.start'));
  return null;
}

export const scheduleRequest = (form: ScheduleForm): ScheduleRequest => ({
  ...form, code: form.code.trim(), description: form.description.trim(), amount: form.amount.trim(),
  months: Number(form.months), startMonth: `${form.startMonth}-01`,
});

/** What the person may do with the schedule now. */
export function scheduleActions(s: Schedule, may: { manage: boolean; approve: boolean }, userId: string | null): Array<'edit' | 'approve' | 'cancel'> {
  const actions: Array<'edit' | 'approve' | 'cancel'> = [];
  if (s.status === 'DRAFT' && may.manage) actions.push('edit');
  if (s.status === 'DRAFT' && may.approve && s.createdBy?.id !== userId && s.lastEditedBy?.id !== userId
    && !(userId && s.editedByIds?.includes(userId))) actions.push('approve');
  if ((s.status === 'DRAFT' || s.status === 'ACTIVE') && may.manage) actions.push('cancel');
  return actions;
}

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/amortization-schedules`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listSchedules = async (token: string, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ schedules: Schedule[] }>(fetcher, base(entityId), { headers: headers(token) }, 'Unable to load the schedules')).schedules;

export const getSchedule = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<ScheduleDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the schedule');

export const createSchedule = (token: string, entityId: string, body: ScheduleRequest, fetcher: Fetch = fetch) =>
  send<ScheduleDetail>(fetcher, base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the schedule');

export const updateSchedule = (token: string, entityId: string, id: string, body: ScheduleRequest & { expectedVersion: number }, fetcher: Fetch = fetch) =>
  send<ScheduleDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the schedule');

export const scheduleStep = (token: string, entityId: string, id: string, step: 'approve' | 'cancel', body: { expectedVersion: number; reason?: string }, fetcher: Fetch = fetch) =>
  send<ScheduleDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/${step}`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) },
    step === 'approve' ? 'Unable to approve the schedule' : 'Unable to cancel the schedule');
