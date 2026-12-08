import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { functionalAmount, lineCurrencyProblem } from './journal-currency.js';

describe('functionalAmount', () => {
  it('multiplies the stored amount by the stored rate, rounding half-up to 4 decimals', () => {
    expect(functionalAmount('1000', '1.15')).toBe('1150.0000');
    expect(functionalAmount('8950000', '0.00001111')).toBe('99.4345');
    expect(functionalAmount('0.00005', '1')).toBe('0.0001');
    expect(functionalAmount('123.4567891', '1')).toBe('123.4568'); // txn stored to 6 decimals first
  });
});

describe('lineCurrencyProblem', () => {
  it('accepts own-currency lines at rate 1, with or without the same transaction amount', () => {
    expect(lineCurrencyProblem({ currency: 'USD', exchangeRate: 1, debitFunc: 10 }, 1, 'USD')).toBeNull();
    expect(lineCurrencyProblem({ currency: 'USD', exchangeRate: 1, creditFunc: 10, creditTxn: 10 }, 1, 'USD')).toBeNull();
  });

  it('refuses own-currency lines at another rate or with a different amount', () => {
    expect(lineCurrencyProblem({ currency: 'USD', exchangeRate: 1.1, debitFunc: 10 }, 2, 'USD')).toBe('Line 2: a USD line has exchange rate 1');
    expect(lineCurrencyProblem({ currency: 'USD', exchangeRate: 1, debitFunc: 10, debitTxn: 11 }, 1, 'USD')).toMatch(/given twice and differs/);
  });

  it('accepts a foreign line whose amounts agree at its rate', () => {
    expect(lineCurrencyProblem({ currency: 'EUR', exchangeRate: 1.15, debitTxn: 1000, debitFunc: 1150 }, 1, 'USD')).toBeNull();
    expect(lineCurrencyProblem({ currency: 'LBP', exchangeRate: 0.00001111, creditTxn: 8950000, creditFunc: 99.4345 }, 1, 'USD')).toBeNull();
  });

  it('refuses a foreign line without its amount, on the wrong side, or at another value', () => {
    expect(lineCurrencyProblem({ currency: 'EUR', exchangeRate: 1.15, debitFunc: 1150 }, 3, 'USD'))
      .toBe('Line 3: give the EUR amount (debitTxn or creditTxn) as well as the USD amount');
    expect(lineCurrencyProblem({ currency: 'EUR', exchangeRate: 1.15, creditTxn: 1000, debitFunc: 1150 }, 1, 'USD'))
      .toBe('Line 1: the EUR amount must be a debit, like the USD amount');
    expect(lineCurrencyProblem({ currency: 'EUR', exchangeRate: 1.15, debitTxn: 1000, debitFunc: 1149.99 }, 1, 'USD'))
      .toBe('Line 1: 1000 EUR at 1.15 is 1150.0000 USD, not 1149.9900');
  });
});

describe.skipIf(!integrationEnabled)('foreign-currency manual journals', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let eurBank: string;
  let usdOnly: string;
  let revenue: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('jfx');
    await data.currencies(T, 'EUR');
    const u = await data.user('jfx-preparer', { tenant: T, role: 'general_accountant' });
    token = (await login(app, u.email)).accessToken;
    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'FX entry test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string, restriction: string | null = null) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, currency_restriction)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
      [coa, code, type, normal, restriction]
    )).rows[0].id as string;
    eurBank = await account('1100', 'ASSET', 'DEBIT', 'EUR');
    usdOnly = await account('1000', 'ASSET', 'DEBIT', 'USD');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const post = (lines: object[]) => call(app, 'POST', `/entities/${T.entityId}/journals`, {
    token,
    body: { accountingDate: '2026-12-08', transactionCurrency: 'EUR', exchangeRate: 1.15, description: 'EUR sale', idempotencyKey: randomUUID(), lines },
  });

  it('stores the foreign amount, rate and functional amount of each line', async () => {
    const res = await post([
      { accountId: eurBank, currency: 'EUR', exchangeRate: 1.15, debitTxn: 1000, debitFunc: 1150, description: 'EUR received' },
      { accountId: revenue, currency: 'USD', exchangeRate: 1, creditFunc: 1150, description: 'Sale' },
    ]);
    expect(res.status).toBe(201);
    const lines = (await data.owner.query(
      `SELECT currency, exchange_rate::text AS rate, debit_txn::text AS dt, debit_func::text AS df
       FROM journal_line WHERE journal_id = $1 ORDER BY line_number`,
      [res.body.id]
    )).rows;
    expect(lines[0]).toEqual({ currency: 'EUR', rate: '1.15000000', dt: '1000.000000', df: '1150.0000' });
  });

  it('refuses a foreign line without its foreign amount or at the wrong value', async () => {
    const missing = await post([
      { accountId: eurBank, currency: 'EUR', exchangeRate: 1.15, debitFunc: 1150, description: 'x' },
      { accountId: revenue, currency: 'USD', exchangeRate: 1, creditFunc: 1150, description: 'x' },
    ]);
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/Line 1: give the EUR amount/);
    const wrong = await post([
      { accountId: eurBank, currency: 'EUR', exchangeRate: 1.15, debitTxn: 1000, debitFunc: 1100, description: 'x' },
      { accountId: revenue, currency: 'USD', exchangeRate: 1, creditFunc: 1100, description: 'x' },
    ]);
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('Line 1: 1000 EUR at 1.15 is 1150.0000 USD, not 1100.0000');
  });

  it("refuses a currency the account doesn't take", async () => {
    const res = await post([
      { accountId: usdOnly, currency: 'EUR', exchangeRate: 1.15, debitTxn: 1000, debitFunc: 1150, description: 'x' },
      { accountId: revenue, currency: 'USD', exchangeRate: 1, creditFunc: 1150, description: 'x' },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Account 1000 takes only USD, not EUR');
  });

  it('refuses a currency the company does not use', async () => {
    const res = await post([
      { accountId: revenue, currency: 'GBP', exchangeRate: 1.27, debitTxn: 100, debitFunc: 127, description: 'x' },
      { accountId: revenue, currency: 'USD', exchangeRate: 1, creditFunc: 127, description: 'x' },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Not a currency this company uses: GBP');
  });
});
