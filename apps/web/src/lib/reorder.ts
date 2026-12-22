import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import type { OrderForm } from './orders';

/**
 * Reorder levels and the stock to reorder (API: /entities/:id/reorder-levels,
 * /entities/:id/stock-to-reorder). A level says, for an item in a warehouse,
 * at what stock to buy more and how much at a time. The list sets it against
 * on hand + still to come on open purchase orders - still to go on open sales
 * orders, and suggests whole reorder quantities; draft purchase orders can be
 * made from it, one per supplier.
 */

type Named = { id: string; code: string; name: string; nameAr: string | null; currency?: string | null };
export type ReorderLevel = {
  id: string; itemId: string; itemCode: string; itemName: string; itemNameAr: string | null;
  warehouseId: string; warehouseCode: string; warehouseName: string; warehouseNameAr: string | null;
  reorderPoint: string; reorderQuantity: string; supplier: Named | null; updatedAt: string;
};
export type ReorderLine = ReorderLevel & {
  onHand: string; onOrder: string; committed: string; expected: string; suggested: string;
  lastPrice: { unitPrice: string; currency: string; orderDate: string; orderNumber: string } | null;
};

export type LevelForm = { itemId: string; warehouseId: string; reorderPoint: string; reorderQuantity: string; supplierId: string };
export type LevelProblem = 'item' | 'warehouse' | 'point' | 'quantity';

export const emptyLevelForm = (): LevelForm => ({ itemId: '', warehouseId: '', reorderPoint: '', reorderQuantity: '', supplierId: '' });
export const levelFormOf = (l: ReorderLevel): LevelForm => ({
  itemId: l.itemId, warehouseId: l.warehouseId, reorderPoint: trimmed(l.reorderPoint), reorderQuantity: trimmed(l.reorderQuantity), supplierId: l.supplier?.id ?? '',
});

/** 10.000000 -> 10, 2.500000 -> 2.5. */
export function trimmed(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

const quantity = (text: string) => (/^\d+(\.\d{1,6})?$/.test(text.trim()) ? Number(text) : null);

/** The request, or the first thing missing or wrong. */
export function levelRequest(form: LevelForm): { body: Record<string, unknown> } | { problem: LevelProblem } {
  if (!form.itemId) return { problem: 'item' };
  if (!form.warehouseId) return { problem: 'warehouse' };
  if (quantity(form.reorderPoint) === null) return { problem: 'point' };
  const lot = quantity(form.reorderQuantity);
  if (lot === null || lot <= 0) return { problem: 'quantity' };
  return {
    body: {
      itemId: form.itemId, warehouseId: form.warehouseId, reorderPoint: form.reorderPoint.trim(), reorderQuantity: form.reorderQuantity.trim(),
      supplierId: form.supplierId || null,
    },
  };
}

/** What a chosen line goes on the order with: its quantity and price, as typed. */
export type OrderChoice = { quantity: string; unitPrice: string };

/**
 * One draft purchase order per supplier from the chosen lines (lines without a supplier
 * cannot be ordered here). The currency is the last price's when all the supplier's
 * lines agree on one, otherwise the supplier's own, otherwise the company's.
 */
export function draftOrders(lines: ReorderLine[], chosen: Record<string, OrderChoice>, orderDate: string, baseCurrency: string): Array<{ supplier: Named; form: OrderForm }> {
  const bySupplier = new Map<string, { supplier: Named; lines: ReorderLine[] }>();
  for (const line of lines) {
    if (!chosen[line.id] || !line.supplier) continue;
    const group = bySupplier.get(line.supplier.id) ?? { supplier: line.supplier, lines: [] };
    group.lines.push(line);
    bySupplier.set(line.supplier.id, group);
  }
  const day = orderDate.replace(/-/g, '');
  return [...bySupplier.values()].map(({ supplier, lines: own }) => {
    const currencies = new Set(own.map((l) => l.lastPrice?.currency).filter(Boolean));
    const currency = currencies.size === 1 ? [...currencies][0]! : supplier.currency || baseCurrency;
    return {
      supplier,
      form: {
        partyId: supplier.id, orderNumber: `RO-${day}-${supplier.code}`, orderDate, currency,
        lines: own.map((l) => ({
          itemId: l.itemId, warehouseId: l.warehouseId, quantity: chosen[l.id]!.quantity.trim(),
          unitPrice: chosen[l.id]!.unitPrice.trim(), discountAmount: '0', taxAmount: '0',
        })),
      },
    };
  });
}

/** What a chosen line starts with: the suggested quantity and the last price paid. */
export function choiceOf(line: ReorderLine): OrderChoice {
  return { quantity: trimmed(line.suggested), unitPrice: line.lastPrice ? trimmed(line.lastPrice.unitPrice) : '' };
}

/** Whether every chosen quantity is above zero and every price given. */
export function choicesReady(chosen: Record<string, OrderChoice>): boolean {
  return Object.values(chosen).every((c) => (parseAmount(c.quantity) ?? BigInt(0)) > BigInt(0) && parseAmount(c.unitPrice) !== null && c.unitPrice.trim() !== '');
}

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) });

export async function listStockToReorder(token: string | null, entityId: string, all: boolean, fetcher: Fetch = fetch): Promise<ReorderLine[]> {
  const response = await fetcher(`${base(entityId)}/stock-to-reorder${all ? '?all=true' : ''}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the stock to reorder');
  return ((await response.json()) as { lines: ReorderLine[] }).lines;
}

export async function saveReorderLevel(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<ReorderLevel> {
  const response = await fetcher(`${base(entityId)}/reorder-levels`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, 'Unable to save the reorder level');
  return (await response.json()) as ReorderLevel;
}

export async function removeReorderLevel(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/reorder-levels/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await readApiError(response, 'Unable to remove the reorder level');
}
