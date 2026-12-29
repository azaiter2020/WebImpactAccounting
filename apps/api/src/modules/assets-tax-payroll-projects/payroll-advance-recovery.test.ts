import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * An employee's open advance recovered from their net pay on a payroll run: the run's journal credits
 * net pay payable with only what is left and the advances account with what was recovered, the
 * payment pays the rest, and the advance counts it as handed back.
 */
describe.skipIf(!integrationEnabled)('advances recovered through payroll', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let officer: string;
  let chief: string;
  const acc: Record<string, string> = {};
  const emp: Record<string, string> = {};
  let bank: string;
  let advanceId: string;
  let runId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const lines = (journalId: string) => data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, l.employee_id
     FROM journal_line l JOIN account a ON a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.line_number`, [journalId]
  ).then((r) => r.rows);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('payroll-recovery');
    admin = (await login(app, (await data.user('pr-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    officer = (await login(app, (await data.user('pr-officer', { tenant: T, role: 'payroll_officer' })).email)).accessToken;
    chief = (await login(app, (await data.user('pr-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Payroll') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['advances', '1450', 'ASSET', 'DEBIT'], ['netPay', '2200', 'LIABILITY', 'CREDIT'], ['deductions', '2210', 'LIABILITY', 'CREDIT'],
      ['contributions', '2220', 'LIABILITY', 'CREDIT'], ['wages', '6200', 'EXPENSE', 'DEBIT'], ['employerCost', '6210', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    expect((await call(app, 'PUT', path('payroll-accounts'), {
      token: admin,
      body: { wagesExpenseAccountId: acc.wages, employerCostExpenseAccountId: acc.employerCost, netPayAccountId: acc.netPay, deductionsAccountId: acc.deductions, contributionsAccountId: acc.contributions },
    })).status).toBe(200);
    for (const n of ['E-1', 'E-2']) {
      emp[n] = (await call(app, 'POST', path('payroll-employees'), {
        token: officer, body: { employeeNumber: n, firstName: 'Rana', lastName: n, contractStartDate: '2026-01-01', grossSalary: '1000' },
      })).body.id;
    }
    bank = (await data.owner.query(
      `INSERT INTO cash_account (tenant_id, legal_entity_id, code, name, account_type, currency, gl_account_id)
       VALUES ($1, $2, 'BANK', 'BANK', 'BANK', 'USD', $3) RETURNING id`, [T.tenantId, T.entityId, acc.bank]
    )).rows[0].id;
    // A 300 advance paid to E-1 on 1 December.
    const created = (await call(app, 'POST', path('employee-advances'), {
      token: admin, body: { employeeId: emp['E-1'], advanceDate: '2026-12-01', description: 'Float', advanceAccountId: acc.advances, amount: '300', idempotencyKey: randomUUID() },
    })).body;
    advanceId = created.id;
    const approved = (await call(app, 'POST', path(`employee-advances/${advanceId}/approve`), { token: chief, body: { expectedVersion: 1 } })).body;
    const paid = await call(app, 'POST', path(`employee-advances/${advanceId}/pay`), {
      token: chief, body: { expectedVersion: approved.version, cashAccountId: bank, date: '2026-12-01', paymentNumber: 'ADV-1', idempotencyKey: randomUUID() },
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const recover = (recoveries: Array<Record<string, unknown>>) =>
    call(app, 'PUT', path(`payroll-runs/${runId}/advance-recoveries`), { token: officer, body: { recoveries } });

  it('takes what is set from the employee’s net pay, checking the advance and the pay', async () => {
    const run = await call(app, 'POST', path('payroll-runs'), {
      token: officer, body: { runNumber: 'PR-12', payrollDate: '2026-12-25', idempotencyKey: randomUUID(), lines: [{ employeeId: emp['E-1'], grossPay: '1000', employeeDeductions: '100' }] },
    });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    runId = run.body.id;

    expect((await recover([{ employeeId: emp['E-1'], advanceId, amount: '300.01' }])).body)
      .toMatchObject({ code: 'payroll_recovery_exceeds_open', details: { number: 'EA-000001', open: '300.0000' } });
    expect((await recover([{ employeeId: emp['E-2'], advanceId, amount: '10' }])).body.code).toBe('payroll_recovery_advance_not_open');
    expect((await recover([{ employeeId: emp['E-1'], advanceId, amount: '10' }, { employeeId: emp['E-1'], advanceId, amount: '5' }])).body.code).toBe('payroll_recovery_twice');

    const set = await recover([{ employeeId: emp['E-1'], advanceId, amount: '250' }]);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ net_total: '900.0000', advance_recovery_total: '250.0000', net_to_pay: '650.0000' });
    expect(set.body.lines[0]).toMatchObject({ netPay: '900.0000', advanceRecovery: '250.0000', advanceRecoveries: [{ advanceNumber: 'EA-000001', amount: '250.0000' }] });

    // Lowering the pay below what is recovered is caught on submitting.
    await call(app, 'PUT', path(`payroll-runs/${runId}/lines/${emp['E-1']}`), { token: officer, body: { grossPay: '200', employeeDeductions: '0' } });
    expect((await call(app, 'POST', path(`payroll-runs/${runId}/submit`), { token: officer, body: {} })).body)
      .toMatchObject({ code: 'payroll_recovery_exceeds_net', details: { recovery: '250.0000', net: '200.0000' } });
    await call(app, 'PUT', path(`payroll-runs/${runId}/lines/${emp['E-1']}`), { token: officer, body: { grossPay: '1000', employeeDeductions: '100' } });
    expect((await call(app, 'POST', path(`payroll-runs/${runId}/submit`), { token: officer, body: {} })).status).toBe(200);
    // Once submitted the list cannot change.
    expect((await recover([])).body.code).toBe('payroll_run_status');
  });

  it('posts the recovery to the advance and pays only the rest', async () => {
    const approved = await call(app, 'POST', path(`payroll-runs/${runId}/approve`), { token: chief, body: {} });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await lines(approved.body.journal_id)).toEqual([
      { code: '6200', debit: '1000.0000', credit: '0.0000', employee_id: null },
      { code: '2200', debit: '0.0000', credit: '650.0000', employee_id: emp['E-1'] },
      { code: '2210', debit: '0.0000', credit: '100.0000', employee_id: null },
      { code: '1450', debit: '0.0000', credit: '250.0000', employee_id: emp['E-1'] },
    ]);
    const advance = (await call(app, 'GET', path(`employee-advances/${advanceId}`), { token: admin })).body;
    expect(advance).toMatchObject({ status: 'PAID', returned: '250.0000', open: '50.0000', returns: [{ number: 'PR-12', date: '2026-12-25', amount: '250.0000', payrollRunId: runId, cashAccount: null }] });

    // Until paid, the employee is owed their pay: 650 owed to them, 50 still owed on the advance.
    const owedPay = (await call(app, 'GET', path('employee-balances'), { token: admin })).body;
    expect(owedPay.employees).toEqual([expect.objectContaining({ number: 'E-1', owes: '50.0000', owed: '650.0000', net: '-600.0000' })]);
    expect(owedPay.payHidden).toBe(false);

    // Without payroll access: the advance and what the run took back from it, but not the pay, and the answer says so.
    for (const role of ['ap_clerk', 'general_accountant'] as const) {
      const token = (await login(app, (await data.user(`pr-${role}`, { tenant: T, role })).email)).accessToken;
      const seen = (await call(app, 'GET', path('employee-balances'), { token })).body;
      expect(seen).toMatchObject({ payHidden: true, totals: { owes: '50.0000', owed: '0.0000' } });
      expect(seen.employees).toEqual([expect.objectContaining({ number: 'E-1', owes: '50.0000', owed: '0.0000', net: '50.0000' })]);
      const statement = (await call(app, 'GET', path(`employee-balances/${emp['E-1']}`), { token })).body;
      expect(statement).toMatchObject({ payHidden: true, closing: '50.0000' });
      expect(statement.lines.map((l: { account: { code: string } }) => l.account.code)).toEqual(['1450', '1450']);
      // As an amount: a journal number holds the time, which can have 650 in it.
      expect(JSON.stringify([seen, statement])).not.toMatch(/\b650\b/);
      if (role !== 'general_accountant') continue;
      // The run's journal still shows every line, but not whose pay a line is.
      const journalOf = async (as: string) => (await call(app, 'GET', `/journals/${approved.body.journal_id}`, { token: as })).body;
      const people = (journal: { lines: Array<{ accountCode: string; employeeId: string | null }> }) => journal.lines.filter((l) => l.employeeId).map((l) => l.accountCode);
      expect(people(await journalOf(token))).toEqual(['1450']);
      expect(people(await journalOf(admin))).toEqual(['2200', '1450']);
    }
    const unpaid = (await call(app, 'GET', path('payroll-reconciliation?asOfDate=2026-12-26'), { token: admin })).body;
    expect(unpaid).toMatchObject({ unpaidNetPay: '650.0000', difference: '0.0000', unexplained: '0.0000' });
    const paid = await call(app, 'POST', path(`payroll-runs/${runId}/payment`), { token: admin, body: { paymentDate: '2026-12-26', paidFromAccountId: acc.bank } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(await lines(paid.body.payment_journal_id)).toEqual([
      { code: '2200', debit: '650.0000', credit: '0.0000', employee_id: emp['E-1'] },
      { code: '1000', debit: '0.0000', credit: '650.0000', employee_id: null },
    ]);
    expect((await call(app, 'GET', path('payroll-reconciliation?asOfDate=2026-12-31'), { token: admin })).body).toMatchObject({ unpaidNetPay: '0.0000', unexplained: '0.0000' });
    // The employee's balance: the 50 still open on the advance.
    const balances = (await call(app, 'GET', path('employee-balances'), { token: admin })).body;
    expect(balances.employees).toEqual([expect.objectContaining({ number: 'E-1', owes: '50.0000', net: '50.0000' })]);
  });
});
