import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { invoiceEmail, quantity } from './invoice-email.js';
import { receiptEmail } from './receipt-email.js';

describe('an invoice by email', () => {
  const input = {
    seller: { name: 'Cedar Trading SAL', taxId: '123-456' }, customer: { name: 'Acme', nameAr: 'أكمي' },
    invoice: { number: 'INV-7', date: '2026-12-01', dueDate: '2026-12-31', currency: 'USD', subtotal: '250', tax: '27.5', total: '277.5', paid: '0' },
    lines: [
      { description: 'Consulting', quantity: '2.500000', unitPrice: '100', taxAmount: '27.5', lineTotal: '277.5' },
      { description: null, quantity: '1.000000', unitPrice: '0', taxAmount: '0', lineTotal: '0' },
    ],
  };

  it('says what the printed invoice says, in English or Arabic', () => {
    const en = invoiceEmail({ ...input, language: 'en' });
    expect(en.subject).toBe('Tax invoice INV-7 from Cedar Trading SAL');
    expect(en.text.split('\n')).toEqual([
      'Tax invoice INV-7', '', 'Dear Acme,', '', 'Please find below our invoice INV-7 dated 2026-12-01, due for payment by 2026-12-31.', '',
      '1. Consulting: 2.5 x 100.00 + tax 27.50 = 277.50 USD', '2. -: 1 x 0.00 = 0.00 USD', '',
      'Subtotal: 250.00 USD', 'Tax: 27.50 USD', 'Total: 277.50 USD', '',
      'Please quote INV-7 with your payment.', '', 'Yours faithfully,', 'Cedar Trading SAL', 'Tax number: 123-456',
    ]);
    // With the PDF attached it says so, after asking for the number.
    expect(invoiceEmail({ ...input, language: 'en', attached: true }).text).toContain('Please quote INV-7 with your payment.\nThe invoice is attached as a PDF.\n');
    expect(invoiceEmail({ ...input, language: 'ar', attached: true }).text).toContain('تجدون الفاتورة مرفقة بصيغة PDF.');
    const ar = invoiceEmail({ ...input, language: 'ar', invoice: { ...input.invoice, tax: '0', paid: '100' }, seller: { name: 'Cedar', taxId: null } });
    expect(ar.subject).toBe('فاتورة INV-7 من Cedar');
    expect(ar.text).toContain('السادة أكمي المحترمين،');
    expect(ar.text).toContain('المدفوع: 100.00 USD');
    expect(ar.text).toContain('الرصيد المستحق: 177.50 USD');
    expect(ar.text).not.toContain('الرقم الضريبي');
    const discounted = { ...input, lines: [{ description: 'Cups', quantity: '4.000000', unitPrice: '50', discount: '20.0000', taxAmount: '18', lineTotal: '198' }] };
    expect(invoiceEmail({ ...discounted, language: 'en' }).text).toContain('1. Cups: 4 x 50.00 - discount 20.00 + tax 18.00 = 198.00 USD');
    expect(invoiceEmail({ ...discounted, language: 'ar' }).text).toContain('1. Cups: 4 × 50.00 - خصم 20.00 + ضريبة 18.00 = 198.00 USD');
    expect([quantity('3.000000'), quantity('0.125000'), quantity('12')]).toEqual(['3', '0.125', '12']);
  });
});

describe('a receipt by email', () => {
  const input = {
    seller: 'Cedar Trading SAL', customer: { name: 'Acme', nameAr: 'أكمي' },
    receipt: { number: 'RC-7', date: '2026-12-20', currency: 'USD', amount: '1500', unapplied: '200', method: 'BANK_TRANSFER', reference: 'TT 77' },
    allocations: [{ invoiceNumber: 'INV-1', amount: '1000' }, { invoiceNumber: 'INV-2', amount: '300' }],
  };

  it('thanks the customer and says what it paid, in English or Arabic', () => {
    const en = receiptEmail({ ...input, language: 'en' });
    expect(en.subject).toBe('Receipt RC-7 from Cedar Trading SAL');
    expect(en.text.split('\n')).toEqual([
      'Receipt RC-7, 2026-12-20', '', 'Dear Acme,', '',
      'Thank you: we have received 1,500.00 USD from you on 2026-12-20, paid by bank transfer.', 'Reference: TT 77', '',
      'In payment of:', '- Invoice INV-1: 1,000.00 USD', '- Invoice INV-2: 300.00 USD', '- Kept on account: 200.00 USD', '',
      'Yours faithfully,', 'Cedar Trading SAL',
    ]);
    expect(receiptEmail({ ...input, language: 'en', attached: true }).text).toContain('- Kept on account: 200.00 USD\n\nThe receipt is attached as a PDF.\n');
    const ar = receiptEmail({ ...input, language: 'ar', allocations: [], receipt: { ...input.receipt, method: 'CASH', reference: null } });
    expect(ar.subject).toBe('سند قبض RC-7 من Cedar Trading SAL');
    expect(ar.text).toContain('طريقة الدفع: نقداً.');
    expect(ar.text).toContain('وقد أُبقي المبلغ رصيداً على حسابكم');
    expect(ar.text).not.toContain('المرجع');
  });
});

describe.skipIf(!integrationEnabled)('emailing customer invoices', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let poster: string;
  let clerk: string;
  let auditor: string;
  const acc: Record<string, string> = {};
  const customers: Record<string, string> = {};

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const draft = async (customer: string) => {
    const invoiceNumber = `EM-${randomUUID().slice(0, 8)}`;
    const created = await call(app, 'POST', path('ar-invoices'), {
      token: clerk,
      body: {
        customerId: customers[customer], arAccountId: acc.receivable, invoiceNumber, invoiceDate: '2026-12-01', dueDate: '2026-12-31',
        currency: 'USD', idempotencyKey: randomUUID(), lines: [{ description: 'Widgets', quantity: 3, unitPrice: 40, accountId: acc.revenue }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return { id: created.body.id as string, invoiceNumber };
  };
  const post = async (id: string) => expect((await call(app, 'POST', path(`ar-invoices/${id}/post`), { token: poster, body: {} })).status).toBe(200);
  const email = (id: string, language: string, token = clerk) => call(app, 'POST', path(`ar-invoices/${id}/email`), { token, body: { language } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('invoice-emails');
    admin = (await login(app, (await data.user('ie-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    poster = (await login(app, (await data.user('ie-poster', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('ie-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    auditor = (await login(app, (await data.user('ie-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    await data.owner.query("UPDATE legal_entity SET legal_name = 'Invoice Mail SAL', tax_id = 'TX-9' WHERE id = $1", [T.entityId]);
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Invoice email test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['revenue', '4000', 'REVENUE', 'CREDIT']] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const [code, mail] of [['C1', 'c1@example.test'], ['C2', null]] as const) {
      customers[code] = (await data.owner.query(
        `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, email, account_id) VALUES ($1, $2, $3, $3, $4, $5, $6) RETURNING id`,
        [T.tenantId, T.entityId, code, `عميل ${code}`, mail, acc.receivable]
      )).rows[0].id;
    }
    expect(admin).toBeTruthy();
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('emails a posted invoice to the customer, shows it on the invoice, and sends again only once the last has gone', async () => {
    const inv = await draft('C1');
    const early = await email(inv.id, 'en');
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('invoice_email_draft');
    await post(inv.id);
    expect((await email(inv.id, 'en', auditor)).status).toBe(403);

    const sent = await email(inv.id, 'ar');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ to: 'c1@example.test', language: 'ar', status: 'PENDING', by: { name: expect.any(String) } });
    const message = (await data.owner.query(
      'SELECT m.kind, m.subject, m.body_text, m.attachments FROM email_message m JOIN ar_invoice i ON i.email_message_id = m.id WHERE i.id = $1', [inv.id]
    )).rows[0];
    // The invoice goes with it as a PDF.
    expect(message.attachments).toEqual([{ filename: `${inv.invoiceNumber}.pdf`, contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(message.body_text).toContain('تجدون الفاتورة مرفقة بصيغة PDF.');
    expect(message).toMatchObject({ kind: 'customer_invoice', subject: `فاتورة ${inv.invoiceNumber} من Invoice Mail SAL` });
    expect(message.body_text).toContain('السادة عميل C1 المحترمين،');
    expect(message.body_text).toContain('1. Widgets: 3 × 40.00 = 120.00 USD');
    expect(message.body_text).toContain('الرقم الضريبي: TX-9');

    const again = await email(inv.id, 'en');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'invoice_email_pending', details: { email: 'c1@example.test' } });

    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.cancelled).toBe(0);
    expect(delivered.sentTo).toContain('c1@example.test');
    const detail = (await call(app, 'GET', path(`ar-invoices/${inv.id}`), { token: auditor })).body;
    expect(detail.email).toMatchObject({ to: 'c1@example.test', status: 'SENT', language: 'ar' });

    const resent = await email(inv.id, 'en');
    expect(resent.status).toBe(200);
    expect(resent.body).toMatchObject({ language: 'en', status: 'PENDING' });
  });

  it('refuses a customer with no address, and an invoice of another company', async () => {
    const inv = await draft('C2');
    await post(inv.id);
    const res = await email(inv.id, 'en');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'customer_no_email', details: { name: 'C2' } });
    const fresh = (await call(app, 'GET', path(`ar-invoices/${inv.id}`), { token: clerk })).body;
    expect(fresh.email).toBeNull();
    expect((await email(randomUUID(), 'en')).status).toBe(404);
  });

  it('gives the invoice as a PDF to whoever may read invoices, draft or posted', async () => {
    const inv = await draft('C1');
    const pdf = (id: string, token: string, language = 'en') => app.inject({
      method: 'GET', url: `/api/v1${path(`ar-invoices/${id}/pdf`)}?language=${language}`, headers: { authorization: `Bearer ${token}` },
    });
    for (const language of ['en', 'ar']) {
      const res = await pdf(inv.id, auditor, language);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain(`${inv.invoiceNumber}.pdf`);
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await pdf(randomUUID(), auditor)).statusCode).toBe(404);
    expect((await pdf(inv.id, auditor, 'fr')).statusCode).toBe(400);
    // Another company's invoice is not found from this one.
    const other = await data.tenant('invoice-pdf-other');
    const outsider = (await login(app, (await data.user('ie-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
    const crossed = await app.inject({ method: 'GET', url: `/api/v1/entities/${other.entityId}/ar-invoices/${inv.id}/pdf`, headers: { authorization: `Bearer ${outsider}` } });
    expect(crossed.statusCode).toBe(404);
  });

  it('emails a receipt to the customer with the invoices it paid', async () => {
    const inv = await draft('C1');
    await post(inv.id);
    const bank = (await call(app, 'POST', path('cash-accounts'), {
      token: admin, body: { code: 'B-USD', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank },
    })).body.id;
    const receipt = await call(app, 'POST', path('ar-receipts'), {
      token: clerk,
      body: {
        customerId: customers.C1, receiptNumber: `RC-${randomUUID().slice(0, 6)}`, receiptDate: '2026-12-19', currency: 'USD', amount: 150,
        paymentMethod: 'CHEQUE', reference: 'CHQ 12', cashAccountId: bank, allocations: [{ invoiceId: inv.id, amount: 120 }], idempotencyKey: randomUUID(),
      },
    });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    const send = (language: string, token = clerk) => call(app, 'POST', path(`ar-receipts/${receipt.body.id}/email`), { token, body: { language } });
    expect((await send('en', auditor)).status).toBe(403);

    const sent = await send('en');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ to: 'c1@example.test', language: 'en', status: 'PENDING' });
    const message = (await data.owner.query(
      'SELECT m.kind, m.body_text, m.attachments FROM email_message m JOIN ar_receipt r ON r.email_message_id = m.id WHERE r.id = $1', [receipt.body.id]
    )).rows[0];
    expect(message.kind).toBe('customer_receipt');
    // The voucher goes with it as a PDF, and can be downloaded on its own.
    const number = receipt.body.receiptNumber ?? receipt.body.number;
    expect(message.attachments).toEqual([{ filename: expect.stringMatching(/^RC-.+\.pdf$/), contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(message.body_text).toContain('The receipt is attached as a PDF.');
    for (const language of ['en', 'ar']) {
      const pdf = await app.inject({ method: 'GET', url: `/api/v1${path(`ar-receipts/${receipt.body.id}/pdf`)}?language=${language}`, headers: { authorization: `Bearer ${auditor}` } });
      expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      if (number) expect(pdf.headers['content-disposition']).toContain(`${number}.pdf`);
    }
    const missing = await app.inject({ method: 'GET', url: `/api/v1${path(`ar-receipts/${randomUUID()}/pdf`)}`, headers: { authorization: `Bearer ${auditor}` } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'receipt_not_found' });
    expect(message.body_text).toContain('we have received 150.00 USD from you on 2026-12-19, paid by cheque.');
    expect(message.body_text).toContain(`- Invoice ${inv.invoiceNumber}: 120.00 USD`);
    expect(message.body_text).toContain('- Kept on account: 30.00 USD');
    expect((await send('ar')).body.code).toBe('receipt_email_pending');

    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.cancelled).toBe(0);
    const detail = (await call(app, 'GET', path(`ar-receipts/${receipt.body.id}`), { token: auditor })).body;
    expect(detail.email).toMatchObject({ to: 'c1@example.test', status: 'SENT' });
    expect((await call(app, 'POST', path(`ar-receipts/${randomUUID()}/email`), { token: clerk, body: {} })).status).toBe(404);
  });
});
