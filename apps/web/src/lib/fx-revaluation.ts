/**
 * Period-end FX revaluation of a legal entity (API: /api/v1/entities/:entityId/fx-revaluation-*).
 * Nothing is revalued until an approved policy is recorded: there is no default.
 */

import { translate, type Locale } from './i18n';
import { ApiError, apiErrorOf, readApiError } from './api-error';
import { periodLabel as periodName, type Period } from './periods';
import { problemIn, type Problem } from './form-problem';

export { formatAmount } from './amounts';

export const RATE_TYPES = ['CLOSING', 'SPOT', 'AVERAGE', 'AGREED', 'HISTORICAL'] as const;
export type RateType = (typeof RATE_TYPES)[number];

/** Only these account types are revalued; the gain and loss accounts can be of any type. */
export const REVALUABLE_ACCOUNT_TYPES = ['ASSET', 'LIABILITY'] as const;

/** Periods a revaluation journal can still be posted to. */
export const REVALUABLE_PERIOD_STATES: readonly string[] = ['OPEN', 'SOFT_CLOSE'];

export type PolicyInput = {
  rateType: RateType;
  rateSource: string | null;
  officialRatesOnly: boolean;
  unrealizedGainAccountId: string;
  unrealizedLossAccountId: string;
  accountIds: string[];
  approvalReference: string;
};

export type Policy = PolicyInput & { updatedBy: string; updatedAt: string };

export type RunLine = {
  accountId: string;
  currency: string;
  balanceTxn: string;
  carryingFunc: string;
  exchangeRateId: string;
  rate: string;
  revaluedFunc: string;
  difference: string;
};

export type Run = {
  id: string;
  periodId: string;
  revaluationDate: string;
  journalId: string | null;
  journalStatus: string | null;
  rateType: string;
  rateSource: string | null;
  officialRatesOnly: boolean;
  approvalReference: string;
  totalGain: string;
  totalLoss: string;
  createdBy: string;
  /** Who ran it, by name (older APIs leave these out). */
  createdByName?: string | null;
  createdAt: string;
  journalNumber?: string | null;
  lines: RunLine[];
};

export type Account = {
  id: string; code: string; nameEn: string; nameAr?: string; accountType: string; isActive: boolean;
  /** What decides whether a journal may post to it; absent from older test fixtures. */
  blockedForPosting?: boolean; activeFrom?: string; activeTo?: string | null;
};

/**
 * Whether journals may post to the account on the date (YYYY-MM-DD): active, not blocked, and
 * the date within its active dates. Without a date, only the date checks are skipped.
 */
export function canTakePostings(account: Account, onDate?: string): boolean {
  if (!account.isActive || account.blockedForPosting) return false;
  if (!onDate) return true;
  const day = onDate.slice(0, 10);
  if (account.activeFrom && day < account.activeFrom.slice(0, 10)) return false;
  if (account.activeTo && day > account.activeTo.slice(0, 10)) return false;
  return true;
}

/**
 * The accounts a posting form may offer on the date. The account already chosen stays in the
 * list even if it can no longer take postings, so a saved form never quietly shows another
 * account; saving then says why it is refused.
 */
export function postableAccounts<A extends Account>(accounts: A[], onDate?: string, keepId?: string | null): A[] {
  return accounts.filter((a) => canTakePostings(a, onDate) || (Boolean(keepId) && a.id === keepId));
}

/** What a run request did: drafted a journal (or returned the one already drafted for the key), or found nothing to do. */
export type RunOutcome = { kind: 'run'; run: Run; created: boolean } | { kind: 'nothing'; message: string };

/** The run was refused because rates are missing: lists the currencies (and dates) without one. */
export class MissingRatesError extends ApiError {
  constructor(message: string, readonly missingRates: string[], code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
    this.name = 'MissingRatesError';
  }
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string): Promise<ApiError> {
  const body = await response.clone().json().catch(() => null);
  if (Array.isArray(body?.missingRates)) {
    const message = body?.issues?.[0]?.message ?? body?.error;
    const known = apiErrorOf(body, typeof message === 'string' ? message : fallback);
    return new MissingRatesError(known.message, body.missingRates, known.code, known.details);
  }
  return readApiError(response, fallback);
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;

/** The entity's approved policy, or null when none is recorded yet. */
export async function getPolicy(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Policy | null> {
  const response = await fetcher(`${base(entityId)}/fx-revaluation-policy`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'Unable to load the FX revaluation policy');
  return response.json();
}

/** Records the approved policy, replacing the previous one. */
export async function savePolicy(token: string, entityId: string, input: PolicyInput, fetcher: Fetch = fetch): Promise<Policy> {
  const response = await fetcher(`${base(entityId)}/fx-revaluation-policy`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the FX revaluation policy');
  return response.json();
}

export async function listRuns(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Run[]> {
  const response = await fetcher(`${base(entityId)}/fx-revaluation-runs`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the revaluation runs');
  return (await response.json()).runs;
}

/** One run, for its printable working paper. */
export async function getRun(token: string, entityId: string, runId: string, fetcher: Fetch = fetch): Promise<Run> {
  const response = await fetcher(`${base(entityId)}/fx-revaluation-runs/${encodeURIComponent(runId)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the revaluation run');
  return response.json();
}

/**
 * Revalues the entity's foreign-currency balances at the end of the period: drafts a journal
 * for approval. Sending the same key again returns the same run instead of a second one.
 * Throws MissingRatesError when a currency has no rate on or before the period end.
 */
export async function runRevaluation(
  token: string, entityId: string, periodId: string, idempotencyKey: string, fetcher: Fetch = fetch
): Promise<RunOutcome> {
  const response = await fetcher(`${base(entityId)}/fx-revaluation-runs`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ periodId, idempotencyKey }),
  });
  if (!response.ok) throw await failure(response, 'Unable to run the revaluation');
  const body: { run: Run | null; message?: string } = await response.json();
  if (!body.run) return { kind: 'nothing', message: body.message ?? 'Nothing to revalue' };
  return { kind: 'run', run: body.run, created: response.status === 201 };
}

/** The entity's active accounts of every type, by code. */
export async function listAccounts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Account[]> {
  const accounts = new Map<string, Account>();
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`${base(entityId)}/accounts${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the accounts');
    const page: { accounts: Account[]; nextCursor: string | null } = await response.json();
    for (const account of page.accounts) accounts.set(account.id, account);
    cursor = page.nextCursor;
  } while (cursor);
  return [...accounts.values()].filter((a) => a.isActive).sort((a, b) => a.code.localeCompare(b.code));
}

/** The accounts a policy can revalue: assets and liabilities. */
export function revaluableAccounts(accounts: Account[]): Account[] {
  return accounts.filter((a) => (REVALUABLE_ACCOUNT_TYPES as readonly string[]).includes(a.accountType));
}

/** The policy form as typed: the rate source is free text, blank for any source. */
export type PolicyForm = Omit<PolicyInput, 'rateSource'> & { rateSource: string };

export function policyForm(policy: Policy | null): PolicyForm {
  return {
    rateType: policy?.rateType ?? 'CLOSING',
    rateSource: policy?.rateSource ?? '',
    officialRatesOnly: policy?.officialRatesOnly ?? true,
    unrealizedGainAccountId: policy?.unrealizedGainAccountId ?? '',
    unrealizedLossAccountId: policy?.unrealizedLossAccountId ?? '',
    accountIds: policy?.accountIds ?? [],
    approvalReference: '',
  };
}

/** What stops the form from being saved, or null. */
export function policyProblem(form: PolicyForm, locale: Locale = 'en'): Problem | null {
  if (!form.unrealizedGainAccountId) return problemIn('gain', translate(locale, 'fx.pv.gain'));
  if (!form.unrealizedLossAccountId) return problemIn('loss', translate(locale, 'fx.pv.loss'));
  if (form.accountIds.includes(form.unrealizedGainAccountId) || form.accountIds.includes(form.unrealizedLossAccountId)) {
    return problemIn(form.accountIds.includes(form.unrealizedGainAccountId) ? 'gain' : 'loss', translate(locale, 'fx.pv.overlap'));
  }
  if (form.rateSource.trim().length > 50) return problemIn('rate-source', translate(locale, 'fx.pv.source'));
  const reference = form.approvalReference.trim();
  if (reference.length < 3) return problemIn('approval', translate(locale, 'fx.pv.refShort'));
  if (reference.length > 500) return problemIn('approval', translate(locale, 'fx.pv.refLong'));
  return null;
}

/** A rate type's name, such as "Closing rate". */
export function rateTypeLabel(type: string, locale: Locale = 'en'): string {
  return (RATE_TYPES as readonly string[]).includes(type) ? translate(locale, `fx.rate.${type as RateType}`) : type;
}

export function policyInput(form: PolicyForm): PolicyInput {
  return { ...form, rateSource: form.rateSource.trim() || null, approvalReference: form.approvalReference.trim() };
}

/** The periods a run can be posted to (open or soft-closed), latest first. */
export function revaluablePeriods(periods: Period[]): Period[] {
  return periods.filter((p) => REVALUABLE_PERIOD_STATES.includes(p.state)).sort((a, b) => b.endDate.localeCompare(a.endDate));
}

/** The period to offer first: the oldest one that has ended (as the nightly job does), else the latest. */
export function suggestPeriod(periods: Period[], today: string): string {
  const open = revaluablePeriods(periods);
  const ended = open.filter((p) => p.endDate < today);
  return (ended.at(-1) ?? open[0])?.id ?? '';
}

export function periodLabel(period: Period, locale: Locale = 'en'): string {
  return translate(locale, 'fx.periodOf', { name: periodName(period, locale), year: period.fiscalYear, date: period.endDate });
}

const JOURNAL_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED', 'CANCELLED', 'REVERSED'] as const;

export function describeJournalStatus(status: string | null, locale: Locale = 'en'): string {
  if (!status) return translate(locale, 'fx.js.none');
  return (JOURNAL_STATUSES as readonly string[]).includes(status)
    ? translate(locale, `fx.js.${status as (typeof JOURNAL_STATUSES)[number]}`)
    : status;
}

/** An account's code and name, the name in Arabic when the chart has one. */
export function accountName(account: Account, locale: Locale = 'en'): string {
  return `${account.code} ${locale === 'ar' && account.nameAr ? account.nameAr : account.nameEn}`;
}

export function accountLabel(accounts: Account[], id: string, locale: Locale = 'en'): string {
  const account = accounts.find((a) => a.id === id);
  // Someone who may not read the chart has no names: say so, not the record's id.
  return account ? accountName(account, locale) : translate(locale, 'acc.notShown');
}

// ---------- Realized FX ----------
//
// When a receipt or payment settles an invoice at another rate than the
// invoice's, the difference is a realized gain or loss, posted to these
// accounts. Arithmetic, not a policy: no approval reference.

export type RealizedAccountsInput = { gainAccountId: string; lossAccountId: string };
export type RealizedAccounts = RealizedAccountsInput & { updatedBy: string; updatedAt: string };

export const PROFIT_AND_LOSS_TYPES = ['REVENUE', 'EXPENSE'] as const;

/** The entity's realized FX accounts, or null when none are set yet. */
export async function getRealizedAccounts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<RealizedAccounts | null> {
  const response = await fetcher(`${base(entityId)}/fx-realized-accounts`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'Unable to load the realized FX accounts');
  return response.json();
}

export async function saveRealizedAccounts(token: string, entityId: string, input: RealizedAccountsInput, fetcher: Fetch = fetch): Promise<RealizedAccounts> {
  const response = await fetcher(`${base(entityId)}/fx-realized-accounts`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Unable to save the realized FX accounts');
  return response.json();
}

/** The accounts a realized gain or loss can go to: active revenue and expense accounts. */
export function profitAndLossAccounts(accounts: Account[]): Account[] {
  return accounts.filter((a) => a.isActive && (PROFIT_AND_LOSS_TYPES as readonly string[]).includes(a.accountType));
}

export function realizedProblem(form: RealizedAccountsInput, locale: Locale = 'en'): Problem | null {
  if (!form.gainAccountId) return problemIn('gain', translate(locale, 'fx.rv.gain'));
  if (!form.lossAccountId) return problemIn('loss', translate(locale, 'fx.rv.loss'));
  return null;
}
