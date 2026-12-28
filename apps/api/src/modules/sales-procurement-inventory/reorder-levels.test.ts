import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { reorderSuggestion } from './reorder-levels.js';

describe('reorder suggestion', () => {
  it('buys whole reorder quantities until the expected stock is above the reorder point', () => {
    expect(reorderSuggestion('10', '25', '7')).toBe('25.000000');
    expect(reorderSuggestion('10', '5', '10')).toBe('5.000000');
    expect(reorderSuggestion('10', '5', '0')).toBe('15.000000');
    expect(reorderSuggestion('10', '5', '-3')).toBe('15.000000');
    expect(reorderSuggestion('10', '5', '10.5')).toBe('0.000000');
    expect(reorderSuggestion('0', '2.5', '0')).toBe('2.500000');
  });
});

describe.skipIf(!integrationEnabled)('reorder levels', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let storeman: string;
  let clerk: string;
  let auditor: string;
  let supplier: string;
  let otherSupplier: string;
  let customer: string;
  let item: string;
  let service: string;
  let main: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('reo');
    admin = (await login(app, (await data.user('reo-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    storeman = (await login(app, (await data.user('reo-store', { tenant: T, role: 'warehouse_operator' })).email)).accessToken;
    clerk = (await login(app, (await data.user('reo-clerk', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    auditor = (await login(app, (await data.user('reo-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    supplier = await post('suppliers', { code: 'S-1', name: 'Olive Supply', currency: 'USD', paymentTermDays: 30 });
    otherSupplier = await post('suppliers', { code: 'S-2', name: 'Cedar Supply', currency: 'USD', paymentTermDays: 30 });
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    service = await post('items', { code: 'FIX', name: 'Fitting', baseUomCode: 'EA', itemType: 'SERVICE' });
    main = await post('warehouses', { code: 'MAIN', name: 'Main' });
    await data.owner.query(
      `INSERT INTO inventory_stock (tenant_id, legal_entity_id, warehouse_id, item_id, on_hand_quantity, weighted_average_cost, stock_value)
       VALUES ($1, $2, $3, $4, 4, 2, 8)`, [T.tenantId, T.entityId, main, item]);
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const setLevel = (body: object, token = storeman) => call(app, 'PUT', `/entities/${T.entityId}/reorder-levels`, {
    token, body: { itemId: item, warehouseId: main, reorderPoint: '10', reorderQuantity: '25', supplierId: supplier, ...body },
  });
  const order = async (kind: 'purchase' | 'sales', party: string, unitPrice: string, lines: object[], orderDate = '2026-12-10') => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/${kind}-orders`, {
      token: admin,
      body: { [kind === 'purchase' ? 'supplierId' : 'customerId']: party, orderNumber: `O-${randomUUID().slice(0, 8)}`, orderDate, currency: 'USD',
        idempotencyKey: randomUUID(), lines: lines.map((l) => ({ itemId: item, unitPrice, ...l })) },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const toReorder = async (all = false) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/stock-to-reorder${all ? '?all=true' : ''}`, { token: auditor });
    expect(res.status).toBe(200);
    return res.body.lines as Array<Record<string, unknown>>;
  };

  it('sets a level for an item in a warehouse, changes it, and refuses what cannot be reordered', async () => {
    expect((await setLevel({}, clerk)).status).toBe(403);
    const made = await setLevel({ reorderPoint: '8' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ itemCode: 'BOX', warehouseCode: 'MAIN', reorderPoint: '8.000000', reorderQuantity: '25.000000', supplier: { code: 'S-1', currency: 'USD' } });
    const changed = await setLevel({});
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ id: made.body.id, reorderPoint: '10.000000' });
    expect((await setLevel({ itemId: service })).body.code).toBe('item_not_stock');
    expect((await setLevel({ reorderQuantity: '0' })).status).toBe(400);
    expect((await setLevel({ supplierId: randomUUID() })).body.code).toBe('supplier_not_found');
    const listed = await call(app, 'GET', `/entities/${T.entityId}/reorder-levels`, { token: auditor });
    expect(listed.body.levels).toHaveLength(1);
  });

  it('lists what to buy: on hand plus still to come, less still to go, against the reorder point', async () => {
    // Nothing on order yet: 4 on hand is below 10.
    expect(await toReorder()).toEqual([expect.objectContaining({ itemCode: 'BOX', onHand: '4.000000', expected: '4.000000', suggested: '25.000000', lastPrice: null })]);

    const po = await order('purchase', supplier, '3.5', [{ warehouseId: main, quantity: '10' }, { quantity: '100' }]);
    await data.owner.query('UPDATE purchase_order_line SET received_quantity = 4 WHERE order_id = $1 AND line_number = 1', [po]);
    await order('purchase', otherSupplier, '9', [{ warehouseId: main, quantity: '1' }], '2026-12-11');
    const cancelled = await order('purchase', supplier, '1', [{ warehouseId: main, quantity: '50' }], '2026-12-12');
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${cancelled}/cancel`, { token: admin })).status).toBe(200);
    await order('sales', customer, '20', [{ warehouseId: main, quantity: '5' }]);

    // 4 on hand + 6 + 1 still to come - 5 to go = 6: one lot of 25. The price is the supplier's last, not the cancelled order's.
    expect(await toReorder()).toEqual([expect.objectContaining({
      onHand: '4.000000', onOrder: '7.000000', committed: '5.000000', expected: '6.000000', suggested: '25.000000',
      lastPrice: expect.objectContaining({ unitPrice: '3.5000', currency: 'USD', orderDate: '2026-12-10' }),
    })]);

    await order('purchase', supplier, '3.75', [{ warehouseId: main, quantity: '5' }], '2026-12-13');
    expect(await toReorder()).toEqual([]);
    expect(await toReorder(true)).toEqual([expect.objectContaining({ expected: '11.000000', suggested: '0.000000',
      lastPrice: expect.objectContaining({ unitPrice: '3.7500' }) })]);
  });

  it('removes a level', async () => {
    const id = (await call(app, 'GET', `/entities/${T.entityId}/reorder-levels`, { token: auditor })).body.levels[0].id;
    const remove = (token: string) => call(app, 'DELETE', `/entities/${T.entityId}/reorder-levels/${id}`, { token });
    expect((await remove(auditor)).status).toBe(403);
    expect((await remove(storeman)).status).toBe(204);
    expect((await remove(storeman)).body.code).toBe('reorder_level_not_found');
  });
});
