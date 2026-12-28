import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, deliverTenantEmails, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { statementEmail } from './statement-email.js';

describe('a statement by email', () => {
  const statement = {
    party: { code: 'C1', name: 'Acme', nameAr: 'أكمي' }, currency: 'USD', from: '2026-12-01', to: '2026-12-31', openingBalance: '1000.0000',
    entries: [
      { type: 'INVOICE' as const, id: 'i', number: 'INV-1', date: '2026-12-03', dueDate: '2027-01-02', invoiced: '500.0000', paid: '0.0000', balance: '1500.0000' },
      { type: 'RECEIPT' as const, id: 'r', number: 'RC-1', date: '2026-12-10', reference: 'TT 77', invoiced: '0.0000', paid: '1700.0000', balance: '-200.0000' },
    ],
    closingBalance: '-200.0000',
    ageing: { current: '500.0000', days1to30: '0.0000', days31to60: '0.0000', days61to90: '0.0000', over90: '0.0000', unapplied: '700.0000', total: '-200.0000' },
  };

  it('says what the printed statement says, in English or Arabic', () => {
    const en = statementEmail({ language: 'en', seller: 'Cedar Trading SAL', statement });
    expect(en.subject).toBe('Statement of account 2026-12-01 to 2026-12-31 from Cedar Trading SAL');
    expect(en.text.split('\n')).toEqual([
      'Statement of account', 'Account C1, USD, 2026-12-01 to 2026-12-31', '', 'Dear Acme,', '',
      'Below is your statement of account for 2026-12-01 to 2026-12-31, in USD.', '',
      'Balance brought forward: 1,000.00 USD',
      '- 2026-12-03 Invoice INV-1 (due 2027-01-02): +500.00, balance 1,500.00',
      '- 2026-12-10 Receipt RC-1 (TT 77): -1,700.00, balance -200.00',
      'Closing balance on 2026-12-31: -200.00 USD', 'In credit: -200.00 USD', '',
      'What is owed, by age, on 2026-12-31:', '- Not yet due: 500.00 USD', '- Paid, not yet applied: -700.00 USD', '',
      'If anything here does not match your records, please let us know.', '', 'Yours faithfully,', 'Cedar Trading SAL',
    ]);
    const ar = statementEmail({ language: 'ar', seller: 'Cedar', statement: { ...statement, entries: [], closingBalance: '1000.0000',
      ageing: { ...statement.ageing, current: '0', unapplied: '0', total: '1000' } } });
    expect(ar.subject).toBe('كشف حساب من 2026-12-01 إلى 2026-12-31 من Cedar');
    expect(ar.text).toContain('السادة أكمي المحترمين،');
    expect(ar.text).toContain('لا فواتير ولا مقبوضات في هذه الفترة.');
    expect(ar.text).toContain('الرصيد المستحق: 1,000.00 USD');
    expect(ar.text).not.toContain('المستحق حسب العمر');
    expect(statementEmail({ language: 'en', seller: 'Cedar', statement, attached: true }).text)
      .toContain('If anything here does not match your records, please let us know.\nThe statement is attached as a PDF.\n');
  });
});

describe.skipIf(!integrationEnabled)('emailing customer statements', () => {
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
  const send = (customer: string, body: Record<string, unknown>, token = clerk) =>
    call(app, 'POST', path(`customers/${customers[customer]}/statement/emails`), { token, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('statement-emails');
    admin = (await login(app, (await data.user('se-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    poster = (await login(app, (await data.user('se-poster', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('se-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    auditor = (await login(app, (await data.user('se-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    await data.owner.query("UPDATE legal_entity SET legal_name = 'Statement Mail SAL' WHERE id = $1", [T.entityId]);
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Statement email test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [['receivable', '1100', 'ASSET', 'DEBIT'], ['revenue', '4000', 'REVENUE', 'CREDIT']] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const [code, mail] of [['C1', 'c1@example.test'], ['C2', null]] as const) {
      customers[code] = (await data.owner.query(
        `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, email, currency, account_id) VALUES ($1, $2, $3, $3, $4, $5, 'USD', $6) RETURNING id`,
        [T.tenantId, T.entityId, code, `عميل ${code}`, mail, acc.receivable]
      )).rows[0].id;
    }
    const invoiceNumber = `SE-${randomUUID().slice(0, 8)}`;
    const created = await call(app, 'POST', path('ar-invoices'), {
      token: admin,
      body: {
        customerId: customers.C1, arAccountId: acc.receivable, invoiceNumber, invoiceDate: '2026-12-05', dueDate: '2026-12-15',
        currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: 250, accountId: acc.revenue }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`ar-invoices/${created.body.id}/post`), { token: poster, body: {} })).status).toBe(200);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('emails the statement for the period to the customer, records it, and not twice while it waits', async () => {
    expect((await send('C1', { from: '2026-12-01', to: '2026-12-31', language: 'en' }, auditor)).status).toBe(403);
    const sent = await send('C1', { from: '2026-12-01', to: '2026-12-31', language: 'ar' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ from: '2026-12-01', to: '2026-12-31', currency: 'USD', closingBalance: '250.0000', language: 'ar', emailedTo: 'c1@example.test', status: 'PENDING' });
    const message = (await data.owner.query(
      'SELECT m.kind, m.subject, m.body_text, m.attachments FROM email_message m JOIN ar_statement_email s ON s.email_message_id = m.id WHERE s.id = $1', [sent.body.id]
    )).rows[0];
    // The statement goes with it as a PDF.
    expect(message.attachments).toEqual([{ filename: 'Statement-C1-2026-12-31.pdf', contentType: 'application/pdf', contentBase64: expect.any(String) }]);
    expect(Buffer.from(message.attachments[0].contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(message.body_text).toContain('تجدون كشف الحساب مرفقاً بصيغة PDF.');
    expect(message).toMatchObject({ kind: 'customer_statement', subject: 'كشف حساب من 2026-12-01 إلى 2026-12-31 من Statement Mail SAL' });
    expect(message.body_text).toContain('السادة عميل C1 المحترمين،');
    expect(message.body_text).toContain('متأخر 1–30 يومًا: 250.00 USD');

    const again = await send('C1', { from: '2026-12-01', to: '2026-12-31', language: 'en' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'statement_email_pending', details: { email: 'c1@example.test' } });
    // Another period is another statement.
    expect((await send('C1', { from: '2026-11-01', to: '2026-12-31', language: 'en' })).status).toBe(201);

    const delivered = await deliverTenantEmails(app, data.owner, T.tenantId);
    expect(delivered.cancelled).toBe(0);
    expect(delivered.sentTo.filter((to) => to === 'c1@example.test')).toHaveLength(2);
    expect((await send('C1', { from: '2026-12-01', to: '2026-12-31', language: 'en' })).status).toBe(201);

    const list = await call(app, 'GET', path(`customers/${customers.C1}/statement/emails`), { token: auditor });
    expect(list.status).toBe(200);
    expect(list.body.emails.map((e: { from: string; status: string }) => [e.from, e.status]))
      .toEqual([['2026-12-01', 'PENDING'], ['2026-11-01', 'SENT'], ['2026-12-01', 'SENT']]);
  });

  it('gives the statement as a PDF to whoever may read invoices, and refuses as the statement does', async () => {
    const pdf = (customer: string, query: string, token = auditor) => app.inject({
      method: 'GET', url: `/api/v1${path(`customers/${customer}/statement/pdf`)}?${query}`, headers: { authorization: `Bearer ${token}` },
    });
    for (const language of ['en', 'ar']) {
      const res = await pdf(customers.C1!, `from=2026-12-01&to=2026-12-31&language=${language}`);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain('Statement-C1-2026-12-31.pdf');
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    expect((await pdf(customers.C1!, 'from=2026-12-31&to=2026-12-01')).json()).toMatchObject({ code: 'statement_dates_order' });
    expect((await pdf(randomUUID(), 'language=en')).statusCode).toBe(404);
  });

  it('refuses a customer with no address, backwards dates and an unknown customer', async () => {
    const none = await send('C2', { language: 'en' });
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ code: 'customer_no_email', details: { name: 'C2' } });
    expect((await send('C1', { from: '2026-12-31', to: '2026-12-01', language: 'en' })).body.code).toBe('statement_dates_order');
    expect((await call(app, 'POST', path(`customers/${randomUUID()}/statement/emails`), { token: clerk, body: { language: 'en' } })).status).toBe(404);
  });
});
