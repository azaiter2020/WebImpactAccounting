import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildProfitAndLoss, ociClassificationFits, plClassificationFits, type ProfitAndLossRow } from './profit-and-loss.js';

const row = (code: string, type: string, debit: string, credit: string, classification: string | null = null): ProfitAndLossRow =>
  ({ account_id: code, account_code: code, account_name: code, account_type: type, pl_classification: classification, debit, credit });

const amounts = (lines: Array<{ accountCode: string; amount: Money }>) =>
  lines.map((l) => [l.accountCode, Money.toString(l.amount)]);
const str = Money.toString;

describe('buildProfitAndLoss', () => {
  it('lays out expenses by function with gross, operating and pre-tax profit', () => {
    const pl = buildProfitAndLoss([
      row('4000', 'REVENUE', '0', '1000'),                     // sales (unclassified revenue is revenue)
      row('4900', 'REVENUE', '50', '0', 'REVENUE'),            // sales returns
      row('4500', 'REVENUE', '0', '30', 'FINANCE_INCOME'),
      row('4600', 'REVENUE', '0', '40', 'OTHER_INCOME'),
      row('5000', 'EXPENSE', '400', '0', 'COST_OF_SALES'),
      row('6000', 'EXPENSE', '200', '0', 'ADMINISTRATIVE'),
      row('6100', 'EXPENSE', '60', '0', 'DISTRIBUTION'),
      row('6900', 'EXPENSE', '10', '0', 'OTHER_EXPENSES'),
      row('6300', 'EXPENSE', '20', '0'),                       // not classified yet
      row('7000', 'EXPENSE', '25', '0', 'FINANCE_COSTS'),
      row('8000', 'EXPENSE', '70', '0', 'INCOME_TAX'),
    ]);
    expect(amounts(pl.revenue.accounts)).toEqual([['4000', '1000.0000'], ['4900', '-50.0000']]);
    expect(str(pl.revenue.total)).toBe('950.0000');
    expect(str(pl.costOfSales.total)).toBe('400.0000');
    expect(str(pl.grossProfit)).toBe('550.0000');
    expect(str(pl.otherIncome.total)).toBe('40.0000');
    expect(str(pl.distributionCosts.total)).toBe('60.0000');
    expect(str(pl.administrativeExpenses.total)).toBe('200.0000');
    expect(str(pl.otherExpenses.total)).toBe('10.0000');
    expect(amounts(pl.unclassifiedExpenses.accounts)).toEqual([['6300', '20.0000']]);
    expect(str(pl.operatingProfit)).toBe('300.0000');      // 550 + 40 - 60 - 200 - 10 - 20
    expect(str(pl.financeIncome.total)).toBe('30.0000');
    expect(str(pl.financeCosts.total)).toBe('25.0000');
    expect(str(pl.profitBeforeTax)).toBe('305.0000');
    expect(str(pl.incomeTax.total)).toBe('70.0000');
    expect(str(pl.netProfit)).toBe('235.0000');
  });

  it('keeps contra amounts negative in their section', () => {
    const pl = buildProfitAndLoss([
      row('4000', 'REVENUE', '20', '820'),
      row('6300', 'EXPENSE', '0', '15', 'ADMINISTRATIVE'),     // a refund larger than the spend
    ]);
    expect(amounts(pl.revenue.accounts)).toEqual([['4000', '800.0000']]);
    expect(amounts(pl.administrativeExpenses.accounts)).toEqual([['6300', '-15.0000']]);
    expect(str(pl.netProfit)).toBe('815.0000');
  });

  it('shows a loss as negative profit', () => {
    const pl = buildProfitAndLoss([row('4000', 'REVENUE', '0', '100'), row('5000', 'EXPENSE', '130', '0', 'COST_OF_SALES')]);
    expect(str(pl.grossProfit)).toBe('-30.0000');
    expect(str(pl.netProfit)).toBe('-30.0000');
  });

  it('leaves out accounts whose movements cancel, and balance sheet accounts', () => {
    const pl = buildProfitAndLoss([
      row('1000', 'ASSET', '500', '0'),
      row('3000', 'EQUITY', '0', '500'),
      row('6200', 'EXPENSE', '25', '25'),
    ]);
    expect(pl.revenue.accounts).toEqual([]);
    expect(pl.unclassifiedExpenses.accounts).toEqual([]);
    expect(Money.isZero(pl.netProfit)).toBe(true);
  });

  it('treats a classification that does not fit the account type as none', () => {
    // The database refuses these; the builder still never loses an amount.
    const pl = buildProfitAndLoss([
      row('4000', 'REVENUE', '0', '100', 'COST_OF_SALES'),
      row('6000', 'EXPENSE', '40', '0', 'OTHER_INCOME'),
    ]);
    expect(str(pl.revenue.total)).toBe('100.0000');
    expect(str(pl.unclassifiedExpenses.total)).toBe('40.0000');
    expect(str(pl.netProfit)).toBe('60.0000');
  });

  it('adds other comprehensive income from OCI reserves, grouped by reclassification', () => {
    const oci = (code: string, debit: string, credit: string, classification: string): ProfitAndLossRow =>
      ({ ...row(code, 'EQUITY', debit, credit), oci_classification: classification });
    const pl = buildProfitAndLoss([
      row('4000', 'REVENUE', '0', '100'),
      oci('3400', '20', '300', 'NOT_RECLASSIFIED'),     // revaluation 300, less 20 deferred tax
      oci('3500', '40', '0', 'MAY_BE_RECLASSIFIED'),    // translation loss
      row('3200', 'EQUITY', '0', '50'),                 // not an OCI reserve: ignored
      { ...row('3600', 'EQUITY', '0', '70'), oci_classification: 'BOGUS' },
    ]);
    expect(amounts(pl.otherComprehensiveIncome.notReclassified.accounts)).toEqual([['3400', '280.0000']]);
    expect(amounts(pl.otherComprehensiveIncome.mayBeReclassified.accounts)).toEqual([['3500', '-40.0000']]);
    expect(str(pl.otherComprehensiveIncome.total)).toBe('240.0000');
    expect(str(pl.netProfit)).toBe('100.0000');
    expect(str(pl.totalComprehensiveIncome)).toBe('340.0000');
  });

  it('is exact: no float drift across many small amounts', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`40${i}`, 'REVENUE', '0', '0.1'));
    expect(str(buildProfitAndLoss(rows).netProfit)).toBe('1.0000');
  });
});

describe('plClassificationFits', () => {
  it.each([
    ['REVENUE', 'REVENUE', true], ['REVENUE', 'FINANCE_INCOME', true], ['REVENUE', 'COST_OF_SALES', false],
    ['EXPENSE', 'COST_OF_SALES', true], ['EXPENSE', 'INCOME_TAX', true], ['EXPENSE', 'OTHER_INCOME', false],
    ['ASSET', 'COST_OF_SALES', false], ['ASSET', null, true], ['EQUITY', 'REVENUE', false],
  ])('%s with %s: %s', (type, classification, fits) => {
    expect(plClassificationFits(type as string, classification as string | null)).toBe(fits);
  });
});

describe('ociClassificationFits', () => {
  it.each([
    ['EQUITY', 'NOT_RECLASSIFIED', true], ['EQUITY', 'MAY_BE_RECLASSIFIED', true], ['EQUITY', null, true],
    ['EQUITY', 'OTHER', false], ['REVENUE', 'NOT_RECLASSIFIED', false], ['ASSET', 'MAY_BE_RECLASSIFIED', false],
  ])('%s with %s: %s', (type, classification, fits) => {
    expect(ociClassificationFits(type as string, classification as string | null)).toBe(fits);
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

  // Books (posted unless noted), fiscal year 2026. P&L classification in brackets.
  //    5 Nov  DR cash 1000         / CR capital 1000
  //   10 Nov  DR cash 500          / CR sales 500            (sales: none, so revenue)
  //   25 Nov  DR rent 100          / CR cash 100             (rent: ADMINISTRATIVE)
  //    3 Dec  DR cash 300          / CR sales 300
  //    4 Dec  DR cost of goods 120 / CR cash 120             (COST_OF_SALES)
  //    6 Dec  DR delivery 30       / CR cash 30              (DISTRIBUTION)
  //    8 Dec  DR returns 40        / CR cash 40              (REVENUE: contra)
  //    9 Dec  DR cash 10           / CR interest income 10   (FINANCE_INCOME)
  //   12 Dec  DR rent 100          / CR cash 100
  //   14 Dec  DR interest 15       / CR cash 15              (FINANCE_COSTS)
  //   16 Dec  DR cash 20           / CR gain on disposal 20  (OTHER_INCOME)
  //   18 Dec  DR misc 5            / CR cash 5               (OTHER_EXPENSES)
  //   19 Dec  DR repairs 7         / CR cash 7               (none yet)
  //   20 Dec  DR supplies 25       / CR cash 25              (REVERSED)
  //   22 Dec  DR cash 25           / CR supplies 25          (its reversal)
  //   28 Dec  DR cash 999          / CR sales 999            (draft: not in the ledger)
  //   30 Dec  DR income tax 10     / CR cash 10              (INCOME_TAX)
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
    for (const [code, type, normal, classification] of [
      ['1000', 'ASSET', 'DEBIT', null], ['3000', 'EQUITY', 'CREDIT', null],
      ['4000', 'REVENUE', 'CREDIT', null], ['4900', 'REVENUE', 'DEBIT', 'REVENUE'],
      ['4500', 'REVENUE', 'CREDIT', 'FINANCE_INCOME'], ['4600', 'REVENUE', 'CREDIT', 'OTHER_INCOME'],
      ['5000', 'EXPENSE', 'DEBIT', 'COST_OF_SALES'], ['6000', 'EXPENSE', 'DEBIT', 'ADMINISTRATIVE'],
      ['6100', 'EXPENSE', 'DEBIT', 'DISTRIBUTION'], ['6200', 'EXPENSE', 'DEBIT', null],
      ['6300', 'EXPENSE', 'DEBIT', null], ['6900', 'EXPENSE', 'DEBIT', 'OTHER_EXPENSES'],
      ['7000', 'EXPENSE', 'DEBIT', 'FINANCE_COSTS'], ['8000', 'EXPENSE', 'DEBIT', 'INCOME_TAX'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, pl_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, classification]
      )).rows[0].id;
    }

    await journal('2026-11-05', november, '1000', '3000', 1000, 'POSTED');
    await journal('2026-11-10', november, '1000', '4000', 500, 'POSTED');
    await journal('2026-11-25', november, '6000', '1000', 100, 'POSTED');
    await journal('2026-12-03', T.periodId, '1000', '4000', 300, 'POSTED');
    await journal('2026-12-04', T.periodId, '5000', '1000', 120, 'POSTED');
    await journal('2026-12-06', T.periodId, '6100', '1000', 30, 'POSTED');
    await journal('2026-12-08', T.periodId, '4900', '1000', 40, 'POSTED');
    await journal('2026-12-09', T.periodId, '1000', '4500', 10, 'POSTED');
    await journal('2026-12-12', T.periodId, '6000', '1000', 100, 'POSTED');
    await journal('2026-12-14', T.periodId, '7000', '1000', 15, 'POSTED');
    await journal('2026-12-16', T.periodId, '1000', '4600', 20, 'POSTED');
    await journal('2026-12-18', T.periodId, '6900', '1000', 5, 'POSTED');
    await journal('2026-12-19', T.periodId, '6300', '1000', 7, 'POSTED');
    await journal('2026-12-20', T.periodId, '6200', '1000', 25, 'REVERSED');
    await journal('2026-12-22', T.periodId, '1000', '6200', 25, 'POSTED');
    await journal('2026-12-28', T.periodId, '1000', '4000', 999, 'DRAFT');
    await journal('2026-12-30', T.periodId, '8000', '1000', 10, 'POSTED');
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
  const lines = (section: { accounts: Array<{ accountCode: string; amount: number }> }) => section.accounts.map((a) => [a.accountCode, a.amount]);

  /** The statement's subtotals, in order. */
  const results = (b: Record<'revenue' | 'costOfSales', { total: number }> & Record<'grossProfit' | 'operatingProfit' | 'profitBeforeTax' | 'netProfit', number>) => [b.revenue.total, b.costOfSales.total, b.grossProfit, b.operatingProfit, b.profitBeforeTax, b.netProfit];

  it("lays out a period's statement by function", async () => {
    const res = await pl(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD' });
    const b = res.body;
    // Sales returns are negative revenue; supplies (reversed) and the draft are not there.
    expect(lines(b.revenue)).toEqual([['4000', 300], ['4900', -40]]);
    expect(lines(b.costOfSales)).toEqual([['5000', 120]]);
    expect(lines(b.otherIncome)).toEqual([['4600', 20]]);
    expect(lines(b.distributionCosts)).toEqual([['6100', 30]]);
    expect(lines(b.administrativeExpenses)).toEqual([['6000', 100]]);
    expect(lines(b.otherExpenses)).toEqual([['6900', 5]]);
    expect(lines(b.unclassifiedExpenses)).toEqual([['6300', 7]]);
    expect(lines(b.financeIncome)).toEqual([['4500', 10]]);
    expect(lines(b.financeCosts)).toEqual([['7000', 15]]);
    expect(lines(b.incomeTax)).toEqual([['8000', 10]]);
    // revenue 260, gross 140, operating 140 + 20 - 30 - 100 - 5 - 7 = 18, before tax 18 + 10 - 15 = 13, net 3
    expect(results(b)).toEqual([260, 120, 140, 18, 13, 3]);
    expect(b.revenue.accounts[0]).toEqual({ accountId: accounts['4000'], accountCode: '4000', accountName: '4000', amount: 300 });
  });

  it('reports another period on its own', async () => {
    const res = await pl(`periodId=${november}`);
    expect(res.body).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30', netProfit: 400 });
    expect(lines(res.body.revenue)).toEqual([['4000', 500]]);
    expect(lines(res.body.administrativeExpenses)).toEqual([['6000', 100]]);
    expect(results(res.body)).toEqual([500, 0, 500, 400, 400, 400]);
  });

  it('reports year to date from the fiscal year start', async () => {
    const res = await pl(`periodId=${T.periodId}&yearToDate=true`);
    expect(res.body).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-31' });
    expect(lines(res.body.revenue)).toEqual([['4000', 800], ['4900', -40]]);
    expect(lines(res.body.administrativeExpenses)).toEqual([['6000', 200]]);
    expect(results(res.body)).toEqual([760, 120, 640, 418, 413, 403]);
  });

  it('reports a date from the start of its period, or of its year', async () => {
    // 1-10 Dec: sales, cost of goods, delivery, returns, interest income.
    const ptd = await pl('accountingDate=2026-12-10');
    expect(ptd.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-10', administrativeExpenses: { accounts: [], total: 0 } });
    expect(results(ptd.body)).toEqual([260, 120, 140, 110, 120, 120]);
    const ytd = await pl('accountingDate=2026-12-10&yearToDate=true');
    expect(ytd.body).toMatchObject({ fromDate: '2026-01-01', toDate: '2026-12-10', netProfit: 520 });
  });

  it('reports a custom range across periods', async () => {
    const res = await pl('fromDate=2026-11-20&toDate=2026-12-05');
    expect(res.body).toMatchObject({ fromDate: '2026-11-20', toDate: '2026-12-05' });
    expect(lines(res.body.revenue)).toEqual([['4000', 300]]);
    expect(lines(res.body.administrativeExpenses)).toEqual([['6000', 100]]);
    expect(results(res.body)).toEqual([300, 120, 180, 80, 80, 80]);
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

  // Last: it changes an account.
  it('moves an account to its line once it is classified, without changing net profit', async () => {
    const res = await call(app, 'PATCH', `/entities/${T.entityId}/accounts/${accounts['6300']}/classification`, {
      token, body: { plClassification: 'COST_OF_SALES' },
    });
    expect(res.status).toBe(200);
    const after = (await pl(`periodId=${T.periodId}`)).body;
    expect(lines(after.costOfSales)).toEqual([['5000', 120], ['6300', 7]]);
    expect(after.unclassifiedExpenses).toEqual({ accounts: [], total: 0 });
    expect(results(after)).toEqual([260, 127, 133, 18, 13, 3]);
  });

  // Last: it adds accounts and journals.
  it('adds other comprehensive income and total comprehensive income', async () => {
    const before = (await pl(`periodId=${T.periodId}`)).body;
    expect(before.otherComprehensiveIncome).toEqual({
      notReclassified: { accounts: [], total: 0 }, mayBeReclassified: { accounts: [], total: 0 }, total: 0,
    });
    expect(before.totalComprehensiveIncome).toBe(before.netProfit);

    const coa = (await data.owner.query('SELECT chart_of_accounts_id FROM account WHERE id = $1', [accounts['1000']])).rows[0].chart_of_accounts_id;
    for (const [code, type, normal, oci] of [
      ['1500', 'ASSET', 'DEBIT', null], ['3200', 'EQUITY', 'CREDIT', null],
      ['3400', 'EQUITY', 'CREDIT', 'NOT_RECLASSIFIED'], ['3500', 'EQUITY', 'CREDIT', 'MAY_BE_RECLASSIFIED'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, oci_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, oci]
      )).rows[0].id;
    }
    await journal('2026-12-21', T.periodId, '1500', '3400', 300, 'POSTED');   // revaluation
    await journal('2026-12-23', T.periodId, '3400', '3200', 50, 'POSTED');    // realised surplus to retained: a transfer
    await journal('2026-12-24', T.periodId, '3500', '1000', 40, 'POSTED');    // translation loss

    const after = (await pl(`periodId=${T.periodId}`)).body;
    expect(after.netProfit).toBe(before.netProfit);
    expect(after.otherComprehensiveIncome).toEqual({
      notReclassified: { accounts: [{ accountId: accounts['3400'], accountCode: '3400', accountName: '3400', amount: 300 }], total: 300 },
      mayBeReclassified: { accounts: [{ accountId: accounts['3500'], accountCode: '3500', accountName: '3500', amount: -40 }], total: -40 },
      total: 260,
    });
    expect(after.totalComprehensiveIncome).toBe(before.netProfit + 260);
  });
});
