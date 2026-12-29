/** The tax of posted invoices and credit notes over a period (API: GET /entities/:id/tax-summary), for the tax return. */
import { readApiError } from './api-error';

export type TaxTotal = { direction: string; taxable_amount: string | number; tax_amount: string | number };
export type TaxCodeTotal = TaxTotal & {
  tax_code_id: string; tax_code: string; name_en: string; name_ar: string | null; rate: string | number | null;
  reporting_box: string | null; recoverability?: string | null; transactions: number;
};
export type TaxSummary = {
  summary: TaxTotal[];
  byCode: TaxCodeTotal[];
  withoutCode: Array<TaxTotal & { transactions: number }>;
  untaxed: Array<{ direction: string; net_amount: string | number; transactions: number }>;
};

/** The calendar quarter a day (YYYY-MM-DD) is in: what a VAT return usually covers. */
export function quarterOf(day: string): { from: string; to: string } {
  const year = Number(day.slice(0, 4));
  const first = Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3;
  const iso = (month: number, date: number) => new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);
  return { from: iso(first, 1), to: iso(first + 3, 0) };
}

export async function loadTaxSummary(token: string, entityId: string, from: string, to: string, fetcher: typeof fetch = fetch): Promise<TaxSummary> {
  const query = new globalThis.URLSearchParams({ dateFrom: from, dateTo: to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/tax-summary?${query.toString()}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the page');
  const body = await response.json() as Partial<TaxSummary>;
  return { summary: body.summary ?? [], byCode: body.byCode ?? [], withoutCode: body.withoutCode ?? [], untaxed: body.untaxed ?? [] };
}
