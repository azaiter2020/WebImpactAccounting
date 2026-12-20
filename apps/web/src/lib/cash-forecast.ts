/**
 * Cash forecast (API: GET /api/v1/entities/:entityId/reports/cash-forecast): the cash and bank
 * balance in one currency on a date, then week by week what open customer invoices bring in and
 * open supplier invoices (or draft payment runs, on their date) take out, with the running balance.
 * Recurring invoices count too: drafts made and those active templates will make within the weeks shown.
 */
import { readApiError } from './api-error';
import { scaledAmount } from './amounts';

export type ForecastBucket = {
  kind: 'overdue' | 'week' | 'later';
  from: string | null; to: string | null;
  receipts: string; payments: string; paymentRuns: string; net: string; closing: string;
  /** Of the receipts and payments, those from recurring invoices not yet posted (older APIs send none). */
  recurringReceipts?: string; recurringPayments?: string;
  receiptCount: number; paymentCount: number;
};

export type CashForecast = {
  asOf: string; currency: string; baseCurrency: string; weeks: number; currencies: string[];
  opening: { total: string; accounts: Array<{ codes: string[]; names: string[]; balance: string }> };
  buckets: ForecastBucket[];
  lowest: { closing: string; from: string | null };
};

type Fetch = typeof fetch;

export async function getCashForecast(
  token: string, entityId: string, query: { asOf: string; weeks: number; currency?: string }, fetcher: Fetch = fetch,
): Promise<CashForecast> {
  const params = [`asOf=${encodeURIComponent(query.asOf)}`, `weeks=${query.weeks}`, ...(query.currency ? [`currency=${encodeURIComponent(query.currency)}`] : [])];
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/reports/cash-forecast?${params.join('&')}`, {
    cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the cash forecast');
  return response.json() as Promise<CashForecast>;
}

export const FORECAST_WEEKS = [4, 8, 13, 26] as const;

/** True when the running balance drops below zero somewhere in the forecast. */
export const goesNegative = (forecast: CashForecast) => scaledAmount(forecast.lowest.closing) < BigInt(0);

/** True when part of an amount comes from recurring invoices not yet posted. */
export const hasRecurring = (amount: string | undefined) => amount !== undefined && scaledAmount(amount) !== BigInt(0);

/** True when a bucket has nothing in or out (shown muted). */
export const isQuiet = (bucket: ForecastBucket) => bucket.receiptCount === 0 && bucket.paymentCount === 0;
