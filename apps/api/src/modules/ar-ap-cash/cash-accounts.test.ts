import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Cash and bank accounts. Before this, a repeated code failed with a database
 * error, any account (a revenue account, an inactive one, one kept in another
 * currency) could hold the money, and an account could never be renamed or
 * retired: receipts and payments went on to any of them.
 */
describe.skipIf(!integrationEnabled)('cash and bank accounts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerk: string;
  const acc: Record<string, string> = {};
  let customer: string;
  let supplier: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const add = (body: Record<string, unknown>, as = token) => call(app, 'POST', path('cash-accounts'), {
    token: as, body: { code: `B-${randomUUID().slice(0, 6)}`, name: 'Bank', accountType: 'BANK', currency: 'USD', glAccountId: acc.bank, ...body },
  });
  const change = (id: string, body: Record<string, unknown>, as = token) => call(app, 'PATCH', path(`cash-accounts/${id}`), { token: as, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cash-acc');
    token = (await login(app, (await data.user('cash-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerk = (await login(app, (await data.user('cash-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Cash') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal, extra] of [
      ['bank', '1120', 'ASSET', 'DEBIT', ''], ['eurBank', '1130', 'ASSET', 'DEBIT', 'EUR'], ['oldBank', '1140', 'ASSET', 'DEBIT', 'inactive'],
      ['receivable', '1200', 'ASSET', 'DEBIT', ''], ['payable', '2100', 'LIABILITY', 'CREDIT', ''], ['revenue', '4000', 'REVENUE', 'CREDIT', ''],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, currency_restriction, is_active)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5, $6) RETURNING id`,
        [coa, code, type, normal, extra === 'EUR' ? 'EUR' : null, extra !== 'inactive']
      )).rows[0].id;
    }
    customer = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-1', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplier = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-1', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('keeps the money on an active asset account of its currency, under a code used once', async () => {
    const made = await add({ code: 'MAIN' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const again = await add({ code: 'MAIN' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'cash_account_code_taken', details: { code: 'MAIN' } });
    expect((await add({ glAccountId: acc.revenue })).body).toMatchObject({ code: 'cash_account_ledger_type', details: { account: '4000' } });
    expect((await add({ glAccountId: acc.oldBank })).body.code).toBe('cash_account_ledger_inactive');
    expect((await add({ glAccountId: acc.eurBank })).body).toMatchObject({ code: 'cash_account_ledger_currency', details: { account: '1130', accountCurrency: 'EUR', currency: 'USD' } });
    expect((await add({ glAccountId: randomUUID() })).body.code).toBe('record_other_company');
    expect((await add({}, clerk)).status).toBe(403);
  });

  it('renames and retires a cash account, and takes no receipt into a retired one', async () => {
    const id = (await add({ code: 'PETTY', name: 'Petty', accountType: 'CASH' })).body.id;
    expect((await change(id, { name: 'Petty cash', bankName: 'Own safe', iban: null })).body).toMatchObject({ code: 'PETTY', name: 'Petty cash', bank_name: 'Own safe' });
    expect((await change(id, { isActive: false })).body.is_active).toBe(false);
    const list = (await call(app, 'GET', path('cash-accounts'), { token: clerk })).body.cashAccounts;
    expect(list.find((c: { id: string }) => c.id === id)).toMatchObject({ name: 'Petty cash', bankName: 'Own safe', isActive: false });

    const receipt = await call(app, 'POST', path('ar-receipts'), {
      token, body: { customerId: customer, cashAccountId: id, receiptNumber: 'R-1', receiptDate: '2026-12-10', amount: 5, currency: 'USD',
        paymentMethod: 'CASH', idempotencyKey: randomUUID(), allocations: [] },
    });
    expect(receipt.status).toBe(400);
    expect(receipt.body).toMatchObject({ code: 'cash_account_inactive', details: { account: 'PETTY' } });
    expect((await change(id, { isActive: true })).body.is_active).toBe(true);

    // The receipt names the account it went into.
    const taken = await call(app, 'POST', path('ar-receipts'), {
      token, body: { customerId: customer, cashAccountId: id, receiptNumber: 'R-2', receiptDate: '2026-12-10', amount: 5, currency: 'USD',
        paymentMethod: 'CASH', idempotencyKey: randomUUID(), allocations: [] },
    });
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
    const read = await call(app, 'GET', path(`ar-receipts/${taken.body.id}`), { token });
    expect(read.body.cashAccount).toEqual({ id, code: 'PETTY', name: 'Petty cash', bankName: 'Own safe' });
    const listed = (await call(app, 'GET', path('ar-receipts'), { token })).body.receipts;
    expect(listed.find((r: { id: string }) => r.id === taken.body.id).cashAccount.code).toBe('PETTY');
    expect((await change(randomUUID(), { name: 'x' })).status).toBe(404);
    expect((await change(id, { name: 'x' }, clerk)).status).toBe(403);
  });

  it('lists what went into and out of one account, with what came before brought forward', async () => {
    const id = (await add({ code: 'OPS' })).body.id;
    const other = (await add({ code: 'SIDE' })).body.id;
    const receive = (into: string, number: string, date: string, amount: number) => call(app, 'POST', path('ar-receipts'), {
      token, body: { customerId: customer, cashAccountId: into, receiptNumber: number, receiptDate: date, amount, currency: 'USD',
        paymentMethod: 'BANK_TRANSFER', idempotencyKey: randomUUID(), allocations: [] },
    });
    const pay = (from: string, number: string, date: string, amount: number) => call(app, 'POST', path('ap-payments'), {
      token, body: { supplierId: supplier, cashAccountId: from, paymentNumber: number, paymentDate: date, amount, currency: 'USD',
        paymentMethod: 'BANK_TRANSFER', reference: 'CHQ-9', idempotencyKey: randomUUID(), allocations: [] },
    });
    for (const made of [
      await receive(id, 'A-1', '2026-12-01', 100), await pay(id, 'P-1', '2026-12-02', 30),
      await receive(id, 'A-2', '2026-12-05', 50.25), await pay(id, 'P-2', '2026-12-08', 20), await receive(other, 'A-3', '2026-12-06', 999),
    ]) expect(made.status, JSON.stringify(made.body)).toBe(201);

    const all = (await call(app, 'GET', path(`cash-accounts/${id}/activity`), { token })).body;
    expect(all).toMatchObject({ cashAccount: { code: 'OPS', currency: 'USD' }, count: 4, broughtForward: '0', closing: '100.2500', more: false });
    expect(all.entries.map((e: { number: string }) => e.number)).toEqual(['P-2', 'A-2', 'P-1', 'A-1']);
    expect(all.entries[0]).toMatchObject({ kind: 'payment', partyName: 'Supplier', amount: '20.0000', reference: 'CHQ-9', date: '2026-12-08' });

    const later = (await call(app, 'GET', path(`cash-accounts/${id}/activity?from=2026-12-03&to=2026-12-31`), { token })).body;
    expect(later).toMatchObject({ broughtForward: '70.0000', totalIn: '50.2500', totalOut: '20.0000', closing: '100.2500', count: 2 });
    const early = (await call(app, 'GET', path(`cash-accounts/${id}/activity?to=2026-12-02&limit=1`), { token })).body;
    expect(early).toMatchObject({ closing: '70.0000', count: 2, more: true });
    expect(early.entries).toHaveLength(1);

    const reversed = await call(app, 'GET', path(`cash-accounts/${id}/activity?from=2026-12-31&to=2026-12-01`), { token });
    expect(reversed.status).toBe(400);
    expect(reversed.body.code).toBe('activity_dates_reversed');
    // A date no fiscal period covers is refused, not a server error.
    const outside = await receive(id, 'A-9', '2019-01-01', 1);
    expect(outside.status).toBe(422);
    expect(outside.body).toMatchObject({ code: 'period_missing_on', details: { day: '2019-01-01' } });
    expect((await call(app, 'GET', path(`cash-accounts/${randomUUID()}/activity`), { token })).status).toBe(404);
    expect((await call(app, 'GET', path(`cash-accounts/${id}/activity`), { token: clerk })).status).toBe(403);
  });
});
