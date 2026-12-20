import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { GENERAL_LEDGER_MAX_LINES } from './general-ledger-routes.js';

/** Replies as callReadingAmounts reads them: amounts as numbers. */
type Pair = { debit: number; credit: number };
type Line = { accountingDate: string; debit: number; credit: number; runningBalance: number };
type LedgerAccount = { accountCode: string; opening: Pair; period: Pair; closing: Pair; lines: Line[] };
type Ledger = { accounts: LedgerAccount[] };
type TbAccount = { accountCode: string; openingDebit: number; openingCredit: number; periodDebit: number; periodCredit: number; closingDebit: number; closingCredit: number };

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/general-ledger', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let november: string;
  let token: string;
  let outsiderToken: string;
  let branch: string;
  const accounts: Record<string, string> = {};

  // Books (posted unless noted):
  //   10 Nov  DR cash 1000 / CR capital 1000
  //   20 Nov  DR cash 200  / CR sales 200
  //    5 Dec  DR rent 150  / CR cash 150   (tagged with the branch)
  //   15 Dec  DR cash 80   / CR sales 80
  //   20 Dec  DR cash 999  / CR sales 999   (draft: not in the ledger)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('gl');
    const other = await data.tenant('gl-other');
    token = (await login(app, (await data.user('gl-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('gl-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1
       RETURNING id`,
      [T.periodId]
    )).rows[0].id;
    branch = (await data.owner.query(
      `INSERT INTO branch (legal_entity_id, name, name_ar) VALUES ($1, 'GL branch', 'فرع') RETURNING id`,
      [T.entityId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'GL test') RETURNING id`, [T.entityId]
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
    await journal('2026-12-05', T.periodId, '6000', '1000', 150, 'POSTED', branch);
    await journal('2026-12-15', T.periodId, '1000', '4000', 80, 'POSTED');
    await journal('2026-12-20', T.periodId, '1000', '4000', 999, 'DRAFT');
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number, status: string, branchId: string | null = null): Promise<string> {
    const number = `GL-${randomUUID().slice(0, 8)}`;
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${status === 'POSTED' ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description, branch_id)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1, 'dr', $5), ($1, 2, $3, 0, $4, 'USD', 1, 'cr', $5)`,
      [id, accounts[dr], accounts[cr], amount, branchId]
    );
    return id;
  }

  const gl = (query: string, tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/general-ledger?${query}`, { token: tok });
  const tb = (query: string) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/trial-balance?${query}`, { token });
  /** code -> [[date, debit, credit, running balance], ...] */
  const ledger = (body: Ledger) => Object.fromEntries(body.accounts.map((a) => [
    a.accountCode, a.lines.map((l) => [l.accountingDate, l.debit, l.credit, l.runningBalance]),
  ]));

  it("lists each account's posted lines in the window, running on from its opening balance", async () => {
    const res = await gl(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', fromAccount: null, toAccount: null, lineCount: 4 });
    // The idle account 9999 is left out; capital has an opening balance and no lines.
    expect(ledger(res.body)).toEqual({
      1000: [['2026-12-05', 0, 150, 1050], ['2026-12-15', 80, 0, 1130]],
      3000: [],
      4000: [['2026-12-15', 0, 80, -280]],
      6000: [['2026-12-05', 150, 0, 150]],
    });
    const cash = (res.body as Ledger).accounts.find((a) => a.accountCode === '1000')!;
    expect(cash).toMatchObject({ opening: { debit: 1200, credit: 0 }, period: { debit: 80, credit: 150 }, closing: { debit: 1130, credit: 0 } });
    expect(cash.lines[0]).toMatchObject({ journalStatus: 'POSTED', source: 'MANUAL', lineNumber: 2, description: 'cr', transactionCurrency: 'USD' });
    expect(res.body.totals).toEqual({ opening: { debit: 1200, credit: 1200 }, period: { debit: 230, credit: 230 }, closing: { debit: 1280, credit: 1280 } });
  });

  it('agrees with the trial balance on every account, and the lines add up to the period columns', async () => {
    for (const query of [`periodId=${T.periodId}`, `periodId=${november}`, 'accountingDate=2026-12-10', `periodId=${T.periodId}&branchId=${branch}`]) {
      const [report, trial] = [(await gl(query)).body as Ledger, (await tb(query)).body as { accounts: TbAccount[] }];
      expect(report.accounts.map((a) => a.accountCode)).toEqual(trial.accounts.map((a) => a.accountCode));
      for (const a of trial.accounts) {
        const g = report.accounts.find((x) => x.accountCode === a.accountCode)!;
        expect([g.opening, g.period, g.closing]).toEqual([
          { debit: a.openingDebit, credit: a.openingCredit }, { debit: a.periodDebit, credit: a.periodCredit }, { debit: a.closingDebit, credit: a.closingCredit },
        ]);
        const sum = (k: 'debit' | 'credit') => g.lines.reduce((t, l) => t + l[k], 0);
        expect([sum('debit'), sum('credit')]).toEqual([a.periodDebit, a.periodCredit]);
        const last = g.lines.at(-1);
        if (last) expect(last.runningBalance).toBe(a.closingDebit - a.closingCredit);
      }
    }
  });

  it('narrows to a range of account codes', async () => {
    const res = await gl(`periodId=${T.periodId}&fromAccount=2000&toAccount=4000`);
    expect(res.status).toBe(200);
    expect((res.body as Ledger).accounts.map((a) => a.accountCode)).toEqual(['3000', '4000']);
    expect(res.body).toMatchObject({ fromAccount: '2000', toAccount: '4000', lineCount: 1 });
    expect(((await gl(`periodId=${T.periodId}&fromAccount=5000`)).body as Ledger).accounts.map((a) => a.accountCode)).toEqual(['6000']);
  });

  it('refuses a reversed range, another currency, and a branch of another company', async () => {
    const reversed = await gl(`periodId=${T.periodId}&fromAccount=4000&toAccount=1000`);
    expect(reversed.status).toBe(400);
    expect(reversed.body).toMatchObject({ code: 'account_range_reversed', details: { from: '4000', to: '1000' } });
    expect((await gl(`periodId=${T.periodId}&currency=EUR`)).body.code).toBe('trial_balance_functional_currency');
    expect((await gl(`periodId=${T.periodId}&branchId=${randomUUID()}`)).status).toBe(400);
  });

  it('is not readable from another tenant', async () => {
    const res = await gl(`periodId=${T.periodId}`, outsiderToken);
    expect([403, 404]).toContain(res.status);
  });

  // Last: it adds a very long journal to the books.
  it('refuses a ledger too long for one report, saying how long it is', async () => {
    const id = await journal('2026-12-28', T.periodId, '9999', '9999', 1, 'POSTED');
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       SELECT $1, 2 + g, $2, CASE WHEN g % 2 = 0 THEN 1 ELSE 0 END, CASE WHEN g % 2 = 1 THEN 1 ELSE 0 END, 'USD', 1
       FROM generate_series(1, $3::int) g`,
      [id, accounts['9999'], GENERAL_LEDGER_MAX_LINES]
    );
    const res = await gl(`periodId=${T.periodId}`);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'general_ledger_too_large', details: { max: GENERAL_LEDGER_MAX_LINES } });
    expect(res.body.details.count).toBeGreaterThan(GENERAL_LEDGER_MAX_LINES);
    // Leaving that account out brings it back under.
    expect((await gl(`periodId=${T.periodId}&toAccount=6000`)).status).toBe(200);
  });
});
