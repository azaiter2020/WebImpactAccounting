import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  addLayoutComparison, buildLayoutStatement, layoutStatementBody, validateLayout, type StatementLayoutLine,
} from './statement-layout.js';

const accountsLine = (code: string, balance: 'DEBIT' | 'CREDIT', ranges: Array<[string, string]>, extra: Partial<StatementLayoutLine> = {}): StatementLayoutLine =>
  ({ code, label: code, kind: 'ACCOUNTS', balance, accountRanges: ranges.map(([from, to]) => ({ from, to })), ...extra });
const total = (code: string, ...terms: Array<[string, 1 | -1]>): StatementLayoutLine =>
  ({ code, label: code, kind: 'TOTAL', formula: terms.map(([line, sign]) => ({ line, sign })) });
const heading = (code: string): StatementLayoutLine => ({ code, label: code, kind: 'HEADING' });

describe('validateLayout', () => {
  it('accepts a sound layout', () => {
    expect(validateLayout([heading('H'), accountsLine('A', 'DEBIT', [['1000', '1999']]), total('T', ['A', 1])], new Set())).toEqual([]);
  });

  it('lists every problem', () => {
    const problems = validateLayout([
      heading('H'),
      { code: 'A', label: 'A', kind: 'ACCOUNTS', accountRanges: [{ from: '2000', to: '1000' }] },
      { code: 'A', label: 'again', kind: 'HEADING', balance: 'DEBIT' },
      { code: 'B', label: 'B', kind: 'ACCOUNTS', balance: 'CREDIT' },
      accountsLine('C', 'DEBIT', [], { accountIds: ['known', 'stranger'] }),
      accountsLine('D', 'DEBIT', [], { accountIds: ['known'] }),
      total('T', ['H', 1], ['Z', -1]),
      { code: 'U', label: 'U', kind: 'TOTAL' },
    ], new Set(['known']));
    expect(problems).toEqual([
      'Line code A is used twice',
      'Line A needs a balance side (DEBIT or CREDIT)',
      'Line A: range 2000 to 1000 ends before it starts',
      'Heading A cannot have accounts, a balance side or a formula',
      'Line B needs accountRanges or accountIds',
      'Line C: account stranger is not in this entity\'s chart of accounts',
      'Account known is on lines C and D',
      'Total T refers to heading H, which has no amount',
      'Total T refers to Z, which is not a line of this layout',
      'Total U needs a formula',
    ]);
  });

  it('refuses totals that refer to each other in a loop', () => {
    const lines = [accountsLine('A', 'DEBIT', [['1', '2']]), total('T1', ['A', 1], ['T3', 1]), total('T2', ['T1', 1]), total('T3', ['T2', -1])];
    expect(validateLayout(lines, new Set())).toEqual(['Totals refer to each other in a loop: T1 -> T3 -> T2 -> T1']);
  });
});

describe('buildLayoutStatement', () => {
  const bal = (id: string, code: string, net: number) => ({ accountId: id, accountCode: code, accountName: `Account ${code}`, net });
  const layout = [
    heading('ASSETS'),
    accountsLine('CASH', 'DEBIT', [['1000', '1099']]),
    // The contra account 1590 sits in the range and shows as negative.
    accountsLine('PPE', 'DEBIT', [['1500', '1599']]),
    total('TA', ['CASH', 1], ['PPE', 1]),
    accountsLine('EQUITY', 'CREDIT', [['3000', '3999']]),
    // 4000-6999 would also hold 6100, but it is picked by id for DEP.
    accountsLine('EARNINGS', 'CREDIT', [['4000', '6999']], { showAccounts: false }),
    accountsLine('DEP', 'CREDIT', [], { accountIds: ['dep'] }),
    total('CHECK', ['TA', 1], ['EQUITY', -1], ['EARNINGS', -1], ['DEP', -1]),
  ];

  it('places each balance on its line, on the line\'s side, and adds up the totals', () => {
    const s = buildLayoutStatement(layout, [
      bal('cash', '1000', 1080), bal('ppe', '1500', 600), bal('acc', '1590', -50), bal('cap', '3000', -1000),
      bal('sales', '4000', -800), bal('rent', '6000', 150), bal('dep', '6100', 50), bal('zero', '9999', 0),
    ]);
    const amounts = Object.fromEntries(s.lines.map((l) => [l.code, l.amount === null ? null : Money.toNumber(l.amount)]));
    expect(amounts).toEqual({ ASSETS: null, CASH: 1080, PPE: 550, TA: 1630, EQUITY: 1000, EARNINGS: 650, DEP: -50, CHECK: 30 });
    expect(s.lines.find((l) => l.code === 'PPE')!.accounts!.map((a) => [a.accountCode, Money.toNumber(a.amount)])).toEqual([['1500', 600], ['1590', -50]]);
    expect(s.lines.find((l) => l.code === 'EARNINGS')).not.toHaveProperty('accounts');
    expect(s.lines.find((l) => l.code === 'TA')).not.toHaveProperty('accounts');
    expect(s.complete).toBe(true);
  });

  it('reports the accounts with a balance that no line picks up', () => {
    const s = buildLayoutStatement(layout, [bal('cash', '1000', 10), bal('loan', '2000', -10)]);
    expect(s.complete).toBe(false);
    expect(s.unmappedAccounts.map((u) => [u.accountCode, Money.toNumber(u.balance)])).toEqual([['2000', -10]]);
  });

  it('adds the comparison and variance columns to lines and their accounts', () => {
    const now = { reportDate: 'now', ...layoutStatementBody(buildLayoutStatement(layout, [bal('cash', '1000', 150), bal('cap', '3000', -100)])) };
    const then = layoutStatementBody(buildLayoutStatement(layout, [bal('cash', '1000', 100), bal('ppe', '1500', 20)]));
    const merged = addLayoutComparison(now, then);
    expect(merged.reportDate).toBe('now');
    const line = (code: string) => merged.lines.find((l) => l.code === code)!;
    expect(line('ASSETS')).not.toHaveProperty('variance');
    expect(line('CASH')).toMatchObject({ amount: 150, comparativeAmount: 100, variance: 50, variancePercent: 50 });
    expect(line('TA')).toMatchObject({ amount: 150, comparativeAmount: 120, variance: 30, variancePercent: 25 });
    expect(line('EQUITY')).toMatchObject({ amount: 100, comparativeAmount: 0, variance: 100, variancePercent: null });
    // An account only in the comparison is listed with a zero amount.
    expect(line('PPE').accounts).toEqual([{ accountId: 'ppe', accountCode: '1500', accountName: 'Account 1500', amount: 0, comparativeAmount: 20, variance: -20, variancePercent: -100 }]);
  });
});

describe.skipIf(!integrationEnabled)('statement layouts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerkToken: string;
  let november: string;
  const accounts: Record<string, string> = {};

  // FY2026:
  //    5 Nov  DR cash 1000 / CR capital 1000
  //   10 Nov  DR cash 300  / CR sales 300
  //    1 Dec  DR equipment 600 / CR cash 600
  //    5 Dec  DR cash 500  / CR sales 500
  //    8 Dec  DR rent 120  / CR cash 120
  //   20 Dec  DR rent 30   / CR payables 30
  //   31 Dec  DR depreciation 50 / CR accumulated depreciation 50
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('layouts');
    token = (await login(app, (await data.user('layout-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    clerkToken = (await login(app, (await data.user('layout-clerk', { tenant: T, role: 'general_accountant' })).email)).accessToken;

    const fy2026 = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`, [fy2026]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Layout test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [
      ['1000', 'ASSET', 'DEBIT'], ['1500', 'ASSET', 'DEBIT'], ['1590', 'ASSET', 'CREDIT'], ['2000', 'LIABILITY', 'CREDIT'],
      ['3000', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT'], ['6100', 'EXPENSE', 'DEBIT'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }

    await journal('2026-11-05', november, '1000', '3000', 1000);
    await journal('2026-11-10', november, '1000', '4000', 300);
    await journal('2026-12-01', T.periodId, '1500', '1000', 600);
    await journal('2026-12-05', T.periodId, '1000', '4000', 500);
    await journal('2026-12-08', T.periodId, '6000', '1000', 120);
    await journal('2026-12-20', T.periodId, '6000', '2000', 30);
    await journal('2026-12-31', T.periodId, '6100', '1590', 50);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number) {
    const number = `LY-${randomUUID().slice(0, 8)}`;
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

  const save = (body: object, as = token) => call(app, 'POST', `/entities/${T.entityId}/statement-layouts`, { token: as, body });
  const run = (code: string, query: string) => call(app, 'GET', `/entities/${T.entityId}/reports/statement-layouts/${code}?${query}`, { token });
  const amounts = (lines: any[]) => Object.fromEntries(lines.map((l) => [l.code, l.amount]));

  const balanceSheet = {
    code: 'BS-MGMT',
    statement: 'BALANCE_SHEET',
    name: 'Management balance sheet',
    nameAr: 'الميزانية',
    framework: 'IFRS',
    lines: [
      { code: 'ASSETS', label: 'Assets', kind: 'HEADING' },
      { code: 'CASH', label: 'Cash', kind: 'ACCOUNTS', balance: 'DEBIT', level: 1, accountRanges: [{ from: '1000', to: '1099' }] },
      { code: 'PPE', label: 'Equipment, net', kind: 'ACCOUNTS', balance: 'DEBIT', level: 1, accountRanges: [{ from: '1500', to: '1599' }] },
      { code: 'TA', label: 'Total assets', kind: 'TOTAL', formula: [{ line: 'CASH', sign: 1 }, { line: 'PPE', sign: 1 }] },
      { code: 'LE', label: 'Liabilities and equity', kind: 'HEADING' },
      { code: 'PAY', label: 'Payables', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '2000', to: '2999' }] },
      { code: 'EQ', label: 'Capital', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '3000', to: '3999' }] },
      { code: 'ERN', label: 'Earnings', kind: 'ACCOUNTS', balance: 'CREDIT', showAccounts: false, accountRanges: [{ from: '4000', to: '6999' }] },
      { code: 'TLE', label: 'Total liabilities and equity', kind: 'TOTAL', formula: [{ line: 'PAY', sign: 1 }, { line: 'EQ', sign: 1 }, { line: 'ERN', sign: 1 }] },
      { code: 'CHECK', label: 'Difference', kind: 'TOTAL', formula: [{ line: 'TA', sign: 1 }, { line: 'TLE', sign: -1 }] },
    ],
  };
  const profitAndLoss = (lines: object[]) => ({ code: 'PL-MGMT', statement: 'PROFIT_AND_LOSS', name: 'Management P&L', lines });

  it('saves a layout as version 1 and runs the balance sheet on it', async () => {
    const saved = await save(balanceSheet);
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ code: 'BS-MGMT', version: 1, statement: 'BALANCE_SHEET', nameAr: 'الميزانية', framework: 'IFRS' });
    expect(saved.body.lines).toHaveLength(10);

    const res = await run('BS-MGMT', `periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      layout: { id: saved.body.id, code: 'BS-MGMT', version: 1, statement: 'BALANCE_SHEET' },
      currency: 'USD', reportDate: '2026-12-31', complete: true, unmappedAccounts: [],
    });
    // Cash 1000 + 300 - 600 + 500 - 120; equipment 600 less 50 depreciated; earnings 800 - 150 - 50.
    expect(amounts(res.body.lines)).toEqual({
      ASSETS: null, CASH: 1080, PPE: 550, TA: 1630, LE: null, PAY: 30, EQ: 1000, ERN: 600, TLE: 1630, CHECK: 0,
    });
    const ppe = res.body.lines.find((l: any) => l.code === 'PPE');
    expect(ppe.accounts.map((a: any) => [a.accountCode, a.amount, a.accountId])).toEqual([['1500', 600, accounts['1500']], ['1590', -50, accounts['1590']]]);
    expect(res.body.lines.find((l: any) => l.code === 'ERN')).not.toHaveProperty('accounts');
    expect(res.body.lines.find((l: any) => l.code === 'CASH')).toMatchObject({ label: 'Cash', level: 1, kind: 'ACCOUNTS' });
  });

  it('compares a layout statement with an earlier date', async () => {
    const res = await run('BS-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(res.status).toBe(200);
    expect(res.body.comparative.reportDate).toBe('2026-11-30');
    expect(amounts(res.body.comparative.lines)).toMatchObject({ CASH: 1300, PPE: 0, TA: 1300, ERN: 300, CHECK: 0 });
    expect(res.body.lines.find((l: any) => l.code === 'CASH')).toMatchObject({ amount: 1080, comparativeAmount: 1300, variance: -220, variancePercent: -16.92 });
    expect(res.body.lines.find((l: any) => l.code === 'PPE').accounts[1]).toMatchObject({ accountCode: '1590', comparativeAmount: 0, variance: -50 });
  });

  it('runs a P&L layout over a window, an account picked by id going to its own line', async () => {
    const v1 = await save(profitAndLoss([
      { code: 'SALES', label: 'Sales', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '4999' }] },
      { code: 'OPEX', label: 'Operating costs', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '6000', to: '6999' }] },
      { code: 'DEP', label: 'Depreciation', kind: 'ACCOUNTS', balance: 'DEBIT', accountIds: [accounts['6100']] },
      { code: 'PROFIT', label: 'Profit', kind: 'TOTAL', formula: [{ line: 'SALES', sign: 1 }, { line: 'OPEX', sign: -1 }, { line: 'DEP', sign: -1 }] },
    ]));
    expect(v1.status).toBe(201);

    const res = await run('PL-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', complete: true });
    expect(amounts(res.body.lines)).toEqual({ SALES: 500, OPEX: 150, DEP: 50, PROFIT: 300 });
    expect(amounts(res.body.comparative.lines)).toEqual({ SALES: 300, OPEX: 0, DEP: 0, PROFIT: 300 });
    expect(res.body.lines.find((l: any) => l.code === 'PROFIT')).toMatchObject({ variance: 0, variancePercent: 0 });

    const ytd = await run('PL-MGMT', `periodId=${T.periodId}&yearToDate=true`);
    expect(ytd.body).toMatchObject({ fromDate: '2026-01-01' });
    expect(amounts(ytd.body.lines)).toMatchObject({ SALES: 800, PROFIT: 600 });
  });

  it('saves a new version under the same code and still runs the old one', async () => {
    // Version 2 leaves depreciation off: the statement says it is incomplete.
    const v2 = await save(profitAndLoss([
      { code: 'SALES', label: 'Sales', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '4999' }] },
      { code: 'OPEX', label: 'Operating costs', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '6000', to: '6099' }] },
    ]));
    expect(v2.body).toMatchObject({ code: 'PL-MGMT', version: 2 });

    const latest = await run('PL-MGMT', `periodId=${T.periodId}`);
    expect(latest.body.layout.version).toBe(2);
    expect(latest.body.complete).toBe(false);
    expect(latest.body.unmappedAccounts).toEqual([{ accountId: accounts['6100'], accountCode: '6100', accountName: '6100', balance: 50 }]);

    const v1 = await run('PL-MGMT', `periodId=${T.periodId}&version=1`);
    expect(v1.body.layout.version).toBe(1);
    expect(amounts(v1.body.lines)).toMatchObject({ DEP: 50 });

    expect((await run('PL-MGMT', 'version=9')).status).toBe(404);
    expect((await run('NOPE', '')).status).toBe(404);
  });

  it('lists the latest version of each layout, or every version of one', async () => {
    const all = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts`, { token: clerkToken });
    expect(all.status).toBe(200);
    expect(all.body.layouts.map((l: any) => [l.code, l.version])).toEqual([['BS-MGMT', 1], ['PL-MGMT', 2]]);
    const pl = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?code=PL-MGMT`, { token });
    expect(pl.body.layouts.map((l: any) => l.version)).toEqual([2, 1]);
    const onlyBs = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?statement=BALANCE_SHEET`, { token });
    expect(onlyBs.body.layouts.map((l: any) => l.code)).toEqual(['BS-MGMT']);

    const one = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts/${pl.body.layouts[1].id}`, { token });
    expect(one.status).toBe(200);
    expect(one.body.lines.map((l: any) => l.code)).toEqual(['SALES', 'OPEX', 'DEP', 'PROFIT']);
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-layouts/${randomUUID()}`, { token })).status).toBe(404);
  });

  it('refuses an unsound layout, listing its problems', async () => {
    const res = await save(profitAndLoss([
      { code: 'A', label: 'A', kind: 'ACCOUNTS', accountIds: [randomUUID()] },
      { code: 'T', label: 'T', kind: 'TOTAL', formula: [{ line: 'T', sign: 1 }, { line: 'A', sign: 1 }] },
    ]));
    expect(res.status).toBe(400);
    expect(res.body.problems).toEqual([
      'Line A needs a balance side (DEBIT or CREDIT)',
      expect.stringMatching(/^Line A: account .* is not in this entity's chart of accounts$/),
    ]);
    expect(res.body.error).toMatch(/^The layout has 2 problems: /);

    const loop = await save(profitAndLoss([{ code: 'T', label: 'T', kind: 'TOTAL', formula: [{ line: 'T', sign: 1 }] }]));
    expect(loop.body.problems).toEqual(['Totals refer to each other in a loop: T -> T']);
  });

  it('keeps a code on one statement', async () => {
    const res = await save({ ...balanceSheet, code: 'PL-MGMT' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Layout PL-MGMT is a PROFIT_AND_LOSS layout; its versions cannot change statement');
  });

  it('takes each statement\'s own date options', async () => {
    const res = await run('BS-MGMT', 'fromDate=2026-12-01&toDate=2026-12-31');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('A balance sheet layout reports as of a date: pass periodId or accountingDate');
    expect((await run('PL-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_YEAR_END`)).status).toBe(400);
    expect((await run('BS-MGMT', 'accountingDate=2026-12-31&currency=EUR')).status).toBe(400);
  });

  it('lets only account managers save layouts, and never change a saved version', async () => {
    expect((await save({ ...balanceSheet, code: 'CLERK' }, clerkToken)).status).toBe(403);
    await expect(data.owner.query(`UPDATE statement_layout SET name = 'changed' WHERE code = 'BS-MGMT'`))
      .rejects.toThrow('statement layout versions cannot be changed; save a new version instead');
  });
});
