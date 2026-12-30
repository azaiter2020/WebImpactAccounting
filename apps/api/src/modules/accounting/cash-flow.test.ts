import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildCashFlow, cashFlowClassificationFits, type CashFlowRow } from './cash-flow.js';

const row = (code: string, type: string, classification: string | null, period: [string, string], before: [string, string] = ['0', '0']): CashFlowRow => ({
  account_id: code, account_code: code, account_name: code, account_type: type, cash_flow_classification: classification,
  before_debit: before[0], before_credit: before[1], period_debit: period[0], period_credit: period[1],
});
const amounts = (lines: Array<{ accountCode: string; amount: Money }>) => lines.map((l) => [l.accountCode, Money.toString(l.amount)]);
const str = Money.toString;

describe('buildCashFlow', () => {
  // Opening cash 100. In the window: a credit sale of 50, 30 of it collected;
  // equipment bought for 40; a loan of 20; depreciation of 5.
  const BOOKS = [
    row('1000', 'ASSET', 'CASH', ['50', '40'], ['100', '0']),
    row('1100', 'ASSET', 'OPERATING', ['50', '30']),
    row('1500', 'ASSET', 'INVESTING', ['40', '0']),
    row('1590', 'ASSET', 'OPERATING', ['0', '5']),
    row('2500', 'LIABILITY', 'FINANCING', ['0', '20']),
    row('3000', 'EQUITY', 'FINANCING', ['0', '0'], ['0', '100']),
    row('4000', 'REVENUE', null, ['0', '50']),
    row('6100', 'EXPENSE', null, ['5', '0']),
  ];

  it('explains the change in cash from net profit, by activity', () => {
    const cf = buildCashFlow(BOOKS);
    expect(str(cf.operating.netProfit)).toBe('45.0000');
    expect(amounts(cf.operating.changes)).toEqual([['1100', '-20.0000'], ['1590', '5.0000']]);
    expect(str(cf.operating.total)).toBe('30.0000');
    expect(amounts(cf.investing.accounts)).toEqual([['1500', '-40.0000']]);
    expect(amounts(cf.financing.accounts)).toEqual([['2500', '20.0000']]);
    expect(cf.unclassified.accounts).toEqual([]);
    expect(str(cf.netChange)).toBe('10.0000');
    expect(str(cf.openingCash)).toBe('100.0000');
    expect(str(cf.closingCash)).toBe('110.0000');
    expect(cf.balanced).toBe(true);
  });

  it('moves income and expenses classified investing or financing out of operating', () => {
    const cf = buildCashFlow([
      row('1000', 'ASSET', 'CASH', ['90', '5']),
      row('1500', 'ASSET', 'INVESTING', ['0', '80']),
      row('4600', 'REVENUE', 'INVESTING', ['0', '10']),   // gain on disposal
      row('7000', 'EXPENSE', 'FINANCING', ['5', '0']),    // interest paid
    ]);
    expect(str(cf.operating.netProfit)).toBe('5.0000');
    expect(amounts(cf.operating.reclassified)).toEqual([['4600', '-10.0000'], ['7000', '5.0000']]);
    expect(str(cf.operating.total)).toBe('0.0000');
    expect(amounts(cf.investing.accounts)).toEqual([['1500', '80.0000'], ['4600', '10.0000']]);
    expect(amounts(cf.financing.accounts)).toEqual([['7000', '-5.0000']]);
    expect(str(cf.netChange)).toBe('85.0000');
    expect(cf.balanced).toBe(true);
  });

  it('keeps unclassified balance sheet accounts visible, so the statement still adds up', () => {
    const cf = buildCashFlow([row('1000', 'ASSET', 'CASH', ['0', '7']), row('1900', 'ASSET', null, ['7', '0'])]);
    expect(amounts(cf.unclassified.accounts)).toEqual([['1900', '-7.0000']]);
    expect(str(cf.netChange)).toBe('-7.0000');
    expect(cf.balanced).toBe(true);
  });

  it('ignores transfers between cash accounts and accounts with no movement', () => {
    const cf = buildCashFlow([
      row('1000', 'ASSET', 'CASH', ['0', '30'], ['100', '0']),
      row('1010', 'ASSET', 'CASH', ['30', '0']),
      row('1100', 'ASSET', 'OPERATING', ['10', '10']),
      row('3000', 'EQUITY', 'FINANCING', ['0', '0'], ['0', '100']),
    ]);
    expect(str(cf.netChange)).toBe('0.0000');
    expect(cf.operating.changes).toEqual([]);
    expect(cf.financing.accounts).toEqual([]);
    expect(str(cf.closingCash)).toBe('100.0000');
    expect(cf.balanced).toBe(true);
  });

  it('reports a difference when the data does not balance', () => {
    const cf = buildCashFlow([row('1000', 'ASSET', 'CASH', ['100', '0'])]);
    expect(cf.balanced).toBe(false);
    expect(str(cf.difference)).toBe('100.0000');
  });

  it('treats CASH on an account that is not an asset as unclassified', () => {
    const cf = buildCashFlow([row('1000', 'ASSET', 'CASH', ['10', '0']), row('2000', 'LIABILITY', 'CASH', ['0', '10'])]);
    expect(amounts(cf.unclassified.accounts)).toEqual([['2000', '10.0000']]);
    expect(cf.balanced).toBe(true);
  });
});

describe('cashFlowClassificationFits', () => {
  it.each([
    ['ASSET', 'CASH', true], ['LIABILITY', 'CASH', false], ['EXPENSE', 'CASH', false],
    ['LIABILITY', 'FINANCING', true], ['REVENUE', 'INVESTING', true], ['EQUITY', null, true], ['ASSET', 'OTHER', false],
  ])('%s with %s: %s', (type, classification, fits) => {
    expect(cashFlowClassificationFits(type as string, classification as string | null)).toBe(fits);
  });
});

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/cash-flow', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let outsiderToken: string;
  let november: string;
  const accounts: Record<string, string> = {};

  // Books (posted unless noted), fiscal year 2026:
  //    1 Nov  DR bank 1000                       / CR capital 1000
  //   15 Nov  DR equipment 400                   / CR bank 400
  //    2 Dec  DR bank 200                        / CR loan 200
  //    3 Dec  DR inventory 150                   / CR payables 150
  //    5 Dec  DR receivables 300                 / CR sales 300
  //    6 Dec  DR cost of sales 100               / CR inventory 100
  //   10 Dec  DR bank 250                        / CR receivables 250
  //   12 Dec  DR payables 120                    / CR bank 120
  //   15 Dec  DR depreciation 20                 / CR accumulated depreciation 20
  //   18 Dec  DR bank 90                         / CR equipment 80, gain on disposal 10
  //   20 Dec  DR interest 5                      / CR bank 5
  //   22 Dec  DR petty cash 30                   / CR bank 30
  //   24 Dec  DR equipment 60                    / CR bank 60
  //   26 Dec  DR suspense 7                      / CR bank 7
  //   28 Dec  DR loan 50                         / CR bank 50
  //   29 Dec  DR bank 40 / CR sales 40 (REVERSED), 30 Dec its reversal
  //   31 Dec  DR bank 999 / CR sales 999 (draft: not in the ledger)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('cflow');
    const other = await data.tenant('cflow-other');
    token = (await login(app, (await data.user('cf-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('cf-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1
       RETURNING id`,
      [T.periodId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Cash flow test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal, classification] of [
      ['1000', 'ASSET', 'DEBIT', 'CASH'], ['1010', 'ASSET', 'DEBIT', 'CASH'],
      ['1100', 'ASSET', 'DEBIT', 'OPERATING'], ['1200', 'ASSET', 'DEBIT', 'OPERATING'],
      ['1500', 'ASSET', 'DEBIT', 'INVESTING'], ['1590', 'ASSET', 'CREDIT', 'OPERATING'],
      ['1900', 'ASSET', 'DEBIT', null],
      ['2000', 'LIABILITY', 'CREDIT', 'OPERATING'], ['2500', 'LIABILITY', 'CREDIT', 'FINANCING'],
      ['3000', 'EQUITY', 'CREDIT', 'FINANCING'],
      ['4000', 'REVENUE', 'CREDIT', null], ['4600', 'REVENUE', 'CREDIT', 'INVESTING'],
      ['5000', 'EXPENSE', 'DEBIT', null], ['6100', 'EXPENSE', 'DEBIT', null], ['7000', 'EXPENSE', 'DEBIT', 'FINANCING'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, cash_flow_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, classification]
      )).rows[0].id;
    }

    const nov = (date: string, dr: string, cr: string, amount: number) => journal(date, november, [[dr, amount, 0], [cr, 0, amount]]);
    const dec = (date: string, dr: string, cr: string, amount: number, status = 'POSTED') =>
      journal(date, T.periodId, [[dr, amount, 0], [cr, 0, amount]], status);
    await nov('2026-11-01', '1000', '3000', 1000);
    await nov('2026-11-15', '1500', '1000', 400);
    await dec('2026-12-02', '1000', '2500', 200);
    await dec('2026-12-03', '1200', '2000', 150);
    await dec('2026-12-05', '1100', '4000', 300);
    await dec('2026-12-06', '5000', '1200', 100);
    await dec('2026-12-10', '1000', '1100', 250);
    await dec('2026-12-12', '2000', '1000', 120);
    await dec('2026-12-15', '6100', '1590', 20);
    await journal('2026-12-18', T.periodId, [['1000', 90, 0], ['1500', 0, 80], ['4600', 0, 10]]);
    await dec('2026-12-20', '7000', '1000', 5);
    await dec('2026-12-22', '1010', '1000', 30);
    await dec('2026-12-24', '1500', '1000', 60);
    await dec('2026-12-26', '1900', '1000', 7);
    await dec('2026-12-28', '2500', '1000', 50);
    await dec('2026-12-29', '1000', '4000', 40, 'REVERSED');
    await dec('2026-12-30', '4000', '1000', 40);
    await dec('2026-12-31', '1000', '4000', 999, 'DRAFT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  /** A journal inserted directly from [account code, debit, credit] lines. */
  async function journal(date: string, periodId: string, lines: Array<[string, number, number]>, status = 'POSTED') {
    const number = `CF-${randomUUID().slice(0, 8)}`;
    const posted = status === 'POSTED' || status === 'REVERSED';
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${posted ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.transaction(async (db) => {
      for (const [i, [code, debit, credit]] of lines.entries()) {
        await db.query(
        `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
         VALUES ($1, $2, $3, $4, $5, 'USD', 1)`,
        [id, i + 1, accounts[code], debit, credit]
        );
      }
    });
  }

  const cf = (query: string, tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/cash-flow?${query}`, { token: tok });
  const lines = (l: Array<{ accountCode: string; amount: number }>) => l.map((a) => [a.accountCode, a.amount]);
  /** [operating, investing, financing, unclassified, net change, opening cash, closing cash] */
  const totals = (b: Record<'operating' | 'investing' | 'financing' | 'unclassified', { total: number }> & Record<'netChange' | 'openingCash' | 'closingCash', number>) => [b.operating.total, b.investing.total, b.financing.total, b.unclassified.total, b.netChange, b.openingCash, b.closingCash];

  it("explains a period's change in cash by activity", async () => {
    const res = await cf(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', method: 'INDIRECT', balanced: true, difference: 0 });
    // Net profit: sales 300 + gain 10 - cost of sales 100 - depreciation 20 - interest 5.
    expect(b.operating.netProfit).toBe(185);
    // The gain belongs to investing, the interest to financing.
    expect(lines(b.operating.reclassified)).toEqual([['4600', -10], ['7000', 5]]);
    // Receivables and inventory up 50 each, depreciation added back, payables up 30.
    expect(lines(b.operating.changes)).toEqual([['1100', -50], ['1200', -50], ['1590', 20], ['2000', 30]]);
    // Disposal: equipment down 80 and the gain 10 (proceeds 90), less 60 bought.
    expect(lines(b.investing.accounts)).toEqual([['1500', 20], ['4600', 10]]);
    expect(lines(b.financing.accounts)).toEqual([['2500', 150], ['7000', -5]]);
    expect(lines(b.unclassified.accounts)).toEqual([['1900', -7]]);
    // The petty cash transfer, the reversed sale and the draft change nothing.
    expect(totals(b)).toEqual([130, 30, 145, -7, 298, 600, 898]);
  });

  it('reports another period on its own', async () => {
    const res = await cf(`periodId=${november}`);
    expect(res.body.operating).toEqual({ netProfit: 0, reclassified: [], changes: [], total: 0 });
    expect(lines(res.body.investing.accounts)).toEqual([['1500', -400]]);
    expect(lines(res.body.financing.accounts)).toEqual([['3000', 1000]]);
    expect(totals(res.body)).toEqual([0, -400, 1000, 0, 600, 0, 600]);
  });

  it('reports year to date', async () => {
    const res = await cf(`periodId=${T.periodId}&yearToDate=true`);
    expect(res.body).toMatchObject({ fromDate: '2026-01-01', balanced: true });
    expect(totals(res.body)).toEqual([130, -370, 1145, -7, 898, 0, 898]);
  });

  it('reports a custom range', async () => {
    const res = await cf('fromDate=2026-12-01&toDate=2026-12-10');
    expect(res.body.operating.netProfit).toBe(200);
    expect(lines(res.body.operating.changes)).toEqual([['1100', -50], ['1200', -50], ['2000', 150]]);
    expect(totals(res.body)).toEqual([250, 0, 200, 0, 450, 600, 1050]);
  });

  it('ties to the P&L and the balance sheet', async () => {
    const res = (await cf(`periodId=${T.periodId}`)).body;
    const pl = (await call(app, 'GET', `/entities/${T.entityId}/reports/profit-and-loss?periodId=${T.periodId}`, { token })).body;
    expect(res.operating.netProfit).toBe(pl.netProfit);

    const cashOn = async (date: string) => {
      const bs = (await call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?accountingDate=${date}`, { token })).body;
      return [...bs.assets.current.accounts, ...bs.assets.nonCurrent.accounts, ...bs.assets.unclassified.accounts]
        .filter((a: { accountCode: string }) => a.accountCode === '1000' || a.accountCode === '1010')
        .reduce((t: number, a: { amount: number }) => t + a.amount, 0);
    };
    expect(res.openingCash).toBe(await cashOn('2026-11-30'));
    expect(res.closingCash).toBe(await cashOn('2026-12-31'));
  });

  it.each([
    ['another currency', () => `periodId=${T.periodId}&currency=EUR`, "The cash flow statement is only available in the entity's functional currency (USD)"],
    ['half a custom range', () => 'toDate=2026-12-31', 'Pass both fromDate and toDate'],
    ['a range that ends before it starts', () => 'fromDate=2026-12-31&toDate=2026-12-01', 'fromDate is after toDate'],
    ["another entity's period", () => `periodId=${randomUUID()}`, 'Period not found for this entity'],
  ])('refuses %s', async (_label, query, error) => {
    const res = await cf(query());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("can't be read by another tenant", async () => {
    expect((await cf(`periodId=${T.periodId}`, outsiderToken)).status).toBe(404);
  });

  // Last: it changes an account.
  it('moves an account into its activity once it is classified', async () => {
    const res = await call(app, 'PATCH', `/entities/${T.entityId}/accounts/${accounts['1900']}/classification`, {
      token, body: { cashFlowClassification: 'OPERATING' },
    });
    expect(res.status).toBe(200);
    expect(res.body.cashFlowClassification).toBe('OPERATING');
    const after = (await cf(`periodId=${T.periodId}`)).body;
    expect(lines(after.operating.changes)).toContainEqual(['1900', -7]);
    expect(totals(after)).toEqual([123, 30, 145, 0, 298, 600, 898]);
  });
});
