import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildClosingEntry } from './year-end-close.js';

const bal = (code: string, debit: string, credit: string) => ({ account_id: code, account_code: code, debit, credit });
/** [account, debit, credit] per line */
const lines = (entry: ReturnType<typeof buildClosingEntry>) =>
  entry.lines.map((l) => [l.accountId, Money.toString(l.debit, 0), Money.toString(l.credit, 0)]);

describe('buildClosingEntry', () => {
  it('takes each account to zero and the profit to retained earnings', () => {
    const entry = buildClosingEntry([bal('4000', '50', '650'), bal('6000', '180', '0')], 'RE', 'Close');
    expect(lines(entry)).toEqual([['4000', '600', '0'], ['6000', '0', '180'], ['RE', '0', '420']]);
    expect(Money.toString(entry.netProfit, 0)).toBe('420');
    expect(entry.accountsClosed).toBe(2);
    expect(entry.lines[0]!.description).toBe('Close: close 4000');
    expect(entry.lines[2]!.description).toBe('Close: profit to retained earnings');
  });

  it('debits retained earnings with a loss', () => {
    const entry = buildClosingEntry([bal('4000', '0', '100'), bal('6000', '130', '0')], 'RE', 'Close');
    expect(lines(entry)).toEqual([['4000', '100', '0'], ['6000', '0', '130'], ['RE', '30', '0']]);
    expect(entry.lines[2]!.description).toBe('Close: loss to retained earnings');
  });

  it('skips accounts already at zero, and has no retained earnings line when the result is zero', () => {
    const entry = buildClosingEntry([bal('4000', '0', '100'), bal('6000', '100', '0'), bal('6100', '10', '10')], 'RE', 'Close');
    expect(lines(entry)).toEqual([['4000', '100', '0'], ['6000', '0', '100']]);
    expect(Money.isZero(entry.netProfit)).toBe(true);
  });

  it('has nothing to do when every account is at zero', () => {
    expect(buildClosingEntry([bal('4000', '600', '600')], 'RE', 'Close').lines).toEqual([]);
  });

  it('balances', () => {
    const entry = buildClosingEntry([bal('4000', '0.3', '1000.1'), bal('6000', '333.3333', '0'), bal('6100', '0', '12.5')], 'RE', 'Close');
    expect(Money.eq(Money.sum(entry.lines.map((l) => l.debit)), Money.sum(entry.lines.map((l) => l.credit)))).toBe(true);
  });
});

describe.skipIf(!integrationEnabled)('POST /entities/:entityId/fiscal-years/:fiscalYearId/close', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let accountantToken: string;
  let outsiderToken: string;
  let fy2026: string;
  let fy2027: string;
  let november: string;
  let january: string;
  let draft: string;
  let firstClose: string;
  const accounts: Record<string, string> = {};

  // FY2026 books (posted unless noted):
  //    1 Nov  DR cash 1000     / CR capital 1000
  //   10 Nov  DR cash 400      / CR sales 400
  //   20 Nov  DR rent 100      / CR cash 100
  //    5 Dec  DR cash 200      / CR sales 200
  //    8 Dec  DR rent 80       / CR cash 80
  //    9 Dec  DR utilities 10  / CR cash 10, refunded on 10 Dec (utilities at zero)
  //   15 Dec  DR cash 999      / CR sales 999   (draft: blocks the close until cancelled)
  // FY2026 profit: 600 - 180 = 420.
  // FY2027:  10 Jan  DR cash 50 / CR sales 50
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('yec');
    const other = await data.tenant('yec-other');
    token = (await login(app, (await data.user('yec-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    accountantToken = (await login(app, (await data.user('yec-acct', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('yec-out', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    fy2026 = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       VALUES ($1, 11, '2026-11-01', '2026-11-30', 'OPEN') RETURNING id`, [fy2026]
    )).rows[0].id;
    fy2027 = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date)
       VALUES ($1, 'FY2027', 2027, '2027-01-01', '2027-12-31') RETURNING id`, [T.entityId]
    )).rows[0].id;
    january = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       VALUES ($1, 1, '2027-01-01', '2027-01-31', 'OPEN') RETURNING id`, [fy2027]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Close test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal, cashFlow] of [
      ['1000', 'ASSET', 'DEBIT', 'CASH'], ['3000', 'EQUITY', 'CREDIT', 'FINANCING'], ['3200', 'EQUITY', 'CREDIT', null],
      ['4000', 'REVENUE', 'CREDIT', null], ['6000', 'EXPENSE', 'DEBIT', null], ['6100', 'EXPENSE', 'DEBIT', null],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, cash_flow_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, cashFlow]
      )).rows[0].id;
    }

    await journal('2026-11-01', november, '1000', '3000', 1000);
    await journal('2026-11-10', november, '1000', '4000', 400);
    await journal('2026-11-20', november, '6000', '1000', 100);
    await journal('2026-12-05', T.periodId, '1000', '4000', 200);
    await journal('2026-12-08', T.periodId, '6000', '1000', 80);
    await journal('2026-12-09', T.periodId, '6100', '1000', 10);
    await journal('2026-12-10', T.periodId, '1000', '6100', 10);
    draft = await journal('2026-12-15', T.periodId, '1000', '4000', 999, 'DRAFT');
    await journal('2027-01-10', january, '1000', '4000', 50);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number, status = 'POSTED'): Promise<string> {
    const number = `YT-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${status === 'POSTED' ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1), ($1, 2, $3, 0, $4, 'USD', 1)`,
      [id, accounts[dr], accounts[cr], amount]
    );
    return id;
  }

  const close = (body: object = { retainedEarningsAccountId: accounts['3200'] }, tok = token, year = fy2026) =>
    call(app, 'POST', `/entities/${T.entityId}/fiscal-years/${year}/close`, { token: tok, body });
  const report = async (name: string, query: string) =>
    (await call(app, 'GET', `/entities/${T.entityId}/reports/${name}?${query}`, { token })).body;
  /** account code -> [debit, credit] of a closing journal */
  const closingLines = async (journalId: string) => Object.fromEntries((await data.owner.query(
    `SELECT a.code, jl.debit_func::float AS debit, jl.credit_func::float AS credit
     FROM journal_line jl JOIN account a ON a.id = jl.account_id WHERE jl.journal_id = $1`, [journalId]
  )).rows.map((r) => [r.code, [r.debit, r.credit]]));

  it('refuses while a journal of the year is not posted or cancelled', async () => {
    const res = await close();
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('1 journal(s) dated in FY2026 are not posted or cancelled yet');
    await data.owner.query(`UPDATE journal_header SET status = 'CANCELLED' WHERE id = $1`, [draft]);
  });

  it('refuses a retained earnings account that is not equity', async () => {
    for (const id of [accounts['4000'], accounts['1000'], randomUUID()]) {
      const res = await close({ retainedEarningsAccountId: id });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('The retained earnings account must be an equity account of this entity');
    }
  });

  it('refuses when the period containing the year end is closed', async () => {
    await data.owner.query(`UPDATE period SET state = 'CLOSED' WHERE id = $1`, [T.periodId]);
    try {
      const res = await close();
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('The period containing 2026-12-31 is CLOSED; reopen it to close the year');
    } finally {
      await data.owner.query(`UPDATE period SET state = 'OPEN' WHERE id = $1`, [T.periodId]);
    }
  });

  it("needs period-close permission, and can't reach another tenant's or an unknown year", async () => {
    expect((await close(undefined, accountantToken)).status).toBe(403);
    expect((await close(undefined, outsiderToken)).status).toBe(404);
    const unknown = await close(undefined, token, randomUUID());
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('Fiscal year not found');
  });

  it("closes the year's revenue and expenses into retained earnings with one posted journal", async () => {
    const res = await close();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ journalNumber: 'YEC-2026', fiscalYear: 2026, accountingDate: '2026-12-31', netProfit: 420, accountsClosed: 2 });
    firstClose = res.body.journalId;

    // Sales and rent are closed; utilities, already at zero, are not touched.
    expect(await closingLines(firstClose)).toEqual({ 4000: [600, 0], 6000: [0, 180], 3200: [0, 420] });
    const header = (await data.owner.query(
      `SELECT status, source, accounting_date::text AS date, period_id, posted_at IS NOT NULL AS posted, description FROM journal_header WHERE id = $1`,
      [firstClose]
    )).rows[0];
    expect(header).toEqual({ status: 'POSTED', source: 'YEAR_END_CLOSE', date: '2026-12-31', period_id: T.periodId, posted: true, description: 'Year-end close FY2026' });
  });

  it('leaves a post-closing balance sheet and trial balance', async () => {
    const bs = await report('balance-sheet', 'accountingDate=2026-12-31');
    expect(bs.equity).toEqual({
      accounts: [{ accountCode: '3000', accountName: '3000', amount: 1000 }, { accountCode: '3200', accountName: '3200', amount: 420 }],
      currentEarnings: 0,
      total: 1420,
    });
    expect(bs.balanced).toBe(true);

    const tb = await report('trial-balance', 'accountingDate=2026-12-31');
    const closing = Object.fromEntries(tb.accounts.map((a: { accountCode: string; closingDebit: number; closingCredit: number }) => [a.accountCode, [a.closingDebit, a.closingCredit]]));
    expect(closing).toMatchObject({ 4000: [0, 0], 6000: [0, 0], 3200: [0, 420] });
    expect(tb.totals.totalClosingDebit).toBe(tb.totals.totalClosingCredit);
  });

  it("keeps the year's profit in the P&L and the cash flow statement", async () => {
    expect((await report('profit-and-loss', `periodId=${T.periodId}&yearToDate=true`)).netProfit).toBe(420);
    expect((await report('profit-and-loss', `periodId=${T.periodId}`)).netProfit).toBe(120);
    const cf = await report('cash-flow', `periodId=${T.periodId}&yearToDate=true`);
    expect(cf).toMatchObject({ operating: { netProfit: 420, total: 420 }, unclassified: { accounts: [] }, netChange: 1420, closingCash: 1420, balanced: true });
  });

  it('shows the close as a transfer from unclosed earnings to retained earnings', async () => {
    const soce = await report('changes-in-equity', `periodId=${T.periodId}&yearToDate=true`);
    const table = Object.fromEntries(soce.components.map((c: { name: string; opening: number; profit: number; contributions: number; distributions: number; transfers: number; closing: number }) =>
      [c.name, [c.opening, c.profit, c.contributions, c.distributions, c.transfers, c.closing]]));
    expect(table).toEqual({
      3000: [0, 0, 1000, 0, 0, 1000],
      3200: [0, 0, 0, 0, 420, 420],
      'Unclosed earnings': [0, 420, 0, 0, -420, 0],
    });
    expect(soce.total).toMatchObject({ profit: 420, transfers: 0, closing: 1420 });
  });

  it('has nothing to close a second time', async () => {
    const res = await close();
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Nothing to close: every revenue and expense account of FY2026 is at zero');
  });

  it('refuses to reverse a closing journal', async () => {
    const res = await call(app, 'POST', `/journals/${firstClose}/reverse`, {
      token, body: { reversalDate: '2026-12-31', reversalReason: 'undo' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("A year-end closing journal can't be reversed; post the adjustment and close the year again");
  });

  it('closes only what is left after a late adjustment', async () => {
    await journal('2026-12-31', T.periodId, '6000', '1000', 20);
    const res = await close();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ journalNumber: 'YEC-2026-2', netProfit: -20, accountsClosed: 1 });
    expect(await closingLines(res.body.journalId)).toEqual({ 6000: [0, 20], 3200: [20, 0] });

    expect((await report('profit-and-loss', `periodId=${T.periodId}&yearToDate=true`)).netProfit).toBe(400);
    const bs = await report('balance-sheet', 'accountingDate=2026-12-31');
    expect(bs.equity).toMatchObject({ currentEarnings: 0, total: 1400 });
    expect(bs.equity.accounts[1]).toMatchObject({ accountCode: '3200', amount: 400 });
  });

  it('starts the next year with the profit in retained earnings and nothing unclosed', async () => {
    const soce = await report('changes-in-equity', `periodId=${january}`);
    const table = Object.fromEntries(soce.components.map((c: { name: string; opening: number; profit: number; contributions: number; distributions: number; transfers: number; closing: number }) =>
      [c.name, [c.opening, c.profit, c.contributions, c.distributions, c.transfers, c.closing]]));
    expect(table).toEqual({
      3000: [1000, 0, 0, 0, 0, 1000],
      3200: [400, 0, 0, 0, 0, 400],
      'Unclosed earnings': [0, 50, 0, 0, 0, 50],
    });
    const tb = await report('trial-balance', `periodId=${january}`);
    const sales = tb.accounts.find((a: { accountCode: string }) => a.accountCode === '4000');
    expect([sales.openingDebit, sales.openingCredit, sales.periodCredit, sales.closingCredit]).toEqual([0, 0, 50, 50]);
  });
});
