import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { nextLevel, totalsByCurrency } from './payment-reminders.js';
import { amount, reminderEmail } from './reminder-email.js';
import { deliverPendingEmails } from '../../services/email.js';

describe('reminder levels', () => {
  it('goes up while the last reminder still has an open invoice, to a final notice, and starts again once it is paid', () => {
    expect(nextLevel(null)).toBe(1);
    expect(nextLevel({ level: 1, stillOpen: true })).toBe(2);
    expect(nextLevel({ level: 3, stillOpen: true })).toBe(3);
    expect(nextLevel({ level: 2, stillOpen: false })).toBe(1);
  });

  it('adds what is open per currency', () => {
    expect(totalsByCurrency([{ currency: 'USD', open: '10.5' }, { currency: 'EUR', open: '3' }, { currency: 'USD', open: '0.5' }]))
      .toEqual([{ currency: 'USD', amount: '11.0000' }, { currency: 'EUR', amount: '3.0000' }]);
  });
});

describe('a reminder by email', () => {
  const input = {
    level: 3, date: '2027-01-03', seller: 'Cedar Trading SAL', customer: { code: 'C1', name: 'Acme', nameAr: 'أكمي' },
    invoices: [{ invoiceNumber: 'INV-1', invoiceDate: '2026-11-01', dueDate: '2026-12-01', currency: 'USD', open: '1234.5', daysOverdue: 33 }],
    totals: [{ currency: 'USD', amount: '1234.5' }, { currency: 'EUR', amount: '10' }],
  };
  it('says what the printed letter says, in English or Arabic', () => {
    const en = reminderEmail({ ...input, language: 'en' });
    expect(en.subject).toBe('Final notice from Cedar Trading SAL');
    expect(en.text.split('\n')).toEqual([
      'Final notice', 'Account C1, 2027-01-03', '', 'Dear Acme,', '',
      'Despite our earlier reminders, the invoices below remain unpaid. Please pay the amount due within seven days of this notice, or contact us without delay.', '',
      '- INV-1, dated 2026-11-01, due 2026-12-01 (33 days late): 1,234.50 USD', '',
      'Total due: 1,234.50 USD + 10.00 EUR', '',
      'If you have paid in the meantime, please disregard this letter, and thank you.', '', 'Yours faithfully,', 'Cedar Trading SAL',
    ]);
    const ar = reminderEmail({ ...input, language: 'ar', level: 1 });
    expect(ar.subject).toBe('تذكير بالدفع من Cedar Trading SAL');
    expect(ar.text).toContain('السادة أكمي المحترمين،');
    expect(ar.text).toContain('إجمالي المستحق: 1,234.50 USD + 10.00 EUR');
    expect([amount('0'), amount('-1234567.891'), amount('5.1')]).toEqual(['0.00', '-1,234,567.89', '5.10']);
  });
});

describe.skipIf(!integrationEnabled)('payment reminders', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let poster: string;
  let clerk: string;
  let director: string;
  const acc: Record<string, string> = {};
  const customers: Record<string, string> = {};
  let bank: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const invoice = async (customer: string, dueDate: string, amount: number) => {
    const created = await call(app, 'POST', path('ar-invoices'), {
      token: admin,
      body: {
        customerId: customers[customer], arAccountId: acc.receivable, invoiceNumber: `RM-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-01', dueDate,
        currency: 'USD', idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: amount, accountId: acc.revenue }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await call(app, 'POST', path(`ar-invoices/${created.body.id}/post`), { token: poster, body: {} })).status).toBe(200);
    return { id: created.body.id as string, number: created.body.invoiceNumber as string };
  };
  const pay = async (customer: string, invoiceId: string, amount: number) => {
    const res = await call(app, 'POST', path('ar-receipts'), {
      token: admin,
      body: {
        customerId: customers[customer], receiptNumber: `R-${randomUUID().slice(0, 6)}`, receiptDate: '2026-12-19', currency: 'USD', amount,
        paymentMethod: 'BANK_TRANSFER', cashAccountId: bank, allocations: [{ invoiceId, amount }], idempotencyKey: randomUUID(),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  };
  const due = async (asOf: string, minDays = 1) => {
    const res = await call(app, 'GET', path(`payment-reminders/due?asOf=${asOf}&minDays=${minDays}`), { token: clerk });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const remind = (customer: string, asOf: string, token = clerk) =>
    call(app, 'POST', path('payment-reminders'), { token, body: { customerId: customers[customer], asOf } });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('payment-reminders');
    admin = (await login(app, (await data.user('rm-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    poster = (await login(app, (await data.user('rm-poster', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('rm-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    director = (await login(app, (await data.user('rm-director', { tenant: T, role: 'finance_director' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Reminders test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['revenue', '4000', 'REVENUE', 'CREDIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    for (const code of ['C1', 'C2', 'C3']) {
      customers[code] = (await data.owner.query(
        `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, email, account_id) VALUES ($1, $2, $3, $3, $4, $5, $6) RETURNING id`,
        [T.tenantId, T.entityId, code, `عميل ${code}`, `${code.toLowerCase()}@example.test`, acc.receivable]
      )).rows[0].id;
    }
    bank = (await call(app, 'POST', path('cash-accounts'), {
      token: admin, body: { code: 'B-USD', name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank },
    })).body.id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('lists customers with invoices past due by the days asked, oldest first', async () => {
    const older = await invoice('C1', '2026-12-05', 100);
    const newer = await invoice('C1', '2026-12-15', 40);
    const notDue = await invoice('C1', '2026-12-25', 10);
    const list = await due('2026-12-20');
    const c1 = list.customers.find((c: { customer: { code: string } }) => c.customer.code === 'C1');
    expect(c1).toMatchObject({
      customer: { code: 'C1', nameAr: 'عميل C1', email: 'c1@example.test' }, oldestDays: 15, lastReminder: null, nextLevel: 1, remindedOn: null,
      totals: [{ currency: 'USD', amount: '140.0000' }],
    });
    expect(c1.invoices.map((i: { invoiceId: string; daysOverdue: number }) => [i.invoiceId, i.daysOverdue])).toEqual([[older.id, 15], [newer.id, 5]]);
    expect(c1.invoices.map((i: { invoiceId: string }) => i.invoiceId)).not.toContain(notDue.id);
    // Ten days or more: only the older one.
    const tenDays = (await due('2026-12-20', 10)).customers.find((c: { customer: { code: string } }) => c.customer.code === 'C1');
    expect(tenDays.invoices).toHaveLength(1);
  });

  it('records reminders that go up to a final notice, once a day, keeping what they said', async () => {
    const first = await remind('C1', '2026-12-20');
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ date: '2026-12-20', level: 1, customer: { code: 'C1' }, totals: [{ currency: 'USD', amount: '140.0000' }] });
    expect(first.body.invoices).toHaveLength(2);

    const again = await remind('C1', '2026-12-20');
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    const listed = (await due('2026-12-20')).customers.find((c: { customer: { code: string } }) => c.customer.code === 'C1');
    expect(listed).toMatchObject({ remindedOn: first.body.id, nextLevel: 1, lastReminder: { id: first.body.id, level: 1, stillOpen: true } });

    expect((await remind('C1', '2026-12-27')).body.level).toBe(2);
    expect((await remind('C1', '2027-01-03')).body.level).toBe(3);
    expect((await remind('C1', '2027-01-10')).body.level).toBe(3);

    // What it said stays, even after a payment.
    const older = first.body.invoices[0];
    await pay('C1', older.invoiceId, 30);
    const kept = await call(app, 'GET', path(`payment-reminders/${first.body.id}`), { token: director });
    expect(kept.body.invoices[0]).toMatchObject({ invoiceId: older.invoiceId, open: '100.0000' });

    const history = await call(app, 'GET', path(`payment-reminders?customerId=${customers.C1}`), { token: clerk });
    expect(history.body.reminders.map((r: { level: number }) => r.level)).toEqual([3, 3, 2, 1]);
  });

  it('starts again at a first reminder once everything in the last one is paid', async () => {
    const x = await invoice('C2', '2026-12-05', 50);
    expect((await remind('C2', '2026-12-10')).body.level).toBe(1);
    await pay('C2', x.id, 50);
    await invoice('C2', '2026-12-12', 20);
    const listed = (await due('2026-12-20')).customers.find((c: { customer: { code: string } }) => c.customer.code === 'C2');
    expect(listed).toMatchObject({ nextLevel: 1, lastReminder: { level: 1, stillOpen: false } });
    expect((await remind('C2', '2026-12-20')).body.level).toBe(1);
  });

  it('refuses a reminder with nothing overdue, and to those who may not send them', async () => {
    const nothing = await remind('C3', '2026-12-20');
    expect(nothing.status).toBe(400);
    expect(nothing.body.code).toBe('no_overdue_invoices');
    expect((await remind('C1', '2026-12-21', director)).status).toBe(403);
    expect((await call(app, 'GET', path(`payment-reminders/${randomUUID()}`), { token: clerk })).body.code).toBe('payment_reminder_not_found');
  });

  it('emails a reminder to the customer once, in the language asked, unless that email failed', async () => {
    await invoice('C3', '2026-12-01', 75);
    const reminder = (await remind('C3', '2026-12-22')).body;
    expect(reminder.email).toBeNull();
    const send = (language?: string, token = clerk, id = reminder.id) =>
      call(app, 'POST', path(`payment-reminders/${id}/email`), { token, body: language ? { language } : {} });

    expect((await send('ar', director)).status).toBe(403);
    const sent = await send('ar');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.email).toMatchObject({ to: 'c3@example.test', language: 'ar', status: 'PENDING', by: { name: expect.any(String) } });
    const message = (await data.owner.query(
      'SELECT m.kind, m.subject, m.body_text, m.status FROM email_message m JOIN ar_payment_reminder r ON r.email_message_id = m.id WHERE r.id = $1', [reminder.id]
    )).rows[0];
    expect(message).toMatchObject({ kind: 'payment_reminder', status: 'PENDING', subject: expect.stringContaining('تذكير بالدفع') });
    expect(message.body_text).toContain('السادة عميل C3 المحترمين،');
    expect(message.body_text).toContain('75.00 USD');

    const again = await send('en');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'payment_reminder_emailed', details: { email: 'c3@example.test' } });

    // It goes out (not cancelled as an email about nothing).
    const outbox: string[] = [];
    const result = await deliverPendingEmails(app, { name: 'test', send: async (e) => { outbox.push(e.to); } }, { tenantId: T.tenantId });
    expect(result.cancelled).toBe(0);
    expect(outbox).toContain('c3@example.test');
    expect((await call(app, 'GET', path(`payment-reminders/${reminder.id}`), { token: clerk })).body.email.status).toBe('SENT');

    // Once failed, it may be sent again.
    await data.owner.query("UPDATE email_message SET status = 'FAILED' WHERE id = (SELECT email_message_id FROM ar_payment_reminder WHERE id = $1)", [reminder.id]);
    const retried = await send();
    expect(retried.status).toBe(200);
    expect(retried.body.email).toMatchObject({ language: 'en', status: 'PENDING' });

    // No address, no email; an unknown reminder is not found.
    await data.owner.query('UPDATE customer SET email = NULL WHERE id = $1', [customers.C1]);
    const c1 = (await call(app, 'GET', path(`payment-reminders?customerId=${customers.C1}`), { token: clerk })).body.reminders[0];
    const none = await send('en', clerk, c1.id);
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ code: 'customer_no_email', details: { name: 'C1' } });
    expect((await send('en', clerk, randomUUID())).status).toBe(404);
  });
});
