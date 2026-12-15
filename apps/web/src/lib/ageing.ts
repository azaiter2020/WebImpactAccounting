/**
 * Receivables or payables by age on a date (API: GET /entities/:id/customers/ageing
 * or /suppliers/ageing): one row per party and currency, with totals per currency.
 * Amounts in different currencies are never added together.
 */
import { AGE_BUCKETS, type AgeBucket } from './statements';

type Fetch = typeof fetch;

export type AgeingAmounts = Record<AgeBucket, string> & { unapplied: string; total: string };
export type AgeingRow = AgeingAmounts & { partyId: string; code: string; name: string; nameAr: string | null; currency: string };
export type AgeingReport = { asOf: string; rows: AgeingRow[]; totals: Array<AgeingAmounts & { currency: string }> };

export type AgeingSide = 'ar' | 'ap';
const PATH: Record<AgeingSide, string> = { ar: 'customers', ap: 'suppliers' };

export async function getAgeing(token: string, entityId: string, side: AgeingSide, asOf: string, currency?: string, fetcher: Fetch = fetch): Promise<AgeingReport> {
  const query = new globalThis.URLSearchParams({ asOf });
  if (currency) query.set('currency', currency);
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${PATH[side]}/ageing?${query.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string; issues?: Array<{ message?: string }> } | null;
    throw new Error(body?.issues?.[0]?.message ?? body?.error ?? 'Unable to load the ageing');
  }
  return response.json();
}

/** The share of a currency's balance that is more than 30 days late, as a whole percentage, or null when nothing is owed. */
export function overdueShare(amounts: AgeingAmounts): number | null {
  const total = Number(amounts.total);
  if (!(total > 0)) return null;
  const late = Number(amounts.days31to60) + Number(amounts.days61to90) + Number(amounts.over90);
  return Math.round((late / total) * 100);
}

/** The report as CSV (amounts as given, one row per party and currency, then the totals). */
export function ageingCsv(report: AgeingReport, headings: { party: string; code: string; currency: string; buckets: Record<AgeBucket, string>; unapplied: string; total: string; totals: string }): string {
  const cell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const line = (values: string[]) => values.map(cell).join(',');
  const amounts = (a: AgeingAmounts) => [...AGE_BUCKETS.map((b) => a[b]), a.unapplied, a.total];
  return [
    line([headings.code, headings.party, headings.currency, ...AGE_BUCKETS.map((b) => headings.buckets[b]), headings.unapplied, headings.total]),
    ...report.rows.map((r) => line([r.code, r.name, r.currency, ...amounts(r)])),
    ...report.totals.map((t) => line(['', headings.totals, t.currency, ...amounts(t)])),
  ].join('\r\n') + '\r\n';
}
