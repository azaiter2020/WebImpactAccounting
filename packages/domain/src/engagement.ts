/**
 * External auditor engagements: access runs through an end date (inclusive,
 * UTC) at most a year ahead. Shared by the API, which enforces it, and the web
 * app, which checks the form before sending it.
 */

// No imports: the web app's bundler loads this file from source and cannot
// follow the package's .js import specifiers.

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fromDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => fromDate(new Date(toDate(date).getTime() + n * 86_400_000));
const isIsoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(toDate(value).getTime()) && fromDate(toDate(value)) === value;

export const MAX_ENGAGEMENT_DAYS = 366;

/** The last day an engagement can end on, from today (YYYY-MM-DD). */
export function latestEngagementEnd(today: string): string {
  return addDays(today, MAX_ENGAGEMENT_DAYS);
}

/** Why an engagement end date is not acceptable, or null. */
export function engagementEndProblem(endDate: string, today: string): string | null {
  if (!isIsoDate(endDate)) return 'The end date must be a date (YYYY-MM-DD)';
  if (endDate < today) return 'The end date is in the past';
  if (endDate > latestEngagementEnd(today)) {
    return `The end date can be at most ${MAX_ENGAGEMENT_DAYS} days ahead; assign again to renew`;
  }
  return null;
}

/** The moment access ends: the start of the day after the end date (UTC). */
export function engagementExpiresAt(endDate: string): Date {
  return new Date(`${addDays(endDate, 1)}T00:00:00Z`);
}

/** The end date of an engagement that expires at `expiresAt` (inverse of engagementExpiresAt). */
export function engagementEndDate(expiresAt: Date): string {
  return addDays(expiresAt.toISOString().slice(0, 10), -1);
}
