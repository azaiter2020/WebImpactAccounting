import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { orderEmail } from './order-email.js';

describe('orderEmail', () => {
  const input = {
    company: { name: 'Impact Trading', taxId: '123' }, party: { name: 'Olive Supply', nameAr: 'زيتون للتوريد' },
    order: { number: 'PO-1', date: '2026-12-10', currency: 'USD', subtotal: '20.0000', tax: '2.0000', total: '22.0000' },
    lines: [
      { item: 'BOX Box', warehouse: 'MAIN Main store', quantity: '2.000000', unitPrice: '10.0000', discount: '0', taxAmount: '2.0000', lineTotal: '22.0000' },
      { item: 'TAPE Tape', warehouse: null, quantity: '1.500000', unitPrice: '0.0000', discount: '0', taxAmount: '0.0000', lineTotal: '0.0000' },
    ],
  };
  it('words a purchase order, its lines and where to deliver them in English', () => {
    const e = orderEmail({ ...input, kind: 'purchase', language: 'en' });
    expect(e.subject).toBe('Purchase order PO-1 from Impact Trading');
    expect(e.text).toContain('Dear Olive Supply,');
    expect(e.text).toContain('1. BOX Box: 2 x 10.00 + tax 2.00 = 22.00 USD (deliver to MAIN Main store)');
    expect(e.text).toContain('2. TAPE Tape: 1.5 x 0.00 = 0.00 USD\n');
    expect(e.text).toContain('Total: 22.00 USD');
    expect(e.text).toContain('Please quote PO-1');
    expect(e.text).toContain('Tax number: 123');
  });
  it('a purchase order in Arabic, to the Arabic name', () => {
    const e = orderEmail({ ...input, kind: 'purchase', language: 'ar', company: { name: 'Impact Trading', taxId: null } });
    expect(e.subject).toBe('أمر الشراء PO-1 من Impact Trading');
    expect(e.text).toContain('السادة زيتون للتوريد المحترمين،');
    expect(e.text).toContain('(التسليم إلى MAIN Main store)');
    expect(e.text).not.toContain('الرقم الضريبي');
  });
  it('confirms a sales order to the customer, with discounts', () => {
    const lines = [{ ...input.lines[0]!, discount: '1.0000', lineTotal: '20.9000', taxAmount: '1.9000' }];
    const en = orderEmail({ ...input, kind: 'sales', language: 'en', order: { ...input.order, number: 'SO-1' }, lines });
    expect(en.subject).toBe('Order confirmation SO-1 from Impact Trading');
    expect(en.text).toContain('Thank you for your order. We confirm order SO-1 dated 2026-12-10');
    expect(en.text).toContain('1. BOX Box: 2 x 10.00 - discount 1.00 + tax 1.90 = 20.90 USD (from MAIN Main store)');
    const ar = orderEmail({ ...input, kind: 'sales', language: 'ar', order: { ...input.order, number: 'SO-1' }, lines });
    expect(ar.subject).toBe('تأكيد الطلبية SO-1 من Impact Trading');
    expect(ar.text).toContain('- خصم 1.00');
  });
});

describe.skipIf(!integrationEnabled)('order emails', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let buyer: string;
  let seller: string;
  let auditor: string;
  let supplier: string;
  let customer: string;
  let item: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('oemail');
    const admin = (await login(app, (await data.user('oe-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyer = (await login(app, (await data.user('oe-buyer', { tenant: T, role: 'procurement_officer' })).email)).accessToken;
    seller = (await login(app, (await data.user('oe-sales', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    auditor = (await login(app, (await data.user('oe-aud', { tenant: T, role: 'auditor' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    supplier = await post('suppliers', { code: 'S-1', name: 'Olive Supply', currency: 'USD', paymentTermDays: 30 });
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const order = async (path: 'purchase-orders' | 'sales-orders', number: string, token: string) => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token, body: {
      ...(path === 'purchase-orders' ? { supplierId: supplier } : { customerId: customer }),
      orderNumber: number, orderDate: '2026-12-10', currency: 'USD', idempotencyKey: randomUUID(),
      lines: [{ itemId: item, quantity: '2', unitPrice: '10', taxAmount: '2' }],
    } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const email = (path: string, id: string, body: object, token: string) => call(app, 'POST', `/entities/${T.entityId}/${path}/${id}/email`, { token, body });

  it('emails an open purchase order to the supplier only, once at a time, and the order shows it', async () => {
    const id = await order('purchase-orders', 'PO-MAIL', buyer);
    expect((await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${id}`, { token: buyer })).body.email).toBeNull();
    const none = await email('purchase-orders', id, { language: 'en' }, buyer);
    expect([none.status, none.body.code]).toEqual([400, 'supplier_no_email']);
    expect((await email('purchase-orders', id, {}, auditor)).status).toBe(403);
    await data.owner.query('UPDATE supplier SET email = $1 WHERE id = $2', ['sales@olive.example.test', supplier]);
    const sent = await email('purchase-orders', id, { language: 'ar' }, buyer);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ to: 'sales@olive.example.test', language: 'ar', status: 'PENDING' });
    expect((await email('purchase-orders', id, {}, buyer)).body.code).toBe('purchase_order_email_pending');
    const after = (await call(app, 'GET', `/entities/${T.entityId}/purchase-orders/${id}`, { token: buyer })).body;
    expect(after).toMatchObject({ status: 'DRAFT', email: { to: 'sales@olive.example.test', language: 'ar' } });
    const message = (await data.owner.query("SELECT kind, subject, body_text, attachments FROM email_message WHERE to_address = 'sales@olive.example.test' AND tenant_id = $1", [T.tenantId])).rows[0];
    expect(message).toMatchObject({ kind: 'supplier_purchase_order', subject: expect.stringContaining('PO-MAIL') });
    expect(message.body_text).toContain('BOX Box');
    expect(message.body_text).toContain('تجدون أمر الشراء مرفقاً بصيغة PDF.');
    // It goes as a PDF, which can also be downloaded on its own.
    expect(message.attachments).toEqual([{ filename: 'PO-MAIL.pdf', contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    for (const language of ['en', 'ar']) {
      const pdf = await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/purchase-orders/${id}/pdf?language=${language}`, headers: { authorization: `Bearer ${buyer}` } });
      expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await deliverTenantEmails(app, data.owner, T.tenantId)).sentTo).toContain('sales@olive.example.test');
    // Gone: it may be emailed again; a cancelled order may not.
    expect((await email('purchase-orders', id, { language: 'en' }, buyer)).status).toBe(200);
    await deliverTenantEmails(app, data.owner, T.tenantId);
    expect((await call(app, 'POST', `/entities/${T.entityId}/purchase-orders/${id}/cancel`, { token: buyer, body: {} })).status).toBe(200);
    expect((await email('purchase-orders', id, {}, buyer)).body.code).toBe('order_not_open');
    expect((await email('purchase-orders', randomUUID(), {}, buyer)).status).toBe(404);
    // Cancelled, it still prints (stamped), for whoever may read orders only.
    expect((await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/purchase-orders/${id}/pdf`, headers: { authorization: `Bearer ${buyer}` } })).statusCode).toBe(200);
    const unknown = await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/purchase-orders/${randomUUID()}/pdf`, headers: { authorization: `Bearer ${buyer}` } });
    expect(unknown.json()).toMatchObject({ code: 'order_not_found' });
  });

  it('confirms an open sales order to the customer only, once at a time', async () => {
    const id = await order('sales-orders', 'SO-MAIL', seller);
    expect((await email('sales-orders', id, {}, seller)).body.code).toBe('customer_no_email');
    expect((await email('sales-orders', id, {}, buyer)).status).toBe(403);
    await data.owner.query('UPDATE customer SET email = $1 WHERE id = $2', ['buy@cedar.example.test', customer]);
    const sent = await email('sales-orders', id, { language: 'en' }, seller);
    expect(sent.body).toMatchObject({ to: 'buy@cedar.example.test', language: 'en', status: 'PENDING' });
    expect((await email('sales-orders', id, {}, seller)).body.code).toBe('sales_order_email_pending');
    expect((await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${id}`, { token: seller })).body.email).toMatchObject({ to: 'buy@cedar.example.test' });
    const message = (await data.owner.query("SELECT kind, subject, attachments FROM email_message WHERE to_address = 'buy@cedar.example.test' AND tenant_id = $1", [T.tenantId])).rows[0];
    expect(message).toMatchObject({ kind: 'customer_sales_order', subject: expect.stringContaining('Order confirmation SO-MAIL') });
    // It goes as a PDF, which can also be downloaded on its own.
    expect(message.attachments).toEqual([{ filename: 'SO-MAIL.pdf', contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    for (const language of ['en', 'ar']) {
      const pdf = await app.inject({ method: 'GET', url: `/api/v1/entities/${T.entityId}/sales-orders/${id}/pdf?language=${language}`, headers: { authorization: `Bearer ${seller}` } });
      expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await deliverTenantEmails(app, data.owner, T.tenantId)).sentTo).toContain('buy@cedar.example.test');
  });
});
