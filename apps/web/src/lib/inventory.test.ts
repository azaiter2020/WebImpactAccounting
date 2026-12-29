import { describe, expect, it, vi } from 'vitest';
import {
  getInventoryAccounts, inventoryState, itemMatches, loadGrniReconciliation, loadInventoryReconciliation, movableItems, movementRequest, INTERNAL_USE, saveInventoryAccounts,
  type InventoryReconciliation, type Item, type MovementForm, type OrderLineToReceive, receiveOrderLine, deliverOrderLine, type OrderLineToDeliver, returnOrderLine, type OrderLineToReturn,
  returnToSupplier, type ReturnableReceipt, listReturnableReceipts, unitCostField,
} from './inventory';
import { loadStockValuation, quantityText, stockValuationCsv, type StockValuation, loadSlowStock, slowStockCsv, type SlowStock } from './inventory';

const report = (over: Partial<InventoryReconciliation>): InventoryReconciliation => ({
  asOfDate: '2026-12-31', currency: 'USD', onHandQuantity: '0', stockValue: '0', ledgerBalance: '0', difference: '0.0000',
  accounts: [], unassignedStockValue: '0', otherEntries: [], otherEntriesTotal: '0.0000', unexplained: '0.0000', ...over,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('inventory reconciliation', () => {
  it('says whether the stock agrees with the ledger', () => {
    expect(inventoryState(report({}))).toBe('agrees');
    expect(inventoryState(report({ difference: '5.0000', otherEntriesTotal: '5.0000' }))).toBe('explained');
    expect(inventoryState(report({ difference: '5.0000', unexplained: '5.0000' }))).toBe('unexplained');
  });

  it('asks for the stock as of the date', async () => {
    const fetcher = vi.fn(async () => json(200, report({ stockValue: '264.0000' })));
    const loaded = await loadInventoryReconciliation('tok', 'e 1', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(loaded?.stockValue).toBe('264.0000');
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e%201/inventory-reconciliation?asOfDate=2026-12-31', expect.anything());
  });

  it('reads no accounts as null and passes on the reason a save failed', async () => {
    expect(await getInventoryAccounts('tok', 'e', (async () => json(404, { error: 'none' })) as unknown as typeof fetch)).toBeNull();
    await expect(saveInventoryAccounts('tok', 'e', { grniAccountId: 'a', adjustmentAccountId: 'b' },
      (async () => json(400, { error: 'The goods received not invoiced account 5000 must be a liability account' })) as unknown as typeof fetch))
      .rejects.toThrow('must be a liability account');
  });

  it('asks for the goods received not yet invoiced as of the date', async () => {
    const grni = { ...report({}), register: '20.0000', ledgerBalance: '25.0000', difference: '5.0000', otherEntriesTotal: '5.0000', unexplained: '0.0000' };
    const fetcher = vi.fn(async () => json(200, grni));
    const loaded = await loadGrniReconciliation('tok', 'e1', '2026-12-31', fetcher as unknown as typeof fetch);
    expect(loaded?.register).toBe('20.0000');
    expect(inventoryState(loaded!)).toBe('explained');
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/grni-reconciliation?asOfDate=2026-12-31', expect.anything());
    expect(await loadGrniReconciliation('tok', 'e1', '2026-12-31', (async () => json(403, {})) as unknown as typeof fetch)).toBeNull();
  });
});

describe('recording a movement', () => {
  const form = (over: Partial<MovementForm> = {}): MovementForm => ({
    movementType: 'RECEIPT', movementNumber: ' GRN-1 ', movementDate: '2026-12-14', itemId: 'i', warehouseId: 'w',
    toWarehouseId: '', direction: 'INCREASE', quantity: '10', unitCost: '2.5', orderLineId: '', issueTo: '', ...over,
  });

  const line: OrderLineToReceive = {
    id: 'l1', order_id: 'o1', order_number: 'PO-7', order_date: '2026-12-01', currency: 'USD', supplier_name: 'Olive Supply',
    line_number: 2, item_id: 'i9', item_code: 'BOX', item_name: 'Box', warehouse_id: 'w9',
    quantity: '5.000000', received_quantity: '1.500000', remaining: '3.500000', unit_price: '12.5000',
  };

  it('fills a receipt from a purchase order line, and names the line', () => {
    const filled = receiveOrderLine(form({ quantity: '', unitCost: '' }), line, 'USD');
    expect(filled).toMatchObject({ orderLineId: 'l1', itemId: 'i9', warehouseId: 'w9', quantity: '3.5', unitCost: '12.5' });
    expect(movementRequest(filled, 'k')).toMatchObject({ body: { itemId: 'i9', quantity: '3.5', unitCost: '12.5', referenceType: 'purchase_order_line', referenceId: 'l1' } });
    expect(receiveOrderLine(filled, null, 'USD').orderLineId).toBe('');
  });

  it('leaves the cost to the user when the order is in another currency, and keeps the warehouse when the line names none', () => {
    const filled = receiveOrderLine(form({ unitCost: '9' }), { ...line, currency: 'LBP', warehouse_id: null }, 'USD');
    expect(filled).toMatchObject({ unitCost: '', warehouseId: 'w' });
  });

  it('sends no order reference on anything but a receipt or an issue', () => {
    for (const movementType of ['ADJUSTMENT', 'TRANSFER', 'COUNT'] as const) {
      expect(movementRequest(form({ movementType, toWarehouseId: 'w2', orderLineId: 'l1' }), 'k')).not.toHaveProperty('body.referenceId');
    }
  });

  it('fills an issue from a sales order line, and names the line it delivers', () => {
    const sold: OrderLineToDeliver = {
      id: 's1', order_id: 'o2', order_number: 'SO-3', order_date: '2026-12-02', customer_name: 'Cedar Shop', line_number: 1,
      item_id: 'i9', item_code: 'BOX', item_name: 'Box', warehouse_id: null, quantity: '4.000000', delivered_quantity: '1.000000', remaining: '3.000000',
    };
    const filled = deliverOrderLine(form({ movementType: 'ISSUE', quantity: '', unitCost: '' }), sold);
    expect(filled).toMatchObject({ orderLineId: 's1', itemId: 'i9', warehouseId: 'w', quantity: '3' });
    expect(movementRequest(filled, 'k')).toMatchObject({ body: { movementType: 'ISSUE', quantity: '3', referenceType: 'sales_order_line', referenceId: 's1' } });
    expect(movementRequest(filled, 'k')).not.toHaveProperty('body.unitCost');
    expect(deliverOrderLine(filled, null).orderLineId).toBe('');
  });

  it('fills a customer return from the delivered line, needs that line, and sends no cost', () => {
    const delivered: OrderLineToReturn = {
      id: 'r1', order_id: 'o2', order_number: 'SO-3', order_date: '2026-12-02', customer_name: 'Cedar Shop', line_number: 1,
      item_id: 'i9', item_code: 'BOX', item_name: 'Box', warehouse_id: 'w5', delivered_quantity: '3.000000', returned_quantity: '1.000000', returnable: '2.000000',
    };
    expect(movementRequest(form({ movementType: 'RETURN' }), 'k')).toEqual({ problem: 'returnLine' });
    const filled = returnOrderLine(form({ movementType: 'RETURN', quantity: '', unitCost: '7' }), delivered);
    expect(filled).toMatchObject({ orderLineId: 'r1', itemId: 'i9', warehouseId: 'w5', quantity: '2' });
    expect(movementRequest(filled, 'k')).toMatchObject({ body: { movementType: 'RETURN', quantity: '2', referenceType: 'sales_order_line', referenceId: 'r1' } });
    expect(movementRequest(filled, 'k')).not.toHaveProperty('body.unitCost');
    expect(returnOrderLine(filled, null).orderLineId).toBe('');
  });

  it('writes stock down only with the net realisable value of each unit', () => {
    expect(unitCostField({ movementType: 'WRITE_DOWN', direction: 'INCREASE' })).toBe('required');
    expect(movementRequest(form({ movementType: 'WRITE_DOWN', unitCost: '' }), 'k')).toEqual({ problem: 'realisableValue' });
    expect(movementRequest(form({ movementType: 'WRITE_DOWN', quantity: '10', unitCost: '3' }), 'k'))
      .toMatchObject({ body: { movementType: 'WRITE_DOWN', quantity: '10', unitCost: '3' } });
    expect(movementRequest(form({ movementType: 'WRITE_DOWN_REVERSAL', unitCost: '' }), 'k')).toEqual({ problem: 'realisableValue' });
    expect(movementRequest(form({ movementType: 'WRITE_DOWN_REVERSAL', quantity: '4', unitCost: '4.5' }), 'k'))
      .toMatchObject({ body: { movementType: 'WRITE_DOWN_REVERSAL', quantity: '4', unitCost: '4.5' } });
  });

  it('fills a return to the supplier from the goods receipt, needs that receipt, and sends no cost', async () => {
    const receipt: ReturnableReceipt = {
      id: 'g1', movement_number: 'GRN-4', movement_date: '2026-12-02', item_id: 'i3', item_code: 'BOLT', item_name: 'Bolt', warehouse_id: 'w2',
      unit_cost: '5.000000', returnable: '4.000000', supplier_name: 'Atlas', invoice_number: 'AP-9', invoice_status: 'POSTED',
    };
    expect(movementRequest(form({ movementType: 'SUPPLIER_RETURN' }), 'k')).toEqual({ problem: 'receipt' });
    const filled = returnToSupplier(form({ movementType: 'SUPPLIER_RETURN', quantity: '', unitCost: '7' }), receipt);
    expect(filled).toMatchObject({ orderLineId: 'g1', itemId: 'i3', warehouseId: 'w2', quantity: '4' });
    expect(movementRequest(filled, 'k')).toMatchObject({ body: { movementType: 'SUPPLIER_RETURN', quantity: '4', referenceType: 'goods_receipt', referenceId: 'g1' } });
    expect(movementRequest(filled, 'k')).not.toHaveProperty('body.unitCost');
    expect(returnToSupplier(filled, null).orderLineId).toBe('');
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ receipts: [receipt] }), { status: 200 }));
    expect(await listReturnableReceipts('tok', 'e1', fetcher)).toEqual([receipt]);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/goods-receipts/returnable', expect.anything());
  });

  it('sends a receipt with its cost and a key that makes a retry safe', () => {
    expect(movementRequest(form(), 'key-1')).toEqual({
      body: { movementType: 'RECEIPT', movementNumber: 'GRN-1', movementDate: '2026-12-14', itemId: 'i', warehouseId: 'w', quantity: '10', unitCost: '2.5', idempotencyKey: 'key-1' },
    });
  });

  it('has an issue with no order say who the goods go to', () => {
    const issue = (over: Partial<MovementForm> = {}) => movementRequest(form({ movementType: 'ISSUE', unitCost: '', ...over }), 'k');
    expect(issue()).toEqual({ problem: 'issueTo' });
    expect(issue({ issueTo: 'c1' })).toMatchObject({ body: { referenceType: 'customer', referenceId: 'c1' } });
    expect(issue({ issueTo: INTERNAL_USE })).toMatchObject({ body: { referenceType: 'internal_use' } });
    expect(issue({ issueTo: INTERNAL_USE })).not.toHaveProperty('body.referenceId');
    // The order says it already.
    expect(issue({ issueTo: 'c1', orderLineId: 's1' })).toMatchObject({ body: { referenceType: 'sales_order_line', referenceId: 's1' } });
  });

  it('asks for what each kind of movement needs', () => {
    expect(movementRequest(form({ unitCost: '' }), 'k')).toEqual({ problem: 'unitCost' });
    expect(movementRequest(form({ movementType: 'TRANSFER', toWarehouseId: 'w' }), 'k')).toEqual({ problem: 'toWarehouse' });
    expect(movementRequest(form({ movementType: 'ISSUE', issueTo: 'c1', quantity: '0' }), 'k')).toEqual({ problem: 'quantity' });
    expect(movementRequest(form({ quantity: '-1' }), 'k')).toEqual({ problem: 'quantity' });
    expect(movementRequest(form({ movementNumber: ' ' }), 'k')).toEqual({ problem: 'number' });
    expect(movementRequest(form({ movementNumber: '' }), 'k', true)).not.toHaveProperty('problem');
    expect(movementRequest(form({ itemId: '' }), 'k')).toEqual({ problem: 'item' });
  });

  it('leaves out the cost where the average applies, and takes a count of zero', () => {
    expect(movementRequest(form({ movementType: 'ISSUE', issueTo: 'c1', unitCost: '9' }), 'k')).toMatchObject({ body: { movementType: 'ISSUE', quantity: '10' } });
    expect('unitCost' in (movementRequest(form({ movementType: 'ISSUE', issueTo: 'c1', unitCost: '9' }), 'k') as { body: object }).body).toBe(false);
    expect(movementRequest(form({ movementType: 'COUNT', quantity: '0', unitCost: '' }), 'k'))
      .toEqual({ body: expect.objectContaining({ movementType: 'COUNT', quantity: '0' }) });
    expect(movementRequest(form({ movementType: 'ADJUSTMENT', direction: 'DECREASE', unitCost: '' }), 'k'))
      .toEqual({ body: expect.objectContaining({ direction: 'DECREASE' }) });
    expect(movementRequest(form({ movementType: 'TRANSFER', toWarehouseId: 'w2', unitCost: '' }), 'k'))
      .toEqual({ body: expect.objectContaining({ toWarehouseId: 'w2' }) });
  });

  it('offers only active stock items costed by weighted average', () => {
    const item = (over: Partial<Item>): Item => ({ id: 'x', code: 'X', name: 'X', item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: 0, is_active: true, base_uom: 'EA', ...over });
    expect(movableItems([item({ id: 'a' }), item({ id: 'b', valuation_method: 'FIFO' }), item({ id: 'c', item_type: 'SERVICE' }), item({ id: 'd', is_active: false })]).map((i) => i.id)).toEqual(['a']);
  });
});

describe('slow-moving stock', () => {
  const slow: SlowStock = {
    asOfDate: '2027-03-01', days: 60, currency: 'USD', totalValue: '18.0000', totalWrittenDown: '2.0000',
    lines: [
      { warehouseId: 'w1', warehouseCode: 'MAIN', warehouseName: 'Main', warehouseNameAr: null, itemId: 'i1', code: 'RIVET', name: 'Rivet, steel', nameAr: null,
        quantity: '4.000000', value: '8.0000', averageCost: '2.0000', writtenDown: '0.0000', lastOut: '2026-12-15', firstIn: '2026-12-01', idleDays: 76 },
      { warehouseId: 'w2', warehouseCode: 'BR', warehouseName: 'Branch', warehouseNameAr: null, itemId: 'i2', code: 'NUT', name: 'Nut', nameAr: null,
        quantity: '5.000000', value: '10.0000', averageCost: '2.0000', writtenDown: '2.0000', lastOut: null, firstIn: '2026-11-01', idleDays: 120 },
    ],
  };

  it('asks for stock idle a number of days before a date', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(slow), { status: 200 }));
    expect(await loadSlowStock('tok', 'e1', '2027-03-01', 60, fetcher)).toEqual(slow);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/slow-moving-stock?asOfDate=2027-03-01&days=60', expect.anything());
  });

  it('writes a row per item and warehouse, quoting names with commas, then the totals', () => {
    const csv = slowStockCsv(slow, ['W', 'C', 'I', 'Q', 'A', 'V', 'D', 'L', 'F', 'N'], (l) => l.name, 'Total').split('\r\n');
    expect(csv).toEqual([
      'W,C,I,Q,A,V,D,L,F,N',
      'MAIN,RIVET,"Rivet, steel",4.000000,2.0000,8.0000,0.0000,2026-12-15,2026-12-01,76',
      'BR,NUT,Nut,5.000000,2.0000,10.0000,2.0000,,2026-11-01,120',
      ',,Total,,,18.0000,2.0000,,,',
    ]);
  });
});

describe('stock valuation', () => {
  const v: StockValuation = {
    fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD',
    accounts: [{ accountId: 'a', code: '1300', name: 'Stock', openingValue: '360', inValue: '0', outValue: '84', closingValue: '276', items: [{
      itemId: 'i', code: 'BOLT', name: 'Bolt, steel', nameAr: 'برغي', averageCost: '12.0000', openingQuantity: '30.000000', openingValue: '360',
      inQuantity: '0.000000', inValue: '0', outQuantity: '7.000000', outValue: '84', closingQuantity: '23.000000', closingValue: '276' }] }],
    totals: { openingValue: '360', inValue: '0', outValue: '84', closingValue: '276' },
  };

  it('shows quantities with only the decimals they have', () => {
    expect(quantityText('1250.000000')).toBe('1,250');
    expect(quantityText('2.500000')).toBe('2.5');
    expect(quantityText('0.000001')).toBe('0.000001');
  });

  it('exports a row per item and a total', () => {
    const rows = stockValuationCsv(v, ['h1', 'h2'], (i) => i.nameAr ?? i.name, 'Total').split('\r\n');
    expect(rows).toEqual(['h1,h2', '1300,BOLT,برغي,30.000000,360,0.000000,0,7.000000,84,23.000000,276,12.0000', ',,Total,,360,,0,,84,,276,']);
  });

  it('asks for the window', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify(v), { status: 200 }));
    await loadStockValuation('tok', 'e 1', '2026-12-01', '2026-12-31', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e%201/stock-valuation?fromDate=2026-12-01&toDate=2026-12-31', expect.anything());
  });
});

describe('finding items', () => {
  const washer = { code: 'WSH-1', name: 'Washer', name_ar: 'حلقة', barcode: '6221000000017' };
  it('matches code, name, Arabic name or barcode, in any case', () => {
    expect(itemMatches(washer, ' wsh ')).toBe(true);
    expect(itemMatches(washer, 'WASH')).toBe(true);
    expect(itemMatches(washer, 'حلقة')).toBe(true);
    expect(itemMatches(washer, '000017')).toBe(true);
    expect(itemMatches(washer, '')).toBe(true);
    expect(itemMatches(washer, 'bolt')).toBe(false);
    expect(itemMatches({ code: 'X', name: 'Y' }, 'z')).toBe(false);
  });
});
