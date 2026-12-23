import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { previousPeriod } from './party-sales.js';

describe('the period before', () => {
  it('is as many days, ending the day before', () => {
    expect(previousPeriod('2026-12-10', '2026-12-19')).toEqual({ from: '2026-11-30', to: '2026-12-09' });
    expect(previousPeriod('2026-03-01', '2026-03-31')).toEqual({ from: '2026-01-29', to: '2026-02-28' });
    expect(previousPeriod('2026-01-01', '2026-01-01')).toEqual({ from: '2025-12-31', to: '2025-12-31' });
  });
});

describe.skipIf(!integrationEnabled)('sales by customer, purchases by supplier', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let buyer: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;

  const draftInvoice = (kind: 'ar' | 'ap', date: string, currency: string, amount: number, tax = 0, rate?: number) => call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices`, {
    token: preparer,
    body: {
      ...(kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
      invoiceNumber: `${kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date, dueDate: '2026-12-31', currency,
      ...(rate ? { exchangeRate: rate } : {}), ...(tax ? { taxAccountId: acc.tax } : {}), idempotencyKey: randomUUID(),
      lines: [{ quantity: 1, unitPrice: amount, taxAmount: tax, accountId: kind === 'ar' ? acc.revenue : acc.expense }],
    },
  });
  const invoice = async (kind: 'ar' | 'ap', date: string, currency: string, amount: number, tax = 0, rate?: number) => {
    const created = await draftInvoice(kind, date, currency, amount, tax, rate);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const posted = await call(app, 'POST', `/entities/${T.entityId}/${kind}-invoices/${created.body.id}/post`, { token: approver, body: {} });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    return created.body.id as string;
  };
  const credit = async (invoiceId: string, creditDate: string, amount: number, tax = 0) => {
    const made = await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes`, {
      token: preparer,
      body: { invoiceId, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate, reason: 'Returned', idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: amount, taxAmount: tax, accountId: acc.revenue }] },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await call(app, 'POST', `/entities/${T.entityId}/ar-credit-notes/${made.body.id}/post`, { token: approver, body: {} })).status).toBe(200);
    return made.body.id as string;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('party-sales');
    await data.currencies(T, 'EUR');
    preparer = (await login(app, (await data.user('ps-preparer', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    approver = (await login(app, (await data.user('ps-approver', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    buyer = (await login(app, (await data.user('ps-ap', { tenant: T, role: 'ap_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Sales report test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['receivable', '1100', 'ASSET', 'DEBIT'], ['payable', '2100', 'LIABILITY', 'CREDIT'], ['tax', '2200', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['expense', '6000', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, name_ar, account_id) VALUES ($1, $2, 'PS-C', 'Cedar Foods', 'أرز للأغذية', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'PS-S', 'Box Maker', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds up posted invoices less credit notes per customer, in the company currency, beside the period before', async () => {
    await invoice('ar', '2026-12-05', 'USD', 50);
    const usd = await invoice('ar', '2026-12-12', 'USD', 100, 10);
    await invoice('ar', '2026-12-15', 'EUR', 200, 0, 1.1);
    expect((await draftInvoice('ar', '2026-12-13', 'USD', 999)).status).toBe(201);
    await credit(usd, '2026-12-16', 20, 2);
    // A bad-debt write-off is not a sales return: left out.
    const writeOff = await credit(usd, '2026-12-17', 5);
    await data.owner.query('UPDATE ar_credit_note SET write_off = true WHERE id = $1', [writeOff]);

    const res = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-10&to=2026-12-19`, { token: approver });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ from: '2026-12-10', to: '2026-12-19', previousFrom: '2026-11-30', previousTo: '2026-12-09', currency: 'USD' });
    expect(res.body.rows).toEqual([{
      partyId: customerId, code: 'PS-C', name: 'Cedar Foods', nameAr: 'أرز للأغذية',
      invoices: 2, invoiced: '320.0000', credits: 1, credited: '20.0000', net: '300.0000', tax: '8.0000', previousNet: '50.0000', lastInvoice: '2026-12-15',
    }]);
    expect(res.body.totals).toEqual({ invoices: 2, invoiced: '320.0000', credited: '20.0000', net: '300.0000', tax: '8.0000', previousNet: '50.0000' });
    // A customer with sales only before the period still shows, with nothing in it.
    const before = (await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-06&to=2026-12-09`, { token: approver })).body;
    expect(before.rows[0]).toMatchObject({ invoices: 0, net: '0.0000', previousNet: '50.0000' });
  });

  it('adds up supplier invoices the same way, for those who read payables, and refuses a period that is not one', async () => {
    await invoice('ap', '2026-12-11', 'USD', 80, 8);
    const res = await call(app, 'GET', `/entities/${T.entityId}/suppliers/purchases?from=2026-12-10&to=2026-12-19`, { token: buyer });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toEqual([expect.objectContaining({ code: 'PS-S', invoices: 1, invoiced: '80.0000', credited: '0.0000', net: '80.0000', tax: '8.0000' })]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-10&to=2026-12-19`, { token: buyer })).status).toBe(403);
    const backwards = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2026-12-19&to=2026-12-10`, { token: approver });
    expect([backwards.status, backwards.body.code]).toEqual([400, 'report_period_invalid']);
    const long = await call(app, 'GET', `/entities/${T.entityId}/customers/sales?from=2010-01-01&to=2026-12-10`, { token: approver });
    expect([long.status, long.body.code]).toEqual([400, 'report_period_too_long']);
  });
});
