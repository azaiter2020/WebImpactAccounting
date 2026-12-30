import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, asNumbers, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { addComparativeColumn, comparisonWindow, markProfitAndLossFavourable, dayBefore, totalsVariance, varianceOf, yearBefore, type Query } from './statements.js';

const noDb: Query = async () => { throw new Error('no database here'); };

describe('dates', () => {
  it.each([
    ['2026-03-15', '2025-03-15'], ['2028-02-29', '2027-02-28'], ['2027-01-01', '2026-01-01'],
  ])('a year before %s is %s', (date, expected) => expect(yearBefore(date)).toBe(expected));

  it.each([
    ['2027-01-01', '2026-12-31'], ['2028-03-01', '2028-02-29'], ['2026-12-10', '2026-12-09'],
  ])('the day before %s is %s', (date, expected) => expect(dayBefore(date)).toBe(expected));

  it('compares a window a year earlier, keeping month ends', async () => {
    expect(await comparisonWindow(noDb, 'e', '2026-12-01', '2026-12-31', 'PREVIOUS_YEAR')).toEqual({ fromDate: '2025-12-01', toDate: '2025-12-31' });
    expect(await comparisonWindow(noDb, 'e', '2029-02-01', '2029-02-28', 'PREVIOUS_YEAR')).toEqual({ fromDate: '2028-02-01', toDate: '2028-02-29' });
    expect(await comparisonWindow(noDb, 'e', '2028-02-01', '2028-02-29', 'PREVIOUS_YEAR')).toEqual({ fromDate: '2027-02-01', toDate: '2027-02-28' });
    expect(await comparisonWindow(noDb, 'e', '2026-12-01', '2026-12-10', 'PREVIOUS_YEAR')).toEqual({ fromDate: '2025-12-01', toDate: '2025-12-10' });
  });
});

/** A body written with numbers, its amounts as the decimal strings the statements carry (G-14). */
const d = (v: unknown): unknown =>
  typeof v === 'number' ? v.toFixed(4) : Array.isArray(v) ? v.map(d) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, d(x)])) : v;

describe('varianceOf', () => {
  it.each([
    [500, 300, 200, 66.67],
    [120, 100, 20, 20],
    [0, 40, -40, -100],
    [50, 0, 50, null],
    // Against a negative comparative (a loss), the percentage uses its size: a bigger loss is negative.
    [-30, -10, -20, -200],
    [10, -10, 20, 200],
    [0.1, 0.3, -0.2, -66.67],
  ])('%s against %s: %s (%s%%)', (current, comparative, amount, percent) => {
    expect(asNumbers(varianceOf(String(current), String(comparative)))).toEqual({ amount, percent });
  });
});

describe('totalsVariance', () => {
  it('gives every total and subtotal by path, leaving out account lines, dates and flags', () => {
    const current = { fromDate: '2026-12-01', revenue: { accounts: [{ accountCode: '4000', amount: 5 }], total: 500 }, netProfit: 330, balanced: true, assets: { current: { total: 15 } } };
    const before = { fromDate: '2025-12-01', revenue: { accounts: [{ accountCode: '4000', amount: 3 }], total: 300 }, netProfit: 240, balanced: true, assets: { current: { total: 0 } } };
    expect(asNumbers(totalsVariance(d(current), d(before)))).toEqual({
      'revenue.total': { amount: 200, percent: 66.67 },
      netProfit: { amount: 90, percent: 37.5 },
      'assets.current.total': { amount: 15, percent: null },
    });
  });
});

describe('addComparativeColumn', () => {
  const line = (code: string, amount: number, id?: string) => ({ ...(id ? { accountId: id } : {}), accountCode: code, accountName: code, amount });
  const cols = (comparativeAmount: number, variance: number, variancePercent: number | null) => ({ comparativeAmount, variance, variancePercent });

  it('lines up both columns, adding zero lines for accounts found in only one', () => {
    const current = { fromDate: 'now', revenue: { accounts: [line('4000', 500, 'a'), line('4200', 10, 'c')], total: 510 }, netProfit: 510 };
    const before = { fromDate: 'then', revenue: { accounts: [line('4000', 300, 'a'), line('4100', 40, 'b')], total: 340 }, netProfit: 340 };
    expect(asNumbers(addComparativeColumn(d(current), d(before)))).toEqual({
      fromDate: 'now',
      revenue: {
        accounts: [
          { ...line('4000', 500, 'a'), ...cols(300, 200, 66.67) },
          { ...line('4100', 0, 'b'), ...cols(40, -40, -100) },
          { ...line('4200', 10, 'c'), ...cols(0, 10, null) },
        ],
        total: 510,
      },
      netProfit: 510,
    });
  });

  it('works through nested sections and lists with no lines on one side', () => {
    const current = { assets: { current: { accounts: [] as ReturnType<typeof line>[], total: 0 } }, equity: { accounts: [line('3000', 1)] } };
    const before = { assets: { current: { accounts: [line('1000', 7)], total: 7 } }, equity: { accounts: [] as ReturnType<typeof line>[] } };
    expect(asNumbers(addComparativeColumn(d(current), d(before)))).toEqual({
      assets: { current: { accounts: [{ ...line('1000', 0), ...cols(7, -7, -100) }], total: 0 } },
      equity: { accounts: [{ ...line('3000', 1), ...cols(0, 1, null) }] },
    });
  });

  it('leaves lists that are not account lines alone', () => {
    const current = { components: [{ accountCode: '3000', opening: 1 }] };
    expect(addComparativeColumn(current, { components: [{ accountCode: '3000', opening: 9 }] })).toEqual(current);
  });

  it('gives each equity component its comparison movements and their variances', () => {
    const c = (id: string | null, name: string, opening: number, closing: number) => ({ accountId: id, accountCode: id, name, opening, closing });
    const current = { components: [c('cap', 'Capital', 1000, 1000), c(null, 'Unclosed earnings', 440, 770)] };
    const before = { components: [c('cap', 'Capital', 0, 1000), c('res', 'Reserve', 5, 0)] };
    expect(asNumbers(addComparativeColumn(d(current), d(before)).components)).toEqual([
      { ...c('cap', 'Capital', 1000, 1000), comparative: { opening: 0, closing: 1000 },
        variance: { opening: { amount: 1000, percent: null }, closing: { amount: 0, percent: 0 } } },
      { ...c(null, 'Unclosed earnings', 440, 770), comparative: { opening: 0, closing: 0 },
        variance: { opening: { amount: 440, percent: null }, closing: { amount: 770, percent: null } } },
      { ...c('res', 'Reserve', 0, 0), comparative: { opening: 5, closing: 0 },
        variance: { opening: { amount: -5, percent: -100 }, closing: { amount: 0, percent: null } } },
    ]);
  });
});

describe('markProfitAndLossFavourable', () => {
  it('calls a change favourable when it raises profit', () => {
    const line = (amount: number, variance: number) => ({ accountCode: 'x', amount, variance });
    const merged = {
      revenue: { accounts: [line(5, 2), line(1, -1)], total: 6 },
      costOfSales: { accounts: [line(5, 2), line(1, -1), line(1, 0)], total: 7 },
      otherComprehensiveIncome: { notReclassified: { accounts: [line(3, 3)], total: 3 }, total: 3 },
      netProfit: 1,
    };
    const { body, variance } = markProfitAndLossFavourable(merged, {
      'revenue.total': { amount: 1, percent: 20 },
      'costOfSales.total': { amount: 1, percent: 20 },
      netProfit: { amount: -1, percent: -50 },
      'otherComprehensiveIncome.total': { amount: 0, percent: null },
    });
    const marks = (s: { accounts: Array<{ varianceFavourable?: boolean | null }> }) => s.accounts.map((l) => l.varianceFavourable);
    expect(marks(body.revenue)).toEqual([true, false]);
    expect(marks(body.costOfSales)).toEqual([false, true, null]);
    expect(marks(body.otherComprehensiveIncome.notReclassified)).toEqual([true]);
    expect(body.netProfit).toBe(1);
    expect(variance).toEqual({
      'revenue.total': { amount: 1, percent: 20, favourable: true },
      'costOfSales.total': { amount: 1, percent: 20, favourable: false },
      netProfit: { amount: -1, percent: -50, favourable: false },
      'otherComprehensiveIncome.total': { amount: 0, percent: null, favourable: null },
    });
  });
});

describe.skipIf(!integrationEnabled)('statements with a comparison column', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let november: string;
  let december2025: string;
  const accounts: Record<string, string> = {};

  // FY2025 (December only):
  //    1 Dec 2025  DR cash 1000   / CR capital 1000
  //   10 Dec 2025  DR cash 300    / CR sales 300
  //   20 Dec 2025  DR rent 100    / CR cash 100
  //   22 Dec 2025  DR cash 40     / CR other income 40   (no other income in 2026)
  // FY2026:
  //    5 Nov 2026  DR cash 200    / CR sales 200
  //    5 Dec 2026  DR cash 500    / CR sales 500
  //    8 Dec 2026  DR rent 120    / CR cash 120
  //    9 Dec 2026  DR cost of sales 50 / CR cash 50       (no cost of sales in 2025)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('compare');
    token = (await login(app, (await data.user('cmp-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;

    const fy2026 = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`, [fy2026]
    )).rows[0].id;
    const fy2025 = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date)
       VALUES ($1, 'FY2025', 2025, '2025-01-01', '2025-12-31') RETURNING id`, [T.entityId]
    )).rows[0].id;
    december2025 = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       VALUES ($1, 12, '2025-12-01', '2025-12-31', 'OPEN') RETURNING id`, [fy2025]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Compare test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal, bs, pl, cf] of [
      ['1000', 'ASSET', 'DEBIT', 'CURRENT', null, 'CASH'],
      ['3000', 'EQUITY', 'CREDIT', null, null, 'FINANCING'],
      ['4000', 'REVENUE', 'CREDIT', null, 'REVENUE', null],
      ['4600', 'REVENUE', 'CREDIT', null, 'OTHER_INCOME', null],
      ['5000', 'EXPENSE', 'DEBIT', null, 'COST_OF_SALES', null],
      ['6000', 'EXPENSE', 'DEBIT', null, 'ADMINISTRATIVE', null],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from,
           balance_sheet_classification, pl_classification, cash_flow_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2025-01-01', $5, $6, $7) RETURNING id`,
        [coa, code, type, normal, bs, pl, cf]
      )).rows[0].id;
    }

    await journal('2025-12-01', december2025, '1000', '3000', 1000);
    await journal('2025-12-10', december2025, '1000', '4000', 300);
    await journal('2025-12-20', december2025, '6000', '1000', 100);
    await journal('2025-12-22', december2025, '1000', '4600', 40);
    await journal('2026-11-05', november, '1000', '4000', 200);
    await journal('2026-12-05', T.periodId, '1000', '4000', 500);
    await journal('2026-12-08', T.periodId, '6000', '1000', 120);
    await journal('2026-12-09', T.periodId, '5000', '1000', 50);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number) {
    const number = `CM-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, 'POSTED', NOW())
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1), ($1, 2, $3, 0, $4, 'USD', 1)`,
      [id, accounts[dr], accounts[cr], amount]
    );
  }

  const report = (name: string, query: string) => call(app, 'GET', `/entities/${T.entityId}/reports/${name}?${query}`, { token });
  /** [code, amount, comparative amount] per line */
  const cols = (section: { accounts: Array<{ accountCode: string; amount: number; comparativeAmount: number | null }> }) => section.accounts.map((a) => [a.accountCode, a.amount, a.comparativeAmount]);

  it('adds nothing without compareTo', async () => {
    const res = await report('profit-and-loss', `periodId=${T.periodId}`);
    expect(res.body).not.toHaveProperty('comparative');
    expect(res.body).not.toHaveProperty('variance');
    expect(res.body.revenue.accounts[0]).not.toHaveProperty('comparativeAmount');
    expect(res.body.revenue.accounts[0]).not.toHaveProperty('variance');
  });

  it('compares the P&L with the same period a year earlier', async () => {
    const res = await report('profit-and-loss', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(cols(b.revenue)).toEqual([['4000', 500, 300]]);
    expect(cols(b.costOfSales)).toEqual([['5000', 50, 0]]);
    // Other income only in 2025: a zero line this year, so both columns list it.
    expect(cols(b.otherIncome)).toEqual([['4600', 0, 40]]);
    expect(cols(b.administrativeExpenses)).toEqual([['6000', 120, 100]]);
    expect(b.netProfit).toBe(330);
    expect(b.comparative).toMatchObject({ fromDate: '2025-12-01', toDate: '2025-12-31', currency: 'USD', netProfit: 240, grossProfit: 300 });
    // The comparative statement is the plain statement of that window.
    const plain = (await report('profit-and-loss', `periodId=${december2025}`)).body;
    expect(b.comparative).toEqual(plain);
  });

  it('adds the variance of every line and every total', async () => {
    const b = (await report('profit-and-loss', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`)).body;
    const variance = (section: { accounts: Array<{ accountCode: string; variance: number; variancePercent: number | null }> }) => section.accounts.map((a) => [a.accountCode, a.variance, a.variancePercent]);
    expect(variance(b.revenue)).toEqual([['4000', 200, 66.67]]);
    expect(variance(b.costOfSales)).toEqual([['5000', 50, null]]);
    expect(variance(b.otherIncome)).toEqual([['4600', -40, -100]]);
    expect(variance(b.administrativeExpenses)).toEqual([['6000', 20, 20]]);
    expect(b.variance).toMatchObject({
      'revenue.total': { amount: 200, percent: 66.67 },
      grossProfit: { amount: 150, percent: 50 },
      netProfit: { amount: 90, percent: 37.5 },
      'otherComprehensiveIncome.total': { amount: 0, percent: null },
    });
    expect(b.variance).not.toHaveProperty('fromDate');
    // Favourable: by the effect on profit.
    const marks = (section: { accounts: Array<{ varianceFavourable: boolean | null }> }) => section.accounts.map((a) => a.varianceFavourable);
    expect([marks(b.revenue), marks(b.costOfSales), marks(b.otherIncome), marks(b.administrativeExpenses)])
      .toEqual([[true], [false], [false], [false]]);
    expect(b.variance).toMatchObject({
      netProfit: { favourable: true }, 'costOfSales.total': { favourable: false }, 'otherComprehensiveIncome.total': { favourable: null },
    });

    const bs = (await report('balance-sheet', 'accountingDate=2026-12-31&compareTo=PREVIOUS_YEAR')).body;
    expect(bs.assets.current.accounts[0]).toMatchObject({ amount: 1770, comparativeAmount: 1240, variance: 530, variancePercent: 42.74 });
    // No year-end close in these books: earnings now are 2025's 240 + 2026's 530.
    expect(bs.variance).toMatchObject({ 'assets.total': { amount: 530, percent: 42.74 }, 'equity.currentEarnings': { amount: 530, percent: 220.83 } });

    const soce = (await report('changes-in-equity', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`)).body;
    expect(soce.variance).toMatchObject({ 'total.closing': { amount: 530, percent: 42.74 }, 'total.profit': { amount: 90, percent: 37.5 } });
    // Each component: capital was contributed in December 2025, and earnings since stay unclosed.
    const capital = soce.components.find((c: { accountCode: string }) => c.accountCode === '3000');
    expect(capital).toMatchObject({
      opening: 1000, contributions: 0, closing: 1000,
      comparative: { opening: 0, contributions: 1000, closing: 1000 },
      variance: { contributions: { amount: -1000, percent: -100 }, closing: { amount: 0, percent: 0 } },
    });
    const earnings = soce.components.find((c: { accountId: string | null }) => c.accountId === null);
    expect(earnings).toMatchObject({ comparative: { profit: 240 }, variance: { profit: { amount: 90, percent: 37.5 } } });
    expect(bs.variance['equity.total']).not.toHaveProperty('favourable');

    const cf = (await report('cash-flow', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`)).body;
    expect(cf.financing.accounts[0]).toMatchObject({ amount: 0, comparativeAmount: 1000, variance: -1000, variancePercent: -100 });
    expect(cf.variance).toMatchObject({ netChange: { amount: -910, percent: -73.39 } });
  });

  it('compares the P&L with the previous period', async () => {
    const res = await report('profit-and-loss', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(cols(res.body.revenue)).toEqual([['4000', 500, 200]]);
    expect(cols(res.body.administrativeExpenses)).toEqual([['6000', 120, 0]]);
    expect(res.body.comparative).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30', netProfit: 200 });
  });

  it.each([
    ['a window that is not one whole period', 'fromDate=2026-12-01&toDate=2026-12-10&compareTo=PREVIOUS_PERIOD',
      'PREVIOUS_PERIOD compares a whole fiscal period, and 2026-12-01 to 2026-12-10 is not one; use PREVIOUS_YEAR'],
    ['year to date', 'periodId=PERIOD&yearToDate=true&compareTo=PREVIOUS_PERIOD',
      'PREVIOUS_PERIOD compares a whole fiscal period, and 2026-01-01 to 2026-12-31 is not one; use PREVIOUS_YEAR'],
    ['a period with no period before it', 'periodId=NOVEMBER&compareTo=PREVIOUS_PERIOD',
      'No fiscal period ends on 2026-10-31, the day before this one starts'],
  ])('refuses PREVIOUS_PERIOD for %s', async (_label, query, error) => {
    const res = await report('profit-and-loss', query.replace('PERIOD&', `${T.periodId}&`).replace('NOVEMBER', november));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it('refuses PREVIOUS_YEAR_END on a flow statement', async () => {
    expect((await report('profit-and-loss', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR_END`)).status).toBe(400);
    expect((await report('cash-flow', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR_END`)).status).toBe(400);
  });

  it('compares the balance sheet with a year earlier, the previous year end and the previous period end', async () => {
    const year = await report('balance-sheet', 'accountingDate=2026-12-31&compareTo=PREVIOUS_YEAR');
    expect(year.status).toBe(200);
    // Cash now: 1240 + 200 + 500 - 120 - 50 = 1770.
    expect(cols(year.body.assets.current)).toEqual([['1000', 1770, 1240]]);
    expect(cols(year.body.equity)).toEqual([['3000', 1000, 1000]]);
    expect(year.body.comparative).toMatchObject({ reportDate: '2025-12-31', equity: { currentEarnings: 240, total: 1240 }, balanced: true });

    const yearEnd = await report('balance-sheet', 'accountingDate=2026-06-30&compareTo=PREVIOUS_YEAR_END');
    expect(yearEnd.body.comparative.reportDate).toBe('2025-12-31');
    expect(cols(yearEnd.body.assets.current)).toEqual([['1000', 1240, 1240]]);

    const period = await report('balance-sheet', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(period.body).toMatchObject({ reportDate: '2026-12-31', comparative: { reportDate: '2026-11-30' } });
    expect(cols(period.body.assets.current)).toEqual([['1000', 1770, 1440]]);
  });

  it('refuses a balance sheet comparison it cannot place', async () => {
    const res = await report('balance-sheet', 'accountingDate=2027-03-01&compareTo=PREVIOUS_PERIOD');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('No fiscal period covers 2027-03-01, so there is no previous period');
  });

  it('compares the cash flow statement', async () => {
    const res = await report('cash-flow', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`);
    expect(res.status).toBe(200);
    // Capital came in in December 2025 only.
    expect(cols(res.body.financing)).toEqual([['3000', 0, 1000]]);
    expect(res.body).toMatchObject({ netChange: 330, openingCash: 1440, closingCash: 1770 });
    expect(res.body.comparative).toMatchObject({ fromDate: '2025-12-01', netChange: 1240, openingCash: 0, closingCash: 1240, balanced: true });
  });

  it('gives the changes in equity the full reconciliation of the earlier window', async () => {
    const res = await report('changes-in-equity', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`);
    expect(res.status).toBe(200);
    expect(res.body.total).toMatchObject({ opening: 1440, profit: 330, closing: 1770 });
    expect(res.body.comparative.total).toMatchObject({ opening: 0, profit: 240, contributions: 1000, closing: 1240 });
    expect(res.body.comparative.fromDate).toBe('2025-12-01');
    expect(res.body.components[0]).not.toHaveProperty('comparativeAmount');
    expect(res.body.comparative.components[0]).not.toHaveProperty('variance');
  });
  it('saves runs of the fixed statements with the dates they came to, and reproduces them', async () => {
    const saveRun = (statement: string, body: object) =>
      call(app, 'POST', `/entities/${T.entityId}/reports/${statement}/runs`, { token, body });

    const pl = await saveRun('profit-and-loss', { periodId: T.periodId, compareTo: 'PREVIOUS_YEAR' });
    expect(pl.status).toBe(201);
    expect(pl.body.report).toEqual((await report('profit-and-loss', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR`)).body);
    expect(pl.body.run).toMatchObject({
      statement: 'PROFIT_AND_LOSS', layoutId: null, layoutCode: null, layoutVersion: null, layoutScope: null, currency: 'USD',
      parameters: {
        requested: { periodId: T.periodId, compareTo: 'PREVIOUS_YEAR' },
        window: { fromDate: '2026-12-01', toDate: '2026-12-31' },
        comparison: { fromDate: '2025-12-01', toDate: '2025-12-31' },
      },
    });

    const bs = await saveRun('balance-sheet', { accountingDate: '2026-06-30', compareTo: 'PREVIOUS_YEAR_END' });
    expect(bs.body.run.parameters).toMatchObject({ window: { toDate: '2026-06-30' }, comparison: { toDate: '2025-12-31' } });
    expect(bs.body.report).toEqual((await report('balance-sheet', 'accountingDate=2026-06-30&compareTo=PREVIOUS_YEAR_END')).body);
    const cf = await saveRun('cash-flow', { periodId: T.periodId });
    expect(cf.body.run.parameters.comparison).toBeNull();
    const soce = await saveRun('changes-in-equity', { periodId: T.periodId, yearToDate: true });
    expect(soce.body.run.parameters.window).toEqual({ fromDate: '2026-01-01', toDate: '2026-12-31' });

    const list = await call(app, 'GET', `/entities/${T.entityId}/statement-runs?standard=true`, { token });
    expect(list.body.runs.map((r: { statement: string }) => r.statement).sort()).toEqual(['BALANCE_SHEET', 'CASH_FLOW', 'CHANGES_IN_EQUITY', 'PROFIT_AND_LOSS']);
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-runs?statement=BALANCE_SHEET`, { token })).body.runs).toHaveLength(1);
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-runs?standard=false`, { token })).body.runs).toEqual([]);
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-runs/${bs.body.run.id}`, { token })).body).toEqual(bs.body);

    const reproduce = (id: string) => call(app, 'POST', `/entities/${T.entityId}/statement-runs/${id}/reproduce`, { token });
    for (const run of [pl, bs, cf, soce]) expect((await reproduce(run.body.run.id)).body).toMatchObject({ matches: true, differences: [] });

    // Rent reclassified from administrative to distribution: the fixed P&L moves it.
    const reclassify = (to: string) => call(app, 'PATCH', `/entities/${T.entityId}/accounts/${accounts['6000']}/classification`, { token, body: { plClassification: to } });
    expect((await reclassify('DISTRIBUTION')).status).toBe(200);
    try {
      const changed = await reproduce(pl.body.run.id);
      expect(changed.body.matches).toBe(false);
      expect(changed.body.differences).toEqual(expect.arrayContaining(['administrativeExpenses.total', 'distributionCosts.total']));
      expect((await reproduce(bs.body.run.id)).body.matches).toBe(true);
    } finally {
      await reclassify('ADMINISTRATIVE');
    }
  });

  it('refuses a run the statement cannot take', async () => {
    const saveRun = (statement: string, body: object) =>
      call(app, 'POST', `/entities/${T.entityId}/reports/${statement}/runs`, { token, body });
    const bs = await saveRun('balance-sheet', { fromDate: '2026-12-01', toDate: '2026-12-31' });
    expect(bs.status).toBe(400);
    expect(bs.body.error).toBe('The balance sheet reports as of a date: pass periodId or accountingDate');
    expect((await saveRun('cash-flow', { periodId: T.periodId, currency: 'EUR' })).body.error)
      .toBe("The cash flow statement is only available in the entity's functional currency (USD)");
    expect((await saveRun('profit-and-loss', { periodId: T.periodId, compareTo: 'PREVIOUS_YEAR_END' })).status).toBe(400);
    expect((await saveRun('trial-balance', {})).status).toBe(400);
  });
});
