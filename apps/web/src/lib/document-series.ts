/**
 * Numbering series for invoices, credit notes, quotations, orders, requisitions, receipts, payments, transfers and stock movements (API: document-series): a prefix, the next
 * number and its digits. A document saved without a number takes the next free one; numbers already
 * used are skipped, and a number typed in is kept without moving the series.
 */
import { readApiError } from './api-error';

type Fetch = typeof fetch;
export const SERIES_TYPES = ['AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT', 'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT', 'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT'] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];
export type Series = { type: SeriesType; prefix: string; nextNumber: number; digits: number; next: string };
export type SeriesForm = { prefix: string; nextNumber: string; digits: string };
export type SeriesProblem = 'prefix' | 'next' | 'digits';

const PREFIX: Record<SeriesType, string> = { AR_INVOICE: 'INV-', AR_CREDIT_NOTE: 'CN-', SALES_QUOTATION: 'Q-', SALES_ORDER: 'SO-', PURCHASE_ORDER: 'PO-', AR_RECEIPT: 'RV-', AP_PAYMENT: 'PV-', STOCK_MOVEMENT: 'SM-', PURCHASE_REQUISITION: 'PR-', CASH_TRANSFER: 'TR-', EMPLOYEE_CASH: 'EP-', REFUND: 'RF-', PAYMENT_RUN: 'RUN-',
  STOCK_COUNT: 'SC-', LANDED_COST: 'LC-', PRODUCTION_ORDER: 'MO-', PAYROLL_RUN: 'PAY-', ASSET_COUNT: 'AV-', EMPLOYEE: 'EMP-', CUSTOMER: 'C', SUPPLIER: 'S', ITEM: 'IT-', FIXED_ASSET: 'FA-', PROJECT: 'PRJ-' };
/** The series as the settings screen shows them, by area. Every type is in one group. */
export const SERIES_GROUPS: ReadonlyArray<{ key: 'sales' | 'purchases' | 'cash' | 'inventory' | 'assets' | 'records'; types: readonly SeriesType[] }> = [
  { key: 'sales', types: ['SALES_QUOTATION', 'SALES_ORDER', 'AR_INVOICE', 'AR_CREDIT_NOTE', 'AR_RECEIPT', 'REFUND'] },
  { key: 'purchases', types: ['PURCHASE_REQUISITION', 'PURCHASE_ORDER', 'AP_PAYMENT', 'PAYMENT_RUN'] },
  { key: 'cash', types: ['CASH_TRANSFER', 'EMPLOYEE_CASH'] },
  { key: 'inventory', types: ['STOCK_MOVEMENT', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER'] },
  { key: 'assets', types: ['FIXED_ASSET', 'ASSET_COUNT', 'PAYROLL_RUN', 'PROJECT'] },
  { key: 'records', types: ['CUSTOMER', 'SUPPLIER', 'ITEM', 'EMPLOYEE'] },
];

export const blankSeries = (type: SeriesType): SeriesForm => ({ prefix: PREFIX[type], nextNumber: '1', digits: '6' });
export const seriesForm = (s: Series): SeriesForm => ({ prefix: s.prefix, nextNumber: String(s.nextNumber), digits: String(s.digits) });

/** A number as the series writes it. */
export const seriesNumber = (prefix: string, n: number, digits: number) => `${prefix}${String(n).padStart(digits, '0')}`;

/** What stops the form being sent, or null. */
export function seriesProblem(f: SeriesForm): SeriesProblem | null {
  if (f.prefix.trim().length > 30 || /[\s,;"']/.test(f.prefix.trim())) return 'prefix';
  if (!/^\d{1,12}$/.test(f.nextNumber.trim()) || Number(f.nextNumber) < 1) return 'next';
  if (!/^\d{1,2}$/.test(f.digits.trim()) || Number(f.digits) < 1 || Number(f.digits) > 12) return 'digits';
  return null;
}

/** The number the form would give next, or null while it has a problem. */
export const seriesPreview = (f: SeriesForm) => (seriesProblem(f) ? null : seriesNumber(f.prefix.trim(), Number(f.nextNumber), Number(f.digits)));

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
  ((await (await send(token, path(entityId), 'GET', undefined, 'Unable to load the numbering', fetcher)).json()) as { series: Series[] }).series;
export const saveSeries = async (token: string | null, entityId: string, type: SeriesType, f: SeriesForm, fetcher: Fetch = fetch) =>
  (await (await send(token, path(entityId, `/${type}`), 'PUT',
    { prefix: f.prefix.trim(), nextNumber: Number(f.nextNumber), digits: Number(f.digits) }, 'Unable to save the numbering', fetcher)).json()) as Series;
export const removeSeries = async (token: string | null, entityId: string, type: SeriesType, fetcher: Fetch = fetch) => {
  await send(token, path(entityId, `/${type}`), 'DELETE', undefined, 'Unable to stop the numbering', fetcher);
};

/** The series for a document, if the company has one (a failed load counts as none: numbers are then typed). */
export async function seriesFor(token: string | null, entityId: string, type: SeriesType, fetcher: Fetch = fetch): Promise<Series | null> {
  try {
    return (await listSeries(token, entityId, fetcher)).find((s) => s.type === type) ?? null;
  } catch {
    return null;
  }
}
