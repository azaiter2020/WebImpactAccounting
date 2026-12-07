import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildBalanceSheet, type AccountBalanceRow } from './balance-sheet.js';

const row = (code: string, type: string, debit: string, credit: string): AccountBalanceRow =>
  ({ account_code: code, account_name: code, account_type: type, debit, credit });

const amounts = (lines: Array<{ accountCode: string; amount: Money }>) =>
  lines.map((l) => [l.accountCode, Money.toString(l.amount)]);

// The books used by both the unit and the API tests (posted totals per account):
//   capital       DR cash 1000      / CR capital 1000
//   loan          DR cash 500       / CR loan 500
//   sale          DR cash 300       / CR sales 300
//   rent          DR rent 120       / CR cash 120
//   depreciation  DR depreciation 50 / CR accumulated depreciation 50  (contra asset)
//   equipment     DR equipment 400  / CR cash 400
//   overpayment   DR payables 30    / CR cash 30   (liability with a debit balance)
const BOOKS = [
  row('1000', 'ASSET', '1800', '550'),     // cash: 1250
  row('1500', 'ASSET', '400', '0'),        // equipment
  row('1590', 'ASSET', '0', '50'),         // accumulated depreciation
  row('2000', 'LIABILITY', '30', '0'),     // payables, overpaid
  row('2500', 'LIABILITY', '0', '500'),    // loan
  row('3000', 'EQUITY', '0', '1000'),      // capital
  row('4000', 'REVENUE', '0', '300'),      // sales
  row('6000', 'EXPENSE', '120', '0'),      // rent
  row('6100', 'EXPENSE', '50', '0'),       // depreciation
];

describe('buildBalanceSheet', () => {
  it('balances: assets = liabilities + equity, with unclosed earnings in equity', () => {
    const sheet = buildBalanceSheet(BOOKS);
    expect(amounts(sheet.assets.accounts)).toEqual([['1000', '1250.0000'], ['1500', '400.0000'], ['1590', '-50.0000']]);
    expect(Money.toString(sheet.assets.total)).toBe('1600.0000');
    expect(amounts(sheet.liabilities.accounts)).toEqual([['2000', '-30.0000'], ['2500', '500.0000']]);
    expect(Money.toString(sheet.liabilities.total)).toBe('470.0000');
    expect(amounts(sheet.equity.accounts)).toEqual([['3000', '1000.0000']]);
    expect(Money.toString(sheet.equity.currentEarnings)).toBe('130.0000');
    expect(Money.toString(sheet.equity.total)).toBe('1130.0000');
    expect(Money.toString(sheet.totalLiabilitiesAndEquity)).toBe('1600.0000');
    expect(sheet.balanced).toBe(true);
    expect(Money.isZero(sheet.difference)).toBe(true);
  });

  it('shows a loss as negative current earnings', () => {
    const sheet = buildBalanceSheet([row('1000', 'ASSET', '0', '80'), row('6000', 'EXPENSE', '80', '0')]);
    expect(Money.toString(sheet.equity.currentEarnings)).toBe('-80.0000');
    expect(Money.toString(sheet.assets.total)).toBe('-80.0000');
    expect(sheet.balanced).toBe(true);
  });

  it('leaves out accounts with a zero balance', () => {
    const sheet = buildBalanceSheet([row('1000', 'ASSET', '50', '50'), row('2000', 'LIABILITY', '10', '10')]);
    expect(sheet.assets.accounts).toEqual([]);
    expect(sheet.liabilities.accounts).toEqual([]);
    expect(sheet.balanced).toBe(true);
  });

  it('reports a difference when the data does not balance', () => {
    // A one-sided entry, or an account of an unknown type, leaves a gap.
    const oneSided = buildBalanceSheet([row('1000', 'ASSET', '100', '0')]);
    expect(oneSided.balanced).toBe(false);
    expect(Money.toString(oneSided.difference)).toBe('100.0000');

    const unknown = buildBalanceSheet([row('1000', 'ASSET', '100', '0'), row('9000', 'MEMO', '0', '100')]);
    expect(unknown.balanced).toBe(false);
    expect(Money.toString(unknown.difference)).toBe('100.0000');
  });

  it('is exact: no float drift across many small amounts', () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => row(`10${i}`, 'ASSET', '0.1', '0')),
      row('3000', 'EQUITY', '0', '1'),
    ];
    expect(buildBalanceSheet(rows).balanced).toBe(true);
  });
});

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/balance-sheet', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let outsiderToken: string;
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('bsheet');
    const other = await data.tenant('bsheet-other');
    const user = await data.user('bs-user', { tenant: T, role: 'tenant_admin' });
    token = (await login(app, user.email)).accessToken;
    const outsider = await data.user('bs-outsider', { tenant: other, role: 'tenant_admin' });
    outsiderToken = (await login(app, outsider.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Balance sheet test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [
      ['1000', 'ASSET', 'DEBIT'], ['1500', 'ASSET', 'DEBIT'], ['1590', 'ASSET', 'CREDIT'],
      ['2000', 'LIABILITY', 'CREDIT'], ['2500', 'LIABILITY', 'CREDIT'], ['3000', 'EQUITY', 'CREDIT'],
      ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT'], ['6100', 'EXPENSE', 'DEBIT'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }

    const post = (date: string, dr: string, cr: string, amount: number) => journal(date, dr, cr, amount, 'POSTED');
    await post('2026-12-01', '1000', '3000', 1000);
    await post('2026-12-02', '1000', '2500', 500);
    await post('2026-12-05', '1000', '4000', 300);
    await post('2026-12-06', '6000', '1000', 120);
    await post('2026-12-07', '6100', '1590', 50);
    await post('2026-12-08', '1500', '1000', 400);
    await post('2026-12-09', '2000', '1000', 30);
    // Not in the ledger: a draft and a cancelled journal.
    await journal('2026-12-09', '1000', '4000', 999, 'DRAFT');
    await journal('2026-12-09', '1000', '4000', 999, 'CANCELLED');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** A two-line journal inserted directly; posted ones get posted_at. Returns its id. */
  async function journal(date: string, dr: string, cr: string, amount: number, status: string): Promise<string> {
    const number = `BS-${randomUUID().slice(0, 8)}`;
    const posted = status === 'POSTED' || status === 'REVERSED';
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${posted ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, T.periodId, randomUUID(), status]
    )).rows[0].id as string;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr'), ($1, 2, $3, 0, $4, 'USD', 1, 'cr')`,
      [id, accounts[dr], accounts[cr], amount]
    );
    return id;
  }

  const report = (query = 'accountingDate=2026-12-31', tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?${query}`, { token: tok });

  it('balances, with contra balances kept and unclosed earnings in equity', async () => {
    const res = await report();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      reportDate: '2026-12-31',
      currency: 'USD',
      assets: {
        accounts: [
          { accountCode: '1000', accountName: '1000', amount: 1250 },
          { accountCode: '1500', accountName: '1500', amount: 400 },
          { accountCode: '1590', accountName: '1590', amount: -50 },
        ],
        total: 1600,
      },
      liabilities: {
        accounts: [
          { accountCode: '2000', accountName: '2000', amount: -30 },
          { accountCode: '2500', accountName: '2500', amount: 500 },
        ],
        total: 470,
      },
      equity: { accounts: [{ accountCode: '3000', accountName: '3000', amount: 1000 }], currentEarnings: 130, total: 1130 },
      totalLiabilitiesAndEquity: 1600,
      difference: 0,
      balanced: true,
    });
  });

  it('reports as of a date', async () => {
    // Up to 5 Dec: capital, loan, sale.
    const res = await report('accountingDate=2026-12-05');
    expect(res.body).toMatchObject({
      reportDate: '2026-12-05',
      assets: { total: 1800 },
      liabilities: { total: 500 },
      equity: { currentEarnings: 300, total: 1300 },
      balanced: true,
    });
  });

  it('reports as of the end of a period', async () => {
    const res = await report(`periodId=${T.periodId}`);
    expect(res.body).toMatchObject({ reportDate: '2026-12-31', assets: { total: 1600 }, balanced: true });
  });

  it('counts a reversed journal and its reversal, which cancel out', async () => {
    // A sale of 70 that was posted, then reversed: still balanced, totals unchanged.
    await journal('2026-12-20', '1000', '4000', 70, 'REVERSED');
    await journal('2026-12-21', '4000', '1000', 70, 'POSTED');
    const res = await report();
    expect(res.body).toMatchObject({ assets: { total: 1600 }, equity: { currentEarnings: 130 }, balanced: true });

    // As of the 20th the sale is in and the reversal isn't yet.
    const mid = await report('accountingDate=2026-12-20');
    expect(mid.body).toMatchObject({ assets: { total: 1670 }, equity: { currentEarnings: 200 }, balanced: true });

    // The trial balance counts both too (it used to drop the reversed original).
    const tb = await call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance?accountingDate=2026-12-31`, { token });
    expect(tb.status).toBe(200);
    expect(tb.body.totals.totalClosingDebit).toBe(tb.body.totals.totalClosingCredit);
    const sales = tb.body.accounts.find((a: { accountCode: string }) => a.accountCode === '4000');
    expect(sales.closingCredit - sales.closingDebit).toBe(300);
  });

  it('refuses a currency other than the functional one', async () => {
    const res = await report('accountingDate=2026-12-31&currency=EUR');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("The balance sheet is only available in the entity's functional currency (USD)");
    expect((await report('accountingDate=2026-12-31&currency=USD')).status).toBe(200);
  });

  it("refuses another entity's period", async () => {
    expect((await report(`periodId=${randomUUID()}`)).status).toBe(400);
  });

  it("can't be read by another tenant", async () => {
    expect((await report(undefined, outsiderToken)).status).toBe(404);
  });
});
