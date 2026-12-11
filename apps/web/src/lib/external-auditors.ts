/** External auditor engagements (API: /api/v1/external-auditors) and the tenant's members (/api/v1/users). */

import { addDays } from '@impact-erp/domain/fiscal-calendar';
import { translate, type Locale } from './i18n';
import { engagementEndProblem, latestEngagementEnd } from '@impact-erp/domain/engagement';

export { engagementEndProblem, latestEngagementEnd };

export type Engagement = {
  user: { id: string; email: string; firstName: string; lastName: string; status: string };
  endDate: string;
  expiresAt: string;
  active: boolean;
  grantedBy: { id: string; email: string | null };
  grantedAt: string;
};

export type Member = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  roles: string[];
  createdAt: string;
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

export async function listEngagements(token: string, fetcher: Fetch = fetch): Promise<Engagement[]> {
  const response = await fetcher('/api/v1/external-auditors', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load external auditors');
  return (await response.json()).externalAuditors;
}

/** Every member of the tenant, following the pages of /users. */
export async function listMembers(token: string, fetcher: Fetch = fetch): Promise<Member[]> {
  const members: Member[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`/api/v1/users${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the tenant\'s users');
    const page: { users: Member[]; nextCursor: string | null } = await response.json();
    members.push(...page.users);
    cursor = page.nextCursor;
  } while (cursor);
  return members;
}

/** Engages (or renews) a member as external auditor through `endDate`. */
export async function engage(token: string, userId: string, endDate: string, fetcher: Fetch = fetch): Promise<Engagement> {
  const response = await fetcher(`/api/v1/external-auditors/${encodeURIComponent(userId)}`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify({ endDate }),
  });
  if (!response.ok) throw await failure(response, 'Unable to engage the external auditor');
  return response.json();
}

export async function endEngagement(token: string, userId: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/v1/external-auditors/${encodeURIComponent(userId)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to end the engagement');
}

export function displayName(user: { email: string; firstName: string; lastName: string }): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

/**
 * Members who can be engaged: active, holding no role (an external auditor is
 * independent), and not already an active external auditor.
 */
export function eligibleMembers(members: Member[], engagements: Engagement[]): Member[] {
  const engaged = new Set(engagements.filter((e) => e.active).map((e) => e.user.id));
  return members
    .filter((m) => m.status === 'ACTIVE' && m.roles.length === 0 && !engaged.has(m.id))
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));
}

/** The default end date of a new engagement: a year from today (the latest allowed is a day later). */
export function defaultEndDate(today: string): string {
  return addDays(latestEngagementEnd(today), -1);
}

/** "Ends today", "Ends tomorrow", "Ends in 12 days", or "Ended 2027-01-31". */
export function describeEngagement(engagement: Pick<Engagement, 'endDate' | 'active'>, today: string, locale: Locale = 'en'): string {
  if (!engagement.active || engagement.endDate < today) return translate(locale, 'ea.ended', { date: engagement.endDate });
  const days = Math.round((Date.parse(`${engagement.endDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days === 0) return translate(locale, 'ea.endsToday');
  if (days === 1) return translate(locale, 'ea.endsTomorrow');
  return translate(locale, 'ea.endsIn', { n: days });
}

/** The shared engagement rules' end-date problem (in English) as a sentence in the locale, or null. */
export function endDateProblem(endDate: string, today: string, locale: Locale = 'en'): string | null {
  const problem = engagementEndProblem(endDate, today);
  if (!problem || locale === 'en') return problem;
  if (problem.startsWith('The end date must be a date')) return translate(locale, 'ea.pv.notDate');
  if (problem.startsWith('The end date is in the past')) return translate(locale, 'ea.pv.past');
  const days = /at most (\d+) days/.exec(problem)?.[1];
  return days ? translate(locale, 'ea.pv.tooFar', { n: days }) : problem;
}

/** Active engagements ending within this many days are flagged for renewal. */
export const ENDING_SOON_DAYS = 30;

export function endingSoon(engagement: Pick<Engagement, 'endDate' | 'active'>, today: string): boolean {
  return engagement.active && engagement.endDate <= addDays(today, ENDING_SOON_DAYS);
}

/** Active engagements first (soonest ending first), then ended ones (latest first). */
export function sortEngagements(engagements: Engagement[]): Engagement[] {
  return [...engagements].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.active ? a.endDate.localeCompare(b.endDate) : b.endDate.localeCompare(a.endDate);
  });
}
