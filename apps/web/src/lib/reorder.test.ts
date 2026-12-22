import { describe, expect, it } from 'vitest';
import { choiceOf, choicesReady, draftOrders, levelFormOf, levelRequest, listStockToReorder, removeReorderLevel, type ReorderLine } from './reorder';

const line = (id: string, supplier: string | null, currency: string | null, more: Partial<ReorderLine> = {}): ReorderLine => ({
  id, itemId: `item-${id}`, itemCode: id, itemName: id, itemNameAr: null, warehouseId: 'wh', warehouseCode: 'MAIN', warehouseName: 'Main', warehouseNameAr: null,
  reorderPoint: '10.000000', reorderQuantity: '25.000000', supplier: supplier ? { id: supplier, code: supplier.toUpperCase(), name: supplier, nameAr: null, currency: supplier === 's3' ? 'GBP' : null } : null,
  updatedAt: '', onHand: '4.000000', onOrder: '0.000000', committed: '0.000000', expected: '4.000000', suggested: '25.000000',
  lastPrice: currency ? { unitPrice: '3.5000', currency, orderDate: '2026-12-01', orderNumber: 'PO-1' } : null, ...more,
});

describe('reorder level form', () => {
  it('builds the request or names the first thing wrong', () => {
    const form = { itemId: 'i', warehouseId: 'w', reorderPoint: '0', reorderQuantity: '2.5', supplierId: '' };
    expect(levelRequest(form)).toEqual({ body: { itemId: 'i', warehouseId: 'w', reorderPoint: '0', reorderQuantity: '2.5', supplierId: null } });
    expect(levelRequest({ ...form, itemId: '' })).toEqual({ problem: 'item' });
    expect(levelRequest({ ...form, warehouseId: '' })).toEqual({ problem: 'warehouse' });
    expect(levelRequest({ ...form, reorderPoint: '-1' })).toEqual({ problem: 'point' });
    expect(levelRequest({ ...form, reorderQuantity: '0' })).toEqual({ problem: 'quantity' });
    expect(levelFormOf(line('a', 's', null))).toMatchObject({ reorderPoint: '10', reorderQuantity: '25', supplierId: 's' });
  });
});

describe('draft purchase orders from the stock to reorder', () => {
  it('makes one order per supplier, in the currency of its last prices, leaving out lines without a supplier', () => {
    const lines = [line('a', 's1', 'EUR'), line('b', 's1', 'EUR'), line('c', 's2', 'EUR'), line('d', 's2', 'USD'), line('e', null, null), line('f', 's3', null)];
    const chosen = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, choiceOf(lines.find((l) => l.id === id)!)]));
    const orders = draftOrders(lines, chosen, '2026-12-22', 'USD');
    expect(orders.map((o) => [o.supplier.code, o.form.orderNumber, o.form.currency, o.form.lines.length]))
      .toEqual([['S1', 'RO-20261222-S1', 'EUR', 2], ['S2', 'RO-20261222-S2', 'USD', 2], ['S3', 'RO-20261222-S3', 'GBP', 1]]);
    expect(orders[0]!.form.lines[0]).toEqual({ itemId: 'item-a', warehouseId: 'wh', quantity: '25', unitPrice: '3.5', discountAmount: '0', taxAmount: '0' });
  });

  it('is ready only with quantities above zero and prices given', () => {
    expect(choicesReady({ a: { quantity: '25', unitPrice: '3.5' } })).toBe(true);
    expect(choicesReady({ a: { quantity: '0', unitPrice: '3.5' } })).toBe(false);
    expect(choicesReady({ a: { quantity: '5', unitPrice: '' } })).toBe(false);
    expect(choiceOf(line('a', 's', null))).toEqual({ quantity: '25', unitPrice: '' });
  });
});

describe('reorder requests', () => {
  it('asks for all levels when told to, and throws refusals', async () => {
    const urls: string[] = [];
    const ok = (async (url: string) => { urls.push(url); return new Response(JSON.stringify({ lines: [] }), { status: 200 }); }) as unknown as typeof fetch;
    await listStockToReorder('t', 'e', true, ok);
    expect(urls[0]).toBe('/api/v1/entities/e/stock-to-reorder?all=true');
    const refused = (async () => new Response(JSON.stringify({ error: 'No', code: 'reorder_level_not_found' }), { status: 404 })) as unknown as typeof fetch;
    await expect(removeReorderLevel('t', 'e', 'x', refused)).rejects.toMatchObject({ code: 'reorder_level_not_found' });
  });
});
