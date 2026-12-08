import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

describe.skipIf(!integrationEnabled)("AR, AP and cash in the company's currencies", () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string; // tenant_admin: creates parties, documents and cash accounts
  let bankGl: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('arap-cur');
    admin = (await login(app, (await data.user('arap-cur-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'AR/AP currency test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    bankGl = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '1010', 'Bank', 'Bank', 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`, [coa]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const post = (path: string, body: object) => call(app, 'POST', `/entities/${T.entityId}/${path}`, { token: admin, body });
  const id = () => randomUUID();
  const line = () => ({ unitPrice: 100, accountId: id() });
  // Each with a currency the company doesn't use; the other ids need not exist (the currency is checked first).
  const documents: Array<[string, (currency: string) => object]> = [
    ['customers', (currency) => ({ code: 'C1', name: 'Customer', currency })],
    ['suppliers', (currency) => ({ code: 'S1', name: 'Supplier', currency })],
    ['cash-accounts', (currency) => ({ code: 'BANK-EUR', name: 'Bank', accountType: 'BANK', currency, glAccountId: bankGl })],
    ['ar-invoices', (currency) => ({
      customerId: id(), invoiceNumber: 'INV-1', invoiceDate: '2026-12-08', dueDate: '2026-12-31', currency,
      lines: [line()], arAccountId: id(), idempotencyKey: id(),
    })],
    ['ap-invoices', (currency) => ({
      supplierId: id(), invoiceNumber: 'BILL-1', invoiceDate: '2026-12-08', dueDate: '2026-12-31', currency,
      lines: [line()], apAccountId: id(), idempotencyKey: id(),
    })],
    ['ar-receipts', (currency) => ({
      customerId: id(), receiptNumber: 'R-1', receiptDate: '2026-12-08', currency, amount: 100, paymentMethod: 'BANK', cashAccountId: id(), idempotencyKey: id(),
    })],
    ['ap-payments', (currency) => ({
      supplierId: id(), paymentNumber: 'P-1', paymentDate: '2026-12-08', currency, amount: 100, paymentMethod: 'BANK', cashAccountId: id(), idempotencyKey: id(),
    })],
  ];

  it.each(documents)('refuses %s in a currency the company does not use', async (path, body) => {
    const res = await post(path, body('eur'));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Not a currency this company uses: EUR');
    const unknown = await post(path, body('ZZZ'));
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Not a currency this company uses: ZZZ');
  });

  it("takes the company's currencies, and keeps a currency in use while a cash account is in it", async () => {
    expect((await post('customers', { code: 'C2', name: 'Home customer', currency: 'usd' })).status).toBe(201);
    expect((await call(app, 'PUT', '/currencies/EUR', { token: admin, body: { enabled: true } })).status).toBe(200);
    const customer = await post('customers', { code: 'C3', name: 'Euro customer', currency: 'eur' });
    expect(customer.status).toBe(201);
    const cash = await post('cash-accounts', { code: 'BANK-EUR', name: 'Euro bank', accountType: 'BANK', currency: 'EUR', glAccountId: bankGl });
    expect(cash.status).toBe(201);
    expect(cash.body.currency).toBe('EUR');

    expect((await call(app, 'GET', '/currencies/EUR', { token: admin })).body).toMatchObject({ enabled: true, cashAccounts: 1 });
    const kept = await call(app, 'PUT', '/currencies/EUR', { token: admin, body: { enabled: false } });
    expect(kept.status).toBe(409);
    expect(kept.body.error).toBe('EUR stays in use: cash accounts BANK-EUR are in EUR. Deactivate them first.');

    await data.owner.query('UPDATE cash_account SET is_active = false WHERE id = $1', [cash.body.id]);
    expect((await call(app, 'PUT', '/currencies/EUR', { token: admin, body: { enabled: false } })).status).toBe(200);
    // A customer's usual currency doesn't hold it: new documents in it are refused instead.
    expect((await post('customers', { code: 'C4', name: 'Another', currency: 'EUR' })).status).toBe(400);
  });
});
