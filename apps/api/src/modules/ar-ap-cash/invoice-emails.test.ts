import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { invoiceEmail, quantity } from './invoice-email.js';
import { deliverPendingEmails } from '../../services/email.js';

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
    const ar = invoiceEmail({ ...input, language: 'ar', invoice: { ...input.invoice, tax: '0', paid: '100' }, seller: { name: 'Cedar', taxId: null } });
    expect(ar.subject).toBe('فاتورة INV-7 من Cedar');
    expect(ar.text).toContain('السادة أكمي المحترمين،');
    expect(ar.text).toContain('المدفوع: 100.00 USD');
    expect(ar.text).toContain('الرصيد المستحق: 177.50 USD');
    expect(ar.text).not.toContain('الرقم الضريبي');
    expect([quantity('3.000000'), quantity('0.125000'), quantity('12')]).toEqual(['3', '0.125', '12']);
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
    for (const [key, code, type, normal] of [['receivable', '1100', 'ASSET', 'DEBIT'], ['revenue', '4000', 'REVENUE', 'CREDIT']] as const) {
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
      'SELECT m.kind, m.subject, m.body_text FROM email_message m JOIN ar_invoice i ON i.email_message_id = m.id WHERE i.id = $1', [inv.id]
    )).rows[0];
    expect(message).toMatchObject({ kind: 'customer_invoice', subject: `فاتورة ${inv.invoiceNumber} من Invoice Mail SAL` });
    expect(message.body_text).toContain('السادة عميل C1 المحترمين،');
    expect(message.body_text).toContain('1. Widgets: 3 × 40.00 = 120.00 USD');
    expect(message.body_text).toContain('الرقم الضريبي: TX-9');

    const again = await email(inv.id, 'en');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'invoice_email_pending', details: { email: 'c1@example.test' } });

    const outbox: string[] = [];
    expect((await deliverPendingEmails(app, { name: 'test', send: async (e) => { outbox.push(e.to); } }, { tenantId: T.tenantId })).cancelled).toBe(0);
    expect(outbox).toContain('c1@example.test');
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
});
