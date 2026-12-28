import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)('order delivery dates and the order book', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let buyerOnly: string;
  let customer: string;
  let supplier: string;
  let box: string;
  let main: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const post = async (rest: string, body: object) => {
    const res = await call(app, 'POST', path(rest), { token, body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const salesOrder = (number: string, deliveryDate: string | null | undefined, lines: object[]) => call(app, 'POST', path('sales-orders'), {
    token, body: { customerId: customer, orderNumber: number, orderDate: '2026-12-01', currency: 'USD', idempotencyKey: randomUUID(), lines,
      ...(deliveryDate !== undefined ? { deliveryDate } : {}) },
  });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('order-book');
    token = (await login(app, (await data.user('ob-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyerOnly = (await login(app, (await data.user('ob-buyer', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    supplier = await post('suppliers', { code: 'S-1', name: 'Box Maker', currency: 'USD', paymentTermDays: 30 });
    box = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    main = await post('warehouses', { code: 'MAIN', name: 'Main' });
    // 5 boxes on hand in MAIN (set directly: this test is about what the book reads, not how stock got there).
    await data.owner.query(
      `INSERT INTO inventory_stock (tenant_id, legal_entity_id, warehouse_id, item_id, on_hand_quantity, weighted_average_cost, stock_value)
       VALUES ($1, $2, $3, $4, 5, 2, 10)`, [T.tenantId, T.entityId, main, box]
    );
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps a delivery date on an order, never before the order date, and changes it while the order is open', async () => {
    const early = await salesOrder('SO-EARLY', '2026-11-30', [{ itemId: box, quantity: 1, unitPrice: 10 }]);
    expect([early.status, early.body.code, early.body.details]).toEqual([400, 'order_delivery_before_order', { date: '2026-11-30', orderDate: '2026-12-01' }]);
    const made = await salesOrder('SO-A', '2026-12-05', [{ itemId: box, warehouseId: main, quantity: 4, unitPrice: 10, discountAmount: 4 }]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await call(app, 'GET', path(`sales-orders/${made.body.id}`), { token })).body.delivery_date).toBe('2026-12-05');
    const change = (date: string | null) => call(app, 'POST', path(`sales-orders/${made.body.id}/delivery-date`), { token, body: { deliveryDate: date } });
    expect((await change('2026-11-01')).body.code).toBe('order_delivery_before_order');
    expect((await change(null)).body).toEqual({ id: made.body.id, delivery_date: null });
    expect((await change('2026-12-05')).status).toBe(200);
    expect((await call(app, 'GET', path('sales-orders'), { token })).body.orders[0].delivery_date).toBe('2026-12-05');
    // Editing the order keeps the date it is given, and takes none away unless told.
    const edit = await call(app, 'PUT', path(`sales-orders/${made.body.id}`), { token, body: {
      customerId: customer, orderNumber: 'SO-A', orderDate: '2026-12-01', currency: 'USD', deliveryDate: '2026-12-05',
      lines: [{ itemId: box, warehouseId: main, quantity: 4, unitPrice: 10, discountAmount: 4 }] } });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
  });

  it('lists what is still to deliver, soonest due first, late days and whether stock covers each line in turn', async () => {
    expect((await salesOrder('SO-B', '2026-12-20', [{ itemId: box, warehouseId: main, quantity: 3, unitPrice: 5 }])).status).toBe(201);
    expect((await salesOrder('SO-C', null, [{ itemId: box, quantity: 1, unitPrice: 5 }])).status).toBe(201);
    const cancelled = await salesOrder('SO-X', '2026-12-02', [{ itemId: box, warehouseId: main, quantity: 1, unitPrice: 5 }]);
    await call(app, 'POST', path(`sales-orders/${cancelled.body.id}/cancel`), { token, body: {} });

    const book = await call(app, 'GET', path('sales-orders/open-lines?asOf=2026-12-10'), { token });
    expect(book.status, JSON.stringify(book.body)).toBe(200);
    expect(book.body.truncated).toBe(false);
    expect(book.body.lines.map((l: Record<string, unknown>) => [l['orderNumber'], l['deliveryDate'], l['daysLate'], l['remaining'], l['remainingValue'], l['available'], l['covered']]))
      .toEqual([
        // 5 on hand: SO-A takes 4 (36 net of its discount), SO-B finds 1 for its 3, SO-C (any warehouse) finds none left.
        ['SO-A', '2026-12-05', 5, '4', '36.0000', '5', true],
        ['SO-B', '2026-12-20', 0, '3', '15.0000', '1', false],
        ['SO-C', null, null, '1', '5.0000', '0', false],
      ]);
    expect(book.body.lines[0]).toMatchObject({ partyName: 'Cedar Foods', itemCode: 'BOX', warehouseCode: 'MAIN', ordered: '4', moved: '0', currency: 'USD' });
    // Orders dated after the day are not in that day's book.
    expect((await call(app, 'GET', path('sales-orders/open-lines?asOf=2026-11-30'), { token })).body.lines).toEqual([]);
    expect((await call(app, 'GET', path('sales-orders/open-lines?asOf=2026-12-10'), { token: buyerOnly })).status).toBe(403);
  });

  it('lists what is still to come from suppliers, with lateness and no stock columns', async () => {
    const po = await call(app, 'POST', path('purchase-orders'), { token, body: {
      supplierId: supplier, orderNumber: 'PO-1', orderDate: '2026-12-01', deliveryDate: '2026-12-08', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: box, warehouseId: main, quantity: 10, unitPrice: 2 }] } });
    expect(po.status, JSON.stringify(po.body)).toBe(201);
    const book = await call(app, 'GET', path('purchase-orders/open-lines?asOf=2026-12-10'), { token: buyerOnly });
    expect(book.status).toBe(200);
    expect(book.body.lines).toEqual([expect.objectContaining({
      orderNumber: 'PO-1', partyName: 'Box Maker', deliveryDate: '2026-12-08', daysLate: 2, remaining: '10', remainingValue: '20.0000', available: null, covered: null,
    })]);
  });
});
