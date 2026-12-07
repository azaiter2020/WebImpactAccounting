import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildProfitAndLoss, type ProfitAndLossRow } from './profit-and-loss.js';

const row = (code: string, type: string, debit: string, credit: string): ProfitAndLossRow =>
  ({ account_id: code, account_code: code, account_name: code, account_type: type, debit, credit });

const amounts = (lines: Array<{ accountCode: string; amount: Money }>) =>
  lines.map((l) => [l.accountCode, Money.toString(l.amount)]);

describe('buildProfitAndLoss', () => {
  it('nets revenue and expenses, keeping contra amounts negative', () => {
    const pl = buildProfitAndLoss([
      row('4000', 'REVENUE', '20', '820'),   // sales, with a small correction
      row('4900', 'REVENUE', '40', '0'),     // sales returns: debit balance
      row('6000', 'EXPENSE', '200', '0'),    // rent
      row('6300', 'EXPENSE', '0', '15'),     // a refund larger than the spend
    ]);
    expect(amounts(pl.revenue.accounts)).toEqual([['4000', '800.0000'], ['4900', '-40.0000']]);
    expect(Money.toString(pl.revenue.total)).toBe('760.0000');
    expect(amounts(pl.expenses.accounts)).toEqual([['6000', '200.0000'], ['6300', '-15.0000']]);
    expect(Money.toString(pl.expenses.total)).toBe('185.0000');
    expect(Money.toString(pl.netProfit)).toBe('575.0000');
  });

  it('shows a loss as negative net profit', () => {
    const pl = buildProfitAndLoss([row('4000', 'REVENUE', '0', '100'), row('6000', 'EXPENSE', '130', '0')]);
    expect(Money.toString(pl.netProfit)).toBe('-30.0000');
  });

  it('leaves out accounts whose movements cancel, and balance sheet accounts', () => {
    const pl = buildProfitAndLoss([
      row('1000', 'ASSET', '500', '0'),
      row('3000', 'EQUITY', '0', '500'),
      row('6200', 'EXPENSE', '25', '25'),
    ]);
    expect(pl.revenue.accounts).toEqual([]);
    expect(pl.expenses.accounts).toEqual([]);
    expect(Money.isZero(pl.netProfit)).toBe(true);
  });

  it('is exact: no float drift across many small amounts', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`40${i}`, 'REVENUE', '0', '0.1'));
    expect(Money.toString(buildProfitAndLoss(rows).netProfit)).toBe('1.0000');
  });
});

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/profit-and-loss', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let outsiderToken: string;
  let november: string;
  const accounts: Record<string, string> = {};

  // Books (posted unless noted), fiscal year 2026:
  //    5 Nov  DR cash 1000      / CR capital 1000
  //   10 Nov  DR cash 500       / CR sales 500
  //   25 Nov  DR rent 100       / CR cash 100
  //    3 Dec  DR cash 300       / CR sales 300
  //    8 Dec  DR returns 40     / CR cash 40
  //   12 Dec  DR rent 100       / CR cash 100
  //   20 Dec  DR supplies 25    / CR cash 25     (REVERSED)
  //   22 Dec  DR cash 25        / CR supplies 25 (its reversal)
  //   28 Dec  DR cash 999       / CR sales 999   (draft: not in the ledger)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('pnl');
    const other = await data.tenant('pnl-other');
    token = (await login(app, (await data.user('pl-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('pl-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1
       RETURNING id`,
      [T.periodId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'P&L test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [
      ['1000', 'ASSET', 'DEBIT'], ['3000', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'],
      ['4900', 'REVENUE', 'DEBIT'], ['6000', 'EXPENSE', 'DEBIT'], ['6200', 'EXPENSE', 'DEBIT'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }

    await journal('2026-11-05', november, '1000', '3000', 1000, 'POSTED');
    await journal('2026-11-10', november, '1000', '4000', 500, 'POSTED');
    await journal('2026-11-25', november, '6000', '1000', 100, 'POSTED');
    await journal('2026-12-03', T.periodId, '1000', '4000', 300, 'POSTED');
    await journal('2026-12-08', T.periodId, '4900', '1000', 40, 'POSTED');
    await journal('2026-12-12', T.periodId, '6000', '1000', 100, 'POSTED');
    await journal('2026-12-20', T.periodId, '6200', '1000', 25, 'REVERSED');
    await journal('2026-12-22', T.periodId, '1000', '6200', 25, 'POSTED');
    await journal('2026-12-28', T.periodId, '1000', '4000', 999, 'DRAFT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number, status: string) {
    const number = `PL-${randomUUID().slice(0, 8)}`;
    const posted = status === 'POSTED' || status === 'REVERSED';
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${posted ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr'), ($1, 2, $3, 0, $4, 'USD', 1, 'cr')`,
      [id, accounts[dr], accounts[cr], amount]
    );
  }

  const pl = (query: string, tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/profit-and-loss?${query}`, { token: tok });
  /** [code, amount] per line of a section */
  const lines = (section: any) => section.accounts.map((a: any) => [a.accountCode, a.amount]);

  it("reports a period's revenue, expenses and net profit", async () => {
    const res = await pl(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', netProfit: 160 });
    // Sales returns are negative revenue; supplies (reversed) and the draft are not there.
    expect(lines(res.body.revenue)).toEqual([['4000', 300], ['4900', -40]]);
    expect(res.body.revenue.total).toBe(260);
    expect(lines(res.body.expenses)).toEqual([['6000', 100]]);
    expect(res.body.expenses.total).toBe(100);
    expect(res.body.revenue.accounts[0]).toEqual({ accountId: accounts['4000'], accountCode: '4000', accountName: '4000', amount: 300 });
  });

  it('reports another period on its own', async () => {
    const res = await pl(`periodId=${november}`);
    expect(res.body).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30', netProfit: 400 });
    expect(lines(res.body.revenue)).toEqual([['4000', 500]]);
    expect(lines(res.body.expenses)).toEqual([['6000', 100]]);
  });

  it('reports year to date from the fiscal year start', async () => {
    const res = await pl(`periodId=${T.periodId}&yearToDate=true`);
    expect(res.body).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-31', netProfit: 560 });
    expect(lines(res.body.revenue)).toEqual([['4000', 800], ['4900', -40]]);
    expect(lines(res.body.expenses)).toEqual([['6000', 200]]);
  });

  it('reports a date from the start of its period, or of its year', async () => {
    const ptd = await pl('accountingDate=2026-12-10');
    expect(ptd.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-10', netProfit: 260, expenses: { accounts: [], total: 0 } });
    const ytd = await pl('accountingDate=2026-12-10&yearToDate=true');
    expect(ytd.body).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-10', netProfit: 660 });
  });

  it('reports a custom range across periods', async () => {
    const res = await pl('fromDate=2026-11-20&toDate=2026-12-05');
    expect(res.body).toMatchObject({ fromDate: '2026-11-20', toDate: '2026-12-05', netProfit: 200 });
    expect(lines(res.body.revenue)).toEqual([['4000', 300]]);
    expect(lines(res.body.expenses)).toEqual([['6000', 100]]);
  });

  it("ties to the balance sheet: net profit is the change in unclosed earnings", async () => {
    const earnings = async (date: string) =>
      (await call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?accountingDate=${date}`, { token })).body.equity.currentEarnings;
    expect((await pl(`periodId=${T.periodId}`)).body.netProfit).toBe((await earnings('2026-12-31')) - (await earnings('2026-11-30')));
    expect((await pl(`periodId=${T.periodId}&yearToDate=true`)).body.netProfit).toBe(await earnings('2026-12-31'));
  });

  it.each([
    ['another currency', () => `periodId=${T.periodId}&currency=EUR`, "The profit and loss statement is only available in the entity's functional currency (USD)"],
    ['half a custom range', () => 'fromDate=2026-11-01', 'Pass both fromDate and toDate'],
    ['a custom range with a period', () => `fromDate=2026-11-01&toDate=2026-11-30&periodId=${T.periodId}`, 'Pass either fromDate and toDate, or periodId, accountingDate and yearToDate'],
    ['a range that ends before it starts', () => 'fromDate=2026-12-01&toDate=2026-11-01', 'fromDate is after toDate'],
    ["another entity's period", () => `periodId=${randomUUID()}`, 'Period not found for this entity'],
    ['a date no period covers', () => 'accountingDate=2027-03-01', 'No fiscal period covers 2027-03-01; pass a periodId or a date inside a fiscal period'],
  ])('refuses %s', async (_label, query, error) => {
    const res = await pl(query());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("can't be read by another tenant", async () => {
    expect((await pl(`periodId=${T.periodId}`, outsiderToken)).status).toBe(404);
  });
});
