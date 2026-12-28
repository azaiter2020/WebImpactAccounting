import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { estimatedTotal } from './purchase-requisitions.js';

describe('estimatedTotal', () => {
  it('adds up rounded quantity x estimate, lines with no estimate count nothing', () => {
    expect(estimatedTotal([{ quantity: '3', estimatedPrice: '0.3333' }, { quantity: '2' }, { quantity: '1.5', estimatedPrice: '10' }])).toBe('15.9999');
  });
});

describe.skipIf(!integrationEnabled)('purchase requisitions', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let requester: string;
  let approver: string;
  let buyer: string;
  let clerk: string;
  let admin: string;
  let supplier: string;
  let item: string;
  let warehouse: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('preq');
    admin = (await login(app, (await data.user('preq-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    requester = (await login(app, (await data.user('preq-store', { tenant: T, role: 'warehouse_operator' })).email)).accessToken;
    approver = (await login(app, (await data.user('preq-fd', { tenant: T, role: 'finance_director' })).email)).accessToken;
    buyer = (await login(app, (await data.user('preq-buyer', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    clerk = (await login(app, (await data.user('preq-cash', { tenant: T, role: 'cashier' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    supplier = await post('suppliers', { code: 'S-1', name: 'Olive Supply', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    warehouse = await post('warehouses', { code: 'MAIN', name: 'Main' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const base = () => `/entities/${T.entityId}/purchase-requisitions`;
  const draft = (body: object = {}, token = requester) => call(app, 'POST', base(), {
    token, body: { requisitionNumber: `PR-${randomUUID().slice(0, 8)}`, requestDate: '2026-12-10', neededBy: '2026-12-20', currency: 'USD',
      purpose: 'Packing for the December orders', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, warehouseId: warehouse, quantity: '40', estimatedPrice: '2.5' }, { itemId: item, quantity: '5' }], ...body },
  });
  const act = (id: string, action: string, token: string, body: object = {}) => call(app, 'POST', `${base()}/${id}/${action}`, { token, body });

  it('drafts a requisition once per key with its estimate, and reads it back', async () => {
    const key = randomUUID();
    const made = await draft({ requisitionNumber: 'PR-1', idempotencyKey: key });
    expect(made.status).toBe(201);
    expect((await draft({ requisitionNumber: 'PR-1', idempotencyKey: key })).body.id).toBe(made.body.id);
    const one = (await call(app, 'GET', `${base()}/${made.body.id}`, { token: approver })).body;
    expect(one).toMatchObject({ requisition_number: 'PR-1', status: 'DRAFT', estimated_total: '100.0000', needed_by: '2026-12-20' });
    expect(one.lines.map((l: { warehouse_code: string | null; estimated_price: string | null }) => [l.warehouse_code, l.estimated_price])).toEqual([['MAIN', '2.5000'], [null, null]]);
    expect((await draft({ requisitionNumber: 'PR-1' })).body.code).toBe('requisition_number_taken');
    expect((await draft({ neededBy: '2026-12-01' })).body.code).toBe('requisition_needed_before_date');
    expect((await draft({}, clerk)).status).toBe(403);
  });

  it('is approved only once submitted, and never by its requester', async () => {
    const id = (await draft()).body.id as string;
    expect((await act(id, 'approve', approver)).body.code).toBe('requisition_wrong_status');
    const sub = await act(id, 'submit', requester); expect(sub.body, JSON.stringify(sub.body)).toMatchObject({ status: 'SUBMITTED' });
    // Submitted: no longer changed.
    const put = await call(app, 'PUT', `${base()}/${id}`, { token: requester, body: { requisitionNumber: 'X', requestDate: '2026-12-10', currency: 'USD', lines: [{ itemId: item, quantity: '1' }] } });
    expect(put.body.code).toBe('requisition_wrong_status');
    expect((await act(id, 'approve', requester)).status).toBe(403);
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === id);
    expect(await waiting(approver)).toMatchObject([{ kind: 'purchase_requisition', amount: '100.0000', currency: 'USD', detail: 'Packing for the December orders' }]);
    expect((await act(id, 'reject', approver)).body.code).toBe('requisition_reason_needed');
    const approved = await act(id, 'approve', approver, { note: 'Fine' });
    expect(approved.body.status).toBe('APPROVED');
    expect(await waiting(approver)).toEqual([]);
    const one = (await call(app, 'GET', `${base()}/${id}`, { token: buyer })).body;
    expect(one).toMatchObject({ status: 'APPROVED', decision_note: 'Fine', decided_by: expect.any(String) });
  });

  it('a requester who may approve still cannot approve their own', async () => {
    const id = (await draft({}, admin)).body.id as string;
    await act(id, 'submit', admin);
    const own = await act(id, 'approve', admin);
    expect([own.status, own.body.code]).toEqual([403, 'sod_own_requisition']);
  });

  it('is not approved by anyone who changed it, even when someone else saved last', async () => {
    const id = (await draft()).body.id as string;
    const change = (token: string) => call(app, 'PUT', `${base()}/${id}`, {
      token, body: { requisitionNumber: '', requestDate: '2026-12-10', currency: 'USD', lines: [{ itemId: item, quantity: '1', estimatedPrice: '9' }] },
    });
    // The administrator may approve requisitions: they change this one, then its requester saves it again.
    expect((await change(admin)).status).toBe(200);
    expect((await change(admin)).status).toBe(200);
    expect((await change(requester)).status).toBe(200);
    await act(id, 'submit', requester);
    const refused = await act(id, 'approve', admin);
    expect([refused.status, refused.body.code]).toEqual([403, 'sod_edited_requisition']);
    expect((await act(id, 'reject', admin, { note: 'No' })).body.code).toBe('sod_edited_requisition');
    const waiting = async (token: string) => ((await call(app, 'GET', `/entities/${T.entityId}/approvals/waiting`, { token })).body.items ?? [])
      .filter((i: { id: string }) => i.id === id);
    expect(await waiting(admin)).toEqual([]);
    expect(await waiting(approver)).toHaveLength(1);
    expect((await call(app, 'GET', `${base()}/${id}`, { token: approver })).body.edited_by_ids).toHaveLength(2);
    expect((await act(id, 'approve', approver)).body.status).toBe('APPROVED');
  });

  it('orders an approved requisition into a draft purchase order at the prices given or estimated', async () => {
    const id = (await draft({ requisitionNumber: 'PR-ORD' })).body.id as string;
    await act(id, 'submit', requester);
    // Not approved yet: not ordered.
    const early = await act(id, 'order', buyer, { supplierId: supplier, orderNumber: 'PO-PR', orderDate: '2026-12-12', currency: 'USD', idempotencyKey: randomUUID() });
    expect(early.body.code).toBe('requisition_wrong_status');
    await act(id, 'approve', approver);
    const noPrice = await act(id, 'order', buyer, { supplierId: supplier, orderNumber: 'PO-PR', orderDate: '2026-12-12', currency: 'USD', idempotencyKey: randomUUID() });
    expect(noPrice.body).toMatchObject({ code: 'requisition_price_missing', details: { line: 2 } });
    const key = randomUUID();
    const order = { supplierId: supplier, orderNumber: 'PO-PR', orderDate: '2026-12-12', currency: 'USD', idempotencyKey: key, prices: [{ line: 2, unitPrice: '3', taxAmount: '1.5' }] };
    expect((await act(id, 'order', requester, order)).status).toBe(403);
    const ordered = await act(id, 'order', buyer, order);
    expect(ordered.status).toBe(200);
    expect(ordered.body).toMatchObject({ status: 'ORDERED', orderNumber: 'PO-PR' });
    expect((await act(id, 'order', buyer, order)).body.purchaseOrderId).toBe(ordered.body.purchaseOrderId);
    const po = (await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${ordered.body.purchaseOrderId}`, { token: buyer })).body;
    expect(po).toMatchObject({ order_number: 'PO-PR', status: 'DRAFT', party_id: supplier, total_amount: '116.5000' });
    expect(po.lines.map((l: { quantity: string; unit_price: string; line_total: string; warehouse_id: string | null }) => [l.quantity, l.unit_price, l.line_total, l.warehouse_id]))
      .toEqual([['40.000000', '2.5000', '100.0000', warehouse], ['5.000000', '3.0000', '16.5000', null]]);
    expect((await call(app, 'GET', `${base()}/${id}`, { token: buyer })).body).toMatchObject({ status: 'ORDERED', purchase_order_number: 'PO-PR' });
    expect((await act(id, 'cancel', requester)).body.code).toBe('requisition_wrong_status');
  });

  it('cancels a draft or an approved one; a taken order number changes nothing', async () => {
    const d = (await draft()).body.id as string;
    expect((await act(d, 'cancel', requester)).body.status).toBe('CANCELLED');
    const a = (await draft()).body.id as string;
    await act(a, 'submit', requester);
    await act(a, 'approve', approver);
    const taken = await act(a, 'order', buyer, { supplierId: supplier, orderNumber: 'PO-PR', orderDate: '2026-12-12', currency: 'USD', idempotencyKey: randomUUID(),
      prices: [{ line: 2, unitPrice: '3' }] });
    expect([taken.status, taken.body.code]).toEqual([409, 'order_number_taken']);
    expect((await call(app, 'GET', `${base()}/${a}`, { token: buyer })).body.status).toBe('APPROVED');
    expect((await act(a, 'cancel', requester)).body.status).toBe('CANCELLED');
  });
});
