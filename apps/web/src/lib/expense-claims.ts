/**
 * Employee expense claims (API: expense-claims). A claim is prepared and submitted, approved (posted)
 * by someone else or sent back with a reason, then paid back to the employee from a cash or bank
 * account in the company's currency.
 */
import { readApiError } from './api-error';
import { parseAmount, amountString } from './amounts';
import { translate, type Locale } from './i18n';
import { problemIn, type Problem } from './form-problem';

export type ClaimStatus = 'DRAFT' | 'SUBMITTED' | 'REJECTED' | 'APPROVED' | 'PAID' | 'CANCELLED';
export const CLAIM_STATUSES: ClaimStatus[] = ['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'PAID', 'CANCELLED'];

type Person = { id: string; name: string | null } | null;

export type ClaimSummary = {
  id: string; number: string; employeeId: string; employeeName: string; claimDate: string; description: string; total: string; status: ClaimStatus;
  createdBy: string; lastEditedBy: string | null; editedByIds?: string[]; submittedBy: string | null;
  /** Receipts attached (older replies leave it out). */
  files?: number;
};
export type ClaimLine = {
  id: string; lineNumber: number; expenseDate: string; accountId: string; account: string; description: string; amount: string;
  projectId: string | null; project: string | null;
};
export type Claim = {
  id: string; number: string; employeeId: string; employeeNumber: string; employeeName: string; claimDate: string; description: string;
  payableAccountId: string; payableAccount: string; total: string; status: ClaimStatus; journalId: string | null; journalNumber: string | null;
  payment: { id: string; number: string; date: string; journalId: string | null; cashAccount: string } | null;
  /** How it was settled (older replies leave these out): the date, its journal, and the advances set against it. */
  paidDate?: string | null; settlementJournalId?: string | null; advanceApplied?: string; advances?: Array<{ id: string; number: string; amount: string }>;
  createdBy: Person; createdAt: string; lastEditedBy: Person; editedByIds?: string[]; submittedBy: Person; submittedAt: string | null;
  approvedBy: Person; approvedAt: string | null; rejectedBy: Person; rejectedAt: string | null; rejectionReason: string | null;
  cancelledBy: Person; cancelledAt: string | null; version: number; lines: ClaimLine[];
  files?: number;
};

type ChoiceAccount = { id: string; code: string; nameEn: string; nameAr: string | null };
export type ClaimChoices = {
  baseCurrency: string | null;
  employees: Array<{ id: string; number: string; name: string; nameAr: string | null }>;
  projects: Array<{ id: string; code: string | null; name: string }>;
  expenseAccounts: ChoiceAccount[]; payableAccounts: ChoiceAccount[];
  /** Asset accounts, for advances (older replies leave it out). */
  advanceAccounts?: ChoiceAccount[];
  cashAccounts: Array<{ id: string; code: string; name: string }>;
};

export type LineForm = { expenseDate: string; accountId: string; description: string; amount: string; projectId: string };
export type ClaimForm = { employeeId: string; claimDate: string; description: string; payableAccountId: string; lines: LineForm[] };
export type ClaimRequest = Omit<ClaimForm, 'lines'> & { lines: Array<Omit<LineForm, 'projectId'> & { projectId: string | null }> };
/** An open advance offered against the claim, and how much of it to use. */
export type PayAdvance = { advanceId: string; number: string; open: string; amount: string };
export type PayForm = { cashAccountId: string; date: string; paymentNumber: string; reference: string; advances: PayAdvance[] };

export const newLine = (date: string): LineForm => ({ expenseDate: date, accountId: '', description: '', amount: '', projectId: '' });

/** A new claim: today, and the claims payable account when there is only one. */
export const newClaimForm = (today: string, choices?: ClaimChoices | null): ClaimForm => ({
  employeeId: choices?.employees.length === 1 ? choices.employees[0]!.id : '', claimDate: today, description: '',
  payableAccountId: choices?.payableAccounts.length === 1 ? choices.payableAccounts[0]!.id : '', lines: [newLine(today)],
});

const plain = (amount: string) => (amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount);

export const claimForm = (c: Claim): ClaimForm => ({
  employeeId: c.employeeId, claimDate: c.claimDate, description: c.description, payableAccountId: c.payableAccountId,
  lines: c.lines.map((l) => ({ expenseDate: l.expenseDate, accountId: l.accountId, description: l.description, amount: plain(l.amount), projectId: l.projectId ?? '' })),
});

/** The lines' total as the form stands (lines without a readable amount count nothing). */
export function formTotal(form: ClaimForm): string {
  const minor = form.lines.reduce((sum, l) => {
    const v = parseAmount(l.amount);
    return v !== null && v > BigInt(0) ? sum + v : sum;
  }, BigInt(0));
  return amountString(minor);
}

/** What stops the form being saved (the API checks more), or null. */
export function claimFormProblem(form: ClaimForm, locale: Locale = 'en'): Problem | null {
  const T = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars);
  if (!form.employeeId) return problemIn('employee', T('ec.problem.employee'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.claimDate)) return problemIn('date', T('ec.problem.date'));
  if (!form.description.trim()) return problemIn('description', T('ec.problem.description'));
  if (!form.payableAccountId) return problemIn('payable', T('ec.problem.payable'));
  if (form.lines.length === 0) return { text: T('ec.problem.noLines') };
  for (const [i, l] of form.lines.entries()) {
    const n = i + 1;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.expenseDate)) return problemIn(`line-${n}-date`, T('ec.problem.lineDate', { n }));
    if (l.expenseDate > form.claimDate) return problemIn(`line-${n}-date`, T('ec.problem.lineAfter', { n }));
    if (!l.accountId) return problemIn(`line-${n}-account`, T('ec.problem.lineAccount', { n }));
    if (!l.description.trim()) return problemIn(`line-${n}-description`, T('ec.problem.lineDescription', { n }));
    const amount = parseAmount(l.amount);
    if (amount === null || amount <= BigInt(0)) return problemIn(`line-${n}-amount`, T('ec.problem.lineAmount', { n }));
  }
  return null;
}

export const claimRequest = (form: ClaimForm): ClaimRequest => ({
  ...form, description: form.description.trim(),
  lines: form.lines.map((l) => ({ expenseDate: l.expenseDate, accountId: l.accountId, description: l.description.trim(), amount: l.amount.trim(), projectId: l.projectId || null })),
});

export type ClaimAction = 'edit' | 'submit' | 'approve' | 'reject' | 'cancel' | 'pay';

/** Whether this person prepared, changed or submitted the claim, so someone else decides it. */
export function isOwnClaim(c: Pick<Claim, 'createdBy' | 'lastEditedBy' | 'submittedBy' | 'editedByIds'>, userId: string | null): boolean {
  return userId === null || [c.createdBy?.id, c.lastEditedBy?.id, c.submittedBy?.id, ...(c.editedByIds ?? [])].includes(userId);
}

/** What the person may do with the claim now; approving and sending back are for someone who neither prepared, changed nor submitted it. */
export function claimActions(c: Pick<Claim, 'status' | 'createdBy' | 'lastEditedBy' | 'submittedBy' | 'editedByIds'>, may: { create: boolean; approve: boolean; pay: boolean }, userId: string | null): ClaimAction[] {
  const actions: ClaimAction[] = [];
  const open = c.status === 'DRAFT' || c.status === 'REJECTED';
  if (open && may.create) actions.push('edit', 'submit');
  if (c.status === 'SUBMITTED' && may.approve && !isOwnClaim(c, userId)) actions.push('approve', 'reject');
  if (c.status === 'APPROVED' && may.pay) actions.push('pay');
  if (open && may.create) actions.push('cancel');
  return actions;
}

/** The employee's open advances, oldest first, each used up to what the claim still needs. */
export function suggestAdvances(open: Array<{ id: string; number: string; open: string }>, total: string): PayAdvance[] {
  let left = parseAmount(total) ?? BigInt(0);
  return open.map((a) => {
    const available = parseAmount(a.open) ?? BigInt(0);
    const use = available < left ? available : left;
    left -= use;
    return { advanceId: a.id, number: a.number, open: a.open, amount: use > BigInt(0) ? plain(amountString(use)) : '' };
  });
}

/** What the advances leave to pay in cash (scaled), from the claim's total. */
export function cashLeft(total: string, advances: PayAdvance[]): bigint {
  const used = advances.reduce((sum, a) => sum + (parseAmount(a.amount) ?? BigInt(0)), BigInt(0));
  return (parseAmount(total) ?? BigInt(0)) - used;
}

export function payFormProblem(form: PayForm, claim: Pick<Claim, 'claimDate' | 'total'>, locale: Locale = 'en', /** The company numbers employee cash left empty. */ numbered = false): Problem | null {
  const T = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return problemIn('pay-date', T('ec.problem.date'));
  if (form.date < claim.claimDate) return problemIn('pay-date', T('ec.problem.payEarly'));
  for (const a of form.advances) {
    const amount = parseAmount(a.amount);
    if (amount === null || amount < BigInt(0)) return problemIn(`advance-${a.number}`, T('ec.problem.advanceAmount', { number: a.number }));
    if (amount > (parseAmount(a.open) ?? BigInt(0))) return problemIn(`advance-${a.number}`, T('ec.problem.advanceOpen', { number: a.number }));
  }
  const left = cashLeft(claim.total, form.advances);
  if (left < BigInt(0)) return { text: T('ec.problem.advancesOver') };
  if (left > BigInt(0)) {
    if (!form.cashAccountId) return problemIn('cash', T('ec.problem.cash'));
    if (!form.paymentNumber.trim() && !numbered) return problemIn('pay-number', T('ec.problem.payNumber'));
  }
  return null;
}

/** The pay request: the advances used (not those left at nothing), and the cash part only when something is left to pay. */
export function payRequest(form: PayForm, claim: Pick<Claim, 'total' | 'version'>, idempotencyKey: string) {
  const advances = form.advances.filter((a) => (parseAmount(a.amount) ?? BigInt(0)) > BigInt(0)).map((a) => ({ advanceId: a.advanceId, amount: a.amount.trim() }));
  const cash = cashLeft(claim.total, form.advances) > BigInt(0);
  return {
    expectedVersion: claim.version, date: form.date, advances, idempotencyKey,
    ...(cash ? { cashAccountId: form.cashAccountId, paymentNumber: form.paymentNumber.trim(), ...(form.reference.trim() ? { reference: form.reference.trim() } : {}) } : {}),
  };
}

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/expense-claims`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}
const post = (token: string, body: unknown) => ({ method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });

/** Booked (approved or paid) claims dated from/to, with or without files: what the close checklist counts. */
export type ClaimRange = { booked?: true | undefined; from?: string | undefined; to?: string | undefined; files?: 'with' | 'without' | undefined };

const rangeQuery = (range: ClaimRange) => {
  const q = new globalThis.URLSearchParams();
  if (range.booked) q.set('booked', 'true');
  if (range.from) q.set('from', range.from);
  if (range.to) q.set('to', range.to);
  if (range.files) q.set('files', range.files);
  return q;
};

export const listClaims = async (token: string, entityId: string, status: ClaimStatus | '' = '', range: ClaimRange = {}, fetcher: Fetch = fetch) => {
  const q = rangeQuery(range);
  if (status) q.set('status', status);
  return (await send<{ claims: ClaimSummary[] }>(fetcher, `${base(entityId)}${q.size ? `?${q}` : ''}`, { headers: headers(token) }, 'Unable to load the expense claims')).claims;
};

/** The expense claims screen showing a range, for links from other screens (the close checklist). */
export const claimsHref = (range: ClaimRange) => { const q = rangeQuery(range); return `/ap/expense-claims${q.size ? `?${q}` : ''}`; };

/** The range an expense claims address asks for (what claimsHref wrote); anything not understood is left out. */
export function claimRangeFromAddress(search: string): ClaimRange {
  const p = new globalThis.URLSearchParams(search);
  const from = p.get('from'); const to = p.get('to'); const files = p.get('files');
  const day = /^\d{4}-\d{2}-\d{2}$/;
  return {
    ...(p.get('booked') === 'true' ? { booked: true as const } : {}),
    ...(from && day.test(from) ? { from } : {}),
    ...(to && day.test(to) ? { to } : {}),
    ...(files === 'with' || files === 'without' ? { files } : {}),
  };
}

export const claimChoices = (token: string, entityId: string, fetcher: Fetch = fetch) =>
  send<ClaimChoices>(fetcher, `${base(entityId)}/choices`, { headers: headers(token) }, 'Unable to load the claim form');

export const getClaim = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<Claim>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the expense claim');

export const createClaim = (token: string, entityId: string, body: ClaimRequest & { idempotencyKey: string }, fetcher: Fetch = fetch) =>
  send<Claim>(fetcher, base(entityId), post(token, body), 'Unable to save the expense claim');

export const updateClaim = (token: string, entityId: string, id: string, body: ClaimRequest & { expectedVersion: number }, fetcher: Fetch = fetch) =>
  send<Claim>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the expense claim');

export const claimStep = (
  token: string, entityId: string, id: string, step: 'submit' | 'approve' | 'reject' | 'cancel', body: { expectedVersion: number; reason?: string }, fetcher: Fetch = fetch,
) => send<Claim>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/${step}`, post(token, body), 'Unable to change the expense claim');

export const payClaim = (
  token: string, entityId: string, id: string, body: ReturnType<typeof payRequest>,
  fetcher: Fetch = fetch,
) => send<Claim>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/pay`, post(token, body), 'Unable to pay the expense claim');
