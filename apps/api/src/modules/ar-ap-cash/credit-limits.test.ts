import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { creditExcess, creditPosition } from './credit-limits.js';

describe('credit position', () => {
  it('has no limit at 0, and says how far an amount would pass one', () => {
    expect(creditPosition('0', '500', 'USD')).toEqual({ currency: 'USD', limit: null, owed: '500.0000', available: null });
    expect(creditExcess(creditPosition('0', '500', 'USD'), '1000000')).toEqual({ after: '1000500.0000', over: null });
    const position = creditPosition('1000', '600', 'USD');
    expect(position).toEqual({ currency: 'USD', limit: '1000.0000', owed: '600.0000', available: '400.0000' });
    expect(creditExcess(position, '400')).toEqual({ after: '1000.0000', over: null });
    expect(creditExcess(position, '400.0001')).toEqual({ after: '1000.0001', over: '0.0001' });
    // Already over: a credit (nothing added) is never refused.
    expect(creditExcess(creditPosition('100', '150', 'USD'), '0')).toEqual({ after: '150.0000', over: null });
  });
});

describe.skipIf(!integrationEnabled)('customer credit limits at posting', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let clerk: string;
  let director: string;
  let approverOnly: string;
  let directorId: string;
  const accounts: Record<string, string> = {};
  let customerId: string;
  let openCustomerId: string;
  let heldCustomerId: string;
  let admin: string;

  const path = (p: string) => `/entities/${T.entityId}/${p}`;
  const draft = async (customer: string, amount: number) => {
    const res = await call(app, 'POST', path('ar-invoices'), {
      token: clerk,
      body: {
        customerId: customer, invoiceNumber: `CL-${randomUUID().slice(0, 8)}`, invoiceDate: '2026-12-10', dueDate: '2027-01-09', currency: 'USD',
        arAccountId: accounts['1100'], lines: [{ unitPrice: amount, accountId: accounts['4000'] }], idempotencyKey: randomUUID(),
      },
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const post = (id: string, token: string, body: object = {}) => call(app, 'POST', path(`ar-invoices/${id}/post`), { token, body });
  const credit = async (id: string) => (await call(app, 'GET', path(`customers/${id}/credit`), { token: clerk })).body;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('credit-limits');
    const user = async (label: string, role?: string) => data.user(label, { tenant: T, ...(role ? { role } : {}) });
    clerk = (await login(app, (await user('cl-clerk', 'ar_clerk')).email)).accessToken;
    const d = await user('cl-director', 'finance_director');
    directorId = d.id;
    director = (await login(app, d.email)).accessToken;
    // May post customer invoices, but not over a limit.
    const role = (await data.owner.query(
      `INSERT INTO role (tenant_id, name, description) VALUES ($1, 'invoice poster', 'test') RETURNING id`, [T.tenantId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id)
       SELECT $1, id, 'GLOBAL', '00000000-0000-0000-0000-000000000000' FROM permission
       WHERE module = 'ar' AND action IN ('invoice.approve', 'invoice.read', 'customer.read', 'customer.credit_read')`,
      [role]
    );
    const poster = await user('cl-poster');
    await data.owner.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)`,
      [poster.id, T.tenantId, role]
    );
    approverOnly = (await login(app, poster.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Credit limits test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, balance] of [['1100', 'ASSET', 'DEBIT'], ['4000', 'REVENUE', 'CREDIT']] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, balance]
      )).rows[0].id;
    }
    admin = (await login(app, (await user('cl-admin', 'tenant_admin')).email)).accessToken;
    const party = async (code: string, creditLimit: number) => (await call(app, 'POST', path('customers'), {
      token: admin, body: { code, name: `Customer ${code}`, accountId: accounts['1100'], creditLimit },
    })).body.id as string;
    customerId = await party('LIM', 1000);
    openCustomerId = await party('OPEN', 0);
    heldCustomerId = await party('HELD', 0);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('makes no sales order and posts no invoice for a customer on sales hold, until the hold is lifted', async () => {
    const hold = (body: object, token = admin) => call(app, 'POST', path(`customers/${heldCustomerId}/sales-hold`), { token, body });
    const invoice = await draft(heldCustomerId, 50);
    expect((await hold({ hold: true, reason: 'Disputed balance' }, clerk)).status).toBe(403);
    expect((await hold({ hold: true })).body.code).toBe('sales_hold_reason_needed');
    const held = await hold({ hold: true, reason: 'Disputed balance' });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(held.body).toMatchObject({ sales_hold: true, sales_hold_reason: 'Disputed balance' });
    expect(held.body.sales_hold_by_name).toBeTruthy();

    const refused = await post(invoice, approverOnly);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'customer_sales_hold', details: { name: 'Customer HELD', reason: 'Disputed balance' } });
    expect((await data.owner.query('SELECT status FROM ar_invoice WHERE id = $1', [invoice])).rows[0].status).toBe('DRAFT');
    const item = (await call(app, 'POST', path('items'), { token: admin, body: { code: 'SVC-H', name: 'Service', baseUomCode: 'EA', itemType: 'SERVICE' } })).body.id;
    const order = () => call(app, 'POST', path('sales-orders'), {
      token: admin, body: { customerId: heldCustomerId, orderNumber: `SO-${randomUUID().slice(0, 8)}`, orderDate: '2026-12-10', currency: 'USD',
        idempotencyKey: randomUUID(), lines: [{ itemId: item, quantity: 1, unitPrice: 10 }] },
    });
    expect((await order()).body.code).toBe('customer_sales_hold');

    expect((await hold({ hold: false })).body).toMatchObject({ sales_hold: false, sales_hold_reason: null });
    expect((await order()).status).toBe(201);
    expect((await post(invoice, approverOnly)).status).toBe(200);
  });

  it('posts within the limit and refuses past it, saying by how much', async () => {
    expect(await credit(customerId)).toEqual({ currency: 'USD', limit: '1000.0000', owed: '0.0000', available: '1000.0000' });
    expect((await post(await draft(customerId, 600), approverOnly)).status).toBe(200);
    expect(await credit(customerId)).toMatchObject({ owed: '600.0000', available: '400.0000' });

    const second = await draft(customerId, 600);
    const refused = await post(second, approverOnly);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({
      code: 'credit_limit_exceeded',
      details: { name: 'Customer LIM', currency: 'USD', limit: '1000.0000', owed: '600.0000', invoice: '600.0000', after: '1200.0000', over: '200.0000' },
    });
    expect((await data.owner.query('SELECT status, journal_id FROM ar_invoice WHERE id = $1', [second])).rows[0])
      .toEqual({ status: 'DRAFT', journal_id: null });

    // Someone who may not override is told so; it stays a draft.
    const notAllowed = await post(second, approverOnly, { overrideCreditLimit: true });
    expect(notAllowed.status).toBe(403);
    expect(notAllowed.body.code).toBe('credit_override_not_allowed');

    // Up to the limit exactly is allowed.
    const exactly = await draft(customerId, 400);
    expect((await post(exactly, approverOnly)).status).toBe(200);
    expect(await credit(customerId)).toMatchObject({ owed: '1000.0000', available: '0.0000' });
  });

  it('posts over the limit when someone allowed says so, and keeps who and the figures', async () => {
    const id = await draft(customerId, 250);
    const posted = await post(id, director, { overrideCreditLimit: true });
    expect(posted.status).toBe(200);
    const invoice = (await call(app, 'GET', path(`ar-invoices/${id}`), { token: director })).body;
    expect(invoice.creditOverride).toMatchObject({
      by: directorId, currency: 'USD', limit: '1000.0000', owed: '1000.0000', invoice: '250.0000', after: '1250.0000', over: '250.0000',
    });
    // Within the limit, no override is kept even when asked for.
    const small = await draft(openCustomerId, 99999);
    expect((await post(small, director, { overrideCreditLimit: true })).status).toBe(200);
    expect((await call(app, 'GET', path(`ar-invoices/${small}`), { token: director })).body.creditOverride).toBeUndefined();
    expect(await credit(openCustomerId)).toEqual({ currency: 'USD', limit: null, owed: '99999.0000', available: null });
  });
});
