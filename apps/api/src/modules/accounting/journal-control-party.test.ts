import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * A manual journal line on a receivables (payables) control account names the customer (supplier)
 * whose balance it moves, or it is not saved (decision 2026-12-27).
 */
describe.skipIf(!integrationEnabled)('manual journals on control accounts name the party', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let receivables: string;
  let payables: string;
  let shared: string;
  let expense: string;
  let customer: string;
  let supplier: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('control-party');
    const user = await data.user('cp-alice', { tenant: T, role: 'tenant_admin' });
    token = (await login(app, user.email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Control party test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    receivables = await account('1200', 'ASSET', 'DEBIT');
    payables = await account('2100', 'LIABILITY', 'CREDIT');
    shared = await account('1900', 'ASSET', 'DEBIT');
    expense = await account('6000', 'EXPENSE', 'DEBIT');
    customer = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-1', 'Cedar Retail', $3) RETURNING id`,
      [T.tenantId, T.entityId, receivables]
    )).rows[0].id;
    supplier = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-1', 'Olive Supply', $3) RETURNING id`,
      [T.tenantId, T.entityId, payables]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'C-2', 'Both Ways', $3)`,
      [T.tenantId, T.entityId, shared]
    );
    await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'S-2', 'Both Ways', $3)`,
      [T.tenantId, T.entityId, shared]
    );
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** DR expense 100, CR the given account 100, the credit line carrying the given party. */
  const draft = (accountId: string, party: { customerId?: string; supplierId?: string } = {}) =>
    call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token,
      body: {
        accountingDate: '2026-12-10', transactionCurrency: 'USD', exchangeRate: 1, description: 'control party', idempotencyKey: randomUUID(),
        lines: [
          { accountId: expense, debitFunc: 100, creditFunc: 0, currency: 'USD', exchangeRate: 1, description: 'line' },
          { accountId, debitFunc: 0, creditFunc: 100, currency: 'USD', exchangeRate: 1, description: 'line', ...party },
        ],
      },
    });

  it('refuses a receivables line without a customer, and takes one with', async () => {
    const refused = await draft(receivables);
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: 'Journal line 2: account 1200 is a customer control account; name the customer',
      code: 'line_customer_required', details: { line: 2, account: '1200' },
    });
    // A supplier does not stand in for the customer.
    expect((await draft(receivables, { supplierId: supplier })).body.code).toBe('line_customer_required');
    expect((await draft(receivables, { customerId: customer })).status).toBe(201);
  });

  it('refuses a payables line without a supplier, and takes one with', async () => {
    expect((await draft(payables)).body).toMatchObject({ code: 'line_supplier_required', details: { line: 2, account: '2100' } });
    expect((await draft(payables, { supplierId: supplier })).status).toBe(201);
  });

  it('takes either party on an account both customers and suppliers post to', async () => {
    expect((await draft(shared)).body).toMatchObject({ code: 'line_party_required', details: { line: 2, account: '1900' } });
    expect((await draft(shared, { customerId: customer })).status).toBe(201);
    expect((await draft(shared, { supplierId: supplier })).status).toBe(201);
  });

  it('asks nothing of lines on other accounts', async () => {
    expect((await draft(expense)).status).toBe(201);
  });
});
