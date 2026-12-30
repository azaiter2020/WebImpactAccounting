import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildTrialBalance, type TrialBalanceRow } from './trial-balance.js';

const row = (code: string, before: [string, string], period: [string, string]): TrialBalanceRow => ({
  account_id: code, account_code: code, account_name_en: code, account_name_ar: code, account_type: 'ASSET',
  before_debit: before[0], before_credit: before[1], period_debit: period[0], period_credit: period[1],
});
const cols = (tb: ReturnType<typeof buildTrialBalance>) => tb.accounts.map((l) => [
  l.accountCode,
  ...[l.openingDebit, l.openingCredit, l.periodDebit, l.periodCredit, l.closingDebit, l.closingCredit].map((m) => Money.toString(m, 0)),
]);

describe('buildTrialBalance', () => {
  it('nets opening and closing into one column, keeps period movements gross', () => {
    const tb = buildTrialBalance([
      row('cash', ['1200', '0'], ['80', '150']),
      row('capital', ['0', '1000'], ['0', '0']),
      row('sales', ['0', '200'], ['0', '80']),
      row('rent', ['0', '0'], ['150', '0']),
    ]);
    // code, opening Dr/Cr, period Dr/Cr, closing Dr/Cr
    expect(cols(tb)).toEqual([
      ['cash', '1200', '0', '80', '150', '1130', '0'],
      ['capital', '0', '1000', '0', '0', '0', '1000'],
      ['sales', '0', '200', '0', '80', '0', '280'],
      ['rent', '0', '0', '150', '0', '150', '0'],
    ]);
    const t = tb.totals;
    expect([t.totalOpeningDebit, t.totalOpeningCredit, t.totalPeriodDebit, t.totalPeriodCredit, t.totalClosingDebit, t.totalClosingCredit]
      .map((m) => Money.toString(m, 0))).toEqual(['1200', '1200', '230', '230', '1280', '1280']);
  });

  it('nets gross history: an account debited 500 and credited 300 opens at Dr 200', () => {
    expect(cols(buildTrialBalance([row('a', ['500', '300'], ['0', '0'])]))).toEqual([['a', '200', '0', '0', '0', '200', '0']]);
  });

  it('moves an account across to the credit side when the period takes it below zero', () => {
    expect(cols(buildTrialBalance([row('a', ['100', '0'], ['0', '130'])]))).toEqual([['a', '100', '0', '0', '130', '0', '30']]);
  });

  it('keeps an account whose movements cancel out, but drops idle ones unless asked', () => {
    const rows = [row('active', ['0', '0'], ['50', '50']), row('idle', ['0', '0'], ['0', '0'])];
    expect(buildTrialBalance(rows).accounts.map((l) => l.accountCode)).toEqual(['active']);
    expect(buildTrialBalance(rows, true).accounts.map((l) => l.accountCode)).toEqual(['active', 'idle']);
  });
});

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/trial-balance', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let november: string;
  let token: string;
  let outsiderToken: string;
  let otherAccount: string;
  const accounts: Record<string, string> = {};

  // Books (posted unless noted):
  //   10 Nov  DR cash 1000 / CR capital 1000
  //   20 Nov  DR cash 200  / CR sales 200
  //    5 Dec  DR rent 150  / CR cash 150
  //   15 Dec  DR cash 80   / CR sales 80
  //   20 Dec  DR cash 999  / CR sales 999   (draft: not in the ledger)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('tbal');
    const other = await data.tenant('tbal-other');
    token = (await login(app, (await data.user('tb-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('tb-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
    const otherCoa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Other') RETURNING id`, [other.entityId]
    )).rows[0].id;
    otherAccount = (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, '1000', 'x', 'x', 'ASSET', 'DEBIT', '2026-01-01') RETURNING id`, [otherCoa]
    )).rows[0].id;

    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1
       RETURNING id`,
      [T.periodId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'TB test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal] of [
      ['1000', 'ASSET', 'DEBIT'], ['3000', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'],
      ['6000', 'EXPENSE', 'DEBIT'], ['9999', 'ASSET', 'DEBIT'],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }

    await journal('2026-11-10', november, '1000', '3000', 1000, 'POSTED');
    await journal('2026-11-20', november, '1000', '4000', 200, 'POSTED');
    await journal('2026-12-05', T.periodId, '6000', '1000', 150, 'POSTED');
    await journal('2026-12-15', T.periodId, '1000', '4000', 80, 'POSTED');
    await journal('2026-12-20', T.periodId, '1000', '4000', 999, 'DRAFT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number, status: string): Promise<string> {
    const number = `TB-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${status === 'POSTED' || status === 'REVERSED' ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr'), ($1, 2, $3, 0, $4, 'USD', 1, 'cr')`,
      [id, accounts[dr], accounts[cr], amount]
    );
    return id;
  }

  const tb = (query: string, tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance?${query}`, { token: tok });
  /** code -> [opening Dr, opening Cr, period Dr, period Cr, closing Dr, closing Cr] */
  const table = (body: { accounts: Array<{ accountCode: string; openingDebit: number; openingCredit: number; periodDebit: number; periodCredit: number; closingDebit: number; closingCredit: number }> }) => Object.fromEntries(body.accounts.map((a) => [
    a.accountCode, [a.openingDebit, a.openingCredit, a.periodDebit, a.periodCredit, a.closingDebit, a.closingCredit],
  ]));

  it('carries earlier periods into the opening balance of the selected period', async () => {
    const res = await tb(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ reportDate: '2026-12-31', fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD' });
    expect(table(res.body)).toEqual({
      1000: [1200, 0, 80, 150, 1130, 0],
      3000: [0, 1000, 0, 0, 0, 1000],
      4000: [0, 200, 0, 80, 0, 280],
      6000: [0, 0, 150, 0, 150, 0],
    });
    expect(res.body.totals).toEqual({
      totalOpeningDebit: 1200, totalOpeningCredit: 1200,
      totalPeriodDebit: 230, totalPeriodCredit: 230,
      totalClosingDebit: 1280, totalClosingCredit: 1280,
    });
  });

  it('shows a period on its own: nothing opens before the first period, later periods are left out', async () => {
    const res = await tb(`periodId=${november}`);
    expect(res.body).toMatchObject({ fromDate: '2026-11-01', toDate: '2026-11-30' });
    expect(table(res.body)).toEqual({
      1000: [0, 0, 1200, 0, 1200, 0],
      3000: [0, 0, 0, 1000, 0, 1000],
      4000: [0, 0, 0, 200, 0, 200],
    });
  });

  it('reports a date from the start of its period up to that date', async () => {
    const res = await tb('accountingDate=2026-12-10');
    expect(res.body).toMatchObject({ reportDate: '2026-12-10', fromDate: '2026-12-01', toDate: '2026-12-10' });
    expect(table(res.body)).toEqual({
      1000: [1200, 0, 0, 150, 1050, 0],
      3000: [0, 1000, 0, 0, 0, 1000],
      4000: [0, 200, 0, 0, 0, 200],
      6000: [0, 0, 150, 0, 150, 0],
    });
  });

  it('reports a period up to a date inside it', async () => {
    const res = await tb(`periodId=${T.periodId}&accountingDate=2026-12-10`);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-10' });
    expect(res.body.totals.totalClosingDebit).toBe(1200);
  });

  it('lists idle accounts only when asked', async () => {
    expect(table((await tb(`periodId=${T.periodId}`)).body)).not.toHaveProperty('9999');
    const res = await tb(`periodId=${T.periodId}&includeZeroBalances=true`);
    expect(res.status).toBe(200);
    expect(table(res.body)['9999']).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it.each([
    ['a date outside the period', () => `periodId=${T.periodId}&accountingDate=2026-11-15`, '2026-11-15 is outside the period (2026-12-01 to 2026-12-31)'],
    ['a date no period covers', () => 'accountingDate=2027-03-01', 'No fiscal period covers 2027-03-01; pass a periodId or a date inside a fiscal period'],
    ["another entity's period", () => `periodId=${randomUUID()}`, 'Period not found for this entity'],
    ['another currency', () => `periodId=${T.periodId}&currency=EUR`, "The trial balance is only available in the entity's functional currency (USD)"],
  ])('refuses %s', async (_label, query, error) => {
    const res = await tb(query());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("can't be read by another tenant", async () => {
    expect((await tb(`periodId=${T.periodId}`, outsiderToken)).status).toBe(404);
  });

  describe('drill-down to journal lines', () => {
    const lines = (code: string, query: string, tok = token, accountId = accounts[code]) =>
      call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance/accounts/${accountId}/lines?${query}`, { token: tok });
    /** [date, debit, credit, running balance] per line */
    const rows = (body: { lines: Array<{ accountingDate: string; debit: number; credit: number; runningBalance: number }> }) => body.lines.map((l) => [l.accountingDate, l.debit, l.credit, l.runningBalance]);

    it("lists an account's posted lines in the window, from its opening balance", async () => {
      const res = await lines('1000', `periodId=${T.periodId}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        account: { accountId: accounts['1000'], accountCode: '1000', accountType: 'ASSET' },
        fromDate: '2026-12-01',
        toDate: '2026-12-31',
        currency: 'USD',
        opening: { debit: 1200, credit: 0 },
        period: { debit: 80, credit: 150 },
        closing: { debit: 1130, credit: 0 },
        pagination: { limit: 200, offset: 0, total: 2, hasMore: false },
      });
      // The 20 Dec draft is not in the ledger.
      expect(rows(res.body)).toEqual([['2026-12-05', 0, 150, 1050], ['2026-12-15', 80, 0, 1130]]);
      expect(res.body.lines[0]).toMatchObject({ journalStatus: 'POSTED', source: 'MANUAL', lineNumber: 2, description: 'cr', transactionCurrency: 'USD' });
      expect(res.body.lines[0].journalNumber).toMatch(/^TB-/);
    });

    it('matches every row of the trial balance, and its lines add up to the period columns', async () => {
      for (const query of [`periodId=${T.periodId}`, `periodId=${november}`, 'accountingDate=2026-12-10']) {
        const report = (await tb(query)).body;
        for (const a of report.accounts) {
          const res = await lines(a.accountCode, query);
          expect(res.body.opening).toEqual({ debit: a.openingDebit, credit: a.openingCredit });
          expect(res.body.period).toEqual({ debit: a.periodDebit, credit: a.periodCredit });
          expect(res.body.closing).toEqual({ debit: a.closingDebit, credit: a.closingCredit });
          const sum = (k: 'debit' | 'credit') => res.body.lines.reduce((t: number, l: { debit: number; credit: number }) => t + l[k], 0);
          expect([sum('debit'), sum('credit')]).toEqual([a.periodDebit, a.periodCredit]);
          const last = res.body.lines.at(-1);
          if (last) expect(last.runningBalance).toBe(a.closingDebit - a.closingCredit);
        }
      }
    });

    it('shows a credit balance as a negative running balance', async () => {
      const res = await lines('4000', `periodId=${T.periodId}`);
      expect(res.body.opening).toEqual({ debit: 0, credit: 200 });
      expect(rows(res.body)).toEqual([['2026-12-15', 0, 80, -280]]);
    });

    it('stops at the as-of date', async () => {
      const res = await lines('1000', 'accountingDate=2026-12-10');
      expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-10', closing: { debit: 1050, credit: 0 } });
      expect(rows(res.body)).toEqual([['2026-12-05', 0, 150, 1050]]);
    });

    it('pages, keeping the running balance from the start of the window', async () => {
      const first = await lines('1000', `periodId=${T.periodId}&limit=1`);
      expect(rows(first.body)).toEqual([['2026-12-05', 0, 150, 1050]]);
      expect(first.body.pagination).toEqual({ limit: 1, offset: 0, total: 2, hasMore: true });
      const second = await lines('1000', `periodId=${T.periodId}&limit=1&offset=1`);
      expect(rows(second.body)).toEqual([['2026-12-15', 80, 0, 1130]]);
      expect(second.body.pagination).toEqual({ limit: 1, offset: 1, total: 2, hasMore: false });
      const past = await lines('1000', `periodId=${T.periodId}&offset=5`);
      expect(past.body.lines).toEqual([]);
      expect(past.body.closing).toEqual({ debit: 1130, credit: 0 });
    });

    it('shows an idle account with its opening balance and no lines', async () => {
      const res = await lines('3000', `periodId=${T.periodId}`);
      expect(res.body).toMatchObject({ opening: { debit: 0, credit: 1000 }, closing: { debit: 0, credit: 1000 }, lines: [] });
    });

    it.each([
      ['a date outside the period', () => `periodId=${T.periodId}&accountingDate=2026-11-15`, '2026-11-15 is outside the period (2026-12-01 to 2026-12-31)'],
      ["another entity's period", () => `periodId=${randomUUID()}`, 'Period not found for this entity'],
      ['another currency', () => `periodId=${T.periodId}&currency=EUR`, "The trial balance is only available in the entity's functional currency (USD)"],
    ])('refuses %s', async (_label, query, error) => {
      const res = await lines('1000', query());
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(error);
    });

    it("can't reach another entity's account, an unknown one, or another tenant's books", async () => {
      expect((await lines('1000', `periodId=${T.periodId}`, token, otherAccount)).status).toBe(404);
      expect((await lines('1000', `periodId=${T.periodId}`, token, randomUUID())).status).toBe(404);
      expect((await lines('1000', `periodId=${T.periodId}`, outsiderToken)).status).toBe(404);
    });

    // Last: it adds journals to the books.
    it('lists a reversed journal and its reversal', async () => {
      const original = await journal('2026-12-20', T.periodId, '1000', '4000', 50, 'REVERSED');
      const reversal = await journal('2026-12-21', T.periodId, '4000', '1000', 50, 'POSTED');
      const res = await lines('1000', `periodId=${T.periodId}`);
      expect(res.body.lines.map((l: { journalId: string; journalStatus: string; runningBalance: number }) => [l.journalId, l.journalStatus, l.runningBalance])).toEqual([
        [expect.any(String), 'POSTED', 1050],
        [expect.any(String), 'POSTED', 1130],
        [original, 'REVERSED', 1180],
        [reversal, 'POSTED', 1130],
      ]);
      expect(res.body.closing).toEqual({ debit: 1130, credit: 0 });
    });
  });
});
