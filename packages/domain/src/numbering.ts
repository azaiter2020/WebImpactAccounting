/**
 * How a numbering series writes its numbers: a prefix, which may hold the date's year and month
 * ({YYYY}, {YY}, {MM}), then the number padded to its digits. A series that restarts every year or
 * month must show that year or month, so that no two documents get the same number.
 * Shared by the API, which gives the numbers, and the web app, which previews them.
 */
export const SERIES_RESETS = ['NEVER', 'YEARLY', 'MONTHLY'] as const;
export type SeriesReset = (typeof SERIES_RESETS)[number];

/** The prefix rule: no spaces, commas or quotes, and braces only around YYYY, YY or MM. */
export const SERIES_PREFIX = /^(?:[^\s,;"'{}]|\{(?:YYYY|YY|MM)\})*$/;

/** The year of the fiscal year a date falls in: the one it starts in (FY2026 may start in April 2026). */
export function fiscalYearOf(date: string, startMonth: number): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= startMonth ? year : year - 1;
}

/** The period a date's numbers are counted in: '' (one count for ever), '2026' or '2026-03'. */
export function seriesPeriod(reset: SeriesReset, date: string, startMonth: number): string {
  if (reset === 'YEARLY') return String(fiscalYearOf(date, startMonth));
  return reset === 'MONTHLY' ? date.slice(0, 7) : '';
}

/** The prefix with the date written in. A series that restarts each fiscal year shows the fiscal year. */
export function writtenPrefix(prefix: string, reset: SeriesReset, date: string, startMonth: number): string {
  const year = reset === 'YEARLY' ? String(fiscalYearOf(date, startMonth)) : date.slice(0, 4);
  return prefix.replaceAll('{YYYY}', year).replaceAll('{YY}', year.slice(2)).replaceAll('{MM}', date.slice(5, 7));
}

/** Whether the prefix shows the period the series restarts in. */
export function prefixShowsPeriod(prefix: string, reset: SeriesReset): boolean {
  const year = /\{YY(?:YY)?\}/.test(prefix);
  return reset === 'NEVER' || (year && (reset === 'YEARLY' || prefix.includes('{MM}')));
}

/** The prefix changed to suit how the series restarts: the date parts it needs are added at its end, those it does not are dropped. */
export function prefixFor(prefix: string, reset: SeriesReset): string {
  if (reset !== 'NEVER' && prefixShowsPeriod(prefix, reset) && (reset === 'MONTHLY' || !prefix.includes('{MM}'))) return prefix;
  const bare = prefix.replace(/\{(?:YYYY|YY|MM)\}[-/._]?/g, '');
  return `${bare}${{ NEVER: '', YEARLY: '{YYYY}-', MONTHLY: '{YYYY}-{MM}-' }[reset]}`;
}

export const seriesNumber = (writtenPrefixText: string, n: number | bigint, digits: number): string => `${writtenPrefixText}${String(n).padStart(digits, '0')}`;
