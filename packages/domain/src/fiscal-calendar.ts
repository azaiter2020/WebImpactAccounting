/**
 * Fiscal year arithmetic on YYYY-MM-DD dates (UTC, no time of day).
 * Shared by the API, which creates fiscal years, and the web app, which previews them.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fromDate = (d: Date) => d.toISOString().slice(0, 10);

/** True for a real calendar date written YYYY-MM-DD (so not 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = toDate(value);
  return !Number.isNaN(d.getTime()) && fromDate(d) === value;
}

/** The date n months after `date`, on the same day of the month or the month's last day. */
export function addMonths(date: string, n: number): string {
  const d = toDate(date);
  const day = d.getUTCDate();
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return fromDate(first);
}

export function addDays(date: string, n: number): string {
  const d = toDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}

/** The default end of a fiscal year starting on `startDate`: twelve months later, less a day. */
export function defaultFiscalYearEnd(startDate: string): string {
  return addDays(addMonths(startDate, 12), -1);
}

export const MAX_FISCAL_YEAR_MONTHS = 13;

/** Why a fiscal year's dates are not acceptable, or null. */
export function fiscalYearDatesProblem(startDate: string, endDate: string): string | null {
  if (endDate < startDate) return 'endDate must not be before startDate';
  if (endDate > addDays(addMonths(startDate, MAX_FISCAL_YEAR_MONTHS), -1)) {
    return `A fiscal year is at most ${MAX_FISCAL_YEAR_MONTHS} months long`;
  }
  return null;
}

export interface PlannedPeriod {
  periodNumber: number;
  name: string | null;
  startDate: string;
  endDate: string;
}

/**
 * One period per month from startDate, the last one ending on endDate.
 * A period that is exactly a calendar month is named after it ("March 2026").
 */
export function monthlyPeriods(startDate: string, endDate: string): PlannedPeriod[] {
  const periods: PlannedPeriod[] = [];
  for (let i = 0; ; i++) {
    const start = addMonths(startDate, i);
    if (start > endDate) break;
    // Step from the fiscal year's start, not from the previous period, so a 31st start keeps its day.
    const monthEnd = addDays(addMonths(startDate, i + 1), -1);
    const end = monthEnd < endDate ? monthEnd : endDate;
    const s = toDate(start);
    const wholeMonth = s.getUTCDate() === 1 && addDays(end, 1).endsWith('-01') && end.slice(0, 7) === start.slice(0, 7);
    periods.push({
      periodNumber: i + 1,
      name: wholeMonth ? `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}` : null,
      startDate: start,
      endDate: end,
    });
  }
  return periods;
}
