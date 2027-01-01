import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, asNumbers, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  addEquityLayoutComparison, addLayoutComparison, buildEquityLayout, buildLayoutStatement, cashReconciliation, layoutStatementBody,
  validateLayout, type EquityComponentBody, type StatementLayoutLine,
} from './statement-layout.js';

const accountsLine = (code: string, balance: 'DEBIT' | 'CREDIT', ranges: Array<[string, string]>, extra: Partial<StatementLayoutLine> = {}): StatementLayoutLine =>
  ({ code, label: code, kind: 'ACCOUNTS', balance, accountRanges: ranges.map(([from, to]) => ({ from, to })), ...extra });
const total = (code: string, ...terms: Array<[string, 1 | -1]>): StatementLayoutLine =>
  ({ code, label: code, kind: 'TOTAL', formula: terms.map(([line, sign]) => ({ line, sign })) });
const heading = (code: string): StatementLayoutLine => ({ code, label: code, kind: 'HEADING' });

// The shapes of the response rows these tests read.
type StatementAccount = { accountCode: string; accountId: string; amount: number };
type StatementLine = { code: string; amount: number; accounts?: StatementAccount[] };
type LayoutRow = { code: string; version: number; scope: string };
type EquityComponent = { accountCode: string };
type RunRow = { layoutCode: string };

describe('validateLayout', () => {
  it('accepts a sound layout', () => {
    expect(validateLayout([heading('H'), accountsLine('A', 'DEBIT', [['1000', '1999']]), total('T', ['A', 1])], new Set(), 'BALANCE_SHEET')).toEqual([]);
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
    ], new Set(['known']), 'PROFIT_AND_LOSS');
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
    expect(validateLayout(lines, new Set(), 'BALANCE_SHEET')).toEqual(['Totals refer to each other in a loop: T1 -> T3 -> T2 -> T1']);
  });

  it('holds each statement to its own kinds of line', () => {
    const cashLine = (code: string, cash?: 'OPENING' | 'CLOSING'): StatementLayoutLine => ({ code, label: code, kind: 'CASH_BALANCE', ...(cash ? { cash } : {}) });
    expect(validateLayout([
      accountsLine('A', 'DEBIT', [['1', '2']]), cashLine('O', 'OPENING'), cashLine('C'),
      { code: 'E', label: 'E', kind: 'ACCOUNTS', unclosedEarnings: true },
      { code: 'X', label: 'X', kind: 'HEADING', cash: 'CLOSING' },
    ], new Set(), 'CASH_FLOW')).toEqual([
      'Line A shows the cash effect of its accounts (credit - debit); leave balance out',
      'Line C needs cash (OPENING or CLOSING)',
      'Line E: only a changes in equity column of accounts takes unclosedEarnings',
      'Line X: only a CASH_BALANCE line takes cash',
    ]);
    expect(validateLayout([cashLine('O', 'OPENING')], new Set(), 'BALANCE_SHEET'))
      .toEqual(['Line O: CASH_BALANCE lines belong on a cash flow layout']);
    expect(validateLayout([
      heading('H'),
      accountsLine('A', 'CREDIT', [['3000', '3999']]),
      { code: 'E1', label: 'E1', kind: 'ACCOUNTS', unclosedEarnings: true },
      { code: 'E2', label: 'E2', kind: 'ACCOUNTS', unclosedEarnings: true },
    ], new Set(), 'CHANGES_IN_EQUITY')).toEqual([
      'Changes in equity lines are columns, so heading H has no place',
      'Column A shows equity movements (credit - debit); leave balance out',
      'Unclosed earnings can go in one column only, not E1 and E2',
    ]);
    // A template runs on every entity's chart: code ranges only.
    expect(validateLayout([accountsLine('A', 'DEBIT', [], { accountIds: ['x'] })], null, 'BALANCE_SHEET'))
      .toEqual(['Line A: a template applies to every entity, so it picks accounts by code range, not by id']);
    // A column of unclosed earnings alone needs no accounts.
    expect(validateLayout([{ code: 'E', label: 'E', kind: 'ACCOUNTS', unclosedEarnings: true }], new Set(), 'CHANGES_IN_EQUITY')).toEqual([]);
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
    const merged = asNumbers(addLayoutComparison(now, then)) as ReturnType<typeof addLayoutComparison<typeof now>>;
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

describe('cash flow layouts', () => {
  const bal = (id: string, code: string, net: number) => ({ accountId: id, accountCode: code, accountName: code, net });
  const cash = { accounts: [{ accountId: 'bank', accountCode: '1010', accountName: '1010', opening: 100, closing: 130 }, { accountId: 'till', accountCode: '1000', accountName: '1000', opening: 0, closing: 0 }] };
  const layout: StatementLayoutLine[] = [
    { code: 'P', label: 'P', kind: 'ACCOUNTS', accountRanges: [{ from: '4000', to: '6999' }] },
    { code: 'INV', label: 'INV', kind: 'ACCOUNTS', accountRanges: [{ from: '1500', to: '1599' }] },
    total('NET', ['P', 1], ['INV', 1]),
    { code: 'O', label: 'O', kind: 'CASH_BALANCE', cash: 'OPENING' },
    { code: 'C', label: 'C', kind: 'CASH_BALANCE', cash: 'CLOSING', showAccounts: false },
  ];
  // Sales 80 and rent 20 (net profit 60), equipment bought for 40, a loan of 10 that no line takes.
  const balances = [bal('s', '4000', -80), bal('r', '6000', 20), bal('e', '1500', 40), bal('l', '2500', -10)];

  it('shows the cash effect of movements and the cash at each end', () => {
    const s = buildLayoutStatement(layout, balances, cash);
    expect(Object.fromEntries(s.lines.map((l) => [l.code, Money.toNumber(l.amount!)]))).toEqual({ P: 60, INV: -40, NET: 20, O: 100, C: 130 });
    expect(s.lines.find((l) => l.code === 'O')!.accounts!.map((a) => a.accountCode)).toEqual(['1010']);
    expect(s.lines.find((l) => l.code === 'C')).not.toHaveProperty('accounts');
    expect(s.unmappedAccounts.map((u) => u.accountCode)).toEqual(['2500']);
  });

  it('checks every non-cash movement against the change in cash', () => {
    const r = cashReconciliation(balances, cash);
    expect([r.opening, r.netChange, r.closing, r.difference].map((m) => Money.toNumber(m))).toEqual([100, 30, 130, 0]);
    expect(r.balanced).toBe(true);
    expect(cashReconciliation(balances.slice(1), cash).balanced).toBe(false);
  });
});

describe('changes in equity layouts', () => {
  // Movements as the statements carry them: exact decimal strings (G-14).
  const m = (opening: number, profit: number, contributions: number) => {
    const s = (x: number) => x.toFixed(4);
    return {
      opening: s(opening), profit: s(profit), otherComprehensiveIncome: s(0), comprehensiveIncome: s(profit), contributions: s(contributions),
      distributions: s(0), transfers: s(0), closing: s(opening + profit + contributions),
    };
  };
  const component = (id: string | null, code: string | null, name: string, movements: ReturnType<typeof m>): EquityComponentBody =>
    ({ accountId: id, accountCode: code, name, ...movements });
  const components = [
    component('cap', '3000', 'Capital', m(1000, 0, 500)),
    component('prem', '3050', 'Premium', m(0, 0, 50)),
    component('res', '3200', 'Reserve', m(20, 0, 0)),
    component(null, null, 'Unclosed earnings', m(300, 100, 0)),
    component('idle', '3900', 'Idle', m(0, 0, 0)),
  ];
  const layout: StatementLayoutLine[] = [
    { code: 'SC', label: 'Share capital', kind: 'ACCOUNTS', accountRanges: [{ from: '3000', to: '3099' }] },
    { code: 'RE', label: 'Retained earnings', kind: 'ACCOUNTS', unclosedEarnings: true, showAccounts: false },
    total('TOT', ['SC', 1], ['RE', 1]),
  ];

  it('groups components into columns and lists those no column takes', () => {
    const s = buildEquityLayout(layout, components);
    const [sc, re, tot] = asNumbers(s.columns) as typeof s.columns;
    expect(sc).toMatchObject({ code: 'SC', kind: 'ACCOUNTS', opening: 1000, contributions: 550, closing: 1550 });
    expect(sc!.components!.map((c) => c.name)).toEqual(['Capital', 'Premium']);
    expect(re).toMatchObject({ opening: 300, profit: 100, closing: 400 });
    expect(re).not.toHaveProperty('components');
    expect(tot).toMatchObject({ kind: 'TOTAL', opening: 1300, profit: 100, contributions: 550, closing: 1950 });
    expect(s.unmappedComponents.map((c) => c.name)).toEqual(['Reserve']);
    expect(s.complete).toBe(false);
  });

  it('compares each column movement by movement', () => {
    const now = buildEquityLayout(layout, components);
    const then = buildEquityLayout(layout, [component('cap', '3000', 'Capital', m(0, 0, 1000))]);
    const [sc, re] = asNumbers(addEquityLayoutComparison(now, then).columns) as ReturnType<typeof addEquityLayoutComparison<typeof now>>['columns'];
    expect(sc).toMatchObject({ comparative: { opening: 0, contributions: 1000, closing: 1000 }, variance: { contributions: { amount: -450, percent: -45 }, opening: { amount: 1000, percent: null } } });
    expect(sc!.components![1]).toMatchObject({ name: 'Premium', comparative: { contributions: 0 }, variance: { contributions: { amount: 50, percent: null } } });
    expect(re).toMatchObject({ comparative: { closing: 0 }, variance: { closing: { amount: 400, percent: null } } });
  });
});

describe.skipIf(!integrationEnabled)('statement layouts', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let clerkToken: string;
  let executiveToken: string;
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
    executiveToken = (await login(app, (await data.user('layout-exec', { tenant: T, role: 'executive' })).email)).accessToken;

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
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, cash_flow_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, code === '1000' ? 'CASH' : null]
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
  const amounts = (lines: StatementLine[]) => Object.fromEntries(lines.map((l) => [l.code, l.amount]));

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
    const ppe = res.body.lines.find((l: StatementLine) => l.code === 'PPE');
    expect(ppe.accounts.map((a: StatementAccount) => [a.accountCode, a.amount, a.accountId])).toEqual([['1500', 600, accounts['1500']], ['1590', -50, accounts['1590']]]);
    expect(res.body.lines.find((l: StatementLine) => l.code === 'ERN')).not.toHaveProperty('accounts');
    expect(res.body.lines.find((l: StatementLine) => l.code === 'CASH')).toMatchObject({ label: 'Cash', level: 1, kind: 'ACCOUNTS' });
  });

  it('compares a layout statement with an earlier date', async () => {
    const res = await run('BS-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(res.status).toBe(200);
    expect(res.body.comparative.reportDate).toBe('2026-11-30');
    expect(amounts(res.body.comparative.lines)).toMatchObject({ CASH: 1300, PPE: 0, TA: 1300, ERN: 300, CHECK: 0 });
    expect(res.body.lines.find((l: StatementLine) => l.code === 'CASH')).toMatchObject({ amount: 1080, comparativeAmount: 1300, variance: -220, variancePercent: -16.92 });
    expect(res.body.lines.find((l: StatementLine) => l.code === 'PPE').accounts[1]).toMatchObject({ accountCode: '1590', comparativeAmount: 0, variance: -50 });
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
    expect(res.body.lines.find((l: StatementLine) => l.code === 'PROFIT')).toMatchObject({ variance: 0, variancePercent: 0 });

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

    expect((await run('PL-MGMT', `periodId=${T.periodId}&version=9`)).status).toBe(404);
    expect((await run('NOPE', `periodId=${T.periodId}`)).status).toBe(404);
  });

  it('lists the latest version of each layout, or every version of one', async () => {
    const all = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts`, { token: clerkToken });
    expect(all.status).toBe(200);
    expect(all.body.layouts.map((l: LayoutRow) => [l.code, l.version])).toEqual([['BS-MGMT', 1], ['PL-MGMT', 2]]);
    const pl = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?code=PL-MGMT`, { token });
    expect(pl.body.layouts.map((l: LayoutRow) => l.version)).toEqual([2, 1]);
    const onlyBs = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?statement=BALANCE_SHEET`, { token });
    expect(onlyBs.body.layouts.map((l: LayoutRow) => l.code)).toEqual(['BS-MGMT']);

    const one = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts/${pl.body.layouts[1].id}`, { token });
    expect(one.status).toBe(200);
    expect(one.body.lines.map((l: StatementLine) => l.code)).toEqual(['SALES', 'OPEX', 'DEP', 'PROFIT']);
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
  it('runs a cash flow layout: the cash effect of movements, reconciled to the cash accounts', async () => {
    const saved = await save({
      code: 'CF-MGMT', statement: 'CASH_FLOW', name: 'Management cash flow', lines: [
        { code: 'PROFIT', label: 'Profit', kind: 'ACCOUNTS', showAccounts: false, accountRanges: [{ from: '4000', to: '6999' }] },
        { code: 'DEPADD', label: 'Depreciation added back', kind: 'ACCOUNTS', accountIds: [accounts['1590']] },
        { code: 'WC', label: 'Working capital', kind: 'ACCOUNTS', accountRanges: [{ from: '2000', to: '2999' }] },
        { code: 'OPS', label: 'Operating', kind: 'TOTAL', formula: [{ line: 'PROFIT', sign: 1 }, { line: 'DEPADD', sign: 1 }, { line: 'WC', sign: 1 }] },
        // Holds the cash account 1000 too, which never counts as a flow.
        { code: 'INV', label: 'Investing', kind: 'ACCOUNTS', accountRanges: [{ from: '1000', to: '1599' }] },
        { code: 'FIN', label: 'Financing', kind: 'ACCOUNTS', accountRanges: [{ from: '3000', to: '3999' }] },
        { code: 'NET', label: 'Net change', kind: 'TOTAL', formula: [{ line: 'OPS', sign: 1 }, { line: 'INV', sign: 1 }, { line: 'FIN', sign: 1 }] },
        { code: 'OPEN', label: 'Cash at start', kind: 'CASH_BALANCE', cash: 'OPENING' },
        { code: 'CLOSE', label: 'Cash at end', kind: 'CASH_BALANCE', cash: 'CLOSING' },
        { code: 'CHECK', label: 'Check', kind: 'TOTAL', formula: [{ line: 'NET', sign: 1 }, { line: 'OPEN', sign: 1 }, { line: 'CLOSE', sign: -1 }] },
      ],
    });
    expect(saved.status).toBe(201);

    const res = await run('CF-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(res.status).toBe(200);
    // December: profit 500 - 150 - 50; depreciation back 50; payables 30; equipment -600.
    expect(amounts(res.body.lines)).toEqual({
      PROFIT: 300, DEPADD: 50, WC: 30, OPS: 380, INV: -600, FIN: 0, NET: -220, OPEN: 1300, CLOSE: 1080, CHECK: 0,
    });
    expect(res.body.lines.find((l: StatementLine) => l.code === 'INV').accounts.map((a: StatementAccount) => a.accountCode)).toEqual(['1500']);
    expect(res.body.lines.find((l: StatementLine) => l.code === 'CLOSE').accounts).toEqual([
      expect.objectContaining({ accountCode: '1000', amount: 1080, comparativeAmount: 1300, variance: -220 }),
    ]);
    expect(res.body).toMatchObject({ complete: true, cash: { opening: 1300, netChange: -220, closing: 1080, difference: 0, balanced: true } });
    // November: capital 1000 in, sales 300.
    expect(amounts(res.body.comparative.lines)).toMatchObject({ PROFIT: 300, FIN: 1000, NET: 1300, OPEN: 0, CLOSE: 1300, CHECK: 0 });
    expect(res.body.lines.find((l: StatementLine) => l.code === 'NET')).toMatchObject({ comparativeAmount: 1300, variance: -1520, variancePercent: -116.92 });
  });

  it('runs a changes in equity layout: columns of components, unclosed earnings in one', async () => {
    const saved = await save({
      code: 'SOCE-MGMT', statement: 'CHANGES_IN_EQUITY', name: 'Equity', lines: [
        { code: 'CAP', label: 'Share capital', kind: 'ACCOUNTS', accountRanges: [{ from: '3000', to: '3099' }] },
        { code: 'RE', label: 'Retained earnings', kind: 'ACCOUNTS', unclosedEarnings: true, accountRanges: [{ from: '3100', to: '3199' }] },
        { code: 'TOT', label: 'Total equity', kind: 'TOTAL', formula: [{ line: 'CAP', sign: 1 }, { line: 'RE', sign: 1 }] },
      ],
    });
    expect(saved.status).toBe(201);

    const res = await run('SOCE-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ layout: { statement: 'CHANGES_IN_EQUITY', version: 1 }, fromDate: '2026-12-01', toDate: '2026-12-31', complete: true, unmappedComponents: [] });
    const [cap, re, tot] = res.body.columns;
    expect(cap).toMatchObject({ code: 'CAP', opening: 1000, contributions: 0, closing: 1000, comparative: { opening: 0, contributions: 1000, closing: 1000 } });
    expect(cap.variance.contributions).toEqual({ amount: -1000, percent: -100 });
    expect(cap.components.map((c: EquityComponent) => c.accountCode)).toEqual(['3000']);
    // December's profit: 500 - 150 - 50.
    expect(re).toMatchObject({ opening: 300, profit: 300, closing: 600 });
    expect(re.components).toEqual([expect.objectContaining({ accountId: null, name: 'Unclosed earnings', closing: 600 })]);
    expect(tot).toMatchObject({ kind: 'TOTAL', opening: 1300, closing: 1600, variance: { closing: { amount: 300, percent: 23.08 } } });
    expect(tot).not.toHaveProperty('components');
    expect(res.body.total).toMatchObject({ opening: 1300, closing: 1600 });
    expect(res.body.comparative.columns[2]).toMatchObject({ opening: 0, closing: 1300 });
  });

  it('refuses lines a statement cannot take', async () => {
    const cf = await save({ code: 'CF-BAD', statement: 'CASH_FLOW', name: 'Bad', lines: [
      { code: 'A', label: 'A', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '1', to: '9' }] },
    ] });
    expect(cf.status).toBe(400);
    expect(cf.body.problems).toEqual(['Line A shows the cash effect of its accounts (credit - debit); leave balance out']);
    const soce = await save({ code: 'SOCE-BAD', statement: 'CHANGES_IN_EQUITY', name: 'Bad', lines: [{ code: 'H', label: 'H', kind: 'HEADING' }] });
    expect(soce.body.problems).toEqual(['Changes in equity lines are columns, so heading H has no place']);
  });
  it('runs a tenant template on every entity, unless the entity has its own layout of that code', async () => {
    // A second entity of the tenant: cash 70 from sales in December.
    const sister = (await data.owner.query(
      `INSERT INTO legal_entity (tenant_id, name, legal_name, base_currency) VALUES ($1, 'Sister', 'Sister', 'USD') RETURNING id`, [T.tenantId]
    )).rows[0].id;
    const sisterYear = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2026', 2026, '2026-01-01', '2026-12-31') RETURNING id`, [sister]
    )).rows[0].id;
    const sisterPeriod = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 12, '2026-12-01', '2026-12-31', 'OPEN') RETURNING id`, [sisterYear]
    )).rows[0].id;
    const sisterCoa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Sister') RETURNING id`, [sister])).rows[0].id;
    const sisterAccounts: Record<string, string> = {};
    for (const [code, type, normal] of [['1000', 'ASSET', 'DEBIT'], ['4000', 'REVENUE', 'CREDIT']]) {
      sisterAccounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [sisterCoa, code, type, normal]
      )).rows[0].id;
    }
    const jid = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, 'SIS-1', 'MANUAL', '2026-12-10', '2026-12-10', $3, 'USD', 1, 'USD', 'SIS-1', $4, 'POSTED', NOW()) RETURNING id`,
      [T.tenantId, sister, sisterPeriod, randomUUID()]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, 70, 0, 'USD', 1), ($1, 2, $3, 0, 70, 'USD', 1)`,
      [jid, sisterAccounts['1000'], sisterAccounts['4000']]
    );

    const saveTemplate = (body: object, as = token) => call(app, 'POST', '/statement-layout-templates', { token: as, body });
    const template = (cashTo: string) => ({
      code: 'BS-GROUP', statement: 'BALANCE_SHEET', name: 'Group balance sheet', lines: [
        { code: 'CASH', label: 'Cash', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '1000', to: cashTo }] },
        { code: 'ERN', label: 'Earnings', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '6999' }] },
        { code: 'CHECK', label: 'Check', kind: 'TOTAL', formula: [{ line: 'CASH', sign: 1 }, { line: 'ERN', sign: -1 }] },
      ],
    });

    const v1 = await saveTemplate(template('1099'));
    expect(v1.status).toBe(201);
    expect(v1.body).toMatchObject({ scope: 'TENANT', code: 'BS-GROUP', version: 1 });

    const sisterRun = await call(app, 'GET', `/entities/${sister}/reports/statement-layouts/BS-GROUP?accountingDate=2026-12-31`, { token });
    expect(sisterRun.status).toBe(200);
    expect(sisterRun.body.layout).toMatchObject({ id: v1.body.id, scope: 'TENANT', version: 1 });
    expect(amounts(sisterRun.body.lines)).toEqual({ CASH: 70, ERN: 70, CHECK: 0 });
    // The same template on the first entity, whose cash is 1080.
    const mainRun = await run('BS-GROUP', 'accountingDate=2026-12-31');
    expect(mainRun.body.layout.scope).toBe('TENANT');
    expect(amounts(mainRun.body.lines)).toMatchObject({ CASH: 1080 });
    expect(mainRun.body.complete).toBe(false);

    // The first entity's own layout of the code takes the template's place there only.
    const own = await save({ ...template('1999'), name: 'Our balance sheet' });
    expect(own.body).toMatchObject({ scope: 'ENTITY', version: 1 });
    expect((await run('BS-GROUP', 'accountingDate=2026-12-31')).body.layout).toMatchObject({ id: own.body.id, scope: 'ENTITY' });
    expect((await call(app, 'GET', `/entities/${sister}/reports/statement-layouts/BS-GROUP?accountingDate=2026-12-31`, { token })).body.layout.scope).toBe('TENANT');

    // Templates version on their own; an old version still runs.
    const v2 = await saveTemplate(template('1999'));
    expect(v2.body).toMatchObject({ scope: 'TENANT', version: 2 });
    expect((await call(app, 'GET', `/entities/${sister}/reports/statement-layouts/BS-GROUP?accountingDate=2026-12-31&version=1`, { token })).body.layout.id).toBe(v1.body.id);

    const templates = await call(app, 'GET', '/statement-layout-templates', { token: clerkToken });
    expect(templates.body.layouts.map((l: LayoutRow) => [l.code, l.version, l.scope])).toEqual([['BS-GROUP', 2, 'TENANT']]);
    expect((await call(app, 'GET', '/statement-layout-templates?code=BS-GROUP', { token })).body.layouts.map((l: LayoutRow) => l.version)).toEqual([2, 1]);
    // What each entity can run: its own layouts, and the templates it has none of its own for.
    const sisterList = await call(app, 'GET', `/entities/${sister}/statement-layouts`, { token });
    expect(sisterList.body.layouts.map((l: LayoutRow) => [l.code, l.version, l.scope])).toEqual([['BS-GROUP', 2, 'TENANT']]);
    expect((await call(app, 'GET', `/entities/${sister}/statement-layouts?code=BS-GROUP`, { token })).body.layouts.map((l: LayoutRow) => l.version)).toEqual([2, 1]);
    const mainList = await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?code=BS-GROUP`, { token });
    expect(mainList.body.layouts.map((l: LayoutRow) => [l.version, l.scope])).toEqual([[1, 'ENTITY']]);

    const read = await call(app, 'GET', `/statement-layout-templates/${v2.body.id}`, { token });
    expect(read.body).toMatchObject({ scope: 'TENANT', version: 2, lines: [expect.objectContaining({ code: 'CASH' }), expect.anything(), expect.anything()] });
    expect((await call(app, 'GET', `/entities/${sister}/statement-layouts/${v2.body.id}`, { token })).status).toBe(200);
    expect((await call(app, 'GET', `/statement-layout-templates/${own.body.id}`, { token })).status).toBe(404);
    expect((await call(app, 'GET', `/entities/${sister}/statement-layouts/${own.body.id}`, { token })).status).toBe(404);
  });

  it('keeps templates to code ranges, a code to one statement, and template saving to account managers', async () => {
    const byId = await call(app, 'POST', '/statement-layout-templates', { token, body: {
      code: 'T-IDS', statement: 'PROFIT_AND_LOSS', name: 'Ids', lines: [
        { code: 'A', label: 'A', kind: 'ACCOUNTS', balance: 'CREDIT', accountIds: [accounts['4000']] },
      ],
    } });
    expect(byId.status).toBe(400);
    expect(byId.body.problems).toEqual(['Line A: a template applies to every entity, so it picks accounts by code range, not by id']);

    // PL-MGMT is an entity P&L layout, BS-GROUP a balance sheet template.
    const asTemplate = await call(app, 'POST', '/statement-layout-templates', { token, body: { ...balanceSheet, code: 'PL-MGMT' } });
    expect(asTemplate.body.error).toBe('Layout PL-MGMT is a PROFIT_AND_LOSS layout; its versions cannot change statement');
    const asEntity = await save({
      ...profitAndLoss([{ code: 'S', label: 'S', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '4999' }] }]),
      code: 'BS-GROUP',
    });
    expect(asEntity.body.error).toBe('Layout BS-GROUP is a BALANCE_SHEET layout; its versions cannot change statement');

    const clerk = await call(app, 'POST', '/statement-layout-templates', { token: clerkToken, body: { ...balanceSheet, code: 'CLERK-T' } });
    expect(clerk.status).toBe(403);
  });
  it('runs the latest version in force on the report date, the comparison on the same version', async () => {
    const sales = { code: 'SALES', label: 'Sales', kind: 'ACCOUNTS', balance: 'CREDIT', accountRanges: [{ from: '4000', to: '4999' }] };
    const opex = { code: 'OPEX', label: 'Costs', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '6000', to: '6999' }] };
    const dated = (effectiveFrom: string | null, effectiveTo: string | null, lines: object[]) =>
      save({ code: 'PL-DATED', statement: 'PROFIT_AND_LOSS', name: 'Dated', effectiveFrom, effectiveTo, lines });

    const v1 = await dated(null, '2026-11-30', [sales]);
    expect(v1.body).toMatchObject({ version: 1, effectiveFrom: null, effectiveTo: '2026-11-30' });
    expect((await dated('2026-12-01', null, [sales, opex])).body).toMatchObject({ version: 2, effectiveFrom: '2026-12-01', effectiveTo: null });
    expect((await dated('2027-01-01', null, [sales])).body.version).toBe(3);

    const nov = await run('PL-DATED', `periodId=${november}`);
    expect(nov.body.layout).toMatchObject({ version: 1, effectiveTo: '2026-11-30' });
    expect(nov.body.lines.map((l: StatementLine) => l.code)).toEqual(['SALES']);

    // December is on version 2; so is its comparison with November.
    const dec = await run('PL-DATED', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(dec.body.layout.version).toBe(2);
    expect(amounts(dec.body.comparative.lines)).toEqual({ SALES: 300, OPEX: 0 });

    // A window takes the version in force on its last day.
    expect((await run('PL-DATED', 'fromDate=2026-12-15&toDate=2027-01-15')).body.layout.version).toBe(3);
    // A version asked for runs whatever its dates.
    expect((await run('PL-DATED', `periodId=${T.periodId}&version=1`)).body.layout.version).toBe(1);

    await save({ code: 'PL-LATER', statement: 'PROFIT_AND_LOSS', name: 'Later', effectiveFrom: '2027-01-01', lines: [sales] });
    const none = await run('PL-LATER', `periodId=${T.periodId}`);
    expect(none.status).toBe(404);
    expect(none.body.error).toBe('No version of layout PL-LATER is in force on 2026-12-31');
  });

  it("switches from a template to the entity's own layout on the date it takes effect", async () => {
    const lines = [{ code: 'CASH', label: 'Cash', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '1000', to: '1099' }] }];
    const template = await call(app, 'POST', '/statement-layout-templates', { token, body: { code: 'BS-SWITCH', statement: 'BALANCE_SHEET', name: 'Group', lines } });
    expect(template.status).toBe(201);
    const own = await save({ code: 'BS-SWITCH', statement: 'BALANCE_SHEET', name: 'Ours', effectiveFrom: '2026-12-01', lines });

    expect((await run('BS-SWITCH', 'accountingDate=2026-11-30')).body.layout).toMatchObject({ id: template.body.id, scope: 'TENANT' });
    expect((await run('BS-SWITCH', 'accountingDate=2026-12-31')).body.layout).toMatchObject({ id: own.body.id, scope: 'ENTITY', effectiveFrom: '2026-12-01' });
  });

  it('refuses an effective end before its start', async () => {
    const res = await save({ ...balanceSheet, code: 'BS-BACKWARDS', effectiveFrom: '2026-12-31', effectiveTo: '2026-01-01' });
    expect(res.status).toBe(400);
    expect(res.body.problems).toEqual(['effectiveTo 2026-01-01 is before effectiveFrom 2026-12-31']);
  });
  it('copies a template into the entity’s own layout, to adapt it', async () => {
    const lines = [
      { code: 'CASH', label: 'Cash', labelAr: 'النقد', kind: 'ACCOUNTS', balance: 'DEBIT', accountRanges: [{ from: '1000', to: '1099' }] },
      { code: 'TOT', label: 'Total', kind: 'TOTAL', formula: [{ line: 'CASH', sign: 1 }] },
    ];
    const template = await call(app, 'POST', '/statement-layout-templates', { token, body: {
      code: 'BS-COPY', statement: 'BALANCE_SHEET', name: 'Group', nameAr: 'المجموعة', framework: 'IFRS', effectiveFrom: '2026-01-01', lines,
    } });
    expect(template.status).toBe(201);
    const copy = (body: object, as = token) => call(app, 'POST', `/entities/${T.entityId}/statement-layouts/from-template`, { token: as, body });

    const copied = await copy({ templateId: template.body.id });
    expect(copied.status).toBe(201);
    expect(copied.body).toMatchObject({
      scope: 'ENTITY', code: 'BS-COPY', version: 1, statement: 'BALANCE_SHEET', name: 'Group', nameAr: 'المجموعة', framework: 'IFRS',
      effectiveFrom: '2026-01-01', effectiveTo: null, copiedFromTemplateId: template.body.id,
    });
    expect(copied.body.lines).toEqual(template.body.lines);
    // The copy takes the template's place for this entity.
    expect((await run('BS-COPY', 'accountingDate=2026-12-31')).body.layout).toMatchObject({ id: copied.body.id, scope: 'ENTITY' });

    // Adapting it: the next version can pick accounts by id.
    const adapted = await save({
      code: 'BS-COPY', statement: 'BALANCE_SHEET', name: 'Ours', lines: [
        { code: 'CASH', label: 'Cash', kind: 'ACCOUNTS', balance: 'DEBIT', accountIds: [accounts['1000']] },
      ],
    });
    expect(adapted.body).toMatchObject({ version: 2, copiedFromTemplateId: null });

    // Under another code, with other names and dates.
    const renamed = await copy({ templateId: template.body.id, code: 'BS-COPY-2', name: 'Adapted', nameAr: null, effectiveFrom: null });
    expect(renamed.body).toMatchObject({ code: 'BS-COPY-2', version: 1, name: 'Adapted', nameAr: null, effectiveFrom: null, copiedFromTemplateId: template.body.id });
  });

  it('copies only templates of the tenant, into a code of the same statement, for account managers', async () => {
    const own = (await call(app, 'GET', `/entities/${T.entityId}/statement-layouts?code=BS-MGMT`, { token })).body.layouts[0];
    const copy = (body: object, as = token) => call(app, 'POST', `/entities/${T.entityId}/statement-layouts/from-template`, { token: as, body });
    expect((await copy({ templateId: own.id })).status).toBe(404);
    expect((await copy({ templateId: randomUUID() })).body.error).toBe('Statement layout template not found');

    const template = (await call(app, 'GET', '/statement-layout-templates?code=BS-COPY', { token })).body.layouts[0];
    const clash = await copy({ templateId: template.id, code: 'PL-MGMT' });
    expect(clash.status).toBe(400);
    expect(clash.body.error).toBe('Layout PL-MGMT is a PROFIT_AND_LOSS layout; its versions cannot change statement');
    expect((await copy({ templateId: template.id, code: 'CLERK-COPY' }, clerkToken)).status).toBe(403);
  });
  // Last: it posts a journal into December, which later tests would see.
  it('saves a run with its layout version and dates, and reproduces it', async () => {
    const saveRun = (code: string, body: object, as = clerkToken) =>
      call(app, 'POST', `/entities/${T.entityId}/reports/statement-layouts/${code}/runs`, { token: as, body });

    const saved = await saveRun('BS-MGMT', { periodId: T.periodId, compareTo: 'PREVIOUS_PERIOD' });
    expect(saved.status).toBe(201);
    const bs = await run('BS-MGMT', `periodId=${T.periodId}&compareTo=PREVIOUS_PERIOD`);
    expect(saved.body.report).toEqual(bs.body);
    expect(saved.body.run).toMatchObject({
      layoutId: bs.body.layout.id, layoutCode: 'BS-MGMT', layoutVersion: 1, layoutScope: 'ENTITY', statement: 'BALANCE_SHEET', currency: 'USD',
      parameters: {
        requested: { periodId: T.periodId, compareTo: 'PREVIOUS_PERIOD' },
        window: { toDate: '2026-12-31' },
        comparison: { toDate: '2026-11-30' },
      },
    });
    expect(saved.body.run.outputHash).toMatch(/^[0-9a-f]{64}$/);

    const pl = await saveRun('PL-DATED', { fromDate: '2026-12-01', toDate: '2026-12-31' });
    expect(pl.body.run).toMatchObject({ layoutVersion: 2, parameters: { window: { fromDate: '2026-12-01', toDate: '2026-12-31' }, comparison: null } });
    const equity = await saveRun('SOCE-MGMT', { periodId: T.periodId, compareTo: 'PREVIOUS_PERIOD' });
    expect(equity.body.run.parameters.comparison).toEqual({ fromDate: '2026-11-01', toDate: '2026-11-30' });

    const list = await call(app, 'GET', `/entities/${T.entityId}/statement-runs`, { token: executiveToken });
    expect(list.status).toBe(200);
    expect(list.body.runs.map((r: RunRow) => r.layoutCode).sort()).toEqual(['BS-MGMT', 'PL-DATED', 'SOCE-MGMT']);
    expect(list.body.runs[0]).not.toHaveProperty('report');
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-runs?code=PL-DATED`, { token })).body.runs).toHaveLength(1);

    const read = await call(app, 'GET', `/entities/${T.entityId}/statement-runs/${saved.body.run.id}`, { token: executiveToken });
    expect(read.body).toEqual(saved.body);

    const reproduce = (id: string) => call(app, 'POST', `/entities/${T.entityId}/statement-runs/${id}/reproduce`, { token: executiveToken });
    const same = await reproduce(saved.body.run.id);
    expect(same.body).toMatchObject({ matches: true, differences: [], outputHash: saved.body.run.outputHash });
    expect((await reproduce(equity.body.run.id)).body.matches).toBe(true);

    // A sale of 25 posted into December afterwards: the saved run keeps what it showed, reproducing it shows what changed.
    await journal('2026-12-15', T.periodId, '1000', '4000', 25);
    const changed = await reproduce(saved.body.run.id);
    expect(changed.body.matches).toBe(false);
    expect(changed.body.differences).toEqual(expect.arrayContaining([
      'lines[1].accounts[0].amount', 'lines[1].amount', 'lines[1].variance', 'lines[3].amount', 'lines[7].amount',
    ]));
    expect(changed.body.differences.every((d: string) => !d.startsWith('comparative'))).toBe(true);
    expect(changed.body.report.lines[1].amount).toBe(1105);
    const kept = await call(app, 'GET', `/entities/${T.entityId}/statement-runs/${saved.body.run.id}`, { token });
    expect(kept.body.report.lines[1].amount).toBe(1080);

    await expect(data.owner.query(`UPDATE statement_run SET currency = 'EUR' WHERE id = $1`, [saved.body.run.id]))
      .rejects.toThrow('saved statement runs cannot be changed');
  });

  it('saves runs for those who may run reports, and finds runs of the entity only', async () => {
    const res = await call(app, 'POST', `/entities/${T.entityId}/reports/statement-layouts/BS-MGMT/runs`, { token: executiveToken, body: {} });
    expect(res.status).toBe(403);
    const missing = await call(app, 'POST', `/entities/${T.entityId}/reports/statement-layouts/NOPE/runs`, { token, body: {} });
    expect(missing.status).toBe(404);
    expect((await call(app, 'GET', `/entities/${T.entityId}/statement-runs/${randomUUID()}`, { token })).status).toBe(404);
    expect((await call(app, 'POST', `/entities/${T.entityId}/statement-runs/${randomUUID()}/reproduce`, { token })).status).toBe(404);
  });
});
