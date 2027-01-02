import { readApiError } from './api-error';
import { csvField } from './reports';

/**
 * The stock card of one item (API: GET /entities/:id/items/:itemId/stock-card):
 * its opening, every posted movement in a window with the running balance, and
 * its closing. For the whole company it carries values; for one warehouse only
 * quantities (a transfer keeps only a rounded cost, so a warehouse's past value
 * can't be rebuilt exactly).
 */

export type StockCardLine = {
  movementId: string; date: string; number: string; type: string;
  fromWarehouse: string | null; toWarehouse: string | null; orderNumber: string | null; invoiceNumber?: string | null; journalNumber: string | null;
  quantityIn: string; quantityOut: string; valueChange: string | null; unitCost: string | null;
  balanceQuantity: string; balanceValue: string | null;
};
export type StockCard = {
  item: { id: string; code: string; name: string; nameAr: string | null; unit: string | null };
  warehouse: { id: string; code: string; name: string; nameAr: string | null } | null;
  fromDate: string; toDate: string; currency: string;
  opening: { quantity: string; value: string | null };
  lines: StockCardLine[];
  totals: { quantityIn: string; quantityOut: string; valueIn: string | null; valueOut: string | null };
  closing: { quantity: string; value: string | null; averageCost: string | null };
};

type Fetch = typeof fetch;

export async function loadStockCard(
  token: string | null, entityId: string, query: { itemId: string; warehouseId: string; fromDate: string; toDate: string }, fetcher: Fetch = fetch,
): Promise<StockCard> {
  const q = new globalThis.URLSearchParams({ fromDate: query.fromDate, toDate: query.toDate });
  if (query.warehouseId) q.set('warehouseId', query.warehouseId);
  const url = `/api/v1/entities/${encodeURIComponent(entityId)}/items/${encodeURIComponent(query.itemId)}/stock-card?${q.toString()}`;
  const response = await fetcher(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the stock card');
  return response.json();
}

/** Where a line's goods went: "MAIN → BRANCH" for a transfer, else the one warehouse. */
export function cardPlace(line: Pick<StockCardLine, 'fromWarehouse' | 'toWarehouse'>): string {
  if (line.fromWarehouse && line.toWarehouse) return `${line.fromWarehouse} → ${line.toWarehouse}`;
  return line.fromWarehouse ?? line.toWarehouse ?? '';
}

/**
 * The card as a spreadsheet: an opening row, a row per movement, a closing row.
 * `head` names all ten columns: date, number, type, warehouse, reference, in,
 * out, value change, balance, balance value; a warehouse's card drops the two
 * value columns.
 */
/** Whether the card carries values: one of all warehouses does, for whoever may see what stock costs. */
export const cardHasValues = (card: StockCard) => card.warehouse === null && card.opening.value !== null;

export function stockCardCsv(card: StockCard, head: string[], typeName: (type: string) => string, words: { opening: string; closing: string }): string {
  const cell = csvField;
  // Without values (one warehouse, or costs hidden) the value change and balance value columns go.
  const keep = (r: string[]) => (cardHasValues(card) ? r : r.filter((_, i) => i !== 7 && i !== 9));
  const rows: string[][] = [
    head,
    [card.fromDate, '', words.opening, '', '', '', '', '', card.opening.quantity, card.opening.value ?? ''],
    ...card.lines.map((l) => [l.date, l.number, typeName(l.type), cardPlace(l), l.orderNumber ?? l.invoiceNumber ?? l.journalNumber ?? '',
      l.quantityIn, l.quantityOut, l.valueChange ?? '', l.balanceQuantity, l.balanceValue ?? '']),
    [card.toDate, '', words.closing, '', '', card.totals.quantityIn, card.totals.quantityOut, '', card.closing.quantity, card.closing.value ?? ''],
  ];
  return rows.map((r) => keep(r).map(cell).join(',')).join('\r\n');
}
