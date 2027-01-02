import { describe, expect, it, vi } from 'vitest';
import { cardPlace, loadStockCard, stockCardCsv, type StockCard } from './stock-card';

const card: StockCard = {
  item: { id: 'b', code: 'BOLT', name: 'Bolt', nameAr: null, unit: 'EA' }, warehouse: null,
  fromDate: '2026-12-05', toDate: '2026-12-31', currency: 'USD',
  opening: { quantity: '30.000000', value: '360.0000' },
  lines: [
    { movementId: '1', date: '2026-12-10', number: 'I1', type: 'ISSUE', fromWarehouse: 'MAIN', toWarehouse: null, orderNumber: 'SO-1', journalNumber: 'JE-9',
      quantityIn: '0.000000', quantityOut: '5.000000', valueChange: '-60.0000', unitCost: '12.0000', balanceQuantity: '25.000000', balanceValue: '300.0000' },
    { movementId: '2', date: '2026-12-12', number: 'T1, moved', type: 'TRANSFER', fromWarehouse: 'MAIN', toWarehouse: 'BRANCH', orderNumber: null, journalNumber: null,
      quantityIn: '0.000000', quantityOut: '0.000000', valueChange: '0.0000', unitCost: '12.0000', balanceQuantity: '25.000000', balanceValue: '300.0000' },
  ],
  totals: { quantityIn: '0.000000', quantityOut: '5.000000', valueIn: '0.0000', valueOut: '60.0000' },
  closing: { quantity: '25.000000', value: '300.0000', averageCost: '12.0000' },
};
const head = ['Date', 'No', 'Type', 'Warehouse', 'Ref', 'In', 'Out', 'Value', 'Balance', 'Balance value'];

describe('stock card', () => {
  it('names where the goods went', () => {
    expect(cardPlace({ fromWarehouse: 'MAIN', toWarehouse: 'BRANCH' })).toBe('MAIN → BRANCH');
    expect(cardPlace({ fromWarehouse: null, toWarehouse: 'MAIN' })).toBe('MAIN');
    expect(cardPlace({ fromWarehouse: null, toWarehouse: null })).toBe('');
  });

  it('writes the company card with values, opening and closing rows', () => {
    expect(stockCardCsv(card, head, (t) => t.toLowerCase(), { opening: 'Opening', closing: 'Closing' }).split('\r\n')).toEqual([
      'Date,No,Type,Warehouse,Ref,In,Out,Value,Balance,Balance value',
      '2026-12-05,,Opening,,,,,,30.000000,360.0000',
      '2026-12-10,I1,issue,MAIN,SO-1,0.000000,5.000000,-60.0000,25.000000,300.0000',
      '2026-12-12,"T1, moved",transfer,MAIN → BRANCH,,0.000000,0.000000,0.0000,25.000000,300.0000',
      '2026-12-31,,Closing,,,0.000000,5.000000,,25.000000,300.0000',
    ]);
  });

  it('drops the value columns from a warehouse card', () => {
    const one = { ...card, warehouse: { id: 'w', code: 'MAIN', name: 'Main', nameAr: null }, opening: { quantity: '30.000000', value: null } };
    const rows = stockCardCsv(one, head, (t) => t, { opening: 'Opening', closing: 'Closing' }).split('\r\n');
    expect(rows[0]).toBe('Date,No,Type,Warehouse,Ref,In,Out,Balance');
    expect(rows[1]).toBe('2026-12-05,,Opening,,,,,30.000000');
  });

  it('drops them from the company card when costs are hidden from the reader', () => {
    const hidden = { ...card, opening: { quantity: '30.000000', value: null }, lines: card.lines.map((l) => ({ ...l, valueChange: null, unitCost: null, balanceValue: null })) };
    expect(stockCardCsv(hidden, head, (t) => t, { opening: 'Opening', closing: 'Closing' }).split('\r\n')[1]).toBe('2026-12-05,,Opening,,,,,30.000000');
  });

  it('asks for one warehouse only when one is chosen', async () => {
    const fetcher = vi.fn(async (..._: Parameters<typeof fetch>) => new Response(JSON.stringify(card), { status: 200 }));
    await loadStockCard('tok', 'e', { itemId: 'b', warehouseId: '', fromDate: '2026-12-01', toDate: '2026-12-31' }, fetcher as typeof fetch);
    await loadStockCard('tok', 'e', { itemId: 'b', warehouseId: 'w', fromDate: '2026-12-01', toDate: '2026-12-31' }, fetcher as typeof fetch);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/e/items/b/stock-card?fromDate=2026-12-01&toDate=2026-12-31',
      '/api/v1/entities/e/items/b/stock-card?fromDate=2026-12-01&toDate=2026-12-31&warehouseId=w',
    ]);
  });
});
