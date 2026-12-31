import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Stock movements at moving weighted average, posted to the ledger, and the
 * inventory reconciliation. Before this, a receipt debited and credited the
 * same account, an issue went at whatever cost the caller sent, stock could go
 * negative, every journal was in LBP and posted outside the movement's
 * transaction, and the reconciliation never looked at the ledger.
 */
describe.skipIf(!integrationEnabled)('inventory at weighted average', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let userId: string;
  const acc: Record<string, string> = {};
  let main: string;
  let branch: string;
  let itemId: string;

  const move = (body: Record<string, unknown>) => call(app, 'POST', `/entities/${T.entityId}/inventory-movements`, {
    token,
    body: { movementNumber: `M-${randomUUID().slice(0, 8)}`, idempotencyKey: randomUUID(), warehouseId: main, itemId, ...(body['movementType'] === 'ISSUE' ? { referenceType: 'internal_use' } : {}), ...body },
  });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.currency
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows.map((r) => ({ ...r, currency: String(r.currency).trim() }));
  const stock = async (warehouseId: string) => (await data.owner.query(
    `SELECT on_hand_quantity::text AS quantity, stock_value::text AS value, weighted_average_cost::text AS average
     FROM inventory_stock WHERE warehouse_id = $1 AND item_id = $2`,
    [warehouseId, itemId]
  )).rows[0];
  const reconcile = async (asOfDate: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/inventory-reconciliation?asOfDate=${asOfDate}`, { token });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('inventory');
    const user = await data.user('stock-keeper', { tenant: T, role: 'tenant_admin' });
    userId = user.id;
    token = (await login(app, user.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Inventory test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['inventory', '1300', 'ASSET', 'DEBIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'],
      ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'], ['equity', '3000', 'EQUITY', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const warehouse = async (code: string) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/warehouses`, { token, body: { code, name: code } });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    main = await warehouse('MAIN');
    branch = await warehouse('BRANCH');
    const item = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'BOLT', name: 'Bolt', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(item.status).toBe(201);
    itemId = item.body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('refuses a receipt until the company has its GRNI and adjustment accounts', async () => {
    const res = await move({ movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 10, unitCost: 10 });
    expect(res.status).toBe(422);
    expect(res.body.missingInventoryAccounts).toBe(true);
    expect(await stock(main)).toBeUndefined();
  });

  it('takes a liability as the GRNI account and a profit or loss account for adjustments', async () => {
    const put = (body: Record<string, unknown>) => call(app, 'PUT', `/entities/${T.entityId}/inventory-accounts`, { token, body });
    expect((await put({ grniAccountId: acc.cogs, adjustmentAccountId: acc.adjustment })).status).toBe(400);
    expect((await put({ grniAccountId: acc.grni, adjustmentAccountId: acc.equity })).status).toBe(400);
    const set = await put({ grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment, updatedBy: userId });
    const read = await call(app, 'GET', `/entities/${T.entityId}/inventory-accounts`, { token });
    expect(read.body.grniAccountId).toBe(acc.grni);
  });

  it('receives at cost against GRNI, in the company currency, and keeps the running average', async () => {
    const first = await move({ movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 10, unitCost: 10 });
    expect(first.status).toBe(201);
    expect(await journalLines(first.body.journal_id)).toEqual([
      { code: '1300', debit: '100.0000', credit: '0.0000', currency: 'USD' },
      { code: '2150', debit: '0.0000', credit: '100.0000', currency: 'USD' },
    ]);
    const second = await move({ movementType: 'RECEIPT', movementDate: '2026-12-02', quantity: 20, unitCost: 13 });
    expect(second.status).toBe(201);
    expect(await stock(main)).toEqual({ quantity: '30.000000', value: '360.0000', average: '12.0000' });
  });

  it('issues at the average, whatever cost is sent, to cost of sales', async () => {
    const res = await move({ movementType: 'ISSUE', movementDate: '2026-12-03', quantity: 7, unitCost: 999 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ unit_cost: '12.0000', quantity_change: '-7.000000', value_change: '-84.0000' });
    expect(await journalLines(res.body.journal_id)).toEqual([
      { code: '5000', debit: '84.0000', credit: '0.0000', currency: 'USD' },
      { code: '1300', debit: '0.0000', credit: '84.0000', currency: 'USD' },
    ]);
  });

  it('refuses to issue more than is on hand, and writes nothing', async () => {
    const before = (await data.owner.query('SELECT count(*)::int AS n FROM inventory_movement WHERE legal_entity_id = $1', [T.entityId])).rows[0].n;
    const res = await move({ movementType: 'ISSUE', movementDate: '2026-12-03', quantity: 24 });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Only 23.000000 on hand');
    expect(res.body).toMatchObject({ code: 'stock_insufficient', details: { onHand: '23.000000' } });
    expect(await stock(main)).toEqual({ quantity: '23.000000', value: '276.0000', average: '12.0000' });
    expect((await data.owner.query('SELECT count(*)::int AS n FROM inventory_movement WHERE legal_entity_id = $1', [T.entityId])).rows[0].n).toBe(before);
  });

  it('transfers at the average without a journal', async () => {
    const res = await move({ movementType: 'TRANSFER', movementDate: '2026-12-04', quantity: 3, toWarehouseId: branch });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ journal_id: null, quantity_change: '0.000000', value_change: '0.0000' });
    expect(await stock(main)).toEqual({ quantity: '20.000000', value: '240.0000', average: '12.0000' });
    expect(await stock(branch)).toEqual({ quantity: '3.000000', value: '36.0000', average: '12.0000' });

    // One movement, for its printed transfer note.
    const one = await call(app, 'GET', `/entities/${T.entityId}/inventory-movements/${res.body.id}`, { token });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body).toMatchObject({
      id: res.body.id, type: 'TRANSFER', date: '2026-12-04', quantity: '3.000000', valueChange: '0.0000', journalNumber: null,
      item: { id: itemId, code: 'BOLT', name: 'Bolt', uom: 'EA' }, from: { code: 'MAIN', name: 'MAIN' }, to: { code: 'BRANCH', name: 'BRANCH' },
      createdByName: expect.any(String),
    });
    const missing = await call(app, 'GET', `/entities/${T.entityId}/inventory-movements/${randomUUID()}`, { token });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('inventory_movement_not_found');
  });

  it('books a count shortfall to the adjustment account', async () => {
    const res = await move({ movementType: 'COUNT', movementDate: '2026-12-05', quantity: 18 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ quantity: '18.000000', quantity_change: '-2.000000', value_change: '-24.0000' });
    expect(await journalLines(res.body.journal_id)).toEqual([
      { code: '5900', debit: '24.0000', credit: '0.0000', currency: 'USD' },
      { code: '1300', debit: '0.0000', credit: '24.0000', currency: 'USD' },
    ]);
  });

  it('refuses a movement dated before the item\'s latest one there', async () => {
    const res = await move({ movementType: 'RECEIPT', movementDate: '2026-12-02', quantity: 1, unitCost: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('2026-12-05');
    expect(res.body).toMatchObject({ code: 'movement_out_of_order', details: { day: '2026-12-05' } });
  });

  it('answers a repeated request with the movement it already made', async () => {
    const body = { movementType: 'ADJUSTMENT', direction: 'INCREASE', movementDate: '2026-12-06', quantity: 1, idempotencyKey: randomUUID() };
    const first = await move(body);
    const again = await move(body);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await stock(main)).toEqual({ quantity: '19.000000', value: '228.0000', average: '12.0000' });
  });

  it('refuses items costed by another method than weighted average', async () => {
    const fifo = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'NUT', name: 'Nut', baseUomCode: 'EA', valuationMethod: 'FIFO', inventoryAccountId: acc.inventory },
    });
    const res = await move({ itemId: fifo.body.id, movementType: 'RECEIPT', movementDate: '2026-12-06', quantity: 1, unitCost: 1 });
    expect(res.status).toBe(422);
    expect(res.body.unsupportedValuationMethod).toBe('FIFO');
    const again = await call(app, 'POST', `/entities/${T.entityId}/items`, { token, body: { code: 'NUT', name: 'Another nut', baseUomCode: 'EA' } });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'item_code_taken', details: { code: 'NUT' } });
  });

  it('reconciles the stock value to the ledger, as of a date, and lists entries no movement made', async () => {
    const early = await reconcile('2026-12-02');
    expect(early).toMatchObject({ currency: 'USD', onHandQuantity: '30.000000', stockValue: '360.0000', ledgerBalance: '360.0000', unexplained: '0.0000' });

    // 100 + 260 - 84 - 24 + 12 = 264 across both warehouses (main 228, branch 36).
    const now = await reconcile('2026-12-31');
    expect(now).toMatchObject({ onHandQuantity: '22.000000', stockValue: '264.0000', ledgerBalance: '264.0000', difference: '0.0000', unexplained: '0.0000' });
    expect(now.accounts).toEqual([expect.objectContaining({ code: '1300', stockValue: '264.0000', ledger: '264.0000', difference: '0.0000' })]);

    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'JE-INV-1', 'MANUAL', '2026-12-07', '2026-12-07', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'Write-up', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), userId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 5, 0, 'USD', 1, 'up'), ($1, 2, $3, 0, 5, 'USD', 1, 'up')`,
      [journalId, acc.inventory, acc.equity]
    );
    const after = await reconcile('2026-12-31');
    expect(after).toMatchObject({ difference: '5.0000', otherEntriesTotal: '5.0000', unexplained: '0.0000' });
    expect(after.otherEntries).toEqual([expect.objectContaining({ journalNumber: 'JE-INV-1', source: 'MANUAL', accountCode: '1300', amount: '5.0000' })]);
  });

  it('refuses an item whose accounts are not the right type', async () => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'BAD', name: 'Bad', baseUomCode: 'EA', inventoryAccountId: acc.cogs },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('The inventory account 5000 must be an asset account');
  });

  it('changes an item\'s accounts, but not the inventory account once it has moved', async () => {
    const patch = (id: string, body: Record<string, unknown>) =>
      call(app, 'PATCH', `/entities/${T.entityId}/items/${id}/accounts`, { token, body });
    const moved = await patch(itemId, { inventoryAccountId: acc.grni });
    expect(moved.status).toBe(409);
    const cogs = await patch(itemId, { cogsAccountId: acc.adjustment });
    expect(cogs.status).toBe(200);
    expect(cogs.body).toMatchObject({ inventory_account_id: acc.inventory, cogs_account_id: acc.adjustment });
    await patch(itemId, { cogsAccountId: acc.cogs });

    const fresh = await call(app, 'POST', `/entities/${T.entityId}/items`, { token, body: { code: 'WASHER', name: 'Washer', nameAr: 'حلقة', barcode: '6221000000017', baseUomCode: 'EA' } });
    expect((await patch(fresh.body.id, { inventoryAccountId: acc.equity })).status).toBe(400);
    const set = await patch(fresh.body.id, { inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ inventory_account_id: acc.inventory, cogs_account_id: acc.cogs, sales_account_id: null });

    const items = (await call(app, 'GET', `/entities/${T.entityId}/items`, { token })).body.items as Array<Record<string, unknown>>;
    expect(items.find((i) => i['code'] === 'BOLT')).toMatchObject({ has_movements: true, inventory_account_id: acc.inventory });
    expect(items.find((i) => i['code'] === 'WASHER')).toMatchObject({ has_movements: false, name_ar: 'حلقة', barcode: '6221000000017' });
  });

  it('lists the movements, newest first, with their journals', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/inventory-movements?itemId=${itemId}`, { token });
    expect(res.status).toBe(200);
    const list = res.body.movements as Array<Record<string, unknown>>;
    expect(list.map((m) => [m['movement_date'], m['movement_type']])).toEqual([
      ['2026-12-06', 'ADJUSTMENT'], ['2026-12-05', 'COUNT'], ['2026-12-04', 'TRANSFER'],
      ['2026-12-03', 'ISSUE'], ['2026-12-02', 'RECEIPT'], ['2026-12-01', 'RECEIPT'],
    ]);
    expect(list[3]).toMatchObject({ item_code: 'BOLT', from_warehouse: 'MAIN', to_warehouse: null, value_change: '-84.0000' });
    expect(list[3]!['journal_number']).toMatch(/^INVENTORY-/);
    expect(list[2]).toMatchObject({ from_warehouse: 'MAIN', to_warehouse: 'BRANCH', journal_number: null });
  });

  it('shows the stock in each warehouse', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/inventory-stock`, { token });
    expect(res.status).toBe(200);
    expect(res.body.stock).toEqual([
      expect.objectContaining({ item_code: 'BOLT', warehouse_code: 'BRANCH', quantity: '3.000000', value: '36.0000', average_cost: '12.0000' }),
      expect.objectContaining({ item_code: 'BOLT', warehouse_code: 'MAIN', quantity: '19.000000', value: '228.0000', average_cost: '12.0000' }),
    ]);
  });

  it('receives against a purchase order line: its own item, never more than ordered', async () => {
    const supplier = await call(app, 'POST', `/entities/${T.entityId}/suppliers`, { token, body: { code: 'S-PO', name: 'Nut Supply', currency: 'USD', paymentTermDays: 30 } });
    const nut = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'WIDGET', name: 'Widget', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(nut.status, JSON.stringify(nut.body)).toBe(201);
    expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
    const order = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, {
      token, body: { supplierId: supplier.body.id, orderNumber: 'PO-NUT', orderDate: '2026-12-09', currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ itemId: nut.body.id, warehouseId: main, quantity: 5, unitPrice: 2 }, { itemId, quantity: 1, unitPrice: 1 }] },
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const toReceive = async () => (await call(app, 'GET', `/entities/${T.entityId}/purchase-order-lines/to-receive`, { token })).body.lines as Array<Record<string, unknown>>;
    const open = await toReceive();
    expect(open.map((l) => [l['order_number'], l['line_number'], l['item_code'], l['remaining']])).toEqual([
      ['PO-NUT', 1, 'WIDGET', '5.000000'], ['PO-NUT', 2, 'BOLT', '1.000000'],
    ]);
    const lineId = open[0]!['id'] as string;
    const receive = (body: Record<string, unknown>) => move({
      movementType: 'RECEIPT', movementDate: '2026-12-10', itemId: nut.body.id, unitCost: 2, referenceType: 'purchase_order_line', referenceId: lineId, ...body,
    });

    const otherItem = await receive({ itemId, quantity: 1 });
    expect(otherItem.status).toBe(400);
    expect(otherItem.body).toMatchObject({ code: 'order_line_other_item', details: { order: 'PO-NUT', line: 1 } });
    const tooMany = await receive({ quantity: 6 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: 'order_line_over_received', details: { remaining: '5' } });
    expect((await receive({ quantity: 1, referenceId: randomUUID() })).body.code).toBe('order_line_not_found');
    expect((await receive({ quantity: 1, referenceType: 'invoice' })).status).toBe(400);
    expect((await receive({ quantity: 1, referenceId: undefined })).status).toBe(400);
    expect((await move({ movementType: 'ISSUE', movementDate: '2026-12-10', quantity: 1, referenceType: 'purchase_order_line', referenceId: lineId })).status).toBe(400);
    expect(await stock(main)).toMatchObject({ quantity: '19.000000' });

    const first = await receive({ quantity: 3 });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((await toReceive())[0]).toMatchObject({ id: lineId, received_quantity: '3.000000', remaining: '2.000000' });
    expect((await receive({ quantity: 2.5 })).body).toMatchObject({ code: 'order_line_over_received', details: { remaining: '2' } });
    expect((await receive({ quantity: 2 })).status).toBe(201);
    expect((await toReceive()).map((l) => l['item_code'])).toEqual(['BOLT']);

    const detail = await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${order.body.id}`, { token });
    expect(detail.body.lines.map((l: Record<string, unknown>) => l['received_quantity'])).toEqual(['5.000000', '0.000000']);
    const movements = (await call(app, 'GET', `/entities/${T.entityId}/inventory-movements?itemId=${nut.body.id}`, { token })).body.movements;
    expect(movements.map((m: Record<string, unknown>) => m['order_number'])).toEqual(['PO-NUT', 'PO-NUT']);
  });

  it('closes a partly received purchase order, after which nothing more is received on it', async () => {
    const order = (await data.owner.query("SELECT id FROM purchase_order WHERE order_number = 'PO-NUT'")).rows[0].id;
    const boltLine = (await data.owner.query('SELECT id FROM purchase_order_line WHERE order_id = $1 AND line_number = 2', [order])).rows[0].id;
    const supplierId = (await data.owner.query('SELECT supplier_id FROM purchase_order WHERE id = $1', [order])).rows[0].supplier_id;
    const edit = await call(app, 'PUT', `/entities/${T.entityId}/purchase-orders/${order}`, {
      token, body: { supplierId, orderNumber: 'PO-NUT', orderDate: '2026-12-09', currency: 'USD', lines: [{ itemId, quantity: 9, unitPrice: 1 }] },
    });
    expect(edit.status).toBe(409);
    expect(edit.body).toMatchObject({ code: 'order_received_fixed', details: { number: 'PO-NUT' } });
    const cancel = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${order}/cancel`, { token, body: {} });
    expect(cancel.status).toBe(409);
    expect(cancel.body).toMatchObject({ code: 'order_partly_received', details: { number: 'PO-NUT' } });
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${order}/close`, { token, body: {} })).body.status).toBe('CLOSED');
    expect((await call(app, 'GET', `/entities/${T.entityId}/purchase-order-lines/to-receive`, { token })).body.lines).toEqual([]);
    const late = await move({ movementType: 'RECEIPT', movementDate: '2026-12-10', quantity: 1, unitCost: 1, referenceType: 'purchase_order_line', referenceId: boltLine });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: 'order_not_open', details: { number: 'PO-NUT', status: 'CLOSED' } });
  });

  it('delivers a sales order line from stock: its own item, never more than ordered, and the order then holds', async () => {
    const customer = await call(app, 'POST', `/entities/${T.entityId}/customers`, { token, body: { code: 'C-SO', name: 'Bolt Buyer', currency: 'USD', paymentTermDays: 30 } });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    const order = await call(app, 'POST', `/entities/${T.entityId}/sales-orders`, {
      token, body: { customerId: customer.body.id, orderNumber: 'SO-BOLT', orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(),
        lines: [{ itemId, warehouseId: main, quantity: 4, unitPrice: 30 }] },
    });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const toDeliver = async () => (await call(app, 'GET', `/entities/${T.entityId}/sales-order-lines/to-deliver`, { token })).body.lines as Array<Record<string, unknown>>;
    const open = await toDeliver();
    expect(open.map((l) => [l['order_number'], l['line_number'], l['item_code'], l['customer_name'], l['remaining']])).toEqual([['SO-BOLT', 1, 'BOLT', 'Bolt Buyer', '4.000000']]);
    const lineId = open[0]!['id'] as string;
    const deliver = (body: Record<string, unknown>) => move({
      movementType: 'ISSUE', movementDate: '2026-12-11', referenceType: 'sales_order_line', referenceId: lineId, ...body,
    });

    const widget = (await data.owner.query("SELECT id FROM item WHERE code = 'WIDGET' AND legal_entity_id = $1", [T.entityId])).rows[0].id;
    expect((await deliver({ itemId: widget, quantity: 1 })).body).toMatchObject({ code: 'order_line_other_item', details: { order: 'SO-BOLT', line: 1 } });
    const tooMany = await deliver({ quantity: 5 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ code: 'order_line_over_delivered', details: { remaining: '4' } });
    expect((await deliver({ quantity: 1, referenceId: randomUUID() })).body.code).toBe('order_line_not_found');
    expect((await move({ movementType: 'RECEIPT', movementDate: '2026-12-11', quantity: 1, unitCost: 1, referenceType: 'sales_order_line', referenceId: lineId })).status).toBe(400);
    expect(await stock(main)).toMatchObject({ quantity: '19.000000' });

    // An issue with no order still says who the goods go to, so a hold cannot be passed by leaving the order out.
    const loose = (body: Record<string, unknown>) => move({ movementType: 'ISSUE', movementDate: '2026-12-11', quantity: 1, ...body });
    expect((await loose({ referenceType: undefined })).body.code).toBe('validation_issue_needs_recipient');
    expect((await loose({ referenceType: 'customer' })).status).toBe(400);
    expect((await loose({ referenceId: customer.body.id })).status).toBe(400);
    expect((await move({ movementType: 'RECEIPT', movementDate: '2026-12-11', quantity: 1, unitCost: 1, referenceType: 'customer', referenceId: customer.body.id })).status).toBe(400);
    const toCustomer = (referenceId: string = customer.body.id) => loose({ referenceType: 'customer', referenceId });
    expect((await toCustomer(randomUUID())).body.code).toBe('customer_not_found');

    // Nothing leaves for a customer on sales hold, until the hold is lifted.
    const hold = (body: object) => call(app, 'POST', `/entities/${T.entityId}/customers/${customer.body.id}/sales-hold`, { token, body });
    expect((await hold({ hold: true, reason: 'Unpaid balance' })).status).toBe(200);
    const whileHeld = await deliver({ quantity: 1 });
    expect(whileHeld.status).toBe(409);
    expect(whileHeld.body).toMatchObject({ code: 'customer_sales_hold', details: { name: 'Bolt Buyer', reason: 'Unpaid balance' } });
    const looseWhileHeld = await toCustomer();
    expect(looseWhileHeld.status).toBe(409);
    expect(looseWhileHeld.body).toMatchObject({ code: 'customer_sales_hold', details: { name: 'Bolt Buyer', reason: 'Unpaid balance' } });
    const issueCustomers = async () => (await call(app, 'GET', `/entities/${T.entityId}/goods-issues/customers`, { token })).body.customers;
    expect(await issueCustomers()).toEqual([{ id: customer.body.id, code: 'C-SO', name: 'Bolt Buyer', name_ar: null, sales_hold_reason: 'Unpaid balance' }]);
    // Whoever records stock gets that list, though not the customers themselves.
    const keeper = (await login(app, (await data.user('issue-keeper', { tenant: T, role: 'warehouse_operator' })).email)).accessToken;
    expect((await call(app, 'GET', `/entities/${T.entityId}/goods-issues/customers`, { token: keeper })).status).toBe(200);
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers`, { token: keeper })).status).toBe(403);
    // And the orders to deliver and take back, to read only.
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-order-lines/to-deliver`, { token: keeper })).body.lines).toHaveLength(1);
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-order-lines/to-return`, { token: keeper })).status).toBe(200);
    expect((await call(app, 'POST', `/entities/${T.entityId}/sales-orders/${order.body.id}/cancel`, { token: keeper })).status).toBe(403);
    const auditor = (await login(app, (await data.user('issue-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    expect((await call(app, 'GET', `/entities/${T.entityId}/goods-issues/customers`, { token: auditor })).status).toBe(403);
    expect(await stock(main)).toMatchObject({ quantity: '19.000000' });
    expect((await hold({ hold: false })).status).toBe(200);

    // Delivered at the average cost, to cost of sales, like any issue.
    const first = await deliver({ quantity: 3 });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ quantity_change: '-3.000000', value_change: '-36.0000' });
    expect(await journalLines(first.body.journal_id)).toEqual([
      { code: '5000', debit: '36.0000', credit: '0.0000', currency: 'USD' }, { code: '1300', debit: '0.0000', credit: '36.0000', currency: 'USD' },
    ]);
    expect((await toDeliver())[0]).toMatchObject({ id: lineId, delivered_quantity: '3.000000', remaining: '1.000000' });
    const detail = await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${order.body.id}`, { token });
    expect(detail.body.lines[0]).toMatchObject({ delivered_quantity: '3.000000' });
    const listed = (await call(app, 'GET', `/entities/${T.entityId}/inventory-movements?itemId=${itemId}`, { token })).body.movements;
    expect(listed[0]).toMatchObject({ movement_type: 'ISSUE', order_number: 'SO-BOLT' });

    // With the hold lifted an issue names the customer, on the list and on its voucher; the order is left as it was.
    expect((await issueCustomers())[0].sales_hold_reason).toBeNull();
    const given = await toCustomer();
    expect(given.status, JSON.stringify(given.body)).toBe(201);
    expect((await call(app, 'GET', `/entities/${T.entityId}/inventory-movements/${given.body.id}`, { token })).body).toMatchObject({ customerName: 'Bolt Buyer', orderNumber: null });
    expect((await call(app, 'GET', `/entities/${T.entityId}/inventory-movements?itemId=${itemId}`, { token })).body.movements[0])
      .toMatchObject({ customer_name: 'Bolt Buyer', reference_type: 'customer', order_number: null });
    expect((await toDeliver())[0]).toMatchObject({ id: lineId, remaining: '1.000000' });
    // Put back, so the stock below is what it was.
    expect((await move({ movementType: 'ADJUSTMENT', movementDate: '2026-12-11', direction: 'INCREASE', quantity: 1 })).status).toBe(201);
    await data.owner.query('UPDATE customer SET is_active = false WHERE id = $1', [customer.body.id]);
    expect((await toCustomer()).body.code).toBe('party_inactive');
    expect(await issueCustomers()).toEqual([]);
    await data.owner.query('UPDATE customer SET is_active = true WHERE id = $1', [customer.body.id]);

    // Goods delivered, nothing invoiced: the order no longer changes or cancels, but closes.
    const edit = await call(app, 'PUT', `/entities/${T.entityId}/sales-orders/${order.body.id}`, {
      token, body: { customerId: customer.body.id, orderNumber: 'SO-BOLT', orderDate: '2026-12-10', currency: 'USD', lines: [{ itemId, quantity: 9, unitPrice: 1 }] },
    });
    expect(edit.body).toMatchObject({ code: 'order_delivered_fixed', details: { number: 'SO-BOLT' } });
    expect((await call(app, 'POST', `/entities/${T.entityId}/sales-orders/${order.body.id}/cancel`, { token, body: {} })).body)
      .toMatchObject({ code: 'order_partly_delivered', details: { number: 'SO-BOLT' } });
    expect((await call(app, 'POST', `/entities/${T.entityId}/sales-orders/${order.body.id}/close`, { token, body: {} })).body.status).toBe('CLOSED');
    expect(await toDeliver()).toEqual([]);
    expect((await deliver({ quantity: 1 })).body).toMatchObject({ code: 'order_not_open', details: { number: 'SO-BOLT', status: 'CLOSED' } });
    expect(await stock(main)).toMatchObject({ quantity: '16.000000' });
  });

  it('keeps warehouse codes once, refuses negative stock, and retires only an empty warehouse', async () => {
    const add = (body: Record<string, unknown>) => call(app, 'POST', `/entities/${T.entityId}/warehouses`, { token, body: { code: 'X', name: 'X', ...body } });
    const change = (id: string, body: Record<string, unknown>) => call(app, 'PATCH', `/entities/${T.entityId}/warehouses/${id}`, { token, body });

    const again = await add({ code: 'MAIN' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'warehouse_code_taken', details: { code: 'MAIN' } });
    expect((await add({ code: 'NEG', allowNegativeStock: true })).body.code).toBe('negative_stock_unsupported');
    expect((await add({ code: 'FAR', branchId: randomUUID() })).body.code).toBe('record_other_company');

    expect((await change(branch, { name: 'Branch store', nameAr: 'مخزن الفرع' })).body).toMatchObject({ code: 'BRANCH', name: 'Branch store', name_ar: 'مخزن الفرع' });
    const full = await change(main, { isActive: false });
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ code: 'warehouse_has_stock', details: { warehouse: 'MAIN' } });

    const empty = (await add({ code: 'SPARE', name: 'Spare' })).body.id;
    expect((await change(empty, { isActive: false })).body.is_active).toBe(false);
    const into = await move({ movementType: 'RECEIPT', movementDate: '2026-12-10', warehouseId: empty, quantity: 1, unitCost: 1 });
    expect(into.body.code).toBe('warehouse_inactive');
    const list = (await call(app, 'GET', `/entities/${T.entityId}/warehouses`, { token })).body.warehouses as Array<{ code: string; is_active: boolean }>;
    expect(list.map((w) => [w.code, w.is_active])).toEqual([['BRANCH', true], ['MAIN', true], ['SPARE', false]]);
    expect((await change(empty, { isActive: true })).body.is_active).toBe(true);
    expect((await change(randomUUID(), { name: 'x' })).status).toBe(404);
  });

  it('renames an item, and retires it only when nothing holds or expects it', async () => {
    const change = (id: string, body: Record<string, unknown>) => call(app, 'PATCH', `/entities/${T.entityId}/items/${id}`, { token, body });
    const stocked = await change(itemId, { isActive: false });
    expect(stocked.status).toBe(409);
    expect(stocked.body).toMatchObject({ code: 'item_has_stock', details: { item: 'BOLT' } });

    const spare = (await call(app, 'POST', `/entities/${T.entityId}/items`, { token, body: { code: 'SPARE-I', name: 'Spare', baseUomCode: 'EA' } })).body.id;
    expect((await change(spare, { name: 'Spare part', nameAr: 'قطعة غيار', barcode: '123' })).body)
      .toMatchObject({ code: 'SPARE-I', name: 'Spare part', name_ar: 'قطعة غيار', barcode: '123' });
    const supplierId = (await data.owner.query("SELECT id FROM supplier WHERE code = 'S-PO' AND legal_entity_id = $1", [T.entityId])).rows[0].id;
    const order = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, {
      token, body: { supplierId, orderNumber: 'PO-SPARE', orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(), lines: [{ itemId: spare, quantity: 1, unitPrice: 1 }] },
    });
    const expected = await change(spare, { isActive: false });
    expect(expected.status).toBe(409);
    expect(expected.body).toMatchObject({ code: 'item_on_open_order', details: { item: 'SPARE-I', order: 'PO-SPARE' } });
    await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${order.body.id}/cancel`, { token, body: {} });
    expect((await change(spare, { isActive: false })).body.is_active).toBe(false);
    expect((await change(spare, { isActive: true })).body.is_active).toBe(true);
    expect((await change(randomUUID(), { name: 'x' })).status).toBe(404);
  });
  it('takes goods a customer sends back into stock at what they went out at, against the line they were delivered on', async () => {
    const lineId = (await data.owner.query(
      `SELECT l.id FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id WHERE o.order_number = 'SO-BOLT' AND o.legal_entity_id = $1`, [T.entityId]
    )).rows[0].id as string;
    const toReturn = async () => (await call(app, 'GET', `/entities/${T.entityId}/sales-order-lines/to-return`, { token })).body.lines as Array<Record<string, unknown>>;
    // SO-BOLT delivered 3 at 12 each (36) and was closed: returns are still taken on it.
    expect((await toReturn()).map((l) => [l['order_number'], l['item_code'], l['customer_name'], l['returnable']])).toEqual([['SO-BOLT', 'BOLT', 'Bolt Buyer', '3.000000']]);
    // A line naming no warehouse offers the one the goods went out from.
    await data.owner.query('UPDATE sales_order_line SET warehouse_id = NULL WHERE id = $1', [lineId]);
    expect((await toReturn())[0]).toMatchObject({ warehouse_id: main });
    // The average in MAIN moves away from 12 first, so the return's own cost shows.
    expect((await move({ movementType: 'RECEIPT', movementDate: '2026-12-28', quantity: 1, unitCost: 100 })).status).toBe(201);
    // A sales hold on the customer does not stop goods coming back.
    await data.owner.query(
      `UPDATE customer SET sales_hold = true, sales_hold_reason = 'Unpaid balance', sales_hold_at = now(), sales_hold_by = (SELECT created_by FROM sales_order WHERE order_number = 'SO-BOLT' AND legal_entity_id = $1)
       WHERE code = 'C-SO' AND legal_entity_id = $1`, [T.entityId]);
    const back = (body: Record<string, unknown>) => move({ movementType: 'RETURN', movementDate: '2026-12-28', referenceType: 'sales_order_line', referenceId: lineId, ...body });

    expect((await move({ movementType: 'RETURN', movementDate: '2026-12-28', quantity: 1 })).status).toBe(400);
    const tooMany = await back({ quantity: 4 });
    expect([tooMany.status, tooMany.body.code, tooMany.body.details]).toEqual([409, 'return_exceeds_delivered', { order: 'SO-BOLT', line: 1, remaining: '3' }]);
    const widget = (await data.owner.query("SELECT id FROM item WHERE code = 'WIDGET' AND legal_entity_id = $1", [T.entityId])).rows[0].id;
    expect((await back({ itemId: widget, quantity: 1 })).body.code).toBe('order_line_other_item');
    expect((await back({ quantity: 1, referenceId: randomUUID() })).body.code).toBe('order_line_not_found');

    const two = await back({ quantity: 2, unitCost: 999 });
    expect(two.status, JSON.stringify(two.body)).toBe(201);
    expect(two.body).toMatchObject({ quantity_change: '2.000000', value_change: '24.0000', unit_cost: '12.0000' });
    expect(await journalLines(two.body.journal_id)).toEqual([
      { code: '1300', debit: '24.0000', credit: '0.0000', currency: 'USD' }, { code: '5000', debit: '0.0000', credit: '24.0000', currency: 'USD' },
    ]);
    expect((await toReturn())[0]).toMatchObject({ id: lineId, returned_quantity: '2.000000', returnable: '1.000000' });
    // The last one back takes what is left of the 36.
    expect((await back({ quantity: 1 })).body).toMatchObject({ value_change: '12.0000' });
    expect(await toReturn()).toEqual([]);
    const order = (await data.owner.query("SELECT id FROM sales_order WHERE order_number = 'SO-BOLT' AND legal_entity_id = $1", [T.entityId])).rows[0].id;
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${order}`, { token })).body.lines[0])
      .toMatchObject({ delivered_quantity: '3.000000', returned_quantity: '3.000000' });
    const listed = (await call(app, 'GET', `/entities/${T.entityId}/inventory-movements?itemId=${itemId}`, { token })).body.movements;
    expect(listed[0]).toMatchObject({ movement_type: 'RETURN', order_number: 'SO-BOLT' });
    expect(await reconcile('2026-12-28')).toMatchObject({ unexplained: '0.0000' });
  });
  it('gives a sales order its delivery notes: what went out each day, from where, and what is still to come after it', async () => {
    const order = (await data.owner.query("SELECT id FROM sales_order WHERE order_number = 'SO-BOLT' AND legal_entity_id = $1", [T.entityId])).rows[0].id;
    const notes = await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${order}/deliveries`, { token });
    expect(notes.status, JSON.stringify(notes.body)).toBe(200);
    expect(notes.body.order).toMatchObject({ id: order, orderNumber: 'SO-BOLT', orderDate: '2026-12-10' });
    // 3 of 4 went out on the 11th; the 3 that came back on the 28th are not on that day's note.
    expect(notes.body.deliveries).toEqual([{ date: '2026-12-11', lines: [expect.objectContaining({
      movementNumbers: [expect.any(String)], lineNumber: 1, itemCode: 'BOLT', itemName: 'Bolt', unit: 'EA', ordered: '4', quantity: '3', toCome: '1', warehouseCode: 'MAIN',
    })] }]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${randomUUID()}/deliveries`, { token })).body.code).toBe('order_not_found');
    // A purchase order's goods received notes: PO-NUT line 1 came in twice on the 10th, into MAIN, so one line of 5.
    const po = (await data.owner.query("SELECT id, supplier_id FROM purchase_order WHERE order_number = 'PO-NUT' AND legal_entity_id = $1", [T.entityId])).rows[0];
    const received = await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${po.id}/receipts`, { token });
    expect(received.status, JSON.stringify(received.body)).toBe(200);
    expect(received.body.order).toMatchObject({ orderNumber: 'PO-NUT', partyId: po.supplier_id });
    expect(received.body.deliveries).toEqual([{ date: '2026-12-10', lines: [expect.objectContaining({
      lineNumber: 1, itemCode: 'WIDGET', ordered: '5', quantity: '5', toCome: '0', warehouseCode: 'MAIN',
    })] }]);
    expect(received.body.deliveries[0].lines[0].movementNumbers).toHaveLength(2);
  });
  it('writes stock down to its net realisable value: to cost of sales, the quantity kept, later issues at the lower cost', async () => {
    const washer = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'GASKET', name: 'Gasket', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(washer.status).toBe(201);
    const moveWasher = (body: Record<string, unknown>) => move({ itemId: washer.body.id, warehouseId: branch, ...body });
    expect((await moveWasher({ movementType: 'RECEIPT', movementDate: '2026-12-29', quantity: 10, unitCost: 5 })).status).toBe(201);
    expect((await moveWasher({ movementType: 'WRITE_DOWN', movementDate: '2026-12-30', quantity: 10 })).body.code).toBe('validation_write_down_value');
    expect((await moveWasher({ movementType: 'WRITE_DOWN', movementDate: '2026-12-30', quantity: 9, unitCost: 3 })).body)
      .toMatchObject({ code: 'write_down_quantity_changed', details: { onHand: '10.000000' } });
    expect((await moveWasher({ movementType: 'WRITE_DOWN', movementDate: '2026-12-30', quantity: 10, unitCost: 6 })).body.code).toBe('write_down_not_below_cost');

    const down = await moveWasher({ movementType: 'WRITE_DOWN', movementDate: '2026-12-30', quantity: 10, unitCost: 3 });
    expect(down.status).toBe(201);
    expect(down.body).toMatchObject({ unit_cost: '3.0000', quantity_change: '0.000000', value_change: '-20.0000' });
    expect(await journalLines(down.body.journal_id)).toEqual([
      { code: '5000', debit: '20.0000', credit: '0.0000', currency: 'USD' },
      { code: '1300', debit: '0.0000', credit: '20.0000', currency: 'USD' },
    ]);
    const issued = await moveWasher({ movementType: 'ISSUE', movementDate: '2026-12-31', quantity: 2 });
    expect(issued.status).toBe(201);
    expect(issued.body).toMatchObject({ unit_cost: '3.0000', value_change: '-6.0000' });
    expect(await reconcile('2026-12-31')).toMatchObject({ unexplained: '0.0000' });

    // The write-down standing: 20 less the 2 issued's share; half of what is left goes with a transfer.
    const standing = async (warehouseId: string) => (await data.owner.query(
      'SELECT written_down::text AS w FROM inventory_stock WHERE warehouse_id = $1 AND item_id = $2', [warehouseId, washer.body.id])).rows[0]?.w;
    expect(await standing(branch)).toBe('16.0000');
    expect((await moveWasher({ movementType: 'TRANSFER', movementDate: '2026-12-31', quantity: 4, toWarehouseId: main })).status).toBe(201);
    expect([await standing(branch), await standing(main)]).toEqual(['8.0000', '8.0000']);

    // Value back in the branch (4 at 3 = 12): at most 8 more, so 5 a unit.
    const back = (warehouseId: string, unitCost: number) => moveWasher({ movementType: 'WRITE_DOWN_REVERSAL', movementDate: '2026-12-31', warehouseId, quantity: 4, unitCost });
    expect((await back(branch, 6)).body).toMatchObject({ code: 'write_down_reversal_too_large', details: { standing: '8.0000', most: '5.0000' } });
    expect((await back(branch, 3)).body.code).toBe('write_down_reversal_not_above');
    const up = await back(branch, 4.5);
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ unit_cost: '4.5000', quantity_change: '0.000000', value_change: '6.0000' });
    expect(await journalLines(up.body.journal_id)).toEqual([
      { code: '1300', debit: '6.0000', credit: '0.0000', currency: 'USD' },
      { code: '5000', debit: '0.0000', credit: '6.0000', currency: 'USD' },
    ]);
    expect(await standing(branch)).toBe('2.0000');
    expect((await back(main, 5)).status).toBe(201);
    expect(await standing(main)).toBe('0.0000');
    expect((await back(main, 6)).body.code).toBe('write_down_none');
    expect(await reconcile('2026-12-31')).toMatchObject({ unexplained: '0.0000' });
  });
  it('lists stock that has not gone out for a number of days, from the first day in when it never went out', async () => {
    const rivet = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'RIVET', name: 'Rivet', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(rivet.status).toBe(201);
    const slow = async (asOfDate: string, days: number) => {
      const res = await call(app, 'GET', `/entities/${T.entityId}/slow-moving-stock?asOfDate=${asOfDate}&days=${days}`, { token });
      expect(res.status).toBe(200);
      return res.body as { lines: Array<Record<string, unknown>>; currency: string };
    };
    const rivetLine = async (asOfDate: string, days: number) => (await slow(asOfDate, days)).lines.find((l) => l['itemId'] === rivet.body.id);
    expect((await move({ itemId: rivet.body.id, movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 5, unitCost: 2 })).status).toBe(201);
    expect(await rivetLine('2027-03-01', 60)).toMatchObject({
      warehouseCode: 'MAIN', code: 'RIVET', quantity: '5.000000', value: '10.0000', averageCost: '2.0000', writtenDown: '0.0000',
      lastOut: null, firstIn: '2026-12-01', idleDays: 90,
    });
    expect((await move({ itemId: rivet.body.id, movementType: 'ISSUE', movementDate: '2026-12-15', quantity: 1 })).status).toBe(201);
    expect(await rivetLine('2027-03-01', 60)).toMatchObject({ quantity: '4.000000', lastOut: '2026-12-15', idleDays: 76 });
    expect(await rivetLine('2027-03-01', 80)).toBeUndefined();
    expect((await slow('2027-03-01', 60)).currency).toBe('USD');
    expect((await call(app, 'GET', `/entities/${T.entityId}/slow-moving-stock?asOfDate=soon`, { token })).status).toBe(400);
  });
  it('adds landed costs to the goods received: what is still here to stock, what has gone to cost of sales', async () => {
    const crate = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'CRATE', name: 'Crate', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(crate.status).toBe(201);
    const chart = (await data.owner.query('SELECT chart_of_accounts_id FROM account WHERE id = $1', [acc.inventory])).rows[0].chart_of_accounts_id;
    const freight = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '2160', 'Freight clearing', 'Freight clearing', 'LIABILITY', 'CREDIT', '2026-01-01') RETURNING id`, [chart])).rows[0].id;
    const receive = async (warehouseId: string, movementDate: string, quantity: number, unitCost: number) => {
      const res = await move({ itemId: crate.body.id, warehouseId, movementType: 'RECEIPT', movementDate, quantity, unitCost });
      expect(res.status).toBe(201);
      return res.body.id as string;
    };
    const r1 = await receive(main, '2026-12-20', 10, 10); // 100
    const r2 = await receive(main, '2026-12-21', 10, 5); // 50
    const r3 = await receive(branch, '2026-12-21', 5, 20); // 100
    // 12 of the 20 in the main store go: the 8 left are taken to be from the newer receipt.
    expect((await move({ itemId: crate.body.id, movementType: 'ISSUE', movementDate: '2026-12-22', quantity: 12 })).status).toBe(201);
    const crateStock = async (warehouseId: string) => (await data.owner.query(
      'SELECT on_hand_quantity::text AS quantity, stock_value::text AS value FROM inventory_stock WHERE warehouse_id = $1 AND item_id = $2', [warehouseId, crate.body.id])).rows[0];
    expect(await crateStock(main)).toEqual({ quantity: '8.000000', value: '60.0000' });

    const land = (body: Record<string, unknown>) => call(app, 'POST', `/entities/${T.entityId}/landed-costs`, {
      token,
      body: {
        landedCostNumber: 'LC-1', landedCostDate: '2026-12-23', description: 'Sea freight', amount: '50', method: 'VALUE',
        clearingAccountId: freight, receiptIds: [r1, r2, r3], idempotencyKey: randomUUID(), ...body,
      },
    });
    const byReceipt = (v: { receipts: Array<{ receiptId: string; allocated: string; toStock: string; toCostOfSales: string }> }) =>
      Object.fromEntries(v.receipts.map((r) => [r.receiptId === r1 ? 'r1' : r.receiptId === r2 ? 'r2' : 'r3', [r.allocated, r.toStock, r.toCostOfSales]]));

    expect((await land({ landedCostDate: '2026-12-19' })).body).toMatchObject({ code: 'landed_cost_before_receipt', details: { day: '2026-12-20' } });
    const byQuantity = await land({ method: 'QUANTITY', dryRun: true });
    expect(byReceipt(byQuantity.body)).toEqual({ r1: ['20.0000', '0.0000', '20.0000'], r2: ['20.0000', '16.0000', '4.0000'], r3: ['10.0000', '10.0000', '0.0000'] });
    // The newer receipt holds the 8 on hand even when it is not chosen: the older one's share is all cost of sales.
    expect((await land({ receiptIds: [r1], dryRun: true })).body).toMatchObject({ toStock: '0.0000', toCostOfSales: '50.0000' });
    const preview = await land({ dryRun: true });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ id: null, amount: '50.0000', toStock: '28.0000', toCostOfSales: '22.0000', journalId: null });
    expect(byReceipt(preview.body)).toEqual({ r1: ['20.0000', '0.0000', '20.0000'], r2: ['10.0000', '8.0000', '2.0000'], r3: ['20.0000', '20.0000', '0.0000'] });
    expect(await crateStock(main)).toEqual({ quantity: '8.000000', value: '60.0000' });

    // Left without a number: a preview needs none, a real one is refused while the company has no landed cost series.
    expect((await land({ landedCostNumber: '', dryRun: true })).status).toBe(200);
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/LANDED_COST`, { token });
    expect((await land({ landedCostNumber: '' })).body.code).toBe('landed_cost_number_needed');

    const key = randomUUID();
    const posted = await land({ idempotencyKey: key });
    expect(posted.status).toBe(201);
    expect(posted.body).toMatchObject({ landedCostNumber: 'LC-1', toStock: '28.0000', toCostOfSales: '22.0000', journalNumber: expect.any(String) });
    expect((await land({ idempotencyKey: key })).status).toBe(200);
    expect((await land({})).body.code).toBe('landed_cost_number_taken');
    const lines = await journalLines(posted.body.journalId);
    expect(lines).toHaveLength(3);
    expect(lines).toEqual(expect.arrayContaining([
      { code: '1300', debit: '28.0000', credit: '0.0000', currency: 'USD' },
      { code: '5000', debit: '22.0000', credit: '0.0000', currency: 'USD' },
      { code: '2160', debit: '0.0000', credit: '50.0000', currency: 'USD' },
    ]));
    expect(await crateStock(main)).toEqual({ quantity: '8.000000', value: '68.0000' });
    expect(await crateStock(branch)).toEqual({ quantity: '5.000000', value: '120.0000' });
    // A later issue goes at the new average; earlier dates are now closed to landed costs here.
    expect((await move({ itemId: crate.body.id, movementType: 'ISSUE', movementDate: '2026-12-24', quantity: 1 })).body).toMatchObject({ unit_cost: '8.5000' });
    expect((await land({ landedCostNumber: 'LC-2', landedCostDate: '2026-12-23', receiptIds: [r2] })).body.code).toBe('movement_out_of_order');
    const listed = await call(app, 'GET', `/entities/${T.entityId}/landed-costs/receipts?fromDate=2026-12-20&toDate=2026-12-21`, { token });
    expect(listed.body.receipts.find((r: { id: string }) => r.id === r2)).toMatchObject({ value: '50.0000', landed: '10.0000' });
    expect((await call(app, 'GET', `/entities/${T.entityId}/landed-costs`, { token })).body.landedCosts[0]).toMatchObject({ landedCostNumber: 'LC-1' });
    expect(await reconcile('2026-12-31')).toMatchObject({ unexplained: '0.0000' });
  });

  it('numbers a movement left without a number from the stock movement series', async () => {
    const made = await call(app, 'POST', `/entities/${T.entityId}/items`, {
      token, body: { code: 'SERIES-NUT', name: 'Series nut', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const nut = made.body.id as string;
    const moveNut = (body: Record<string, unknown>) => move({ itemId: nut, movementType: 'RECEIPT', movementDate: '2026-12-31', quantity: 1, unitCost: 2, ...body });
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/STOCK_MOVEMENT`, { token });
    expect((await moveNut({ movementNumber: '' })).body.code).toBe('movement_number_needed');
    const set = await call(app, 'PUT', `/entities/${T.entityId}/document-series/STOCK_MOVEMENT`, { token, body: { prefix: 'SM-', nextNumber: 1, digits: 3 } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await moveNut({ movementNumber: 'SM-001' })).body.movement_number).toBe('SM-001');
    const numbered = await moveNut({ movementNumber: '' });
    expect(numbered.status).toBe(201);
    expect(numbered.body.movement_number).toBe('SM-002');
    const journal = (await data.owner.query('SELECT description FROM journal_header WHERE id = $1', [numbered.body.journal_id])).rows[0];
    expect(journal.description).toBe('Inventory receipt SM-002');
  });

  it('keeps a posted landed cost fixed in the database', async () => {
    const voucher = (await data.owner.query('SELECT id FROM landed_cost WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(voucher).toBeDefined();
    await expect(data.owner.query('UPDATE landed_cost SET amount = amount + 1 WHERE id = $1', [voucher.id]))
      .rejects.toThrow(/^Landed cost .+ is posted: it cannot be changed$/);
  });

  it('keeps a posted stock movement fixed in the database', async () => {
    const movement = (await data.owner.query('SELECT id FROM inventory_movement WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(movement).toBeDefined();
    const refused = /^Stock movement .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE inventory_movement SET quantity = quantity + 1 WHERE id = $1', [movement.id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE inventory_movement SET value_change = value_change + 1 WHERE id = $1', [movement.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM inventory_movement WHERE id = $1', [movement.id])).rejects.toThrow(refused);
  });
});
