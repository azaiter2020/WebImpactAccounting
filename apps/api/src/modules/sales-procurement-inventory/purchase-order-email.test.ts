import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { purchaseOrderEmail } from './purchase-order-email.js';

describe('purchaseOrderEmail', () => {
  const input = {
    buyer: { name: 'Impact Trading', taxId: '123' }, supplier: { name: 'Olive Supply', nameAr: 'زيتون للتوريد' },
    order: { number: 'PO-1', date: '2026-12-10', currency: 'USD', subtotal: '20.0000', tax: '2.0000', total: '22.0000' },
    lines: [
      { item: 'BOX Box', deliverTo: 'MAIN Main store', quantity: '2.000000', unitPrice: '10.0000', taxAmount: '2.0000', lineTotal: '22.0000' },
      { item: 'TAPE Tape', deliverTo: null, quantity: '1.500000', unitPrice: '0.0000', taxAmount: '0.0000', lineTotal: '0.0000' },
    ],
  };
  it('words the order, its lines and where to deliver them in English', () => {
    const e = purchaseOrderEmail({ ...input, language: 'en' });
    expect(e.subject).toBe('Purchase order PO-1 from Impact Trading');
    expect(e.text).toContain('Dear Olive Supply,');
    expect(e.text).toContain('1. BOX Box: 2 x 10.00 + tax 2.00 = 22.00 USD (deliver to MAIN Main store)');
    expect(e.text).toContain('2. TAPE Tape: 1.5 x 0.00 = 0.00 USD\n');
    expect(e.text).toContain('Total: 22.00 USD');
    expect(e.text).toContain('Please quote PO-1');
    expect(e.text).toContain('Tax number: 123');
  });
  it('in Arabic, to the Arabic name', () => {
    const e = purchaseOrderEmail({ ...input, language: 'ar', buyer: { name: 'Impact Trading', taxId: null } });
    expect(e.subject).toBe('أمر الشراء PO-1 من Impact Trading');
    expect(e.text).toContain('السادة زيتون للتوريد المحترمين،');
    expect(e.text).toContain('(التسليم إلى MAIN Main store)');
    expect(e.text).not.toContain('الرقم الضريبي');
  });
});

describe.skipIf(!integrationEnabled)('purchase order email', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let buyer: string;
  let clerk: string;
  let supplier: string;
  let item: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('poemail');
    const admin = (await login(app, (await data.user('poe-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyer = (await login(app, (await data.user('poe-buyer', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    clerk = (await login(app, (await data.user('poe-aud', { tenant: T, role: 'auditor' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    supplier = await post('suppliers', { code: 'S-1', name: 'Olive Supply', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const order = async (number: string) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/purchase-orders`, { token: buyer, body: {
      supplierId: supplier, orderNumber: number, orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, quantity: '2', unitPrice: '10', taxAmount: '2' }],
    } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const email = (id: string, body: object, token = buyer) => call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${id}/email`, { token, body });

  it('emails an open order to the supplier only, once at a time, and the order shows it', async () => {
    const id = await order('PO-MAIL');
    expect((await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${id}`, { token: buyer })).body.email).toBeNull();
    const none = await email(id, { language: 'en' });
    expect([none.status, none.body.code]).toEqual([400, 'supplier_no_email']);
    expect((await email(id, {}, clerk)).status).toBe(403);
    await data.owner.query('UPDATE supplier SET email = $1 WHERE id = $2', ['sales@olive.example.test', supplier]);
    const sent = await email(id, { language: 'ar' });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ to: 'sales@olive.example.test', language: 'ar', status: 'PENDING' });
    expect((await email(id, {})).body.code).toBe('purchase_order_email_pending');
    const after = (await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${id}`, { token: buyer })).body;
    expect(after).toMatchObject({ status: 'DRAFT', email: { to: 'sales@olive.example.test', language: 'ar' } });
    const message = (await data.owner.query("SELECT kind, subject, body_text FROM email_message WHERE to_address = 'sales@olive.example.test' AND tenant_id = $1", [T.tenantId])).rows[0];
    expect(message).toMatchObject({ kind: 'supplier_purchase_order', subject: expect.stringContaining('PO-MAIL') });
    expect(message.body_text).toContain('BOX Box');
    expect((await deliverTenantEmails(app, data.owner, T.tenantId)).sentTo).toContain('sales@olive.example.test');
    // Gone: it may be emailed again; a cancelled order may not.
    expect((await email(id, { language: 'en' })).status).toBe(200);
    await deliverTenantEmails(app, data.owner, T.tenantId);
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${id}/cancel`, { token: buyer, body: {} })).status).toBe(200);
    expect((await email(id, {})).body.code).toBe('order_not_open');
    expect((await email(randomUUID(), {})).status).toBe(404);
  });
});
