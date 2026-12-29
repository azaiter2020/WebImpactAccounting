import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { budgetByPeriod, budgetLinesProblem, budgetToDate, favourable, proposeBudgetLines } from './budgets.js';

describe('budget arithmetic', () => {
  const periods = Array.from({ length: 12 }, (_, i) => ({ id: `p${i + 1}`, startDate: `2026-${String(i + 1).padStart(2, '0')}-01` }));

  it('spreads a year line over the periods started, and counts period lines once started', () => {
    const lines = [{ accountId: 'a', periodId: null, amount: '1200' }];
    expect(Money.toString(budgetToDate(lines, periods, '2025-12-31'))).toBe('0.0000');
    expect(Money.toString(budgetToDate(lines, periods, '2026-01-01'))).toBe('100.0000');
    expect(Money.toString(budgetToDate(lines, periods, '2026-11-30'))).toBe('1100.0000');
    expect(Money.toString(budgetToDate(lines, periods, '2026-12-31'))).toBe('1200.0000');
    expect(Money.toString(budgetToDate([{ accountId: 'a', periodId: null, amount: '100' }], periods, '2026-01-15'))).toBe('8.3333');
    const byPeriod = [{ accountId: 'b', periodId: 'p11', amount: '50' }, { accountId: 'b', periodId: 'p12', amount: '70' }];
    expect(Money.toString(budgetToDate(byPeriod, periods, '2026-11-30'))).toBe('50.0000');
    expect(Money.toString(budgetToDate(byPeriod, periods, '2026-12-01'))).toBe('120.0000');
  });

  it('calls revenue above budget and expenses below it favourable', () => {
    expect(favourable('REVENUE', '10')).toBe(true);
    expect(favourable('REVENUE', '-10')).toBe(false);
    expect(favourable('EXPENSE', '-10')).toBe(true);
    expect(favourable('EXPENSE', '0')).toBe(true);
    expect(favourable('EXPENSE', '10')).toBe(false);
  });

  it('refuses an account twice for a period, or for the year and by period', () => {
    expect(budgetLinesProblem([{ accountId: 'a', amount: 1 }, { accountId: 'b', periodId: 'p1', amount: 1 }, { accountId: 'b', periodId: 'p2', amount: 1 }])).toBeNull();
    expect(budgetLinesProblem([{ accountId: 'a', amount: 1 }, { accountId: 'a', amount: 2 }])).toEqual({ error: 'Line 2: the account is already budgeted for the year', code: 'budget_line_year_twice', details: { line: 2 } });
    expect(budgetLinesProblem([{ accountId: 'b', periodId: 'p1', amount: 1 }, { accountId: 'b', periodId: 'p1', amount: 1 }])?.error).toBe('Line 2: the account is already budgeted for that period');
    expect(budgetLinesProblem([{ accountId: 'a', amount: 1 }, { accountId: 'a', periodId: 'p1', amount: 1 }])?.code).toBe('budget_year_and_periods');
  });

  it('takes an account once per department or centre, budgeted the same way on all its lines', () => {
    expect(budgetLinesProblem([{ accountId: 'a', departmentId: 'd1', amount: 1 }, { accountId: 'a', departmentId: 'd2', amount: 1 }, { accountId: 'b', amount: 1 }])).toBeNull();
    expect(budgetLinesProblem([{ accountId: 'a', departmentId: 'd1', amount: 1 }, { accountId: 'a', departmentId: 'd1', amount: 1 }])?.code).toBe('budget_line_year_twice');
    expect(budgetLinesProblem([{ accountId: 'a', departmentId: 'd1', amount: 1 }, { accountId: 'a', departmentId: 'd1', periodId: 'p1', amount: 1 }])?.code).toBe('budget_year_and_periods');
    expect(budgetLinesProblem([{ accountId: 'a', amount: 1 }, { accountId: 'a', departmentId: 'd1', amount: 1 }])).toMatchObject({ code: 'budget_line_dimensions_mixed', details: { line: 2 } });
    expect(budgetLinesProblem([{ accountId: 'a', departmentId: 'd1', amount: 1 }, { accountId: 'a', costCenterId: 'c1', amount: 1 }])?.code).toBe('budget_line_dimensions_mixed');
  });
});

describe('budget by period', () => {
  it('spreads a year line evenly, the last period taking what rounding leaves', () => {
    const periods = [{ id: 'p1', startDate: '2026-01-01' }, { id: 'p2', startDate: '2026-02-01' }, { id: 'p3', startDate: '2026-03-01' }];
    const spread = budgetByPeriod([{ accountId: 'a', periodId: null, amount: '100' }, { accountId: 'a', periodId: 'p2', amount: '5' }], periods);
    expect(spread.map((m) => Money.toString(m))).toEqual(['33.3333', '38.3333', '33.3334']);
    expect(budgetByPeriod([{ accountId: 'a', periodId: null, amount: '100' }], []).length).toBe(0);
  });
});

describe('starting a budget from other amounts', () => {
  const periods = [{ id: 'p1', periodNumber: 1 }, { id: 'p2', periodNumber: 2 }];
  it('changes each amount by the percentage, rounded to 2 places', () => {
    expect(proposeBudgetLines([{ accountId: 'a', periodNumber: null, amount: '100.005' }], periods, '10').lines)
      .toEqual([{ accountId: 'a', periodId: null, amount: '110.0100', departmentId: null, costCenterId: null }]);
    expect(proposeBudgetLines([{ accountId: 'a', periodNumber: null, amount: 80 }], periods, '-25').lines[0]!.amount).toBe('60.0000');
  });
  it('keeps periods the year has, folds the rest into the year, and leaves out what comes to nothing', () => {
    const result = proposeBudgetLines([
      { accountId: 'a', periodNumber: 1, amount: 10 }, { accountId: 'a', periodNumber: 2, amount: 0 }, { accountId: 'a', periodNumber: 1, amount: 5 },
      { accountId: 'b', periodNumber: 1, amount: 10 }, { accountId: 'b', periodNumber: 13, amount: 3 },
      { accountId: 'c', periodNumber: null, amount: -4 },
      { accountId: 'd', periodNumber: null, amount: 7, departmentId: 'x' }, { accountId: 'd', periodNumber: null, amount: 1, departmentId: 'y' },
    ], periods);
    expect(result.lines.map((l) => [l.accountId, l.periodId, l.amount, l.departmentId])).toEqual([
      ['a', 'p1', '15.0000', null], ['b', null, '13.0000', null], ['d', null, '7.0000', 'x'], ['d', null, '1.0000', 'y'],
    ]);
    expect(result).toMatchObject({ folded: 1, skipped: 1 });
    expect(budgetLinesProblem(result.lines)).toBeNull();
  });
});

describe.skipIf(!integrationEnabled)('budgets', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  let auditor: string;
  let clerk: string;
  let preparerId: string;
  let fiscalYearId: string;
  let otherYearPeriod: string;
  const acc: Record<string, string> = {};
  const dept: Record<string, string> = {};
  const period: Record<number, string> = {};
  const path = (p: string) => `/entities/${T.entityId}/${p}`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('budgets');
    const user = async (label: string, role: string) => {
      const u = await data.user(label, { tenant: T, role });
      return { id: u.id, token: (await login(app, u.email)).accessToken as string };
    };
    const p = await user('bud-preparer', 'chief_accountant');
    preparer = p.token;
    preparerId = p.id;
    approver = (await user('bud-approver', 'finance_director')).token;
    auditor = (await user('bud-auditor', 'auditor')).token;
    clerk = (await user('bud-clerk', 'ap_clerk')).token;

    fiscalYearId = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    period[12] = T.periodId;
    for (let n = 1; n <= 11; n++) {
      const start = `2026-${String(n).padStart(2, '0')}-01`;
      period[n] = (await data.owner.query(
        `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
         VALUES ($1, $2, $3::date, ($3::date + interval '1 month' - interval '1 day')::date, 'OPEN') RETURNING id`,
        [fiscalYearId, n, start]
      )).rows[0].id;
    }
    const otherYear = (await data.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2025', 2025, '2025-01-01', '2025-12-31') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    otherYearPeriod = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 12, '2025-12-01', '2025-12-31', 'OPEN') RETURNING id`,
      [otherYear]
    )).rows[0].id;

    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Budget test') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, normal] of [['1000', 'ASSET', 'DEBIT'], ['3100', 'EQUITY', 'CREDIT'], ['4000', 'REVENUE', 'CREDIT'], ['6000', 'EXPENSE', 'DEBIT'], ['6100', 'EXPENSE', 'DEBIT']]) {
      acc[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, code, type, normal]
      )).rows[0].id;
    }

    // Actuals: posted journals in November and December, a draft, and the year-end close.
    const journal = async (date: string, periodNumber: number, lines: Array<[string, number, number, string?]>, status = 'POSTED', source = 'MANUAL') => {
      const client = await data.owner.connect();
      try {
        await client.query('BEGIN');
        const id = (await client.query(
          `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
             transaction_currency, exchange_rate, functional_currency, description, status, created_by, posted_by, posted_at, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $5, $6, 'USD', 1, 'USD', 'budget test', $7::text, $8, $9, CASE WHEN $7::text = 'POSTED' THEN NOW() END, $3) RETURNING id`,
          [T.tenantId, T.entityId, `BJ-${randomUUID()}`, source, date, period[periodNumber], status, preparerId, status === 'POSTED' ? preparerId : null]
        )).rows[0].id;
        for (const [n, [code, debit, credit, departmentId]] of lines.entries()) {
          await client.query(
            `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, department_id) VALUES ($1, $2, $3, $4, $5, 'USD', 1, $6)`,
            [id, n + 1, acc[code], debit, credit, departmentId ?? null]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    await journal('2026-11-15', 11, [['1000', 300, 0], ['4000', 0, 300]]);
    await journal('2026-11-15', 11, [['6000', 40, 0], ['6100', 55, 0], ['1000', 0, 95]]);
    await journal('2026-12-05', 12, [['1000', 200, 0], ['4000', 0, 200]]);
    await journal('2026-12-06', 12, [['6000', 999, 0], ['1000', 0, 999]], 'DRAFT');
    await journal('2026-12-31', 12, [['4000', 500, 0], ['6000', 0, 40], ['3100', 0, 460]], 'POSTED', 'YEAR_END_CLOSE');
    // Rent by department: 30 to sales, 10 to admin (the 55 in November had none).
    for (const code of ['SAL', 'ADM']) {
      dept[code] = (await data.owner.query(`INSERT INTO department (legal_entity_id, code, name, name_ar) VALUES ($1, $2, $2, $2) RETURNING id`, [T.entityId, code])).rows[0].id;
    }
    await journal('2026-12-10', 12, [['6100', 30, 0, dept['SAL']], ['6100', 10, 0, dept['ADM']], ['1000', 0, 40]]);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const create = (lines: unknown[], over: Record<string, unknown> = {}, token = preparer) =>
    call(app, 'POST', path('budgets'), { token, body: { name: `Plan ${randomUUID().slice(0, 8)}`, fiscalYearId, lines, ...over } });

  it('checks the year, accounts and periods of a budget', async () => {
    expect((await create([{ accountId: acc['1000'], amount: 10 }])).body.error).toBe('Line 1: account 1000 is not a revenue or expense account');
    expect((await create([{ accountId: randomUUID(), amount: 10 }])).body.error).toBe("Line 1: the account is not one of this company's");
    expect((await create([{ accountId: acc['6000'], periodId: otherYearPeriod, amount: 10 }])).body.error).toBe("Line 1: the period is not one of the budget's fiscal year");
    expect((await create([{ accountId: acc['6000'], amount: 10 }, { accountId: acc['6000'], periodId: period[1], amount: 10 }])).status).toBe(400);
    expect((await create([], { fiscalYearId: randomUUID() })).body.error).toBe("The fiscal year is not one of this company's");
    const twice = { name: 'Same', version: '1' };
    expect((await create([], twice)).status).toBe(201);
    expect((await create([], twice)).status).toBe(409);
  });

  it('compares the budget with posted actuals as of a date', async () => {
    const created = await create([
      { accountId: acc['4000'], amount: 1200 },
      { accountId: acc['6000'], amount: 600 },
      { accountId: acc['6100'], periodId: period[11], amount: 50 },
      { accountId: acc['6100'], periodId: period[12], amount: 70 },
    ], { name: 'Operating plan' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'DRAFT', fiscalYear: 2026, lineCount: 4, revenue: '1200.0000', expenses: '720.0000' });

    const november = await call(app, 'GET', path(`budget-vs-actual?budgetId=${created.body.id}&asOfDate=2026-11-30`), { token: auditor });
    expect(november.status).toBe(200);
    expect(november.body).toMatchObject({ asOfDate: '2026-11-30', periodsStarted: 11, periods: 12 });
    expect(november.body.lines.map((l: Record<string, unknown>) => [l.accountCode, l.budget, l.budgetToDate, l.actual, l.variance, l.favourable])).toEqual([
      ['4000', '1200.0000', '1100.0000', '300.0000', '-800.0000', false],
      ['6000', '600.0000', '550.0000', '40.0000', '-510.0000', true],
      ['6100', '120.0000', '50.0000', '55.0000', '5.0000', false],
    ]);
    expect(november.body.result).toEqual({ budget: '480.0000', budgetToDate: '500.0000', actual: '205.0000', variance: '-295.0000' });
    expect(november.body.expenses).toMatchObject({ budgetToDate: '600.0000', actual: '95.0000', variance: '-505.0000' });

    // After the year end: clamped to it; the draft and the closing journal are not actuals.
    const year = await call(app, 'GET', path(`budget-vs-actual?budgetId=${created.body.id}&asOfDate=2027-03-31`), { token: auditor });
    expect(year.body.asOfDate).toBe('2026-12-31');
    expect(year.body.lines.map((l: Record<string, unknown>) => [l.accountCode, l.budgetToDate, l.actual])).toEqual([
      ['4000', '1200.0000', '500.0000'], ['6000', '600.0000', '40.0000'], ['6100', '120.0000', '95.0000'], // 55 + December's 40 by department
    ]);
  });

  it('compares the budget with actuals period by period', async () => {
    const created = await create([
      { accountId: acc['4000'], amount: 1200 },
      { accountId: acc['6100'], periodId: period[11], amount: 50 },
      { accountId: acc['6100'], periodId: period[12], amount: 70 },
    ], { name: 'Monthly view' });
    const report = await call(app, 'GET', path(`budget-vs-actual/by-period?budgetId=${created.body.id}`), { token: auditor });
    expect(report.status).toBe(200);
    expect(report.body.periods.map((p: { periodNumber: number }) => p.periodNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const cells = (code: string, n: number) => {
      const line = report.body.lines.find((l: { accountCode: string }) => l.accountCode === code);
      return line.periods[n - 1];
    };
    expect(cells('4000', 1)).toEqual({ budget: '100.0000', actual: '0.0000', variance: '-100.0000' });
    expect(cells('4000', 11)).toEqual({ budget: '100.0000', actual: '300.0000', variance: '200.0000' });
    expect(cells('4000', 12)).toEqual({ budget: '100.0000', actual: '200.0000', variance: '100.0000' }); // the year-end close left out
    expect(cells('6100', 10)).toEqual({ budget: '0.0000', actual: '0.0000', variance: '0.0000' });
    expect(cells('6100', 11)).toEqual({ budget: '50.0000', actual: '55.0000', variance: '5.0000' });
    expect(cells('6100', 12)).toEqual({ budget: '70.0000', actual: '40.0000', variance: '-30.0000' });
    expect(report.body.result[10]).toEqual({ budget: '50.0000', actual: '245.0000', variance: '195.0000' });
    expect((await call(app, 'GET', path(`budget-vs-actual/by-period?budgetId=${randomUUID()}`), { token: auditor })).status).toBe(404);
    expect((await call(app, 'GET', path(`budget-vs-actual/by-period?budgetId=${created.body.id}`), { token: clerk })).status).toBe(403);
  });

  it('budgets an account by department, and compares each with what posted to that department', async () => {
    expect((await create([{ accountId: acc['6100'], departmentId: randomUUID(), amount: 10 }])).body.code).toBe('budget_line_dimension_other');
    expect((await create([{ accountId: acc['6100'], amount: 10 }, { accountId: acc['6100'], departmentId: dept['SAL'], amount: 10 }])).body.code).toBe('budget_line_dimensions_mixed');
    const created = await create([
      { accountId: acc['6100'], departmentId: dept['SAL'], amount: 100 },
      { accountId: acc['6100'], departmentId: dept['ADM'], amount: 50 },
    ], { name: 'Rent by department' });
    expect(created.status).toBe(201);
    expect(created.body.lines.map((l: Record<string, unknown>) => [l.departmentCode, l.amount])).toEqual([['ADM', '50.0000'], ['SAL', '100.0000']]);
    const report = await call(app, 'GET', path(`budget-vs-actual?budgetId=${created.body.id}&asOfDate=2026-12-31`), { token: auditor });
    expect(report.body.lines.map((l: Record<string, unknown>) => [l.accountCode, l.departmentCode, l.budget, l.actual])).toEqual([
      ['6100', 'ADM', '50.0000', '10.0000'], ['6100', 'SAL', '100.0000', '30.0000'],
    ]);
    expect(report.body.expenses).toMatchObject({ budget: '150.0000', actual: '40.0000' });
  });

  it('is not approved by anyone who edited it, even when someone else saved it last', async () => {
    const dina = (await login(app, (await data.user('budget-dina', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const { id } = (await create([{ accountId: acc['6000'], amount: 100 }], { name: 'Shared draft' })).body;
    const edit = (token: string, amount: number) => call(app, 'PUT', path(`budgets/${id}/lines`), { token, body: { lines: [{ accountId: acc['6000'], amount }] } });
    expect((await edit(dina, 500)).status).toBe(200);
    expect((await edit(preparer, 510)).body.editedByIds).toHaveLength(2);
    const waiting = async (token: string) => ((await call(app, 'GET', path('approvals/waiting'), { token })).body.items as Array<{ id: string }>).some((i) => i.id === id);
    expect([await waiting(dina), await waiting(approver)]).toEqual([false, true]);
    expect((await call(app, 'POST', path(`budgets/${id}/approve`), { token: dina })).body.code).toBe('sod_own_budget');
    expect((await call(app, 'POST', path(`budgets/${id}/approve`), { token: approver })).body.status).toBe('APPROVED');
  });

  it('is approved by someone who neither prepared nor edited it, then fixed', async () => {
    const created = await create([{ accountId: acc['6000'], amount: 100 }]);
    const id = created.body.id;
    const own = await call(app, 'POST', path(`budgets/${id}/approve`), { token: preparer });
    expect(own.status).toBe(403);

    // The preparer edits the draft; the approver, who did neither, approves it.
    const edited = await call(app, 'PUT', path(`budgets/${id}/lines`), { token: preparer, body: { lines: [{ accountId: acc['6000'], amount: 120 }] } });
    expect(edited.status).toBe(200);
    expect(edited.body.lines).toEqual([expect.objectContaining({ accountCode: '6000', amount: '120.0000', periodId: null })]);

    const approved = await call(app, 'POST', path(`budgets/${id}/approve`), { token: approver });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'APPROVED' });
    expect((await call(app, 'POST', path(`budgets/${id}/approve`), { token: approver })).status).toBe(409);
    const change = await call(app, 'PUT', path(`budgets/${id}/lines`), { token: preparer, body: { lines: [] } });
    expect(change.status).toBe(409);
    expect(change.body.error).toBe('An approved budget is not changed; prepare a new version');
    expect(change.body.code).toBe('budget_approved_locked');

    const empty = await create([]);
    expect((await call(app, 'POST', path(`budgets/${empty.body.id}/approve`), { token: approver })).body.error).toBe('A budget with no lines is not approved');
  });

  it('starts a budget from another budget or from a year of posted actuals, saving nothing', async () => {
    const proposal = (q: string, token = preparer) => call(app, 'GET', path(`budget-proposal?fiscalYearId=${fiscalYearId}&${q}`), { token });
    const from = await create([
      { accountId: acc['6100'], periodId: period[11], amount: 50 },
      { accountId: acc['6100'], periodId: period[12], amount: 70 },
      { accountId: acc['6000'], departmentId: dept['SAL'], amount: 100 },
    ], { name: 'Last plan' });
    const copied = await proposal(`fromBudgetId=${from.body.id}&changePercent=10`);
    expect(copied.status).toBe(200);
    expect(copied.body.lines.map((l: Record<string, unknown>) => [l.accountId, l.periodId, l.amount, l.departmentId])).toEqual([
      [acc['6000'], null, '110.0000', dept['SAL']], [acc['6100'], period[11], '55.0000', null], [acc['6100'], period[12], '77.0000', null],
    ]);
    // The year's actuals: no draft, no closing journal; by period they fall in November and December.
    const actuals = await proposal(`fromFiscalYearId=${fiscalYearId}`);
    expect(actuals.body.lines.map((l: Record<string, unknown>) => [l.accountId, l.amount])).toEqual([
      [acc['4000'], '500.0000'], [acc['6000'], '40.0000'], [acc['6100'], '95.0000'],
    ]);
    const monthly = await proposal(`fromFiscalYearId=${fiscalYearId}&byPeriod=true&changePercent=-50`);
    expect(monthly.body.lines.map((l: Record<string, unknown>) => [l.accountId, l.periodId, l.amount])).toEqual([
      [acc['4000'], period[11], '150.0000'], [acc['4000'], period[12], '100.0000'],
      [acc['6000'], period[11], '20.0000'], [acc['6100'], period[11], '27.5000'], [acc['6100'], period[12], '20.0000'],
    ]);
    // What it proposes is accepted as a budget.
    expect((await create(monthly.body.lines)).status).toBe(201);

    expect((await proposal('changePercent=5')).status).toBe(400);
    expect((await proposal(`fromBudgetId=${from.body.id}&changePercent=-101`)).status).toBe(400);
    expect((await proposal(`fromBudgetId=${randomUUID()}`)).body.code).toBe('budget_not_found');
    expect((await proposal(`fromFiscalYearId=${randomUUID()}`)).body.code).toBe('fiscal_year_other');
    expect((await proposal(`fromFiscalYearId=${fiscalYearId}`, auditor)).status).toBe(403);
  });

  it('lists drafts and submitted payroll runs waiting for someone who may approve them and did not prepare them', async () => {
    const draft = await create([{ accountId: acc['6000'], amount: 10 }], { name: 'Waiting plan' });
    const empty = await create([], { name: 'Empty plan' });
    const run = (await data.owner.query(
      `INSERT INTO payroll_run (tenant_id, legal_entity_id, run_number, payroll_date, status, net_total, idempotency_key, created_by, submitted_by, submitted_at)
       VALUES ($1, $2, $3, '2026-12-25', 'SUBMITTED', 1234.5, $3, $4, $4, now()) RETURNING id`,
      [T.tenantId, T.entityId, `PAY-${randomUUID().slice(0, 6)}`, preparerId]
    )).rows[0].id;
    const waiting = await call(app, 'GET', path('approvals/waiting'), { token: approver });
    expect(waiting.status).toBe(200);
    expect(waiting.body.kinds).toEqual(['budget', 'payroll_run', 'purchase_requisition', 'amortization_schedule', 'expense_claim', 'employee_advance', 'employee_leave', 'project_time', 'ar_invoice', 'ap_invoice',
      'ar_credit_note', 'ap_credit_note', 'opening_balance', 'period_reopen']);
    const ids = waiting.body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(draft.body.id);
    expect(ids).not.toContain(empty.body.id);
    expect(waiting.body.items.find((i: { id: string }) => i.id === run)).toMatchObject({ kind: 'payroll_run', amount: '1234.5000', date: '2026-12-25', preparedBy: { id: preparerId } });
    expect(waiting.body.items.find((i: { id: string }) => i.id === draft.body.id)).toMatchObject({ kind: 'budget', reference: 'Waiting plan', detail: '1', amount: null });
    // The preparer (a chief accountant) may approve payroll runs, prepayment schedules, claims and advances, and post or complete
    // stock and asset counts, but not this run, and no budgets at all.
    const own = await call(app, 'GET', path('approvals/waiting'), { token: preparer });
    expect(own.body.kinds).toEqual(['payroll_run', 'amortization_schedule', 'expense_claim', 'employee_advance', 'stock_count', 'asset_verification', 'employee_leave', 'project_time', 'opening_balance', 'period_reopen']);
    expect(own.body.items.map((i: { id: string }) => i.id)).not.toContain(run);
    expect((await call(app, 'GET', path('approvals/waiting'), { token: auditor })).status).toBe(403);
    await data.owner.query('DELETE FROM payroll_run WHERE id = $1', [run]);
  });

  it('lets readers list and open budgets, and only managers change them', async () => {
    const list = await call(app, 'GET', path('budgets'), { token: auditor });
    expect(list.status).toBe(200);
    expect(list.body.budgets.some((b: { name: string }) => b.name === 'Operating plan')).toBe(true);
    expect((await call(app, 'GET', path('budgets'), { token: clerk })).status).toBe(403);
    expect((await create([], {}, auditor)).status).toBe(403);
    expect((await call(app, 'GET', path(`budgets/${randomUUID()}`), { token: auditor })).status).toBe(404);
  });
});
