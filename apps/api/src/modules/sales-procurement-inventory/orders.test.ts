import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { orderTotals } from './orders.js';

describe('order totals', () => {
  it('rounds each line, then adds them up', () => {
    const t = orderTotals([
      { quantity: 3, unitPrice: 0.3333, discountAmount: 0, taxAmount: 0.11 },
      { quantity: 2, unitPrice: 10, discountAmount: 1.5, taxAmount: 1.85 },
    ]);
    expect([t.subtotal, t.taxAmount, t.total].map(String)).toEqual(['19.4999', '1.96', '21.4599']);
  });
});

describe.skipIf(!integrationEnabled)('sales and purchase orders', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: string;
  let sales: string;
  let auditor: string;
  let outsider: string;
  let customer: string;
  let supplier: string;
  let item: string;
  let warehouse: string;
  let otherItem: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('ord');
    U = await data.tenant('ord-other');
    admin = (await login(app, (await data.user('ord-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    sales = (await login(app, (await data.user('ord-sales', { tenant: T, role: 'sales_officer' })).email)).accessToken;
    auditor = (await login(app, (await data.user('ord-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const otherAdmin = (await login(app, (await data.user('ord-outsider', { tenant: U, role: 'tenant_admin' })).email)).accessToken;
    outsider = otherAdmin;
    const post = async (token: string, entityId: string, path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${entityId}/${path}`, { token, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    customer = await post(admin, T.entityId, 'customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    supplier = await post(admin, T.entityId, 'suppliers', { code: 'S-1', name: 'Olive Supply', currency: 'USD', paymentTermDays: 30 });
    item = await post(admin, T.entityId, 'items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    warehouse = await post(admin, T.entityId, 'warehouses', { code: 'MAIN', name: 'Main' });
    otherItem = await post(otherAdmin, U.entityId, 'items', { code: 'BOX', name: 'Their box', baseUomCode: 'EA' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const salesOrder = (body: object, token = sales) => call(app, 'POST', `/entities/${T.entityId}/sales-orders`, {
    token, body: { customerId: customer, orderNumber: `SO-${randomUUID().slice(0, 8)}`, orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, warehouseId: warehouse, quantity: 2, unitPrice: 10, discountAmount: 1, taxAmount: 1.9 }], ...body },
  });

  it('creates a sales order once per key, lists it and reads it back with its lines', async () => {
    const key = randomUUID();
    const made = await salesOrder({ orderNumber: 'SO-1', idempotencyKey: key });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ order_number: 'SO-1', status: 'DRAFT' });
    expect((await salesOrder({ orderNumber: 'SO-1', idempotencyKey: key })).body.id).toBe(made.body.id);

    const list = await call(app, 'GET', `/entities/${T.entityId}/sales-orders`, { token: auditor });
    expect(list.status).toBe(200);
    expect(list.body.orders.find((o: { id: string }) => o.id === made.body.id))
      .toMatchObject({ party_name: 'Cedar Foods', subtotal: '19.0000', tax_amount: '1.9000', total_amount: '20.9000' });

    const one = await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${made.body.id}`, { token: auditor });
    expect(one.body.lines).toEqual([expect.objectContaining({ line_number: 1, item_code: 'BOX', discount_amount: '1.0000', line_total: '20.9000' })]);
  });

  it('refuses a number used before, a discount above the line, and a currency the company does not use', async () => {
    const taken = await salesOrder({ orderNumber: 'SO-1' });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: 'order_number_taken', details: { number: 'SO-1' } });

    const discount = await salesOrder({ lines: [{ itemId: item, quantity: 1, unitPrice: 5, discountAmount: 6 }] });
    expect(discount.status).toBe(400);
    expect(discount.body).toMatchObject({ code: 'order_discount_exceeds_line', details: { line: 1 } });

    const currency = await salesOrder({ currency: 'JPY' });
    expect(currency.status).toBe(400);
    expect(currency.body.code).toBe('currency_not_used');
  });

  it("refuses another company's item, an unknown warehouse and an inactive customer", async () => {
    expect((await salesOrder({ lines: [{ itemId: otherItem, quantity: 1, unitPrice: 1 }] })).body.code).toBe('item_not_found');
    expect((await salesOrder({ lines: [{ itemId: item, warehouseId: randomUUID(), quantity: 1, unitPrice: 1 }] })).body.code).toBe('warehouse_not_found');
    expect((await salesOrder({ customerId: randomUUID() })).body.code).toBe('customer_not_found');
    await data.owner.query('UPDATE customer SET is_active = false WHERE id = $1', [customer]);
    try {
      const inactive = await salesOrder({});
      expect(inactive.status).toBe(400);
      expect(inactive.body.code).toBe('party_inactive');
    } finally {
      await data.owner.query('UPDATE customer SET is_active = true WHERE id = $1', [customer]);
    }
  });

  it('takes a purchase order at net prices only', async () => {
    const body = { supplierId: supplier, orderNumber: 'PO-1', orderDate: '2026-12-11', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, warehouseId: warehouse, quantity: 4, unitPrice: 2.5, taxAmount: 1 }] };
    const made = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, { token: admin, body });
    expect(made.status).toBe(201);
    const one = await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${made.body.id}`, { token: auditor });
    expect(one.body).toMatchObject({ party_name: 'Olive Supply', total_amount: '11.0000', lines: [expect.objectContaining({ line_total: '11.0000', discount_amount: '0' })] });

    const discounted = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, {
      token: admin, body: { ...body, orderNumber: 'PO-2', idempotencyKey: randomUUID(), lines: [{ itemId: item, quantity: 1, unitPrice: 5, discountAmount: 1 }] },
    });
    expect(discounted.status).toBe(400);
    expect(discounted.body.code).toBe('purchase_order_discount');
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, { token: admin, body: { ...body, supplierId: customer, orderNumber: 'PO-3', idempotencyKey: randomUUID() } })).body.code)
      .toBe('supplier_not_found');
  });

  it('changes an open order as a whole, with the same checks as a new one', async () => {
    const made = await salesOrder({ orderNumber: 'SO-E' });
    const put = (body: Record<string, unknown>, token = sales, id = made.body.id) => call(app, 'PUT', `/entities/${T.entityId}/sales-orders/${id}`, {
      token, body: { customerId: customer, orderNumber: 'SO-E2', orderDate: '2026-12-12', currency: 'USD', lines: [{ itemId: item, quantity: 5, unitPrice: 3 }], ...body },
    });
    const changed = await put({});
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const one = await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${made.body.id}`, { token: auditor });
    expect(one.body).toMatchObject({ order_number: 'SO-E2', order_date: '2026-12-12', total_amount: '15.0000' });
    expect(one.body.lines).toEqual([expect.objectContaining({ line_number: 1, quantity: '5.000000', warehouse_id: null })]);

    expect((await put({ orderNumber: 'SO-1' })).body).toMatchObject({ code: 'order_number_taken' });
    expect((await put({ lines: [{ itemId: item, quantity: 1, unitPrice: 1, discountAmount: 2 }] })).body.code).toBe('order_discount_exceeds_line');
    expect((await put({}, auditor)).status).toBe(403);
    expect((await put({}, sales, randomUUID())).status).toBe(404);
    await call(app, 'POST', `/entities/${T.entityId}/sales-orders/${made.body.id}/cancel`, { token: sales, body: {} });
    const stopped = await put({});
    expect(stopped.status).toBe(409);
    expect(stopped.body).toMatchObject({ code: 'order_not_open', details: { status: 'CANCELLED' } });
  });

  it('cancels a standing order once; a purchase order with nothing received cannot be closed', async () => {
    const order = await salesOrder({});
    const cancel = (path: string, token = sales) => call(app, 'POST', `/entities/${T.entityId}/${path}`, { token, body: {} });
    expect((await cancel(`sales-orders/${order.body.id}/cancel`, auditor)).status).toBe(403);
    const done = await cancel(`sales-orders/${order.body.id}/cancel`);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'CANCELLED' });
    const again = await cancel(`sales-orders/${order.body.id}/cancel`);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'order_not_open', details: { status: 'CANCELLED' } });
    expect((await call(app, 'POST', `/entities/${T.entityId}/sales-orders/${order.body.id}/close`, { token: sales, body: {} })).body.code).toBe('order_not_open');
    expect((await cancel(`sales-orders/${randomUUID()}/cancel`)).body.code).toBe('order_not_found');

    const po = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, {
      token: admin, body: { supplierId: supplier, orderNumber: 'PO-C', orderDate: '2026-12-11', currency: 'USD', idempotencyKey: randomUUID(), lines: [{ itemId: item, quantity: 1, unitPrice: 1 }] },
    });
    const close = await cancel(`purchase-orders/${po.body.id}/close`, admin);
    expect(close.status).toBe(409);
    expect(close.body).toMatchObject({ code: 'order_nothing_received', details: { number: 'PO-C' } });
    expect((await cancel(`purchase-orders/${po.body.id}/cancel`, admin)).body.status).toBe('CANCELLED');
    const lines = (await call(app, 'GET', `/entities/${T.entityId}/purchase-order-lines/to-receive`, { token: admin })).body.lines;
    expect(lines.some((l: { order_number: string }) => l.order_number === 'PO-C')).toBe(false);
  });

  it('lets only those allowed raise or read orders, and only in their own company', async () => {
    expect((await salesOrder({}, auditor)).status).toBe(403);
    expect((await call(app, 'GET', `/entities/${T.entityId}/purchase-orders`, { token: sales })).status).toBe(403);
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-orders`, { token: outsider })).status).toBe(404);
    const theirs = await call(app, 'GET', `/entities/${U.entityId}/sales-orders/${randomUUID()}`, { token: outsider });
    expect(theirs.status).toBe(404);
    expect(theirs.body.code).toBe('order_not_found');
  });
});
