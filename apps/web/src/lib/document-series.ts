/**
 * Numbering series of the company's documents and records (API: document-series): a prefix, which may
 * hold the year and month, the first number, the digits, and whether the count restarts each fiscal
 * year or month. One saved without a number takes the next free one; numbers already used are skipped,
 * and a number typed in is kept without moving the series. Every kind is numbered until it is stopped.
 */
import { SERIES_PREFIX, prefixFor, prefixShowsPeriod, seriesNumber, writtenPrefix, type SeriesReset } from '@impact-erp/domain/numbering';
import { readApiError } from './api-error';

export type { SeriesReset };
type Fetch = typeof fetch;
export const SERIES_TYPES = ['AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT', 'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT', 'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT',
  'JOURNAL', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT', 'WAREHOUSE', 'ITEM_CATEGORY', 'PRICE_LIST', 'BOM', 'ASSET_CATEGORY', 'CASH_ACCOUNT', 'LEAD', 'OPPORTUNITY'] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];
export type Series = {
  type: SeriesType;
  /** A document of the business, not a lasting record such as an item: "all documents at once" sets these. */
  document: boolean;
  /** Never typed in, so it cannot be stopped. */
  alwaysOn: boolean;
  /** Set by someone; otherwise it numbers with the usual values. */
  saved: boolean;
  active: boolean;
  prefix: string; startNumber: number; digits: number; reset: SeriesReset;
  /** The year or month being counted, or ''. */
  period: string;
  nextNumber: number; next: string;
};
export type SeriesList = { series: Series[]; date: string; fiscalYearStart: number };
export type SeriesForm = { prefix: string; startNumber: string; nextNumber: string; digits: string; reset: SeriesReset };
export type SeriesProblem = 'prefix' | 'period' | 'start' | 'next' | 'digits';

/** The series as the settings screen shows them, by area. Every type is in one group. */
export const SERIES_GROUPS: ReadonlyArray<{ key: 'sales' | 'purchases' | 'cash' | 'accounting' | 'inventory' | 'assets' | 'records'; types: readonly SeriesType[] }> = [
  { key: 'sales', types: ['SALES_QUOTATION', 'SALES_ORDER', 'AR_INVOICE', 'AR_CREDIT_NOTE', 'AR_RECEIPT', 'REFUND'] },
  { key: 'purchases', types: ['PURCHASE_REQUISITION', 'PURCHASE_ORDER', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'AP_PAYMENT', 'PAYMENT_RUN', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE'] },
  { key: 'cash', types: ['CASH_TRANSFER', 'EMPLOYEE_CASH'] },
  { key: 'accounting', types: ['JOURNAL', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT'] },
  { key: 'inventory', types: ['STOCK_MOVEMENT', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER'] },
  { key: 'assets', types: ['ASSET_COUNT', 'PAYROLL_RUN'] },
  { key: 'records', types: ['ITEM', 'ITEM_CATEGORY', 'WAREHOUSE', 'PRICE_LIST', 'BOM', 'LEAD', 'OPPORTUNITY', 'CUSTOMER', 'SUPPLIER', 'CASH_ACCOUNT', 'EMPLOYEE', 'FIXED_ASSET', 'ASSET_CATEGORY', 'PROJECT'] },
];

export const seriesForm = (s: Series): SeriesForm => ({ prefix: s.prefix, startNumber: String(s.startNumber), nextNumber: String(s.nextNumber), digits: String(s.digits), reset: s.reset });

/** The form with another restart: the prefix shows the year or month it needs, and the count starts at the first number. */
export const withReset = (f: SeriesForm, reset: SeriesReset): SeriesForm => ({ ...f, reset, prefix: prefixFor(f.prefix.trim(), reset), nextNumber: f.startNumber });

const count = (text: string) => /^\d{1,12}$/.test(text.trim()) && Number(text) >= 1;

/** What stops the form being sent, or null. */
export function seriesProblem(f: SeriesForm): SeriesProblem | null {
  if (f.prefix.trim().length > 30 || !SERIES_PREFIX.test(f.prefix.trim())) return 'prefix';
  if (!prefixShowsPeriod(f.prefix, f.reset)) return 'period';
  if (!count(f.startNumber)) return 'start';
  if (!count(f.nextNumber)) return 'next';
  if (!/^\d{1,2}$/.test(f.digits.trim()) || Number(f.digits) < 1 || Number(f.digits) > 12) return 'digits';
  return null;
}

/** The number the form would give next to a document of that day, or null while it has a problem. */
export const seriesPreview = (f: SeriesForm, date: string, fiscalYearStart: number) => (seriesProblem(f) ? null
  : seriesNumber(writtenPrefix(f.prefix.trim(), f.reset, date, fiscalYearStart), Number(f.nextNumber), Number(f.digits)));

const path = (entityId: string, rest = '') => `/api/v1/entities/${encodeURIComponent(entityId)}/document-series${rest}`;
async function send(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<Response> {
  const response = await fetcher(url, {
    method, cache: 'no-store',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response;
}

export const listSeries = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await (await send(token, path(entityId), 'GET', undefined, 'Unable to load the numbering', fetcher)).json()) as SeriesList;
/** Saves the series. The next number is sent only when it was changed: otherwise the count goes on by itself. */
export const saveSeries = async (token: string | null, entityId: string, type: SeriesType, f: SeriesForm, nextChanged: boolean, fetcher: Fetch = fetch) =>
  (await (await send(token, path(entityId, `/${type}`), 'PUT', {
    prefix: f.prefix.trim(), startNumber: Number(f.startNumber), digits: Number(f.digits), reset: f.reset, ...(nextChanged ? { nextNumber: Number(f.nextNumber) } : {}),
  }, 'Unable to save the numbering', fetcher)).json()) as Series;
export const removeSeries = async (token: string | null, entityId: string, type: SeriesType, fetcher: Fetch = fetch) => {
  await send(token, path(entityId, `/${type}`), 'DELETE', undefined, 'Unable to stop the numbering', fetcher);
};

/** The documents "all at once" changes, each with its form: only those that do not already restart so, from that number. */
export const bulkForms = (series: Series[], reset: SeriesReset, startNumber: string): Array<{ type: SeriesType; form: SeriesForm }> =>
  series.filter((s) => s.document && s.active && !(s.reset === reset && s.startNumber === Number(startNumber)))
    .map((s) => ({ type: s.type, form: { ...withReset({ ...seriesForm(s), startNumber: startNumber.trim() }, reset) } }));

/**
 * The series a document dated `date` takes its number from, or null when the company stopped it (or it
 * cannot be read: numbers are then typed).
 */
export async function seriesFor(token: string | null, entityId: string, type: SeriesType, date?: string | null, fetcher: Fetch = fetch): Promise<Series | null> {
  const day = date && /^(19|20)\d{2}-\d{2}-\d{2}$/.test(date) ? `&date=${date}` : '';
  try {
    const { series } = (await (await send(token, path(entityId, `?type=${type}${day}`), 'GET', undefined, 'Unable to load the numbering', fetcher)).json()) as SeriesList;
    return series.find((s) => s.type === type && s.active) ?? null;
  } catch {
    return null;
  }
}
