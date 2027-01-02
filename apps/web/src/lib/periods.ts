/** Accounting periods of a legal entity (API: /api/v1/entities/:entityId/periods, /api/v1/periods/:id/...). */

import { ApiError, apiErrorOf } from './api-error';
import { MESSAGES, translate, type Locale, type MessageKey } from './i18n';

export type PeriodState = 'FUTURE' | 'OPEN' | 'SOFT_CLOSE' | 'CLOSED' | 'LOCKED';

export type PendingJournals = { draft: number; submitted: number; approved: number };

export type Period = {
  id: string;
  periodNumber: number;
  name: string | null;
  startDate: string;
  endDate: string;
  state: PeriodState;
  fiscalYear: number;
  calendarName: string;
  closedAt: string | null;
  lockedAt: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
  pendingJournals: PendingJournals;
};

/** What a period offers. 'reopen' asks for approval (lib/reopen-requests.ts); the rest change the state at once. */
export type PeriodAction = 'open' | 'soft-close' | 'close' | 'lock' | 'reopen';
export type TransitionAction = Exclude<PeriodAction, 'reopen'>;

/**
 * An API refusal. A refused close carries why: remainingSteps (the close checklist
 * is not complete) or pendingJournals (journals are not posted). A refused lock may
 * carry unlockedEarlierPeriods (periods lock in date order).
 */
export class PeriodError extends ApiError {
  constructor(
    message: string,
    override readonly status: number,
    readonly pendingJournals?: PendingJournals,
    readonly remainingSteps?: string[],
    readonly unlockedEarlierPeriods?: string[],
    code?: string,
    details: Record<string, string | number> = {},
  ) {
    super(message, code, details);
    this.name = 'PeriodError';
  }
}

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string): Promise<PeriodError> {
  let body: {
    error?: unknown; pendingJournals?: PendingJournals; remainingSteps?: string[]; unlockedEarlierPeriods?: string[]; issues?: { message: string }[];
  } | null = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: use the fallback.
  }
  const message = body?.issues?.[0]?.message ?? (typeof body?.error === 'string' ? body.error : fallback);
  const coded = apiErrorOf(body as { code?: unknown; details?: unknown } | null, message);
  return new PeriodError(message, response.status, body?.pendingJournals, body?.remainingSteps, body?.unlockedEarlierPeriods, coded.code, coded.details);
}

export async function listPeriods(token: string, entityId: string, fetcher: Fetch = fetch): Promise<Period[]> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/periods`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load periods');
  return (await response.json()).periods;
}

/** Opens, soft-closes, closes (with `force`) or locks a period. Returns the updated period. */
export async function periodAction(
  token: string,
  id: string,
  action: TransitionAction,
  options: { force?: boolean } = {},
  fetcher: Fetch = fetch
): Promise<Period> {
  const body = action === 'close' ? { force: options.force ?? false } : undefined;
  const response = await fetcher(`/api/v1/periods/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    headers: headers(token, body !== undefined),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await failure(response, 'Unable to update the period');
  return response.json();
}

/** The actions a period's state allows, in the order they are offered. */
export function actionsFor(state: PeriodState): PeriodAction[] {
  switch (state) {
    case 'FUTURE': return ['open'];
    case 'OPEN': return ['soft-close', 'close'];
    case 'SOFT_CLOSE': return ['close', 'reopen'];
    case 'CLOSED': return ['lock', 'reopen'];
    case 'LOCKED': return ['reopen'];
    default: return [];
  }
}

export const ACTION_LABELS: Record<PeriodAction, string> = {
  open: 'Open',
  'soft-close': 'Soft close',
  close: 'Close',
  lock: 'Lock',
  reopen: 'Request reopening',
};

export const STATE_LABELS: Record<PeriodState, string> = {
  FUTURE: 'Future',
  OPEN: 'Open',
  SOFT_CLOSE: 'Soft closed',
  CLOSED: 'Closed',
  LOCKED: 'Locked',
};

/**
 * A period's name: its own, or "Period N". In Arabic a name that is just the month
 * and year of its start (as the API names them) shows the Levantine month name.
 */
export function periodLabel(period: Pick<Period, 'name' | 'periodNumber'> & { startDate?: string }, locale: Locale = 'en'): string {
  if (!period.name) return translate(locale, 'per.periodN', { n: period.periodNumber });
  if (locale !== 'en' && period.startDate) {
    const start = new Date(`${period.startDate}T00:00:00Z`);
    const month = (tag: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(start);
    if (!Number.isNaN(start.getTime()) && month('en-US') === period.name) return month('ar-LB-u-nu-latn');
  }
  return period.name;
}

/** A period with its fiscal year, for messages: "Period 3 2026"; a name that already has the year keeps it once. */
export function periodTitle(period: Pick<Period, 'name' | 'periodNumber' | 'fiscalYear'> & { startDate?: string }, locale: Locale = 'en'): string {
  const label = periodLabel(period, locale);
  return label.includes(String(period.fiscalYear)) ? label : `${label} ${period.fiscalYear}`;
}

/** A period action's button text in the locale. */
export const actionLabel = (action: PeriodAction, locale: Locale = 'en') =>
  (locale === 'en' ? ACTION_LABELS[action] : translate(locale, `per.action.${action}`));

/** A period state's name in the locale; an unknown state as it is. */
export function stateLabel(state: string, locale: Locale = 'en'): string {
  if (!Object.hasOwn(STATE_LABELS, state)) return state;
  return locale === 'en' ? STATE_LABELS[state as PeriodState] : translate(locale, `state.${state as PeriodState}`);
}

export function unposted(pending: PendingJournals): number {
  return pending.draft + pending.submitted + pending.approved;
}

/** "2 drafts, 1 awaiting approval", or "" when every journal is posted. */
export function describePending(pending: PendingJournals, locale: Locale = 'en'): string {
  return [
    pending.draft ? translate(locale, pending.draft === 1 ? 'per.pending.draft' : 'per.pending.drafts', { n: pending.draft }) : '',
    pending.submitted ? translate(locale, 'per.pending.submitted', { n: pending.submitted }) : '',
    pending.approved ? translate(locale, 'per.pending.approved', { n: pending.approved }) : '',
  ].filter(Boolean).join(translate(locale, 'per.sep'));
}

/**
 * Why locking this closed period would be refused, or null: periods lock in date
 * order (every earlier period of the entity locked first), and not while a reopen
 * request is pending. The server checks the same.
 */
export function lockBlocker(period: Period, all: Period[], reopenRequested: boolean, locale: Locale = 'en'): string | null {
  if (period.state !== 'CLOSED') return translate(locale, 'per.lock.notClosed', { state: stateLabel(period.state, locale).toLowerCase() });
  const earlier = all
    .filter((p) => p.startDate < period.startDate && p.state !== 'LOCKED')
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (earlier.length > 0) {
    const first = earlier[0]!;
    const others = earlier.length - 1;
    return translate(locale, 'per.lock.order', {
      period: periodTitle(first, locale),
      state: stateLabel(first.state, locale).toLowerCase(),
      others: others > 0 ? translate(locale, others === 1 ? 'per.lock.other' : 'per.lock.others', { n: others }) : '',
    });
  }
  if (reopenRequested) return translate(locale, 'per.lock.pendingRequest');
  return null;
}

/** Ended (before today, YYYY-MM-DD) and still taking postings: it should be closed. */
export function isOverdue(period: Pick<Period, 'endDate' | 'state'>, today: string): boolean {
  return period.endDate < today && (period.state === 'OPEN' || period.state === 'SOFT_CLOSE');
}

/** Periods by fiscal year, newest year first; periods within a year in date order. */
export function groupByYear(periods: Period[]): { year: number; periods: Period[] }[] {
  const years = new Map<number, Period[]>();
  for (const period of periods) {
    const list = years.get(period.fiscalYear) ?? [];
    list.push(period);
    years.set(period.fiscalYear, list);
  }
  return [...years.entries()]
    .sort(([a], [b]) => b - a)
    .map(([year, list]) => ({ year, periods: [...list].sort((a, b) => a.startDate.localeCompare(b.startDate)) }));
}

/** Today as YYYY-MM-DD in the browser's time zone. */
export function localToday(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export type StepStatus = 'PENDING' | 'DONE' | 'NOT_APPLICABLE';

export type ChecklistStep = {
  number: number;
  code: string;
  kind: 'MANUAL' | 'AUTOMATIC';
  title: string;
  description: string;
  status: StepStatus;
  note: string | null;
  /** Who signed it off: their name (older APIs leave it out) and email. */
  completedBy: { id: string; email: string | null; name?: string | null } | null;
  completedAt: string | null;
  /** Bank reconciliation only: each active bank account and its latest statement in the period. */
  bankAccounts?: Array<{
    accountId: string; code: string; name: string; statementId: string | null; statementDate: string | null;
    unmatchedLines: number; difference: string | null; reconciled: boolean;
    /** Files attached to that statement; 0 when none (or no statement). */
    files: number;
  }>;
  /** FX revaluation only: foreign currencies held on revalued accounts (no policy yet: on customer, supplier, bank and cash accounts), and the period's latest run. */
  fx?: {
    hasPolicy: boolean; currencies: string[]; pending: boolean; settled: boolean;
    run: { journalNumber: string | null; journalStatus: string | null; totalGain: string; totalLoss: string; revaluationDate: string } | null;
  };
  /** Trial balance review only: the ledger's totals at the period end, unposted journals, unusual balances. */
  trialBalance?: {
    debits: string; credits: string; balanced: boolean;
    pendingJournals: { draft: number; submitted: number; approved: number };
    unusual: Array<{ code: string; nameEn: string; nameAr: string; side: 'DEBIT' | 'CREDIT'; amount: string }>;
    unusualCount: number;
    /** Manual journals posted in the period with no attached file, and the period's dates to list them (older APIs leave it out). */
    manualWithoutFiles?: { count: number; from: string; to: string };
    /** Supplier invoices booked in the period (the dates above) with no attached file. */
    supplierInvoicesWithoutFiles?: { count: number };
    /** Expense claims booked in the period with no receipt attached. */
    claimsWithoutFiles?: { count: number };
  };
  /** Financial statement preview only: the balance sheet at the period end, the period's profit, accounts not placed yet. */
  statements?: {
    assets: number; liabilitiesAndEquity: number; difference: number; balanced: boolean; netProfit: number;
    unclassifiedBalanceSheet: string[]; unclassifiedExpenses: string[];
  };
  /** Inventory valuation only: stock against its accounts at the period end, and the period's counts. */
  inventory?: {
    itemsInStock: number; stockValue: string; unexplained: string; posted: boolean;
    counts: number; countsWithDifference: number; countValueChange: string;
    notCounted: string[]; notCountedCount: number;
    slowDays: number; slowMoving: string[]; slowMovingCount: number; slowMovingValue: string;
    writeDowns: number; writeDownValue: string;
  };
  /** Accruals only: goods received and goods delivered by the period end but not invoiced. */
  accruals?: {
    receivedNotInvoiced: number; receivedValue: string;
    deliveredNotInvoiced: number; deliveredValue: string; deliveredOrders: string[]; deliveredOrderCount: number;
    /** Prepayment months due and not posted, schedules awaiting approval, and accruals whose reversal waits (older replies leave them out). */
    amortizationMonthsDue?: number; amortizationSchedules?: string[]; amortizationAwaitingApproval?: number;
    reversalsWaiting?: number; reversalJournals?: string[];
    /** Expense claims dated by the period end not yet approved, and their total. */
    claimsNotPosted?: number; claimsNotPostedValue?: string;
  };
  /** Tax review only: tax on the period's posted invoices, the tax accounts, recorded tax transactions. */
  tax?: {
    outputTax: string; inputTax: string; net: string; invoices: number;
    accounts: Array<{ code: string; nameEn: string; nameAr: string; movement: string; balance: string }>;
    transactions: Array<{ direction: 'OUTPUT' | 'INPUT' | 'WHT'; count: number; tax: string }>;
  };
  /** Depreciation only: what the system checked. */
  depreciation?: { hasRun: boolean; runAt: string | null; assetsInService: number };
  /** Subledger reconciliation only: each subledger against its control accounts at the period end. */
  subledgers?: Array<{
    key: SubledgerKey; subledger: string; ledger: string; difference: string; otherEntries: string; unexplained: string; agrees: boolean;
  }>;
};

export type SubledgerKey = 'ar' | 'ap' | 'inventory' | 'grni' | 'asset_cost' | 'asset_depreciation' | 'payroll' | 'wip';

/** Where each subledger's own reconciliation is shown. */
export const SUBLEDGER_SCREEN: Record<SubledgerKey, string> = {
  ar: '/cash', ap: '/cash', inventory: '/inventory', grni: '/inventory', asset_cost: '/assets', asset_depreciation: '/assets', payroll: '/payroll', wip: '/manufacturing',
};

export type Checklist = {
  periodId: string;
  periodState: PeriodState;
  editable: boolean;
  complete: boolean;
  remaining: number;
  steps: ChecklistStep[];
};

export async function fetchChecklist(token: string, periodId: string, fetcher: Fetch = fetch): Promise<Checklist> {
  const response = await fetcher(`/api/v1/periods/${encodeURIComponent(periodId)}/checklist`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the close checklist');
  return response.json();
}

/** Signs a step off (DONE, NOT_APPLICABLE with a note) or takes the sign-off back (PENDING). Returns the new checklist. */
export async function signOffStep(
  token: string,
  periodId: string,
  step: string,
  status: StepStatus,
  note?: string,
  fetcher: Fetch = fetch
): Promise<Checklist> {
  const response = await fetcher(`/api/v1/periods/${encodeURIComponent(periodId)}/checklist/${encodeURIComponent(step)}`, {
    method: 'PUT',
    headers: headers(token, true),
    body: JSON.stringify(note ? { status, note } : { status }),
  });
  if (!response.ok) throw await failure(response, 'Unable to update the checklist');
  return response.json();
}

export const STEP_STATUS_LABELS: Record<StepStatus, string> = { PENDING: 'To do', DONE: 'Done', NOT_APPLICABLE: 'Not applicable' };

/** A checklist step status's name in the locale. */
export const stepStatusLabel = (status: StepStatus, locale: Locale = 'en') =>
  (locale === 'en' ? STEP_STATUS_LABELS[status] : translate(locale, `chk.status.${status}`));

/** "6 of 9 steps complete". */
export function checklistProgress(checklist: Pick<Checklist, 'steps' | 'remaining'>, locale: Locale = 'en'): string {
  return translate(locale, 'chk.progress', { done: checklist.steps.length - checklist.remaining, total: checklist.steps.length });
}

/**
 * A step's title and description in the locale: the API sends English, keyed by a
 * fixed code; Arabic text for a known code, the API's text otherwise.
 */
/** A step's note in the locale: the system's own notes are worded from their facts; a user's note as written. */
export function stepNote(step: Pick<ChecklistStep, 'code' | 'note' | 'depreciation'>, locale: Locale = 'en'): string | null {
  const facts = step.code === 'DEPRECIATION' ? step.depreciation : undefined;
  if (!facts) return step.note;
  if (facts.hasRun) return translate(locale, 'chk.dep.run');
  if (facts.assetsInService === 0) return translate(locale, 'chk.dep.none');
  return translate(locale, 'chk.dep.waiting', { count: facts.assetsInService });
}

export function stepText(step: Pick<ChecklistStep, 'code' | 'title' | 'description'>, locale: Locale = 'en'): { title: string; description: string } {
  const key = `step.${step.code}.title`;
  if (locale === 'en' || !Object.hasOwn(MESSAGES.en, key)) return { title: step.title, description: step.description };
  return {
    title: translate(locale, key as MessageKey),
    description: translate(locale, `step.${step.code}.description` as MessageKey),
  };
}
