/**
 * Employee advances (API: employee-advances): money given to an employee before they spend it,
 * approved by someone else, paid out of a cash or bank account, then set against their expense
 * claims when those are paid (lib/expense-claims.ts); what the employee did not spend comes back in cash.
 * An instalment, agreed on the draft, is what payroll runs propose to take out of each pay (lib/payroll.ts).
 */
import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

export type AdvanceStatus = 'DRAFT' | 'APPROVED' | 'PAID' | 'SETTLED' | 'CANCELLED';
export const ADVANCE_STATUSES: AdvanceStatus[] = ['DRAFT', 'APPROVED', 'PAID', 'SETTLED', 'CANCELLED'];

type Person = { id: string; name: string | null } | null;

export type AdvanceSummary = {
  id: string; number: string; employeeId: string; employeeName: string; advanceDate: string; description: string;
  amount: string; settled: string; returned: string; open: string; status: AdvanceStatus; createdBy: string; lastEditedBy: string | null; editedByIds?: string[];
  /** How much comes out of each pay; null when none was agreed. */
  instalment?: string | null;
};
export type Advance = Omit<AdvanceSummary, 'createdBy' | 'lastEditedBy'> & {
  employeeNumber: string; advanceAccountId: string; advanceAccount: string;
  payment: { id: string; number: string; date: string; journalId: string | null; cashAccount: string } | null;
  claims: Array<{ id: string; number: string; amount: string }>;
  /** Cash handed back (cashAccount), or taken from pay on a payroll run (payrollRunId). */
  returns: Array<{ id: string; number: string; date: string; amount: string; journalId: string | null; cashAccount: string | null; payrollRunId?: string | null }>;
  createdBy: Person; createdAt: string; lastEditedBy: Person; approvedBy: Person; approvedAt: string | null;
  cancelledBy: Person; cancelledAt: string | null; version: number;
};

export type AdvanceForm = { employeeId: string; advanceDate: string; description: string; advanceAccountId: string; amount: string; instalment: string };

export const newAdvanceForm = (today: string, advanceAccounts: Array<{ id: string }> = []): AdvanceForm => ({
  employeeId: '', advanceDate: today, description: '', advanceAccountId: advanceAccounts.length === 1 ? advanceAccounts[0]!.id : '', amount: '', instalment: '',
});

const plain = (amount: string) => (amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount);

export const advanceForm = (a: Advance): AdvanceForm => ({
  employeeId: a.employeeId, advanceDate: a.advanceDate, description: a.description, advanceAccountId: a.advanceAccountId,
  amount: plain(a.amount), instalment: a.instalment ? plain(a.instalment) : '',
});

export function advanceFormProblem(form: AdvanceForm, locale: Locale = 'en'): Problem | null {
  const T = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  if (!form.employeeId) return problemIn('employee', T('ec.problem.employee'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.advanceDate)) return problemIn('date', T('ec.problem.date'));
  if (!form.description.trim()) return problemIn('description', T('adv.problem.description'));
  if (!form.advanceAccountId) return problemIn('account', T('adv.problem.account'));
  const amount = parseAmount(form.amount);
  if (amount === null || amount <= BigInt(0)) return problemIn('amount', T('adv.problem.amount'));
  if (form.instalment.trim()) {
    const instalment = parseAmount(form.instalment);
    if (instalment === null || instalment <= BigInt(0) || instalment > amount) return problemIn('instalment', T('adv.problem.instalment'));
  }
  return null;
}

export type AdvanceRequest = Omit<AdvanceForm, 'instalment'> & { instalment: string | null };

export const advanceRequest = (form: AdvanceForm): AdvanceRequest => ({
  ...form, description: form.description.trim(), amount: form.amount.trim(), instalment: form.instalment.trim() || null,
});

export type AdvanceAction = 'edit' | 'approve' | 'pay' | 'return' | 'cancel';

/** Whether this person prepared or changed the advance, so someone else approves it. */
export function isOwnAdvance(a: Pick<Advance, 'createdBy' | 'lastEditedBy' | 'editedByIds'>, userId: string | null): boolean {
  return userId === null || [a.createdBy?.id, a.lastEditedBy?.id, ...(a.editedByIds ?? [])].includes(userId);
}

/** What the person may do with the advance now; approving is for someone who neither prepared nor changed it. */
export function advanceActions(a: Pick<Advance, 'status' | 'createdBy' | 'lastEditedBy' | 'editedByIds'>, may: { create: boolean; approve: boolean; pay: boolean }, userId: string | null): AdvanceAction[] {
  const actions: AdvanceAction[] = [];
  if (a.status === 'DRAFT' && may.create) actions.push('edit');
  if (a.status === 'DRAFT' && may.approve && !isOwnAdvance(a, userId)) actions.push('approve');
  if (a.status === 'APPROVED' && may.pay) actions.push('pay');
  if (a.status === 'PAID' && may.pay) actions.push('return');
  if ((a.status === 'DRAFT' || a.status === 'APPROVED') && may.create) actions.push('cancel');
  return actions;
}

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/employee-advances`;
async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}
const post = (token: string, body: unknown) => ({ method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });

/** Advances, newest first; `open` keeps those paid and not fully used, for one employee when given. */
export const listAdvances = async (token: string, entityId: string, filter: { employeeId?: string; open?: boolean } = {}, fetcher: Fetch = fetch) => {
  const query = new globalThis.URLSearchParams();
  if (filter.employeeId) query.set('employeeId', filter.employeeId);
  if (filter.open) query.set('open', 'true');
  const qs = query.toString();
  return (await send<{ advances: AdvanceSummary[] }>(fetcher, `${base(entityId)}${qs ? `?${qs}` : ''}`, { headers: headers(token) }, 'Unable to load the advances')).advances;
};

export const getAdvance = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<Advance>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the advance');

export const createAdvance = (token: string, entityId: string, body: AdvanceRequest & { idempotencyKey: string }, fetcher: Fetch = fetch) =>
  send<Advance>(fetcher, base(entityId), post(token, body), 'Unable to save the advance');

export const updateAdvance = (token: string, entityId: string, id: string, body: AdvanceRequest & { expectedVersion: number }, fetcher: Fetch = fetch) =>
  send<Advance>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the advance');

export const advanceStep = (token: string, entityId: string, id: string, step: 'approve' | 'cancel', body: { expectedVersion: number }, fetcher: Fetch = fetch) =>
  send<Advance>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/${step}`, post(token, body), 'Unable to change the advance');

export const payAdvance = (
  token: string, entityId: string, id: string, body: { expectedVersion: number; cashAccountId: string; date: string; paymentNumber: string; reference?: string; idempotencyKey: string },
  fetcher: Fetch = fetch,
) => send<Advance>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/pay`, post(token, body), 'Unable to pay the advance');

/** Records cash the employee handed back from a paid advance. */
export const returnAdvance = (
  token: string, entityId: string, id: string,
  body: { expectedVersion: number; cashAccountId: string; date: string; receiptNumber: string; amount: string; reference?: string; idempotencyKey: string },
  fetcher: Fetch = fetch,
) => send<Advance>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/return`, post(token, body), 'Unable to record the money handed back');
