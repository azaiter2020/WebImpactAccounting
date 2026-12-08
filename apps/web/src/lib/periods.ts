/** Accounting periods of a legal entity (API: /api/v1/entities/:entityId/periods, /api/v1/periods/:id/...). */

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
export class PeriodError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly pendingJournals?: PendingJournals,
    readonly remainingSteps?: string[],
    readonly unlockedEarlierPeriods?: string[],
  ) {
    super(message);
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
  return new PeriodError(message, response.status, body?.pendingJournals, body?.remainingSteps, body?.unlockedEarlierPeriods);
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

export function periodLabel(period: Pick<Period, 'name' | 'periodNumber'>): string {
  return period.name || `Period ${period.periodNumber}`;
}

export function unposted(pending: PendingJournals): number {
  return pending.draft + pending.submitted + pending.approved;
}

/** "2 drafts, 1 awaiting approval", or "" when every journal is posted. */
export function describePending(pending: PendingJournals): string {
  return [
    pending.draft ? `${pending.draft} draft${pending.draft === 1 ? '' : 's'}` : '',
    pending.submitted ? `${pending.submitted} awaiting approval` : '',
    pending.approved ? `${pending.approved} approved, not posted` : '',
  ].filter(Boolean).join(', ');
}

/**
 * Why locking this closed period would be refused, or null: periods lock in date
 * order (every earlier period of the entity locked first), and not while a reopen
 * request is pending. The server checks the same.
 */
export function lockBlocker(period: Period, all: Period[], reopenRequested: boolean): string | null {
  if (period.state !== 'CLOSED') return `Only a closed period can be locked; this one is ${STATE_LABELS[period.state].toLowerCase()}.`;
  const earlier = all
    .filter((p) => p.startDate < period.startDate && p.state !== 'LOCKED')
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (earlier.length > 0) {
    const first = earlier[0]!;
    const others = earlier.length - 1;
    return `Periods lock in date order: lock ${periodLabel(first)} ${first.fiscalYear} (${STATE_LABELS[first.state].toLowerCase()})` +
      `${others > 0 ? ` and ${others} other earlier period${others === 1 ? '' : 's'}` : ''} first.`;
  }
  if (reopenRequested) return 'A reopen request for this period is pending: approve, reject or cancel it first.';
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
  completedBy: { id: string; email: string | null } | null;
  completedAt: string | null;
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

/** "6 of 9 steps complete". */
export function checklistProgress(checklist: Pick<Checklist, 'steps' | 'remaining'>): string {
  return `${checklist.steps.length - checklist.remaining} of ${checklist.steps.length} steps complete`;
}
