import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { quotationExpired } from './sales-quotations.js';
import { quotationEmail } from './quotation-email.js';

describe('quotationEmail', () => {
  const input = {
    seller: { name: 'Impact Trading', taxId: '123' }, customer: { name: 'Cedar Foods', nameAr: 'سيدر للأغذية' },
    quotation: { number: 'Q-1', date: '2026-12-10', validUntil: '2026-12-31', currency: 'USD', subtotal: '19.0000', tax: '1.9000', total: '20.9000', note: 'Delivery within a week' },
    lines: [{ item: 'BOX Box', quantity: '2.000000', unitPrice: '10.0000', discount: '1.0000', taxAmount: '1.9000', lineTotal: '20.9000' }],
  };
  it('words the offer, its lines, validity and note in English', () => {
    const e = quotationEmail({ ...input, language: 'en' });
    expect(e.subject).toBe('Quotation Q-1 from Impact Trading');
    expect(e.text).toContain('valid until 2026-12-31');
    expect(e.text).toContain('1. BOX Box: 2 x 10.00 - discount 1.00 + tax 1.90 = 20.90 USD');
    expect(e.text).toContain('Total: 20.90 USD');
    expect(e.text).toContain('Note: Delivery within a week');
    expect(e.text).toContain('Tax number: 123');
  });
  it('in Arabic, to the Arabic name', () => {
    const e = quotationEmail({ ...input, language: 'ar', quotation: { ...input.quotation, note: null } });
    expect(e.subject).toBe('عرض السعر Q-1 من Impact Trading');
    expect(e.text).toContain('السادة سيدر للأغذية المحترمين،');
    expect(e.text).not.toContain('ملاحظة');
  });
});

describe('quotationExpired', () => {
  it('counts only open quotations past their date', () => {
    expect(quotationExpired({ status: 'SENT', valid_until: '2026-12-01' }, '2026-12-02')).toBe(true);
    expect(quotationExpired({ status: 'DRAFT', valid_until: '2026-12-02' }, '2026-12-02')).toBe(false);
    expect(quotationExpired({ status: 'ACCEPTED', valid_until: '2026-12-01' }, '2026-12-31')).toBe(false);
  });
});

describe.skipIf(!integrationEnabled)('sales quotations', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let sales: string;
  let auditor: string;
  let clerk: string;
  let customer: string;
  let item: string;
  let warehouse: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('quo');
    admin = (await login(app, (await data.user('quo-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    sales = (await login(app, (await data.user('quo-sales', { tenant: T, role: 'sales_officer' })).email)).accessToken;
    auditor = (await login(app, (await data.user('quo-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    clerk = (await login(app, (await data.user('quo-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const post = async (path: string, body: object) => {
      const res = await call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.id as string;
    };
    customer = await post('customers', { code: 'C-1', name: 'Cedar Foods', currency: 'USD', paymentTermDays: 30 });
    item = await post('items', { code: 'BOX', name: 'Box', baseUomCode: 'EA' });
    warehouse = await post('warehouses', { code: 'MAIN', name: 'Main' });
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  const base = () => `/entities/${T.entityId}/sales-quotations`;
  const quote = (body: object = {}, token = sales) => call(app, 'POST', base(), {
    token, body: { customerId: customer, quotationNumber: `Q-${randomUUID().slice(0, 8)}`, quotationDate: '2026-12-10', validUntil: '2026-12-31',
      currency: 'USD', idempotencyKey: randomUUID(), note: 'Delivery within a week',
      lines: [{ itemId: item, warehouseId: warehouse, quantity: '2', unitPrice: '10', discountAmount: '1', taxAmount: '1.9' }], ...body },
  });
  const act = (id: string, action: string, body: object = {}, token = sales) => call(app, 'POST', `${base()}/${id}/${action}`, { token, body });

  it('drafts a quotation once per key, lists it and reads it back with its lines', async () => {
    const key = randomUUID();
    const made = await quote({ quotationNumber: 'Q-1', idempotencyKey: key });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ quotation_number: 'Q-1', status: 'DRAFT' });
    expect((await quote({ quotationNumber: 'Q-1', idempotencyKey: key })).body.id).toBe(made.body.id);
    const list = await call(app, 'GET', base(), { token: auditor });
    expect(list.body.quotations.find((q: { id: string }) => q.id === made.body.id)).toMatchObject({
      party_name: 'Cedar Foods', valid_until: '2026-12-31', subtotal: '19.0000', tax_amount: '1.9000', total_amount: '20.9000', note: 'Delivery within a week',
    });
    const one = await call(app, 'GET', `${base()}/${made.body.id}`, { token: clerk });
    expect(one.body.lines).toEqual([expect.objectContaining({ line_number: 1, item_code: 'BOX', quantity: '2.000000', discount_amount: '1.0000', line_total: '20.9000' })]);
  });

  it('refuses a number used before, a date after its validity and readers or writers without the right', async () => {
    expect((await quote({ quotationNumber: 'Q-1' })).body).toMatchObject({ code: 'quotation_number_taken', details: { number: 'Q-1' } });
    expect((await quote({ validUntil: '2026-12-09' })).body.code).toBe('quotation_valid_before_date');
    expect((await quote({ lines: [{ itemId: item, quantity: '1', unitPrice: '5', discountAmount: '6' }] })).body.code).toBe('order_discount_exceeds_line');
    expect((await quote({}, clerk)).status).toBe(403);
  });

  it('changes an open quotation, sends it, and accepts it into a sales order with the same lines', async () => {
    const id = (await quote({ quotationNumber: 'Q-2' })).body.id as string;
    const changed = await call(app, 'PUT', `${base()}/${id}`, { token: sales, body: {
      customerId: customer, quotationNumber: 'Q-2', quotationDate: '2026-12-10', validUntil: '2026-12-20', currency: 'USD',
      lines: [{ itemId: item, warehouseId: warehouse, quantity: '3', unitPrice: '10', taxAmount: '3' }],
    } });
    expect(changed.status).toBe(200);
    expect((await act(id, 'send')).body.status).toBe('SENT');
    expect((await act(id, 'send')).body.code).toBe('quotation_not_open');

    // Too late: the order date is past the validity.
    const late = await act(id, 'accept', { orderNumber: 'SO-Q2', orderDate: '2026-12-21', idempotencyKey: randomUUID() });
    expect([late.status, late.body.code, late.body.details]).toEqual([409, 'quotation_expired', { number: 'Q-2', validUntil: '2026-12-20' }]);

    const key = randomUUID();
    const accepted = await act(id, 'accept', { orderNumber: 'SO-Q2', orderDate: '2026-12-15', idempotencyKey: key });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: 'ACCEPTED', orderNumber: 'SO-Q2' });
    // Asked again: the same order, not another.
    expect((await act(id, 'accept', { orderNumber: 'SO-Q2', orderDate: '2026-12-15', idempotencyKey: key })).body.salesOrderId).toBe(accepted.body.salesOrderId);

    const order = (await call(app, 'GET', `/entities/${T.entityId}/sales-orders/${accepted.body.salesOrderId}`, { token: sales })).body;
    expect(order).toMatchObject({ order_number: 'SO-Q2', order_date: '2026-12-15', status: 'DRAFT', party_id: customer, total_amount: '33.0000' });
    expect(order.lines).toEqual([expect.objectContaining({ item_code: 'BOX', warehouse_id: warehouse, quantity: '3.000000', unit_price: '10.0000', line_total: '33.0000' })]);
    const after = (await call(app, 'GET', `${base()}/${id}`, { token: sales })).body;
    expect(after).toMatchObject({ status: 'ACCEPTED', sales_order_number: 'SO-Q2', expired: false });

    // Settled: no more changes or decisions.
    expect((await act(id, 'cancel')).body).toMatchObject({ code: 'quotation_not_open', details: { status: 'ACCEPTED' } });
    const put = await call(app, 'PUT', `${base()}/${id}`, { token: sales, body: {
      customerId: customer, quotationNumber: 'Q-2', quotationDate: '2026-12-10', validUntil: '2026-12-20', currency: 'USD', lines: [{ itemId: item, quantity: '1', unitPrice: '1' }],
    } });
    expect(put.status).toBe(409);
  });

  it('declines or cancels an open quotation; an order number taken refuses the acceptance and changes nothing', async () => {
    const declined = (await quote()).body.id as string;
    expect((await act(declined, 'decline')).body.status).toBe('DECLINED');
    const cancelled = (await quote()).body.id as string;
    expect((await act(cancelled, 'cancel')).body.status).toBe('CANCELLED');

    const open = (await quote()).body.id as string;
    const taken = await act(open, 'accept', { orderNumber: 'SO-Q2', orderDate: '2026-12-15', idempotencyKey: randomUUID() });
    expect([taken.status, taken.body.code]).toEqual([409, 'order_number_taken']);
    expect((await call(app, 'GET', `${base()}/${open}`, { token: sales })).body.status).toBe('DRAFT');
  });

  it('marks open quotations past their date as expired', async () => {
    const id = (await quote({ quotationDate: '2026-01-01', validUntil: '2026-01-31' })).body.id as string;
    expect((await call(app, 'GET', `${base()}/${id}`, { token: sales })).body.expired).toBe(true);
  });

  it('emails an open quotation to the customer only, marking a draft sent, once at a time', async () => {
    const id = (await quote({ quotationNumber: 'Q-MAIL' })).body.id as string;
    const none = await act(id, 'email', { language: 'en' });
    expect([none.status, none.body.code]).toEqual([400, 'customer_no_email']);
    await data.owner.query('UPDATE customer SET email = $1 WHERE id = $2', ['buyer@example.test', customer]);
    const sent = await act(id, 'email', { language: 'ar' });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ to: 'buyer@example.test', language: 'ar', status: 'PENDING' });
    expect((await act(id, 'email', {})).body.code).toBe('quotation_email_pending');
    const after = (await call(app, 'GET', `${base()}/${id}`, { token: sales })).body;
    expect(after).toMatchObject({ status: 'SENT', email: { to: 'buyer@example.test', language: 'ar' } });
    const message = (await data.owner.query("SELECT kind, subject, body_text, attachments FROM email_message WHERE to_address = 'buyer@example.test' AND tenant_id = $1", [T.tenantId])).rows[0];
    expect(message).toMatchObject({ kind: 'customer_quotation', subject: expect.stringContaining('Q-MAIL') });
    expect(message.body_text).toContain('BOX Box');
    expect(message.body_text).toContain('تجدون عرض السعر مرفقاً بصيغة PDF.');
    // It goes as a PDF, which can also be downloaded on its own.
    expect(message.attachments).toEqual([{ filename: 'Q-MAIL.pdf', contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    for (const language of ['en', 'ar']) {
      const pdf = await app.inject({ method: 'GET', url: `/api/v1${base()}/${id}/pdf?language=${language}`, headers: { authorization: `Bearer ${sales}` } });
      expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await deliverTenantEmails(app, data.owner, T.tenantId)).sentTo).toContain('buyer@example.test');
    // Gone: it may be emailed again; a settled quotation may not.
    expect((await act(id, 'email', { language: 'en' })).status).toBe(200);
    await act(id, 'cancel');
    expect((await act(id, 'email', {})).body.code).toBe('quotation_not_open');
  });
});
