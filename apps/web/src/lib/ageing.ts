/**
 * Receivables or payables by age on a date (API: GET /entities/:id/customers/ageing
 * or /suppliers/ageing): one row per party and currency, with totals per currency.
 * Amounts in different currencies are never added together.
 *
 * The age is counted from the due date or the invoice date, in bands chosen by
 * their edges (30,60,90 by default); a row opens on its party's open invoices
 * (…/ageing/invoices).
 */
import { readApiError } from './api-error';
import { scaledAmount } from './amounts';
import type { AgeBucket } from './statements';
import type { Translate } from './i18n';

type Fetch = typeof fetch;

export const AGE_BASES = ['DUE_DATE', 'INVOICE_DATE'] as const;
export type AgeBasis = (typeof AGE_BASES)[number];
/** A band of days, both ends included; from null is "not yet due", to null is "over". */
export type AgeBand = { from: number | null; to: number | null };

export type AgeingAmounts = Record<AgeBucket, string> & { unapplied: string; total: string; byBand: string[] };
/** hold: why the customer (sales hold) or supplier (payment hold) is held; null when not. */
export type AgeingRow = AgeingAmounts & { partyId: string; code: string; name: string; nameAr: string | null; currency: string; hold?: string | null };
export type AgeingReport = { asOf: string; basis: AgeBasis; bands: AgeBand[]; rows: AgeingRow[]; totals: Array<AgeingAmounts & { currency: string }> };

export type AgeingInvoice = {
  invoiceId: string; invoiceNumber: string; invoiceDate: string; dueDate: string; currency: string;
  total: string; open: string; days: number; band: number;
};
export type AgeingInvoices = {
  asOf: string; basis: AgeBasis; bands: AgeBand[];
  party: { id: string; code: string; name: string; nameAr: string | null };
  invoices: AgeingInvoice[];
};

export type AgeingSide = 'ar' | 'ap';
const PATH: Record<AgeingSide, string> = { ar: 'customers', ap: 'suppliers' };

export type AgeingOptions = { asOf: string; currency?: string | undefined; basis?: AgeBasis; edges?: string };

/** Band edges as typed: up to six increasing whole day counts ("30,60,90"); null when they are not. */
export function parseEdges(text: string): number[] | null {
  const trimmed = text.replace(/\s+/g, '');
  if (!/^\d{1,4}(,\d{1,4}){0,5}$/.test(trimmed)) return null;
  const edges = trimmed.split(',').map(Number);
  return edges.every((n, i) => n > 0 && (i === 0 || n > edges[i - 1]!)) ? edges : null;
}

function query(options: AgeingOptions): globalThis.URLSearchParams {
  const q = new globalThis.URLSearchParams({ asOf: options.asOf });
  if (options.currency) q.set('currency', options.currency);
  if (options.basis) q.set('basis', options.basis);
  const edges = options.edges ? parseEdges(options.edges) : null;
  if (edges) q.set('bands', edges.join(','));
  return q;
}

export async function getAgeing(token: string, entityId: string, side: AgeingSide, options: AgeingOptions, fetcher: Fetch = fetch): Promise<AgeingReport> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${PATH[side]}/ageing?${query(options).toString()}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the ageing');
  return response.json();
}

/** One party's open invoices on the date, with their age and band. */
export async function getAgeingInvoices(token: string, entityId: string, side: AgeingSide, partyId: string, options: AgeingOptions, fetcher: Fetch = fetch): Promise<AgeingInvoices> {
  const q = query(options);
  q.set('partyId', partyId);
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${PATH[side]}/ageing/invoices?${q.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the invoices');
  return response.json();
}

/** A band's heading: "Not yet due", "1-30 days", "Over 90 days" (by due date), "0-30 days" (by invoice date). */
export function bandLabel(band: AgeBand, t: Translate): string {
  if (band.from === null) return t('age.notDue');
  if (band.to === null) return t('age.over', { days: band.from - 1 });
  return t('age.range', { from: band.from, to: band.to });
}

/** The share of a currency's balance that is more than 30 days past due, as a whole percentage, or null when nothing is owed. */
export function overdueShare(amounts: AgeingAmounts): number | null {
  const total = scaledAmount(amounts.total);
  if (total <= BigInt(0)) return null;
  const late = scaledAmount(amounts.days31to60) + scaledAmount(amounts.days61to90) + scaledAmount(amounts.over90);
  return Math.round(Number((late * BigInt(10000)) / total) / 100);
}

/** The report as CSV (amounts exactly as given), in its bands: one row per party and currency, then the totals. */
export function ageingCsv(report: AgeingReport, headings: { party: string; code: string; currency: string; bands: string[]; unapplied: string; total: string; totals: string }): string {
  const cell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const line = (values: string[]) => values.map(cell).join(',');
  const amounts = (a: AgeingAmounts) => [...a.byBand, a.unapplied, a.total];
  return [
    line([headings.code, headings.party, headings.currency, ...headings.bands, headings.unapplied, headings.total]),
    ...report.rows.map((r) => line([r.code, r.name, r.currency, ...amounts(r)])),
    ...report.totals.map((t) => line(['', headings.totals, t.currency, ...amounts(t)])),
  ].join('\r\n') + '\r\n';
}
