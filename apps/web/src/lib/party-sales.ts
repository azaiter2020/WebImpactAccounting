/**
 * Sales by customer ('ar', API GET /entities/:id/customers/sales) and purchases by supplier ('ap',
 * GET /entities/:id/suppliers/purchases) over a period, in the company's currency: posted invoices
 * less posted credit notes, before tax, beside the period of equal length just before.
 * By item (GET .../customers/sales-by-item, .../suppliers/purchases-by-item): the same from the
 * documents' lines, per item, lines naming no item in one row. Sales by item also carry each item's
 * cost of goods delivered (stock out to customers less their returns) and so the gross margin.
 */
import { readApiError } from './api-error';
import { parseAmount, subtractAmounts, sumAmounts } from './amounts';
import type { Kind } from './ar-ap';
import { toCsv } from './reports';

type Fetch = typeof fetch;

export type PartySalesRow = {
  partyId: string; code: string; name: string; nameAr: string | null;
  invoices: number; invoiced: string; credits: number; credited: string; net: string; tax: string; previousNet: string; lastInvoice: string | null;
};
export type PartySales = {
  from: string; to: string; previousFrom: string; previousTo: string; currency: string | null;
  rows: PartySalesRow[];
  totals: { invoices: number; invoiced: string; credited: string; net: string; tax: string; previousNet: string };
};

export type ItemSalesRow = {
  itemId: string | null; code: string | null; name: string | null; nameAr: string | null;
  invoices: number; quantity: string; invoiced: string; creditedQuantity: string; credited: string; net: string; previousNet: string;
  /** Sales only (null for purchases; older APIs leave it out): cost of goods delivered, this period and the one before. */
  cost?: string | null; previousCost?: string | null;
  /** The item's category (older APIs leave it out). */
  category?: { code: string; name: string; nameAr: string | null } | null;
};
export type ItemSales = {
  from: string; to: string; previousFrom: string; previousTo: string; currency: string | null;
  rows: ItemSalesRow[];
  totals: { invoiced: string; credited: string; net: string; previousNet: string; cost?: string | null; previousCost?: string | null };
};

/** One item's lines by customer or supplier (GET .../sales-by-item/:itemId; 'none': lines without an item). */
export type ItemParties = {
  from: string; to: string; previousFrom: string; previousTo: string; currency: string | null;
  item: { id: string; code: string; name: string; nameAr: string | null } | null;
  rows: Array<{
    partyId: string; code: string; name: string; nameAr: string | null;
    invoices: number; quantity: string; invoiced: string; creditedQuantity: string; credited: string; net: string; previousNet: string;
  }>;
  totals: { quantity: string; invoiced: string; credited: string; net: string; previousNet: string };
};

export async function getItemParties(token: string | null, entityId: string, kind: Kind, itemId: string | null, from: string, to: string, fetcher: Fetch = fetch): Promise<ItemParties> {
  const query = new globalThis.URLSearchParams({ from, to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${ROUTES[kind]}-by-item/${encodeURIComponent(itemId ?? 'none')}?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, kind === 'ar' ? 'Unable to load the sales' : 'Unable to load the purchases');
  return response.json();
}

/** Whether the report carries costs (sales by item from an API that gives them). */
export const hasCost = (report: ItemSales) => report.totals.cost !== null && report.totals.cost !== undefined;

/** Net sales less the cost of goods delivered. */
export function marginOf(net: string, cost: string | null | undefined): string {
  const [whole, part = ''] = subtractAmounts(net, cost ?? '0').split('.');
  return `${whole}.${part.padEnd(4, '0')}`; // four places, as the API gives amounts
}

/** The margin as a whole percent of net sales; null when net sales are not positive. */
export function marginText(net: string, cost: string | null | undefined): string | null {
  const sales = signed(net);
  const margin = signed(marginOf(net, cost));
  if (sales === null || margin === null || sales <= BigInt(0)) return null;
  const scaled = (margin * BigInt(200)) / sales;
  return `${(scaled + (scaled >= BigInt(0) ? BigInt(1) : -BigInt(1))) / BigInt(2)}%`;
}

/** A signed amount (the API's decimal strings) in ten-thousandths. */
const signed = (v: string): bigint | null => {
  const negative = v.trim().startsWith('-');
  const amount = parseAmount(v.trim().replace(/^-/, ''));
  return amount === null ? null : negative ? -amount : amount;
};
/** Text a spreadsheet would run as a formula is kept as text. */
const asText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const ROUTES: Record<Kind, string> = { ar: 'customers/sales', ap: 'suppliers/purchases' };

export async function getPartySales(token: string | null, entityId: string, kind: Kind, from: string, to: string, fetcher: Fetch = fetch): Promise<PartySales> {
  const query = new globalThis.URLSearchParams({ from, to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${ROUTES[kind]}?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, kind === 'ar' ? 'Unable to load the sales' : 'Unable to load the purchases');
  return response.json();
}

export async function getItemSales(token: string | null, entityId: string, kind: Kind, from: string, to: string, fetcher: Fetch = fetch): Promise<ItemSales> {
  const query = new globalThis.URLSearchParams({ from, to });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/${ROUTES[kind]}-by-item?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, kind === 'ar' ? 'Unable to load the sales' : 'Unable to load the purchases');
  return response.json();
}

/** The change from the period before as a whole percent ('+12%', '-3%'); null when there was nothing before or neither moved. */
export function changeText(net: string, previous: string): string | null {
  const now = signed(net);
  const then = signed(previous);
  if (now === null || then === null || then === BigInt(0)) return null;
  const sign = then < BigInt(0) ? -BigInt(1) : BigInt(1);
  // (now - then) / |then| x 100, rounded half away from zero.
  const scaled = ((now - then) * BigInt(200) * sign) / then;
  const percent = (scaled + (scaled >= BigInt(0) ? BigInt(1) : -BigInt(1))) / BigInt(2);
  return `${percent > BigInt(0) ? '+' : ''}${percent}%`;
}

/** Each party's share of the period's net, as a whole percent; null when the total is not positive. */
export function shareText(net: string, total: string): string | null {
  const part = signed(net);
  const all = signed(total);
  if (part === null || all === null || all <= BigInt(0)) return null;
  return `${(part * BigInt(200) / all + BigInt(1)) / BigInt(2)}%`;
}

/** The report as CSV in the reader's words: one row per party, then the totals. */
export function partySalesCsv(report: PartySales, headings: {
  code: string; party: string; invoices: string; invoiced: string; credited: string; net: string; tax: string; previous: string; totals: string;
}, arabic = false): string {
  return toCsv([
    [headings.code, headings.party, headings.invoices, headings.invoiced, headings.credited, headings.net, headings.tax, headings.previous],
    ...report.rows.map((r) => [asText(r.code), asText(arabic && r.nameAr ? r.nameAr : r.name), r.invoices, r.invoiced, r.credited, r.net, r.tax, r.previousNet]),
    ['', headings.totals, report.totals.invoices, report.totals.invoiced, report.totals.credited, report.totals.net, report.totals.tax, report.totals.previousNet],
  ]);
}

/** The by-item report as CSV in the reader's words; `noItem` names the row of lines without an item. */
/** Whether any item in the report has a category (then the category is shown). */
export const hasCategory = (report: ItemSales): boolean => report.rows.some((r) => Boolean(r.category));

/** A category's name in the language: 'GLASS Glassware'. */
export const categoryText = (category: ItemSalesRow['category'], arabic = false): string =>
  category ? `${category.code} ${arabic && category.nameAr ? category.nameAr : category.name}` : '';

/** One category's items summed: code null holds the items in no category (and lines naming no item). */
export type CategorySalesRow = {
  code: string | null; name: string | null; nameAr: string | null; items: number;
  invoiced: string; credited: string; net: string; previousNet: string; cost?: string | null;
};

const four = (value: string) => { const [whole, part = ''] = value.split('.'); return `${whole}.${part.padEnd(4, '0')}`; };

/** -1, 0 or 1 as amount x is below, at or above y. */
const bigger = (x: string, y: string) => { const d = (signed(x) ?? BigInt(0)) - (signed(y) ?? BigInt(0)); return d > BigInt(0) ? 1 : d < BigInt(0) ? -1 : 0; };

/** The by-item report summed by each item's category, biggest net first, those in no category last. */
export function byCategory(report: ItemSales): CategorySalesRow[] {
  const costed = hasCost(report);
  const groups = new Map<string, ItemSalesRow[]>();
  for (const r of report.rows) {
    const key = r.category?.code ?? '';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const total = (rows: ItemSalesRow[], pick: (r: ItemSalesRow) => string | null | undefined) => four(sumAmounts(rows.map((r) => pick(r) ?? '0')));
  return [...groups.entries()].map(([code, rows]): CategorySalesRow => ({
    code: code || null, name: rows[0]!.category?.name ?? null, nameAr: rows[0]!.category?.nameAr ?? null,
    items: rows.filter((r) => r.itemId !== null).length,
    invoiced: total(rows, (r) => r.invoiced), credited: total(rows, (r) => r.credited), net: total(rows, (r) => r.net),
    previousNet: total(rows, (r) => r.previousNet), ...(costed ? { cost: total(rows, (r) => r.cost) } : {}),
  })).sort((a, b) => (a.code === null ? 1 : 0) - (b.code === null ? 1 : 0) || bigger(b.net, a.net) || (a.code ?? '').localeCompare(b.code ?? ''));
}

export function categorySalesCsv(report: ItemSales, headings: {
  code: string; category: string; noCategory: string; items: string; invoiced: string; credited: string; net: string; previous: string; totals: string;
  cost?: string; margin?: string; marginPercent?: string;
}, arabic = false): string {
  const costed = hasCost(report);
  const costs = (r: { net: string; cost?: string | null }) => (costed ? [r.cost ?? '0.0000', marginOf(r.net, r.cost), marginText(r.net, r.cost) ?? ''] : []);
  return toCsv([
    [headings.code, headings.category, headings.items, headings.invoiced, headings.credited, headings.net,
      ...(costed ? [headings.cost ?? 'Cost', headings.margin ?? 'Margin', headings.marginPercent ?? 'Margin %'] : []), headings.previous],
    ...byCategory(report).map((r) => [
      asText(r.code ?? ''), asText(r.code === null ? headings.noCategory : (arabic && r.nameAr ? r.nameAr : r.name) ?? ''),
      r.items, r.invoiced, r.credited, r.net, ...costs(r), r.previousNet,
    ]),
    ['', headings.totals, '', report.totals.invoiced, report.totals.credited, report.totals.net, ...costs(report.totals), report.totals.previousNet],
  ]);
}

export function itemSalesCsv(report: ItemSales, headings: {
  code: string; item: string; category?: string; noItem: string; invoices: string; quantity: string; invoiced: string; creditedQuantity: string; credited: string; net: string; previous: string; totals: string;
  cost?: string; margin?: string; marginPercent?: string;
}, arabic = false): string {
  const costed = hasCost(report);
  const costs = (r: { net: string; cost?: string | null }) => (costed ? [r.cost ?? '0.0000', marginOf(r.net, r.cost), marginText(r.net, r.cost) ?? ''] : []);
  const grouped = hasCategory(report);
  const cat = (r: ItemSalesRow) => (grouped ? [asText(categoryText(r.category, arabic))] : []);
  return toCsv([
    [headings.code, headings.item, ...(grouped ? [headings.category ?? 'Category'] : []), headings.invoices, headings.quantity, headings.invoiced, headings.creditedQuantity, headings.credited, headings.net,
      ...(costed ? [headings.cost ?? 'Cost', headings.margin ?? 'Margin', headings.marginPercent ?? 'Margin %'] : []), headings.previous],
    ...report.rows.map((r) => [
      asText(r.code ?? ''), asText(r.itemId === null ? headings.noItem : (arabic && r.nameAr ? r.nameAr : r.name) ?? ''), ...cat(r),
      r.invoices, r.quantity, r.invoiced, r.creditedQuantity, r.credited, r.net, ...costs(r), r.previousNet,
    ]),
    ['', headings.totals, ...(grouped ? [''] : []), '', '', report.totals.invoiced, '', report.totals.credited, report.totals.net, ...costs(report.totals), report.totals.previousNet],
  ]);
}

/** The first day of the month `today` is in. */
export const monthStart = (today: string) => `${today.slice(0, 8)}01`;
