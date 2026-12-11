/** Fiscal years of a legal entity (API: /api/v1/entities/:entityId/fiscal-years). */

import { addDays, addMonths, defaultFiscalYearEnd, fiscalYearDatesProblem, isIsoDate, monthlyPeriods, type PlannedPeriod } from '@impact-erp/domain/fiscal-calendar';
import { translate, type Locale } from './i18n';
import { periodLabel, stateLabel, type Period } from './periods';

export type FiscalYear = {
  id: string;
  name: string;
  year: number;
  startDate: string;
  endDate: string;
  isActive: boolean;
  periodCount: number;
  periodStates: Record<string, number>;
};

export type FiscalYearDetail = FiscalYear & { periods: Period[] };

export type PeriodPlan = 'MONTHLY' | 'NONE';

export type NewFiscalYear = { year: number; name?: string; startDate?: string; endDate?: string; periods: PeriodPlan };

export type NewPeriod = { fiscalCalendarId: string; periodNumber: number; name?: string; startDate: string; endDate: string };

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

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;

export async function listFiscalYears(token: string, entityId: string, fetcher: Fetch = fetch): Promise<FiscalYear[]> {
  const response = await fetcher(`${base(entityId)}/fiscal-years`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load fiscal years');
  return (await response.json()).fiscalYears;
}

export async function getFiscalYear(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<FiscalYearDetail> {
  const response = await fetcher(`${base(entityId)}/fiscal-years/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the fiscal year');
  return response.json();
}

export async function createFiscalYear(token: string, entityId: string, input: NewFiscalYear, fetcher: Fetch = fetch): Promise<FiscalYearDetail> {
  const response = await fetcher(`${base(entityId)}/fiscal-years`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(input) });
  if (!response.ok) throw await failure(response, 'Unable to create the fiscal year');
  return response.json();
}

export async function deleteFiscalYear(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/fiscal-years/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to delete the fiscal year');
}

export async function addPeriod(token: string, entityId: string, input: NewPeriod, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/periods`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(input) });
  if (!response.ok) throw await failure(response, 'Unable to add the period');
}

/**
 * Locks every closed period of the year (year-end). The server refuses while a period is
 * not closed, an earlier period is not locked, a reopen request is pending, or the
 * year-end close has not taken revenue and expenses to retained earnings.
 */
export async function lockFiscalYear(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<FiscalYearDetail> {
  const response = await fetcher(`${base(entityId)}/fiscal-years/${encodeURIComponent(id)}/lock`, { method: 'POST', headers: headers(token) });
  if (!response.ok) throw await failure(response, 'Unable to lock the fiscal year');
  return response.json();
}

export type EquityAccount = { id: string; code: string; nameEn: string; nameAr?: string | null; isActive: boolean };

export type YearEndCloseResult = {
  journalId: string;
  journalNumber: string;
  fiscalYear: number;
  accountingDate: string;
  netProfit: number;
  accountsClosed: number;
};

/** The entity's active equity accounts, by code: where a year's result can be closed to. */
export async function listEquityAccounts(token: string, entityId: string, fetcher: Fetch = fetch): Promise<EquityAccount[]> {
  const accounts = new Map<string, EquityAccount>();
  let cursor: string | null = null;
  do {
    const query: string = `?accountType=EQUITY&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(`${base(entityId)}/accounts${query}`, { headers: headers(token), cache: 'no-store' });
    if (!response.ok) throw await failure(response, 'Unable to load the equity accounts');
    const page: { accounts: EquityAccount[]; nextCursor: string | null } = await response.json();
    for (const account of page.accounts) accounts.set(account.id, account);
    cursor = page.nextCursor;
  } while (cursor);
  return [...accounts.values()].filter((a) => a.isActive).sort((a, b) => a.code.localeCompare(b.code));
}

/** Posts the year-end close: revenue and expense balances of the year to retained earnings. */
export async function closeFiscalYear(
  token: string, entityId: string, id: string, retainedEarningsAccountId: string, fetcher: Fetch = fetch
): Promise<YearEndCloseResult> {
  const response = await fetcher(`${base(entityId)}/fiscal-years/${encodeURIComponent(id)}/close`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ retainedEarningsAccountId }),
  });
  if (!response.ok) throw await failure(response, 'Unable to close the fiscal year');
  return response.json();
}

/** The account that looks like retained earnings, if exactly one does. */
export function suggestRetainedEarnings(accounts: EquityAccount[]): string {
  const matches = accounts.filter((a) => /retained/i.test(a.nameEn));
  return matches.length === 1 ? matches[0]!.id : '';
}

/**
 * Why the year-end close would be refused, as far as the year's periods tell, or null:
 * a period must cover the year's last day and still take postings (the closing journal
 * is dated that day), and no journal of the year may be left unposted.
 */
export function yearEndCloseBlocker(year: Pick<FiscalYearDetail, 'name' | 'endDate' | 'periods'>, locale: Locale = 'en'): string | null {
  const last = year.periods.find((p) => p.startDate <= year.endDate && year.endDate <= p.endDate);
  if (!last) return translate(locale, 'fy.block.noLastPeriod', { name: year.name, date: year.endDate });
  if (last.state !== 'OPEN' && last.state !== 'SOFT_CLOSE') {
    const period = periodLabel(last, locale);
    return last.state === 'FUTURE'
      ? translate(locale, 'fy.block.notOpen', { date: year.endDate, period })
      : translate(locale, 'fy.block.closed', { date: year.endDate, period, state: stateLabel(last.state, locale).toLowerCase() });
  }
  const unposted = year.periods.reduce((n, p) => n + p.pendingJournals.draft + p.pendingJournals.submitted + p.pendingJournals.approved, 0);
  if (unposted > 0) return translate(locale, 'fy.block.unposted', { n: unposted, name: year.name });
  return null;
}

/** "a profit of 420.00", "a loss of 30.00", "a result of zero". */
export function describeResult(netProfit: number, locale: Locale = 'en'): string {
  const amount = Math.abs(netProfit).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (netProfit > 0) return translate(locale, 'fy.result.profit', { amount });
  if (netProfit < 0) return translate(locale, 'fy.result.loss', { amount });
  return translate(locale, 'fy.result.zero');
}

/** Every period of the year is locked (a year without periods is not). */
export function isLocked(year: Pick<FiscalYear, 'periodCount' | 'periodStates'>): boolean {
  return year.periodCount > 0 && (year.periodStates['LOCKED'] ?? 0) === year.periodCount;
}

/**
 * Why locking the year would be refused, as far as this screen can tell, or null:
 * it needs periods, all of them closed (or locked), and every earlier year locked.
 * The server also checks reopen requests and the year-end close.
 */
export function lockYearBlocker(year: FiscalYear, years: FiscalYear[], locale: Locale = 'en'): string | null {
  if (year.periodCount === 0) return translate(locale, 'fy.lock.noPeriods', { name: year.name });
  if (isLocked(year)) return translate(locale, 'fy.lock.already', { name: year.name });
  const notClosed = Object.fromEntries(Object.entries(year.periodStates).filter(([state]) => state !== 'CLOSED' && state !== 'LOCKED'));
  if (Object.keys(notClosed).length > 0) return translate(locale, 'fy.lock.closeFirst', { name: year.name, states: describeStates(notClosed, locale) });
  const earlier = years
    .filter((y) => y.startDate < year.startDate && y.periodCount > 0 && !isLocked(y))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (earlier.length > 0) {
    const others = earlier.length - 1;
    const more = others === 0 ? '' : others === 1 ? translate(locale, 'fy.lock.other', { n: 1 }) : translate(locale, 'fy.lock.others', { n: others });
    return translate(locale, 'fy.lock.order', { name: earlier[0]!.name, others: more });
  }
  return null;
}

/** Only a year whose periods are all still FUTURE may be deleted (the server also refuses one with journals). */
export function canDelete(year: Pick<FiscalYear, 'periodStates'>): boolean {
  return Object.keys(year.periodStates).every((state) => state === 'FUTURE');
}

const STATE_ORDER = ['OPEN', 'SOFT_CLOSE', 'CLOSED', 'LOCKED', 'FUTURE'];
const STATE_WORDS: Record<string, string> = { OPEN: 'open', SOFT_CLOSE: 'soft closed', CLOSED: 'closed', LOCKED: 'locked', FUTURE: 'future' };

/** "3 open, 1 closed, 8 future", or "No periods". */
export function describeStates(states: Record<string, number>, locale: Locale = 'en'): string {
  const rank = (state: string) => (STATE_ORDER.includes(state) ? STATE_ORDER.indexOf(state) : STATE_ORDER.length);
  const parts = Object.entries(states)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([state, n]) => translate(locale, 'fy.stateCount', {
      n, state: locale === 'en' ? (STATE_WORDS[state] ?? state.toLowerCase()) : stateLabel(state, locale),
    }));
  return parts.length ? parts.join(translate(locale, 'per.sep')) : translate(locale, 'fy.noPeriods');
}

/** Suggested values for the next fiscal year: right after the latest one, or the calendar year of `today`. */
export function suggestNextYear(years: Pick<FiscalYear, 'year' | 'endDate'>[], today: string): { year: number; startDate: string } {
  if (years.length === 0) {
    const year = Number(today.slice(0, 4));
    return { year, startDate: `${year}-01-01` };
  }
  const latest = years.reduce((a, b) => (a.endDate > b.endDate ? a : b));
  return { year: latest.year + 1, startDate: addDays(latest.endDate, 1) };
}

export type FiscalYearPreview =
  | { ok: true; startDate: string; endDate: string; periods: PlannedPeriod[]; warnings: string[] }
  | { ok: false; problem: string };

/**
 * What creating a fiscal year with these form values would do, checked as the server checks it,
 * plus warnings about gaps next to the existing years (dates no period would cover).
 */
export function previewFiscalYear(
  form: { year: string; startDate: string; endDate: string; plan: PeriodPlan },
  existing: Pick<FiscalYear, 'name' | 'year' | 'startDate' | 'endDate'>[],
  locale: Locale = 'en'
): FiscalYearPreview {
  const year = Number(form.year);
  if (!Number.isInteger(year) || year < 1900 || year > 2999) return { ok: false, problem: translate(locale, 'fy.pv.year') };
  const startDate = form.startDate || `${year}-01-01`;
  if (!isIsoDate(startDate)) return { ok: false, problem: translate(locale, 'fy.pv.start') };
  const endDate = form.endDate || defaultFiscalYearEnd(startDate);
  if (!isIsoDate(endDate)) return { ok: false, problem: translate(locale, 'fy.pv.end') };
  const problem = fiscalYearDatesProblem(startDate, endDate);
  if (problem) return { ok: false, problem: datesProblem(problem, locale) };

  const sameYear = existing.find((y) => y.year === year);
  if (sameYear) return { ok: false, problem: translate(locale, 'fy.pv.sameYear', { name: sameYear.name, year }) };
  const overlap = existing.find((y) => y.startDate <= endDate && startDate <= y.endDate);
  if (overlap) return { ok: false, problem: translate(locale, 'fy.pv.overlap', { name: overlap.name, start: overlap.startDate, end: overlap.endDate }) };

  const warnings: string[] = [];
  const before = existing.filter((y) => y.endDate < startDate).sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
  if (before && addDays(before.endDate, 1) !== startDate) {
    warnings.push(translate(locale, 'fy.pv.gapBefore', { start: addDays(before.endDate, 1), end: addDays(startDate, -1), name: before.name }));
  }
  const after = existing.filter((y) => y.startDate > endDate).sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (after && addDays(endDate, 1) !== after.startDate) {
    warnings.push(translate(locale, 'fy.pv.gapAfter', { start: addDays(endDate, 1), end: addDays(after.startDate, -1), name: after.name }));
  }
  if (form.plan === 'NONE') warnings.push(translate(locale, 'fy.pv.noPeriods'));

  return { ok: true, startDate, endDate, periods: form.plan === 'MONTHLY' ? monthlyPeriods(startDate, endDate) : [], warnings };
}

/** The shared calendar rules' date problem as a sentence in the locale (they speak English). */
function datesProblem(problem: string, locale: Locale): string {
  if (locale === 'en') return `${problem}.`;
  if (problem.startsWith('endDate must not be before')) return translate(locale, 'fy.pv.endBeforeStart');
  const months = /at most (\d+) months/.exec(problem)?.[1];
  return months ? translate(locale, 'fy.pv.tooLong', { months }) : `${problem}.`;
}

/** Defaults for the next period of a year: the next number, starting after the last period, one month long at most. */
export function suggestNextPeriod(year: Pick<FiscalYearDetail, 'startDate' | 'endDate' | 'periods'>): { periodNumber: number; startDate: string; endDate: string } | null {
  const last = [...year.periods].sort((a, b) => a.endDate.localeCompare(b.endDate)).at(-1);
  const startDate = last ? addDays(last.endDate, 1) : year.startDate;
  if (startDate > year.endDate) return null;
  const periodNumber = Math.max(0, ...year.periods.map((p) => p.periodNumber)) + 1;
  if (periodNumber > 13) return null;
  const monthEnd = addDays(addMonths(startDate, 1), -1);
  return { periodNumber, startDate, endDate: monthEnd < year.endDate ? monthEnd : year.endDate };
}
