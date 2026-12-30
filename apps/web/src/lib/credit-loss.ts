import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import { canTakePostings, type Account } from './fx-revaluation';

/**
 * The allowance for expected credit losses on receivables (IFRS 9 simplified
 * approach): runs as of a date, each with a loss rate per age of receivable,
 * posting the change in the allowance (API: /entities/:id/credit-loss-runs).
 */

export const LOSS_AGES = ['current', 'days1to30', 'days31to60', 'days61to90', 'over90'] as const;
export type LossAge = (typeof LOSS_AGES)[number];
export type ByAge = Record<LossAge, string>;

type RunAccount = { id: string; code: string; name: string; nameAr: string | null };
export type CreditLossRun = {
  id: string | null;
  asOfDate: string;
  allowanceAccount: RunAccount;
  expenseAccount: RunAccount;
  rates: ByAge;
  open: ByAge;
  allowance: ByAge;
  requiredAllowance: string;
  previousAllowance: string;
  adjustment: string;
  note: string | null;
  journalId: string | null;
  journalNumber: string | null;
  createdAt: string | null;
  createdBy: string | null;
};

export type CreditLossForm = { asOfDate: string; rates: ByAge; allowanceAccountId: string; expenseAccountId: string; note: string };
export type CreditLossProblem = 'date' | 'rate' | 'allowance' | 'expense' | 'same';

/** A blank form; the rates and accounts of the last run when there is one (never invented rates). */
export function creditLossForm(asOfDate: string, last: CreditLossRun | null): CreditLossForm {
  const rates = Object.fromEntries(LOSS_AGES.map((a) => [a, last ? trimmed(last.rates[a]) : ''])) as ByAge;
  return { asOfDate, rates, allowanceAccountId: last?.allowanceAccount.id ?? '', expenseAccountId: last?.expenseAccount.id ?? '', note: '' };
}

/** 5.0000 -> 5, 2.5000 -> 2.5. */
function trimmed(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

/** A loss rate as typed: 0 to 100, up to 4 decimals. */
export const percentage = (value: string) => /^\d{1,3}(\.\d{1,4})?$/.test(value.trim()) && Number(value) <= 100;

/** The request to send, or the first thing missing or wrong. */
export function creditLossRequest(form: CreditLossForm, idempotencyKey: string, dryRun: boolean):
  { body: Record<string, unknown> } | { problem: CreditLossProblem } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.asOfDate)) return { problem: 'date' };
  if (LOSS_AGES.some((a) => !percentage(form.rates[a]))) return { problem: 'rate' };
  if (!form.allowanceAccountId) return { problem: 'allowance' };
  if (!form.expenseAccountId) return { problem: 'expense' };
  if (form.allowanceAccountId === form.expenseAccountId) return { problem: 'same' };
  return {
    body: {
      asOfDate: form.asOfDate,
      rates: Object.fromEntries(LOSS_AGES.map((a) => [a, form.rates[a].trim()])),
      allowanceAccountId: form.allowanceAccountId,
      expenseAccountId: form.expenseAccountId,
      ...(form.note.trim() ? { note: form.note.trim() } : {}),
      idempotencyKey,
      ...(dryRun ? { dryRun: true } : {}),
    },
  };
}

type AccountChoice = Account & { isControlAccount?: boolean };

/** Accounts the allowance may go to: asset accounts that are not control accounts, open for posting on the date. */
export function allowanceAccounts<A extends AccountChoice>(accounts: A[], onDate: string, keepId?: string): A[] {
  return accounts.filter((a) => (a.accountType === 'ASSET' && !a.isControlAccount && canTakePostings(a, onDate)) || (Boolean(keepId) && a.id === keepId));
}

/** Accounts credit losses may go to: expense accounts open for posting on the date. */
export function expenseAccounts<A extends AccountChoice>(accounts: A[], onDate: string, keepId?: string): A[] {
  return accounts.filter((a) => (a.accountType === 'EXPENSE' && canTakePostings(a, onDate)) || (Boolean(keepId) && a.id === keepId));
}

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/credit-loss-runs`;
const headers = (token: string | null, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

export async function listCreditLossRuns(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<CreditLossRun[]> {
  const response = await fetcher(base(entityId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the credit loss allowance');
  return ((await response.json()) as { runs: CreditLossRun[] }).runs;
}

/** Works the figures out (dryRun) or posts the run. */
export async function runCreditLoss(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<CreditLossRun> {
  const response = await fetcher(base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, body['dryRun'] ? 'Unable to work out the allowance' : 'Unable to set the allowance');
  return (await response.json()) as CreditLossRun;
}

// ---------- Writing off a bad debt (POST /entities/:id/ar-invoices/:invoiceId/write-off) ----------

export type WriteOffForm = { writeOffDate: string; amount: string; accountId: string; reason: string };
export type WriteOffProblem = 'date' | 'amount' | 'tooMuch' | 'account' | 'reason';

/** What the invoice has open, against the allowance the last run used (when there is one). */
export function writeOffForm(today: string, open: string, lastRun: CreditLossRun | null): WriteOffForm {
  return { writeOffDate: today, amount: open, accountId: lastRun?.allowanceAccount.id ?? '', reason: '' };
}

/** The request, or the first thing wrong. Never more than the invoice has open, never before the invoice. */
export function writeOffRequest(form: WriteOffForm, invoice: { invoiceDate: string; open: string }, idempotencyKey: string):
  { body: Record<string, unknown> } | { problem: WriteOffProblem } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.writeOffDate) || form.writeOffDate < invoice.invoiceDate) return { problem: 'date' };
  const amount = form.amount.trim();
  const scaled = /^\d+(\.\d{1,4})?$/.test(amount) ? parseAmount(amount) : null;
  if (scaled === null || scaled <= BigInt(0)) return { problem: 'amount' };
  if (scaled > (parseAmount(invoice.open) ?? BigInt(0))) return { problem: 'tooMuch' };
  if (!form.accountId) return { problem: 'account' };
  if (!form.reason.trim()) return { problem: 'reason' };
  return { body: { writeOffDate: form.writeOffDate, amount, accountId: form.accountId, reason: form.reason.trim(), idempotencyKey } };
}

/** Accounts a bad debt may be written off to: the allowance (asset, not a control account) or an expense account. */
export function writeOffAccounts<A extends AccountChoice>(accounts: A[], onDate: string, keepId?: string): A[] {
  const allowance = new Set(allowanceAccounts(accounts, onDate, keepId).map((a) => a.id));
  const expense = new Set(expenseAccounts(accounts, onDate, keepId).map((a) => a.id));
  return accounts.filter((a) => allowance.has(a.id) || expense.has(a.id));
}

/** Drafts the write-off (a customer credit note marked write-off); someone else posts it. */
export async function createWriteOff(token: string | null, entityId: string, invoiceId: string, body: Record<string, unknown>, fetcher: Fetch = fetch):
  Promise<{ id: string; creditNumber: string; status: string }> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/ar-invoices/${encodeURIComponent(invoiceId)}/write-off`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to write off the invoice');
  return (await response.json()) as { id: string; creditNumber: string; status: string };
}
