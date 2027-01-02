import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { payrollJournalLines, payrollLineAmounts, payrollTotals } from './payroll.js';

describe('payroll journal lines', () => {
  const accounts = {
    wagesExpenseAccountId: 'wages', employerCostExpenseAccountId: 'employer', netPayAccountId: 'net',
    deductionsAccountId: 'deductions', contributionsAccountId: 'contributions',
  };

  it('splits a run into wages, employer cost, net pay, deductions and contributions', () => {
    const lines = [
      payrollLineAmounts({ employeeId: 'a', grossPay: 1000, employeeDeductions: 150.005, employerContributions: 215 }),
      payrollLineAmounts({ employeeId: 'b', grossPay: 500, employeeDeductions: 0, employerContributions: 0 }),
    ] as Array<{ gross: string; deductions: string; contributions: string; net: string }>;
    const totals = payrollTotals(lines);
    expect(totals).toEqual({ gross: '1500.0000', deductions: '150.0050', net: '1349.9950', contributions: '215.0000' });
    expect(payrollJournalLines(totals, accounts)).toEqual([
      { accountId: 'wages', side: 'debit', txn: '1500.0000', func: '1500.0000' },
      { accountId: 'employer', side: 'debit', txn: '215.0000', func: '215.0000' },
      { accountId: 'net', side: 'credit', txn: '1349.9950', func: '1349.9950' },
      { accountId: 'deductions', side: 'credit', txn: '150.0050', func: '150.0050' },
      { accountId: 'contributions', side: 'credit', txn: '215.0000', func: '215.0000' },
    ]);
  });

  it('leaves out zero amounts and refuses deductions above gross pay', () => {
    const totals = payrollTotals([{ gross: '100.0000', deductions: '0.0000', contributions: '0.0000', net: '100.0000' }]);
    expect(payrollJournalLines(totals, accounts).map((l) => l.accountId)).toEqual(['wages', 'net']);
    expect(payrollLineAmounts({ employeeId: 'a', grossPay: 100, employeeDeductions: 100.01, employerContributions: 0 }))
      .toEqual({ problem: expect.stringContaining('more than their gross pay'), code: 'payroll_deductions_exceed' });
  });
});

/**
 * Payroll runs, their journals, paying the net pay and the reconciliation.
 * Before this, a run posted only when the request named two accounts, as one
 * expense-against-liability pair (deductions and employer contributions were
 * not owed to anyone), outside the run's transaction; any account and any
 * company's employee were taken; deductions above gross pay failed with a 500;
 * there was no way to list runs, pay them or compare them with the ledger.
 */
describe.skipIf(!integrationEnabled)('payroll posting and reconciliation', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let officerToken: string;
  let auditorToken: string;
  let chiefToken: string;
  let userId: string;
  let otherEmployee: string;
  const acc: Record<string, string> = {};
  const employees: string[] = [];
  let runId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const setAccounts = (body: Record<string, unknown> = {}, as = token) => call(app, 'PUT', path('payroll-accounts'), {
    token: as,
    body: {
      wagesExpenseAccountId: acc.wages, employerCostExpenseAccountId: acc.employerCost, netPayAccountId: acc.netPay,
      deductionsAccountId: acc.deductions, contributionsAccountId: acc.contributions, ...body,
    },
  });
  const run = (body: Record<string, unknown>, as = token) => call(app, 'POST', path('payroll-runs'), {
    token: as,
    body: {
      runNumber: `PR-${randomUUID().slice(0, 6)}`, payrollDate: '2026-12-25', idempotencyKey: randomUUID(),
      lines: [{ employeeId: employees[0], grossPay: 1000, employeeDeductions: 150, employerContributions: 215 }],
      ...body,
    },
  });
  const journalLines = async (journalId: string) => (await data.owner.query(
    `SELECT a.code, l.debit_func::text AS debit, l.credit_func::text AS credit, h.source
     FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_header h ON h.id = l.journal_id
     WHERE l.journal_id = $1 ORDER BY l.line_number`,
    [journalId]
  )).rows;
  const reconcile = async (asOfDate: string, as = token) => {
    const res = await call(app, 'GET', path(`payroll-reconciliation?asOfDate=${asOfDate}`), { token: as });
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('payroll');
    const user = await data.user('payroll-admin', { tenant: T, role: 'tenant_admin' });
    userId = user.id;
    token = (await login(app, user.email)).accessToken;
    officerToken = (await login(app, (await data.user('payroll-officer', { tenant: T, role: 'payroll_officer' })).email)).accessToken;
    auditorToken = (await login(app, (await data.user('payroll-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    chiefToken = (await login(app, (await data.user('payroll-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    const calendar = (await data.owner.query('SELECT fiscal_calendar_id FROM period WHERE id = $1', [T.periodId])).rows[0].fiscal_calendar_id;
    await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
       VALUES ($1, 11, 'nov', '2026-11-01', '2026-11-30', 'CLOSED')`, [calendar]
    );
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Payroll') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['netPay', '2200', 'LIABILITY', 'CREDIT'], ['deductions', '2210', 'LIABILITY', 'CREDIT'],
      ['contributions', '2220', 'LIABILITY', 'CREDIT'], ['wages', '6200', 'EXPENSE', 'DEBIT'], ['employerCost', '6210', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    const other = await data.tenant('payroll-other');
    otherEmployee = (await data.owner.query(
      `INSERT INTO payroll_employee (tenant_id, legal_entity_id, employee_number, first_name, last_name, contract_start_date)
       VALUES ($1, $2, 'X-1', 'Other', 'Company', '2026-01-01') RETURNING id`, [other.tenantId, other.entityId]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('adds employees once each, and lets the auditor list them but not add them', async () => {
    for (const n of ['E-1', 'E-2']) {
      const res = await call(app, 'POST', path('payroll-employees'), {
        token: officerToken, body: { employeeNumber: n, firstName: 'Rana', lastName: n, contractStartDate: '2026-01-01', grossSalary: 1000 },
      });
      expect(res.status).toBe(201);
      employees.push(res.body.id);
    }
    const again = await call(app, 'POST', path('payroll-employees'), {
      token, body: { employeeNumber: 'E-1', firstName: 'A', lastName: 'B', contractStartDate: '2026-01-01' },
    });
    expect(again.status).toBe(409);
    const ended = await call(app, 'POST', path('payroll-employees'), {
      token, body: { employeeNumber: 'E-9', firstName: 'A', lastName: 'B', contractStartDate: '2026-06-01', contractEndDate: '2026-05-01' },
    });
    expect(ended.status).toBe(400);
    const list = await call(app, 'GET', path('payroll-employees'), { token: auditorToken });
    expect(list.status).toBe(200);
    expect(list.body.employees.map((e: { employee_number: string }) => e.employee_number)).toEqual(['E-1', 'E-2']);
    expect((await call(app, 'POST', path('payroll-employees'), {
      token: auditorToken, body: { employeeNumber: 'E-3', firstName: 'A', lastName: 'B', contractStartDate: '2026-01-01' },
    })).status).toBe(403);
  });

  it('runs no payroll until the company has its payroll accounts, of the right types', async () => {
    const read = () => call(app, 'GET', path('payroll-accounts'), { token: auditorToken });
    const unset = await read();
    expect(unset.status).toBe(404);
    expect(unset.body.code).toBe('payroll_accounts_not_set');
    const none = await run({});
    expect(none.status).toBe(422);
    expect(none.body.missingPayrollAccounts).toBe(true);
    expect(none.body.code).toBe('payroll_accounts_missing');
    const wrongType = await setAccounts({ wagesExpenseAccountId: acc.netPay });
    expect(wrongType.body.error).toBe('The wages expense account 2200 must be an expense account');
    expect(wrongType.body).toMatchObject({ code: 'payroll_account_type', details: { role: 'wages_expense', account: '2200', needed: 'expense' } });
    expect((await setAccounts({ deductionsAccountId: acc.wages })).status).toBe(400);
    expect((await setAccounts({ deductionsAccountId: acc.netPay })).status).toBe(400);
    expect((await setAccounts({ netPayAccountId: randomUUID() })).body.error).toBe('The net pay payable account is not an account of this company');
    expect((await setAccounts({}, officerToken)).status).toBe(403);
    const ok = await setAccounts();
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ wagesExpenseAccountId: acc.wages, netPayAccountId: acc.netPay });
    // Whoever reads payroll sees the accounts it posts to.
    expect((await read()).body).toMatchObject({ wagesExpenseAccountId: acc.wages, netPayAccountId: acc.netPay });
  });

  it('refuses another company\'s employee, an employee twice, deductions above gross, and other accounts', async () => {
    const foreign = await run({ lines: [{ employeeId: otherEmployee, grossPay: 100 }] });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toBe('An employee on the run is not an employee of this company');
    expect((await run({ lines: [{ employeeId: employees[0], grossPay: 100 }, { employeeId: employees[0], grossPay: 100 }] })).status).toBe(400);
    const over = await run({ lines: [{ employeeId: employees[0], grossPay: 100, employeeDeductions: 101 }] });
    expect(over.status).toBe(400);
    expect(over.body.error).toContain('more than their gross pay');
    expect(over.body).toMatchObject({ code: 'payroll_deductions_exceed', details: { employee: expect.any(String) } });
    expect((await run({ payrollExpenseAccountId: acc.employerCost })).status).toBe(400);
    expect((await run({ payrollCashAccountId: acc.bank })).status).toBe(400);
    expect((await run({ lines: [{ employeeId: employees[0], grossPay: 0 }] })).status).toBe(400);
    const runs = await data.owner.query('SELECT 1 FROM payroll_run WHERE legal_entity_id = $1', [T.entityId]);
    expect(runs.rows).toHaveLength(0);
  });

  it('prepares no run in a closed period', async () => {
    const res = await run({ runNumber: 'PR-NOV', payrollDate: '2026-11-25' });
    expect(res.status).toBe(409);
    const left = await data.owner.query('SELECT 1 FROM payroll_run WHERE legal_entity_id = $1 AND run_number = $2', [T.entityId, 'PR-NOV']);
    expect(left.rows).toHaveLength(0);
  });

  it('prepares a run as a draft, once, and posts it in full when someone else approves it', async () => {
    const key = randomUUID();
    const body = {
      runNumber: 'PR-DEC', idempotencyKey: key, payrollExpenseAccountId: acc.wages,
      lines: [
        { employeeId: employees[0], grossPay: 1000, employeeDeductions: 150, employerContributions: 215 },
        { employeeId: employees[1], grossPay: 800, employeeDeductions: 80, employerContributions: 172 },
      ],
    };
    const res = await run(body, officerToken);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ run_number: 'PR-DEC', status: 'DRAFT', journal_id: null, created_by: expect.any(String) });
    expect(res.body.lines).toHaveLength(2);
    runId = res.body.id;
    const repeat = await run(body, officerToken);
    expect(repeat.status).toBe(200);
    expect(repeat.body.id).toBe(runId);
    // The same answer as the first, lines included.
    expect(repeat.body.lines).toHaveLength(2);
    expect((await run({ runNumber: 'PR-DEC' })).status).toBe(409);
    // Not paid, nor approved, while a draft; the preparer cannot approve it, nor can whoever submits it.
    const act = (what: string, as: string, payload: Record<string, unknown> = {}) => call(app, 'POST', path(`payroll-runs/${runId}/${what}`), { token: as, body: payload });
    expect((await act('payment', token, { paymentDate: '2026-12-28', paidFromAccountId: acc.bank })).body.code).toBe('payroll_run_status');
    expect((await act('approve', chiefToken)).body.code).toBe('payroll_run_status');
    expect((await act('approve', officerToken)).status).toBe(403);
    const submitted = await act('submit', token);
    expect(submitted.body).toMatchObject({ status: 'SUBMITTED' });
    const own = await act('approve', token);
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('payroll_approve_own');
    // Sent back with a reason, changed, submitted again.
    const back = await act('return', chiefToken, { reason: 'Check E-2' });
    expect(back.body).toMatchObject({ status: 'DRAFT', returned_reason: 'Check E-2' });
    expect((await act('return', chiefToken, { reason: 'again' })).status).toBe(409);
    expect((await act('submit', officerToken)).body.status).toBe('SUBMITTED');
    const approved = await act('approve', token);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      run_number: 'PR-DEC', status: 'POSTED', gross_total: '1800.0000', deduction_total: '230.0000', net_total: '1570.0000',
      employer_cost_total: '387.0000', employee_count: 2, paid_date: null, approved_by: userId,
    });
    expect((await act('approve', chiefToken)).status).toBe(409);
    expect((await call(app, 'DELETE', path(`payroll-runs/${runId}`), { token })).status).toBe(409);
    expect(await journalLines(approved.body.journal_id)).toEqual([
      { code: '6200', debit: '1800.0000', credit: '0.0000', source: 'PAYROLL' },
      { code: '6210', debit: '387.0000', credit: '0.0000', source: 'PAYROLL' },
      // Net pay payable, one line per employee (tagged with them): 850 + 720.
      { code: '2200', debit: '0.0000', credit: '850.0000', source: 'PAYROLL' },
      { code: '2200', debit: '0.0000', credit: '720.0000', source: 'PAYROLL' },
      { code: '2210', debit: '0.0000', credit: '230.0000', source: 'PAYROLL' },
      { code: '2220', debit: '0.0000', credit: '387.0000', source: 'PAYROLL' },
    ]);
    const list = await call(app, 'GET', path('payroll-runs'), { token: auditorToken });
    expect(list.body.runs).toEqual([expect.objectContaining({ id: runId, journal_number: expect.stringMatching(/^PAYROLL-/) })]);
  });

  it('is not approved by anyone who changed what it pays, however they changed it', async () => {
    const pay = { grossPay: 900, employeeDeductions: 0, employerContributions: 0 };
    const changes: Array<[string, (id: string) => ReturnType<typeof call>]> = [
      ['a line', (id) => call(app, 'PUT', path(`payroll-runs/${id}/lines/${employees[0]}`), { token, body: pay })],
      ['a line removed', (id) => call(app, 'DELETE', path(`payroll-runs/${id}/lines/${employees[1]}`), { token })],
      ['worked out again', (id) => call(app, 'POST', path(`payroll-runs/${id}/recalculate`), { token, body: {} })],
      ['advances taken back', (id) => call(app, 'PUT', path(`payroll-runs/${id}/advance-recoveries`), { token, body: { recoveries: [] } })],
    ];
    for (const [what, change] of changes) {
      const made = await run({ lines: [{ employeeId: employees[0], ...pay }, { employeeId: employees[1], ...pay }] }, officerToken);
      const id = made.body.id as string;
      const changed = await change(id);
      expect(changed.status, `${what}: ${JSON.stringify(changed.body)}`).toBe(200);
      expect(changed.body.edited_by_all, what).toEqual([userId]);
      // The officer changes it last, and submits it.
      expect((await call(app, 'PUT', path(`payroll-runs/${id}/lines/${employees[0]}`), { token: officerToken, body: pay })).body.edited_by_all).toHaveLength(2);
      expect((await call(app, 'POST', path(`payroll-runs/${id}/submit`), { token: officerToken, body: {} })).body.status).toBe('SUBMITTED');
      const waiting = async (as: string) => ((await call(app, 'GET', path('approvals/waiting'), { token: as })).body.items as Array<{ id: string }>).some((i) => i.id === id);
      expect([await waiting(token), await waiting(chiefToken)], what).toEqual([false, true]);
      const own = await call(app, 'POST', path(`payroll-runs/${id}/approve`), { token, body: {} });
      expect([own.status, own.body.code], what).toEqual([403, 'payroll_approve_own']);
      await expect(data.owner.query('UPDATE payroll_run SET approved_by = $2 WHERE id = $1', [id, userId])).rejects.toThrow(/payroll_run_approver_not_editor/);
      // Out of the way of the reports below.
      await call(app, 'POST', path(`payroll-runs/${id}/return`), { token: chiefToken, body: { reason: 'Test' } });
      expect((await call(app, 'DELETE', path(`payroll-runs/${id}`), { token: officerToken })).status).toBe(204);
    }
  });

  it('puts unpaid net pay in the cash forecast on the payroll date, and what is owed to the authorities beside it', async () => {
    const forecast = async (query: string) => (await call(app, 'GET', path(`reports/cash-forecast?${query}`), { token })).body;
    const f = await forecast('asOf=2026-12-20&weeks=2');
    expect(f.buckets[1]).toMatchObject({ from: '2026-12-20', payments: '1570.0000', payroll: '1570.0000', paymentCount: 1 });
    // Owed to the authorities only once the run's date has come; then the unpaid net pay is past due.
    expect(f.payrollOwed).toEqual({ deductions: '0.0000', contributions: '0.0000' });
    const later = await forecast('asOf=2026-12-26&weeks=1');
    expect(later.payrollOwed).toEqual({ deductions: '230.0000', contributions: '387.0000' });
    expect(later.buckets[0]).toMatchObject({ kind: 'overdue', payroll: '1570.0000' });
    // Another currency has no payroll.
    const other = (await data.owner.query("SELECT code FROM currency WHERE code <> (SELECT base_currency FROM legal_entity WHERE id = $1) ORDER BY code LIMIT 1", [T.entityId])).rows[0].code;
    expect((await forecast(`asOf=2026-12-20&weeks=2&currency=${other}`)).payrollOwed).toBeNull();
  });

  it('keeps the accounts something is still owed on, until it is paid over', async () => {
    const deductions = await setAccounts({ deductionsAccountId: acc.contributions });
    expect([deductions.status, deductions.body]).toMatchObject([409, { code: 'payroll_account_in_use', details: { role: 'deductions_payable' } }]);
    const contributions = await setAccounts({ contributionsAccountId: acc.deductions });
    expect([contributions.status, contributions.body]).toMatchObject([409, { code: 'payroll_account_in_use', details: { role: 'contributions_payable' } }]);
    expect((await setAccounts()).status).toBe(200);
  });

  it('pays the net pay once, from an asset account, not before the run, and only for those allowed', async () => {
    const pay = (body: Record<string, unknown>, as = token) => call(app, 'POST', path(`payroll-runs/${runId}/payment`), {
      token: as, body: { paymentDate: '2026-12-28', paidFromAccountId: acc.bank, ...body },
    });
    expect((await pay({}, officerToken)).status).toBe(403);
    expect((await pay({ paymentDate: '2026-12-24' })).status).toBe(400);
    expect((await pay({ paidFromAccountId: acc.wages })).status).toBe(400);
    expect((await call(app, 'POST', path(`payroll-runs/${randomUUID()}/payment`), { token, body: { paymentDate: '2026-12-28', paidFromAccountId: acc.bank } })).status).toBe(404);
    const paid = await pay({});
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ paid_date: '2026-12-28', payment_journal_number: expect.stringMatching(/^PAYROLL_PAYMENT-/) });
    expect(await journalLines(paid.body.payment_journal_id)).toEqual([
      { code: '2200', debit: '850.0000', credit: '0.0000', source: 'PAYROLL_PAYMENT' },
      { code: '2200', debit: '720.0000', credit: '0.0000', source: 'PAYROLL_PAYMENT' },
      { code: '1000', debit: '0.0000', credit: '1570.0000', source: 'PAYROLL_PAYMENT' },
    ]);
    expect((await pay({})).status).toBe(200);
    expect((await pay({ paymentDate: '2026-12-29' })).status).toBe(409);
  });

  it('matches the salaries and what is paid over to lines of the bank statement', async () => {
    const currency = (await data.owner.query('SELECT TRIM(base_currency) AS code FROM legal_entity WHERE id = $1', [T.entityId])).rows[0].code as string;
    const bank = (await call(app, 'POST', path('cash-accounts'), { token, body: { code: 'SAL-BANK', name: 'Bank', accountType: 'BANK', currency, glAccountId: acc.bank } })).body.id as string;
    const enter = async (day: string, opening: number, amount: number) => {
      const made = await call(app, 'POST', path('bank-statements'), { token, body: {
        cashAccountId: bank, statementDate: day, openingBalance: opening, closingBalance: opening + amount, idempotencyKey: randomUUID(), lines: [{ date: day, amount }] } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body.id as string;
    };
    const read = async (id: string) => (await call(app, 'GET', path(`bank-statements/${id}`), { token })).body;
    const id = await enter('2026-12-29', 0, -1570);
    const open = await read(id);
    const salaries = { kind: 'payroll_out', number: expect.any(String), date: '2026-12-28', amount: '-1570.0000' };
    expect(open.unmatchedBook).toMatchObject([salaries]);
    expect(open.lines[0].suggestion).toMatchObject(salaries);
    expect(open.lines[0].status).toBe('UNMATCHED');
    const line = open.lines[0].id as string;
    const match = (body: Record<string, unknown>) => call(app, 'POST', path(`bank-statement-lines/${line}/match`), { token, body });
    expect((await match({ kind: 'claim_out', id: open.unmatchedBook[0].id })).body.code).toBe('book_entry_not_found');
    expect((await match({ kind: 'payroll_out', id: open.unmatchedBook[0].id })).body).toMatchObject({ status: 'MATCHED', match: { kind: 'payroll_out' } });
    expect(await read(id)).toMatchObject({ unmatchedBook: [], lines: [{ match: salaries }], reconciliation: { difference: '0.0000', reconciled: true } });

    // A second account on the same ledger account no longer offers it; undone, both do again.
    const other = (await call(app, 'POST', path('cash-accounts'), { token, body: { code: 'SAL-BANK2', name: 'Bank 2', accountType: 'BANK', currency, glAccountId: acc.bank } })).body.id as string;
    const activity = async (account: string) => (await call(app, 'GET', path(`cash-accounts/${account}/activity`), { token })).body;
    expect((await activity(other)).entries).toEqual([]);
    expect(await activity(bank)).toMatchObject({ totalOut: '1570.0000', closing: '-1570.0000', entries: [{ kind: 'payroll_out', paymentMethod: 'PAYROLL', amount: '1570.0000', journalId: open.unmatchedBook[0].id }] });
    expect((await call(app, 'DELETE', path(`bank-statement-lines/${line}/match`), { token })).body.status).toBe('UNMATCHED');
    expect((await activity(other)).entries).toHaveLength(1);
    expect((await call(app, 'POST', path(`bank-statements/${id}/match-suggested`), { token, body: {} })).body.matched).toBe(1);
    await data.owner.query('DELETE FROM cash_account WHERE id = $1', [other]);
  });

  it('reconciles the payroll liabilities to the ledger, as of a date', async () => {
    const before = await reconcile('2026-12-24');
    expect(before).toMatchObject({ runCount: 0, register: '0.0000', ledgerBalance: '0.0000', unexplained: '0.0000' });

    const unpaid = await reconcile('2026-12-26', auditorToken);
    expect(unpaid).toMatchObject({ runCount: 1, unpaidNetPay: '1570.0000', register: '2187.0000', ledgerBalance: '2187.0000', difference: '0.0000', unexplained: '0.0000' });
    expect(unpaid.accounts).toEqual([
      expect.objectContaining({ code: '2200', netPay: '1570.0000', register: '1570.0000', ledger: '1570.0000' }),
      expect.objectContaining({ code: '2210', deductions: '230.0000', register: '230.0000', ledger: '230.0000' }),
      expect.objectContaining({ code: '2220', contributions: '387.0000', register: '387.0000', ledger: '387.0000' }),
    ]);

    const paid = await reconcile('2026-12-31');
    expect(paid).toMatchObject({ unpaidNetPay: '0.0000', register: '617.0000', ledgerBalance: '617.0000', unexplained: '0.0000' });

    // Paying the deductions over to the authorities: no more than is owed, by those allowed, and out of the register.
    const remit = (body: Record<string, unknown>, as = token) => call(app, 'POST', path('payroll-remittances'), {
      token: as, body: { kind: 'DEDUCTIONS', paymentDate: '2026-12-30', amount: '230', paidFromAccountId: acc.bank, idempotencyKey: randomUUID(), reference: 'NSSF Dec', ...body },
    });
    expect((await remit({}, officerToken)).status).toBe(403);
    const over = await remit({ amount: '230.01' });
    expect(over.body).toMatchObject({ code: 'payroll_remittance_exceeds', details: { owed: '230.0000' } });
    expect((await remit({ paidFromAccountId: acc.wages })).status).toBe(400);
    const key = randomUUID();
    const remitted = await remit({ idempotencyKey: key });
    expect(remitted.status).toBe(201);
    expect(await journalLines(remitted.body.journal_id)).toEqual([
      { code: '2210', debit: '230.0000', credit: '0.0000', source: 'PAYROLL_REMITTANCE' },
      { code: '1000', debit: '0.0000', credit: '230.0000', source: 'PAYROLL_REMITTANCE' },
    ]);
    expect((await remit({ idempotencyKey: key })).status).toBe(200);
    expect((await remit({ amount: '1' })).body.code).toBe('payroll_remittance_exceeds');
    const cash = (await data.owner.query("SELECT id FROM cash_account WHERE legal_entity_id = $1 AND code = 'SAL-BANK'", [T.entityId])).rows[0].id;
    expect((await call(app, 'GET', path(`cash-accounts/${cash}/activity`), { token })).body.entries[0])
      .toMatchObject({ kind: 'remittance_out', partyName: 'DEDUCTIONS', amount: '230.0000', reference: 'NSSF Dec', paymentMethod: 'REMITTANCE' });
    const list = await call(app, 'GET', path('payroll-remittances'), { token: auditorToken });
    expect(list.body).toMatchObject({ outstanding: { deductions: '0.0000', contributions: '387.0000' }, remittances: [expect.objectContaining({
      kind: 'DEDUCTIONS', amount: '230.0000', liability_account_code: '2210', paid_from_account_code: '1000', created_by_name: expect.any(String),
    })] });
    const afterRemit = await reconcile('2026-12-31');
    expect(afterRemit).toMatchObject({ register: '387.0000', ledgerBalance: '387.0000', difference: '0.0000', otherEntriesTotal: '0.0000', unexplained: '0.0000' });

    // Paying contributions over by hand: listed, so explained.
    const journalId = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description, posted_at, posted_by)
       VALUES ($1, $2, 'JE-NSSF-1', 'MANUAL', '2026-12-30', '2026-12-30', $3, 'USD', 1, 'USD', $4, $5, 'POSTED', 'NSSF contributions paid over', NOW(), $5)
       RETURNING id`,
      [T.tenantId, T.entityId, T.periodId, randomUUID(), userId]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate, description)
       VALUES ($1, 1, $2, 387, 0, 'USD', 1, 'paid over'), ($1, 2, $3, 0, 387, 'USD', 1, 'paid over')`,
      [journalId, acc.contributions, acc.bank]
    );
    const byHand = await reconcile('2026-12-31');
    expect(byHand).toMatchObject({ register: '387.0000', ledgerBalance: '0.0000', difference: '-387.0000', otherEntriesTotal: '-387.0000', unexplained: '0.0000' });
    expect(byHand.otherEntries).toEqual([expect.objectContaining({ journalNumber: 'JE-NSSF-1', accountCode: '2220', amount: '-387.0000' })]);
  });

  it('lists a run recorded without a journal', async () => {
    await data.owner.query(
      `INSERT INTO payroll_run (tenant_id, legal_entity_id, run_number, payroll_date, status, gross_total, net_total, idempotency_key, created_by)
       VALUES ($1, $2, 'PR-OLD', '2026-12-01', 'POSTED', 500, 500, $3, $4)`,
      [T.tenantId, T.entityId, randomUUID(), userId]
    );
    const rec = await reconcile('2026-12-31');
    expect(rec.unpostedRuns).toEqual([expect.objectContaining({ runNumber: 'PR-OLD', gross: '500.0000' })]);
    expect(rec.unexplained).toBe('0.0000');
  });

  it('keeps a posted run and its lines fixed in the database, while paying it still works', async () => {
    const run = (await data.owner.query('SELECT id FROM payroll_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL LIMIT 1', [T.entityId])).rows[0];
    expect(run).toBeDefined();
    const refused = /^Payroll run .+ is posted: it cannot be changed$/;
    await expect(data.owner.query('UPDATE payroll_run SET gross_total = gross_total + 1 WHERE id = $1', [run.id])).rejects.toThrow(refused);
    await expect(data.owner.query('UPDATE payroll_line SET net_pay = net_pay + 1 WHERE run_id = $1', [run.id])).rejects.toThrow(refused);
    await expect(data.owner.query('DELETE FROM payroll_line WHERE run_id = $1', [run.id])).rejects.toThrow(refused);
    const client = await data.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE payroll_run SET paid_date = '2026-12-31', updated_at = now() WHERE id = $1", [run.id]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
