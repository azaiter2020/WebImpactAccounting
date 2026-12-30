import { ApiError, readApiError } from './api-error';

/**
 * Stock counts (API: /entities/:id/stock-counts): a sheet for one warehouse on
 * a day listing what is expected there; the counter enters what was found and
 * someone else posts it, which records a COUNT movement for every line.
 */

export type StockCountLine = {
  lineNumber: number; itemId: string; itemCode: string; itemName: string; itemNameAr: string | null; uom: string | null;
  expected: string; onHand: string; counted: string | null; unitCost: string | null;
  difference: string | null; differenceValue: string | null; movementNumber: string | null;
};
export type StockCountStatus = 'DRAFT' | 'POSTED' | 'CANCELLED';
export type StockCountHeader = {
  id: string; countNumber: string; countDate: string; status: StockCountStatus; note: string | null;
  warehouse: { id: string; code: string; name: string; nameAr: string | null };
  createdBy: string; createdAt: string; countedBy: string | null; countedAt: string | null; postedBy: string | null; postedAt: string | null;
};
export type StockCountSummary = StockCountHeader & { lines: number; countedLines: number };
export type StockCount = StockCountHeader & { lines: StockCountLine[] };

export type NewCountForm = { countNumber: string; warehouseId: string; countDate: string; note: string; includeZero: boolean };
export type NewCountProblem = 'number' | 'warehouse' | 'date';

export function newCountRequest(form: NewCountForm, idempotencyKey: string, /** The company numbers these left empty. */ numbered = false): { body: Record<string, unknown> } | { problem: NewCountProblem } {
  if (!form.countNumber.trim() && !numbered) return { problem: 'number' };
  if (!form.warehouseId) return { problem: 'warehouse' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.countDate)) return { problem: 'date' };
  return {
    body: {
      countNumber: form.countNumber.trim(), warehouseId: form.warehouseId, countDate: form.countDate,
      ...(form.note.trim() ? { note: form.note.trim() } : {}), ...(form.includeZero ? { includeZero: true } : {}), idempotencyKey,
    },
  };
}

/** What is typed on the sheet for a line: the count and, for stock found where there is none to average, its cost. */
export type CountEntry = { counted: string; unitCost: string };

const decimalText = (text: string, places: number) => new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(text.trim());

/** 10.000000 -> 10. */
export const trimmed = (value: string | null) => (value === null ? '' : value.includes('.') ? value.replace(/\.?0+$/, '') : value);

export const entriesOf = (count: StockCount): Record<string, CountEntry> =>
  Object.fromEntries(count.lines.map((l) => [l.itemId, { counted: trimmed(l.counted), unitCost: trimmed(l.unitCost) }]));

/**
 * The lines to send: those whose entry differs from what the sheet holds (a blank count clears it).
 * Or the first item whose entry is not a number, and which of its two entries that is.
 */
export function changedLines(count: StockCount, entries: Record<string, CountEntry>):
  { lines: Array<{ itemId: string; countedQuantity: string | null; unitCost: string | null }> } | { badItem: string; itemId: string; wrong: 'count' | 'cost' } {
  const lines = [];
  for (const [itemId, entry] of Object.entries(entries)) {
    const line = count.lines.find((l) => l.itemId === itemId);
    const counted = entry.counted.trim();
    const cost = entry.unitCost.trim();
    const wrong = counted && !decimalText(counted, 6) ? 'count' : cost && !decimalText(cost, 4) ? 'cost' : null;
    if (wrong) return { badItem: line?.itemCode ?? itemId, itemId, wrong };
    if (line && counted === trimmed(line.counted) && cost === trimmed(line.unitCost)) continue;
    lines.push({ itemId, countedQuantity: counted || null, unitCost: cost || null });
  }
  return { lines };
}

/** An ApiError naming the sheet line that could not be posted. */
export type CountLineError = ApiError & { countLine?: { line: number; item: string } };

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/stock-counts`;
const headers = (token: string | null, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function send<T>(fetcher: Fetch, url: string, token: string | null, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, { method, headers: headers(token, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
  if (!response.ok) {
    const raw = await response.clone().json().catch(() => null) as { countLine?: { line: number; item: string } } | null;
    const error = await readApiError(response, fallback) as CountLineError;
    if (raw?.countLine) error.countLine = raw.countLine;
    throw error;
  }
  return (await response.json()) as T;
}

export async function listStockCounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<StockCountSummary[]> {
  return (await send<{ counts: StockCountSummary[] }>(fetcher, base(entityId), token, 'GET', undefined, 'Unable to load the stock counts')).counts;
}
export const getStockCount = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<StockCount>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, token, 'GET', undefined, 'Unable to load the stock count');
export const createStockCount = (token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<StockCount>(fetcher, base(entityId), token, 'POST', body, 'Unable to make the stock count');
export const saveCounts = (token: string | null, entityId: string, id: string, lines: unknown[], fetcher: Fetch = fetch) =>
  send<StockCount>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/lines`, token, 'PUT', { lines }, 'Unable to save the counts');
export const postStockCount = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<StockCount>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/post`, token, 'POST', undefined, 'Unable to post the stock count');
export const cancelStockCount = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<StockCount>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/cancel`, token, 'POST', undefined, 'Unable to cancel the stock count');
