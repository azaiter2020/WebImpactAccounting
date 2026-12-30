/**
 * Sales price lists (API: /api/v1/entities/:id/price-lists and /price-lookup):
 * each item's price in one currency from a date on. A customer may follow one
 * list; quotation and sales order lines for that customer start at the list's
 * price of the document's day, which can still be typed over.
 */

import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { csvExport, csvSample, runCsvImport, type CsvImportFile, type CsvImportOutcome } from './csv-import';
import { problemIn, type Problem } from './form-problem';

type Fetch = typeof fetch;

export type PriceList = { id: string; code: string; name: string; currency: string; is_active: boolean; item_count?: number; customer_count?: number };
export type ListPrice = {
  id: string; item_id: string; item_code: string; item_name: string; item_name_ar?: string | null; uom?: string | null;
  valid_from: string; unit_price: string; current: boolean;
};
export type PriceListDetail = PriceList & {
  date: string; prices: ListPrice[]; customers: Array<{ id: string; code: string; name: string; currency: string }>;
};
/** What a document for the customer starts at: 'yes' (prices given), or why not: no list, list not used, list in another currency. */
export type PriceLookup = {
  priceList: { id: string; code: string; name: string; currency: string } | null;
  applies: 'yes' | 'none' | 'inactive' | 'currency';
  prices: Array<{ itemId: string; unitPrice: string; validFrom: string }>;
};

const root = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const one = (entityId: string, id: string) => `${root(entityId)}/price-lists/${encodeURIComponent(id)}`;

async function call<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? (undefined as T) : response.json();
}

export async function listPriceLists(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<PriceList[]> {
  return (await call<{ priceLists: PriceList[] }>(fetcher, `${root(entityId)}/price-lists`, token, 'GET', undefined, 'Unable to load the price lists')).priceLists;
}

export function getPriceList(token: string | null, entityId: string, id: string, date: string, fetcher: Fetch = fetch): Promise<PriceListDetail> {
  return call(fetcher, `${one(entityId, id)}?date=${encodeURIComponent(date)}`, token, 'GET', undefined, 'Unable to load the price list');
}

export function createPriceList(token: string | null, entityId: string, body: { code: string; name: string; currency: string }, fetcher: Fetch = fetch): Promise<PriceList> {
  return call(fetcher, `${root(entityId)}/price-lists`, token, 'POST', body, 'Unable to save the price list');
}

export function changePriceList(token: string | null, entityId: string, id: string, body: { name?: string; isActive?: boolean }, fetcher: Fetch = fetch): Promise<PriceList> {
  return call(fetcher, one(entityId, id), token, 'PATCH', body, 'Unable to save the price list');
}

export function setPrices(token: string | null, entityId: string, id: string, prices: Array<{ itemId: string; validFrom: string; unitPrice: string }>, fetcher: Fetch = fetch,
): Promise<{ saved: number }> {
  return call(fetcher, `${one(entityId, id)}/prices`, token, 'POST', { prices }, 'Unable to save the prices');
}

export function removePrice(token: string | null, entityId: string, id: string, priceId: string, fetcher: Fetch = fetch): Promise<void> {
  return call(fetcher, `${one(entityId, id)}/prices/${encodeURIComponent(priceId)}`, token, 'DELETE', undefined, 'Unable to remove the price');
}

export function addListCustomer(token: string | null, entityId: string, id: string, customerId: string, fetcher: Fetch = fetch): Promise<unknown> {
  return call(fetcher, `${one(entityId, id)}/customers`, token, 'POST', { customerId }, 'Unable to put the customer on the list');
}

export function removeListCustomer(token: string | null, entityId: string, id: string, customerId: string, fetcher: Fetch = fetch): Promise<void> {
  return call(fetcher, `${one(entityId, id)}/customers/${encodeURIComponent(customerId)}`, token, 'DELETE', undefined, 'Unable to take the customer off the list');
}

export function lookupPrices(token: string | null, entityId: string, q: { customerId: string; date: string; currency: string }, fetcher: Fetch = fetch): Promise<PriceLookup> {
  const query = new globalThis.URLSearchParams(q).toString();
  return call(fetcher, `${root(entityId)}/price-lookup?${query}`, token, 'GET', undefined, 'Unable to look up the prices');
}

// ---------- Prices on document lines ----------

/** The prices by item, as typed text ('12.5000' -> '12.5'); empty unless the list applies. */
export function priceMap(lookup: PriceLookup | null): Record<string, string> {
  if (!lookup || lookup.applies !== 'yes') return {};
  return Object.fromEntries(lookup.prices.map((p) => [p.itemId, amountString(parseAmount(p.unitPrice) ?? BigInt(0))]));
}

/**
 * A line's price once its item is chosen: the list's price when the line has no price yet or still
 * has the list's price for the item it had before (it was filled, not typed); otherwise what was typed.
 */
export function priceForItem(line: { itemId: string; unitPrice: string }, itemId: string, prices: Record<string, string>): string {
  const filled = !line.unitPrice.trim() || (line.itemId !== '' && prices[line.itemId] === line.unitPrice);
  return filled ? prices[itemId] ?? '' : line.unitPrice;
}

/** Lines with an item and no price yet take the list's price (when prices arrive after the lines). */
export function fillEmptyPrices<L extends { itemId: string; unitPrice: string }>(lines: L[], prices: Record<string, string>): L[] {
  return lines.map((l) => (l.itemId && !l.unitPrice.trim() && prices[l.itemId] !== undefined ? { ...l, unitPrice: prices[l.itemId]! } : l));
}

/** A line under the order lines saying where prices come from, or null when the customer has no list. */
export function priceNote(lookup: PriceLookup | null, locale: Locale = 'en'): string | null {
  if (!lookup?.priceList) return null;
  const T = (key: MessageKey, vars: Record<string, string>) => translate(locale, key, vars);
  const vars = { code: lookup.priceList.code, name: lookup.priceList.name, currency: lookup.priceList.currency };
  if (lookup.applies === 'inactive') return T('plist.note.inactive', vars);
  if (lookup.applies === 'currency') return T('plist.note.currency', vars);
  return T('plist.note.yes', vars);
}

// ---------- The price form on the list screen ----------

export type PriceRow = { itemId: string; validFrom: string; unitPrice: string };

/** What stops the prices being saved, in the locale, or null. */
export function priceRowsProblem(rows: PriceRow[], locale: Locale = 'en'): Problem | null {
  const T = (key: MessageKey, vars: Record<string, string | number> = {}) => translate(locale, key, vars);
  if (rows.length === 0) return { text: T('arap.addLine') };
  for (const [index, row] of rows.entries()) {
    const n = index + 1;
    if (!row.itemId) return problemIn(`line-${n}-item`, T('ord.problem.item', { n }));
    if (!row.validFrom) return problemIn(`line-${n}-from`, T('plist.problem.from', { n }));
    if (!row.unitPrice.trim() || parseAmount(row.unitPrice) === null) return problemIn(`line-${n}-price`, T('arap.linePrice', { n }));
    if (rows.findIndex((r) => r.itemId === row.itemId && r.validFrom === row.validFrom) !== index) return problemIn(`line-${n}-from`, T('err.price_given_twice', { row: n }));
  }
  return null;
}

export const priceRowsRequest = (rows: PriceRow[]) =>
  rows.map((r) => ({ itemId: r.itemId, validFrom: r.validFrom, unitPrice: amountString(parseAmount(r.unitPrice)!) }));

/** A price read from a CSV file: replaces is the price the list already has for that item and date, if any. */
export type ImportedPrice = { itemCode: string; itemName: string; validFrom: string; unitPrice: string; replaces: string | null };

const listUrl = (entityId: string, id: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/price-lists/${encodeURIComponent(id)}`;

/** Check a file of prices for the list (dryRun) or set them, all or none. */
export function importPrices(token: string, entityId: string, id: string, file: CsvImportFile, dryRun: boolean, fetcher: Fetch = fetch): Promise<CsvImportOutcome<ImportedPrice>> {
  return runCsvImport<ImportedPrice>(token, `${listUrl(entityId, id)}/import`, file, dryRun, { rowsKey: 'prices', subject: 'item' }, fetcher);
}

export const samplePriceCsv = (token: string, entityId: string, fetcher: Fetch = fetch) =>
  csvSample(token, `/api/v1/entities/${encodeURIComponent(entityId)}/price-lists/import/sample`, fetcher);

/** Every price on the list (all dates) as CSV, in the import's columns. */
export const exportPrices = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) => csvExport(token, `${listUrl(entityId, id)}/export`, fetcher);
