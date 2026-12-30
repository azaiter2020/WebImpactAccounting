import { describe, expect, it } from 'vitest';
import { changedLines, entriesOf, newCountRequest, postStockCount, type StockCount } from './stock-counts';

const count = {
  id: 'c', countNumber: 'SC-1', countDate: '2026-12-05', status: 'DRAFT', note: null, warehouse: { id: 'w', code: 'MAIN', name: 'Main', nameAr: null },
  createdBy: 'A', createdAt: '', countedBy: null, countedAt: null, postedBy: null, postedAt: null,
  lines: [
    { lineNumber: 1, itemId: 'p', itemCode: 'PIPE', itemName: 'Pipe', itemNameAr: null, uom: 'EA', expected: '10.000000', onHand: '10.000000',
      counted: '8.000000', unitCost: null, difference: '-2.000000', differenceValue: '-10.0000', movementNumber: null },
    { lineNumber: 2, itemId: 'v', itemCode: 'VALVE', itemName: 'Valve', itemNameAr: null, uom: 'EA', expected: '4.000000', onHand: '4.000000',
      counted: null, unitCost: null, difference: null, differenceValue: null, movementNumber: null },
  ],
} as StockCount;

describe('stock count sheet', () => {
  it('asks for a number, warehouse and date', () => {
    const form = { countNumber: ' SC-1 ', warehouseId: 'w', countDate: '2026-12-05', note: '', includeZero: true };
    expect(newCountRequest(form, 'k')).toEqual({ body: { countNumber: 'SC-1', warehouseId: 'w', countDate: '2026-12-05', includeZero: true, idempotencyKey: 'k' } });
    expect(newCountRequest({ ...form, countNumber: '' }, 'k')).toEqual({ problem: 'number' });
    expect(newCountRequest({ ...form, countNumber: '' }, 'k', true)).toHaveProperty('body.countNumber', '');
    expect(newCountRequest({ ...form, warehouseId: '' }, 'k')).toEqual({ problem: 'warehouse' });
  });

  it('sends only the lines changed, a blank count clearing it, and names a count that is not a number', () => {
    const entries = entriesOf(count);
    expect(entries).toEqual({ p: { counted: '8', unitCost: '' }, v: { counted: '', unitCost: '' } });
    expect(changedLines(count, entries)).toEqual({ lines: [] });
    expect(changedLines(count, { ...entries, v: { counted: '4', unitCost: '' }, p: { counted: '', unitCost: '' } })).toEqual({ lines: [
      { itemId: 'p', countedQuantity: null, unitCost: null }, { itemId: 'v', countedQuantity: '4', unitCost: null },
    ] });
    expect(changedLines(count, { ...entries, x: { counted: '2', unitCost: '1.5' } })).toEqual({ lines: [{ itemId: 'x', countedQuantity: '2', unitCost: '1.5' }] });
    expect(changedLines(count, { ...entries, v: { counted: 'four', unitCost: '' } })).toEqual({ badItem: 'VALVE', itemId: 'v', wrong: 'count' });
    expect(changedLines(count, { ...entries, v: { counted: '4', unitCost: 'x' } })).toEqual({ badItem: 'VALVE', itemId: 'v', wrong: 'cost' });
  });

  it('keeps the line a refused posting names', async () => {
    const fetcher = (async () => new Response(JSON.stringify({ error: 'No average', code: 'no_average_cost', countLine: { line: 3, item: 'SEAL' } }), { status: 400 })) as unknown as typeof fetch;
    await expect(postStockCount('t', 'e', 'c', fetcher)).rejects.toMatchObject({ code: 'no_average_cost', countLine: { line: 3, item: 'SEAL' } });
  });
});
