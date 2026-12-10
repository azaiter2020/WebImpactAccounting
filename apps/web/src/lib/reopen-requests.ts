/** Requests to reopen a period, approved per docs/phase-0/04 §7.3 (API: /api/v1/.../reopen-requests). */

import { translate, type Locale } from './i18n';

export type Capacity = 'CONTROLLER' | 'FINANCE_DIRECTOR' | 'CFO' | 'EXTERNAL_AUDITOR';
export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
type UserRef = { id: string; email: string | null };

export type ReopenRequest = {
  id: string;
  periodId: string;
  periodName: string;
  fiscalYear: number;
  legalEntityId: string;
  fromState: string;
  toState: string;
  reason: string;
  evidence: string | null;
  status: RequestStatus;
  requiredCapacities: Capacity[];
  outstandingCapacities: Capacity[];
  approvals: { capacity: Capacity; approver: UserRef; note: string | null; approvedAt: string }[];
  requestedBy: UserRef;
  requestedAt: string;
  resolvedBy: UserRef | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
};

export const CAPACITY_LABELS: Record<Capacity, string> = {
  CONTROLLER: 'Controller',
  FINANCE_DIRECTOR: 'Finance director',
  CFO: 'CFO',
  EXTERNAL_AUDITOR: 'External auditor',
};

/** Who must approve reopening a period in each state, and what it becomes (mirrors the API's rules). */
export const REOPEN_RULES: Record<string, { to: string; approvals: Capacity[]; evidence: boolean }> = {
  SOFT_CLOSE: { to: 'OPEN', approvals: ['CONTROLLER'], evidence: false },
  CLOSED: { to: 'OPEN', approvals: ['FINANCE_DIRECTOR', 'CONTROLLER'], evidence: false },
  LOCKED: { to: 'CLOSED', approvals: ['CFO', 'EXTERNAL_AUDITOR'], evidence: true },
};

type Fetch = typeof fetch;

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

export async function requestReopen(
  token: string, periodId: string, input: { reason: string; evidence?: string }, fetcher: Fetch = fetch
): Promise<ReopenRequest> {
  const response = await fetcher(`/api/v1/periods/${encodeURIComponent(periodId)}/reopen-requests`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Unable to request reopening');
  return response.json();
}

/** The entity's reopen requests, newest first; `status` narrows them. */
export async function listReopenRequests(
  token: string, entityId: string, status?: RequestStatus, fetcher: Fetch = fetch
): Promise<ReopenRequest[]> {
  const query = status ? `?status=${status}` : '';
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/reopen-requests${query}`, {
    headers: headers(token), cache: 'no-store',
  });
  if (!response.ok) throw await failure(response, 'Unable to load reopen requests');
  return (await response.json()).requests;
}

export async function decideReopen(
  token: string,
  requestId: string,
  decision: 'approve' | 'reject' | 'cancel',
  body: { capacity?: Capacity; note?: string } = {},
  fetcher: Fetch = fetch
): Promise<ReopenRequest> {
  const response = await fetcher(`/api/v1/reopen-requests/${encodeURIComponent(requestId)}/${decision}`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, `Unable to ${decision} the request`);
  return response.json();
}

/** "Finance director and controller". */
export function describeCapacities(capacities: Capacity[], locale: Locale = 'en'): string {
  const names = capacities.map((c, i) => (i === 0 ? capacityLabel(c, locale) : capacityLabel(c, locale).toLowerCase()));
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(translate(locale, 'per.sep'))}${translate(locale, 'cap.and')}${names.at(-1)}`;
}

/** An approval capacity's name in the locale. */
export const capacityLabel = (capacity: Capacity, locale: Locale = 'en') =>
  (locale === 'en' ? CAPACITY_LABELS[capacity] : translate(locale, `cap.${capacity}`));

/** The pending request of each period, by period id. */
export function pendingByPeriod(requests: ReopenRequest[]): Map<string, ReopenRequest> {
  return new Map(requests.filter((r) => r.status === 'PENDING').map((r) => [r.periodId, r]));
}
