import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

/**
 * Pay items, employees' own items, runs worked out from them, changing a
 * draft, payslips and ending a contract (migration 20261220150000). The rates
 * here are made up for the test: the company sets its own (PD-007).
 */
describe.skipIf(!integrationEnabled)('payroll worked out from pay items', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let adminToken: string;
  let officerToken: string;
  let officerEmail: string;
  let chiefEmail: string;
  let chiefToken: string;
  let auditorToken: string;
  const acc: Record<string, string> = {};
  const item: Record<string, string> = {};
  const emp: Record<string, string> = {};
  let runId: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;
  const addItem = (body: Record<string, unknown>, as = officerToken) => call(app, 'POST', path('payroll-elements'), { token: as, body });
  /** An employee's line of a run, as far as these tests read it. */
  type PayLine = {
    employeeId: string; grossPay: string; employeeDeductions: string; employerContributions: string; netPay: string;
    items: Array<{ code: string }>; hours: Record<string, string>; unpaidLeave: unknown[];
  };
  const line = (body: { lines: PayLine[] }, employeeId: string) => body.lines.find((l) => l.employeeId === employeeId)!;
  const amounts = (l: PayLine) => [l.grossPay, l.employeeDeductions, l.employerContributions, l.netPay].map(Number);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('payroll-calc');
    adminToken = (await login(app, (await data.user('pc-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    officerEmail = (await data.user('pc-officer', { tenant: T, role: 'payroll_officer' })).email;
    officerToken = (await login(app, officerEmail)).accessToken;
    chiefEmail = (await data.user('pc-chief', { tenant: T, role: 'chief_accountant' })).email;
    chiefToken = (await login(app, chiefEmail)).accessToken;
    auditorToken = (await login(app, (await data.user('pc-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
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
    expect((await call(app, 'PUT', path('payroll-accounts'), {
      token: adminToken,
      body: {
        wagesExpenseAccountId: acc.wages, employerCostExpenseAccountId: acc.employerCost, netPayAccountId: acc.netPay,
        deductionsAccountId: acc.deductions, contributionsAccountId: acc.contributions,
      },
    })).status).toBe(200);
    for (const [n, salary, start] of [['E-1', '1000', '2026-01-01'], ['E-2', '800', '2026-01-01'], ['E-3', '900', '2027-01-01'], ['E-4', '700', '2026-01-01']] as const) {
      const res = await call(app, 'POST', path('payroll-employees'), {
        token: officerToken, body: { employeeNumber: n, firstName: 'Rana', lastName: n, nameAr: 'رنا', jobTitle: 'Clerk', contractStartDate: start, grossSalary: salary },
      });
      expect(res.status).toBe(201);
      emp[n] = res.body.id;
    }
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('sets up pay items, refusing what cannot work, for those allowed', async () => {
    expect((await addItem({ code: 'X', name: 'X', kind: 'EARNING', calculation: 'FIXED' }, auditorToken)).status).toBe(403);
    expect((await addItem({ code: 'X', name: 'X', kind: 'EARNING', calculation: 'BRACKETS', brackets: [{ upTo: null, rate: '5' }] })).body.code)
      .toBe('payroll_element_earning_calculation');
    expect((await addItem({ code: 'X', name: 'X', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', rate: '150' })).status).toBe(400);
    expect((await addItem({ code: 'X', name: 'X', kind: 'DEDUCTION', calculation: 'FIXED', taxable: false })).body.code).toBe('payroll_element_taxable_earning');
    expect((await addItem({ code: 'X', name: 'X', kind: 'EARNING', calculation: 'FIXED', roundUpTo: '10' })).body.code).toBe('payroll_element_round_up_table');
    expect((await addItem({ code: 'X', name: 'X', kind: 'CONTRIBUTION', calculation: 'FIXED', inGrossBase: false })).body.code).toBe('payroll_element_gross_base_earning');
    for (const [key, body] of [
      ['housing', { code: 'HOUSING', name: 'Housing', nameAr: 'سكن', kind: 'EARNING', calculation: 'FIXED', amount: '200', appliesToAll: true }],
      ['bonus', { code: 'BONUS', name: 'Bonus', kind: 'EARNING', calculation: 'FIXED', amount: '0' }],
      ['ss', { code: 'SS', name: 'Social security', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', rate: '3', preTax: true, appliesToAll: true, sortOrder: 1 }],
      ['tax', { code: 'TAX', name: 'Income tax', kind: 'DEDUCTION', calculation: 'BRACKETS', brackets: [{ upTo: '500', rate: '0' }, { upTo: null, rate: '10' }], appliesToAll: true, sortOrder: 2 }],
      ['employer', { code: 'EMPCON', name: 'Employer contribution', kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', rate: '8', appliesToAll: true }],
    ] as const) {
      const res = await addItem(body);
      expect(res.status).toBe(201);
      item[key] = res.body.id;
    }
    expect((await addItem({ code: 'housing', name: 'Again', kind: 'EARNING', calculation: 'FIXED' })).status).toBe(409);
    const list = await call(app, 'GET', path('payroll-elements'), { token: auditorToken });
    expect(list.body.elements.map((e: { code: string }) => e.code).sort()).toEqual(['BONUS', 'EMPCON', 'HOUSING', 'SS', 'TAX']);
    const renamed = await call(app, 'PATCH', path(`payroll-elements/${item.housing}`), { token: officerToken, body: { name: 'Housing allowance' } });
    expect(renamed.body).toMatchObject({ name: 'Housing allowance', amount: '200.0000', appliesToAll: true, taxable: true, inGrossBase: true, roundUpTo: null });
    // A table's rounding step is kept and can be taken off again.
    const rounded = await call(app, 'PATCH', path(`payroll-elements/${item.tax}`), { token: officerToken, body: { roundUpTo: '5' } });
    expect(rounded.body).toMatchObject({ roundUpTo: '5.0000', amount: '0.0000' });
    expect((await call(app, 'PATCH', path(`payroll-elements/${item.tax}`), { token: officerToken, body: { roundUpTo: null } })).body.roundUpTo).toBeNull();
  });

  it('gives employees their own items, and ends a contract', async () => {
    const give = (employee: string, element: string, body: Record<string, unknown>) =>
      call(app, 'PUT', path(`payroll-employees/${employee}/elements/${element}`), { token: officerToken, body });
    expect((await give(emp['E-1']!, item.bonus!, { amount: '100' })).status).toBe(200);
    expect((await give(emp['E-1']!, item.bonus!, { rate: '5' })).body.code).toBe('payroll_element_no_rate');
    expect((await give(emp['E-1']!, item.bonus!, { excluded: true })).body.code).toBe('payroll_element_not_for_all');
    expect((await give(emp['E-1']!, item.ss!, { amount: '5' })).body.code).toBe('payroll_element_no_amount');
    // A tax table takes an employee's own tax-free allowance (family deductions); taken off again so the run below is unchanged.
    expect((await give(emp['E-2']!, item.tax!, { amount: '50' })).body).toMatchObject({ amount: '50' });
    expect((await call(app, 'DELETE', path(`payroll-employees/${emp['E-2']}/elements/${item.tax}`), { token: officerToken })).status).toBe(204);
    const one = await call(app, 'GET', path(`payroll-employees/${emp['E-1']}`), { token: auditorToken });
    expect(one.body.items.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(['HOUSING', 'BONUS', 'SS', 'TAX', 'EMPCON']));
    expect(one.body.assignments).toEqual([expect.objectContaining({ code: 'BONUS', amount: '100.0000' })]);

    const end = (employee: string, body: Record<string, unknown>) => call(app, 'POST', path(`payroll-employees/${employee}/terminate`), { token: officerToken, body });
    expect((await end(emp['E-4']!, { endDate: '2025-12-31', reason: 'x' })).body.code).toBe('validation_contract_dates');
    const ended = await end(emp['E-4']!, { endDate: '2026-10-31', reason: 'Resigned' });
    expect(ended.body).toMatchObject({ employment_status: 'TERMINATED', contract_end_date: '2026-10-31', termination_reason: 'Resigned' });
    expect((await end(emp['E-4']!, { endDate: '2026-10-31', reason: 'again' })).body.code).toBe('employee_terminated');
    expect((await call(app, 'PATCH', path(`payroll-employees/${emp['E-4']}`), { token: officerToken, body: { jobTitle: 'x' } })).body.code).toBe('employee_terminated');
  });

  it('keeps both changes when two people edit one employee at once', async () => {
    const patch = (body: Record<string, unknown>) => call(app, 'PATCH', path(`payroll-employees/${emp['E-3']}`), { token: officerToken, body });
    for (let i = 1; i <= 5; i++) {
      const answers = await Promise.all([patch({ grossSalary: String(900 + i) }), patch({ bankAccountRef: `BANK-${i}` }), patch({ jobTitle: `Clerk ${i}` })]);
      expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
      const now = (await call(app, 'GET', path(`payroll-employees/${emp['E-3']}`), { token: officerToken })).body;
      expect(now).toMatchObject({ gross_salary: `${900 + i}.0000`, bank_account_ref: `BANK-${i}`, job_title: `Clerk ${i}` });
    }
  });

  it('works a run out for everyone employed on its date', async () => {
    const res = await call(app, 'POST', path('payroll-runs'), {
      token: officerToken, body: { runNumber: 'PR-12', payrollDate: '2026-12-25', idempotencyKey: randomUUID() },
    });
    expect(res.status).toBe(201);
    runId = res.body.id;
    // E-3 has not started; E-4 left before December.
    expect(res.body.lines.map((l: { employeeNumber: string }) => l.employeeNumber)).toEqual(['E-1', 'E-2']);
    // E-1: 1000 + 200 + 100 = 1300; SS 3% = 39; tax on 1261: 761 at 10% = 76.10; employer 8% = 104.
    expect(amounts(line(res.body, emp['E-1']!))).toEqual([1300, 115.1, 104, 1184.9]);
    expect(line(res.body, emp['E-1']!).items.find((i: { code: string }) => i.code === 'TAX')).toMatchObject({ base: expect.stringMatching(/^1261/), overridden: false });
    // E-2: 800 + 200 = 1000; SS 30; tax on 970: 47; employer 80.
    expect(amounts(line(res.body, emp['E-2']!))).toEqual([1000, 77, 80, 923]);
    expect(res.body).toMatchObject({ status: 'DRAFT', gross_total: '2300.0000', deduction_total: '192.1000', employer_cost_total: '184.0000', net_total: '2107.9000' });

    expect((await call(app, 'POST', path('payroll-runs'), {
      token: officerToken, body: { runNumber: 'PR-X', payrollDate: '2026-12-25', idempotencyKey: randomUUID(), employeeIds: [emp['E-3']] },
    })).body.code).toBe('employee_not_started');
  });

  it('flags a line whose basic pay is below the company minimum wage, without refusing it', async () => {
    const settings = (body: Record<string, unknown>, token = chiefToken) => call(app, 'PUT', path('payroll-settings'), { token, body });
    const flags = async () => Object.fromEntries(((await call(app, 'GET', path(`payroll-runs/${runId}`), { token: auditorToken })).body.lines as Array<{ employeeNumber: string; belowMinimumWage: string | null }>)
      .map((l) => [l.employeeNumber, l.belowMinimumWage]));
    expect(await flags()).toEqual({ 'E-1': null, 'E-2': null });
    expect((await call(app, 'GET', path('payroll-settings'), { token: auditorToken })).body).toEqual({ minimumMonthlyWage: null, source: null });
    expect((await settings({ minimumMonthlyWage: '900' }, officerToken)).status).toBe(403);
    expect((await settings({ minimumMonthlyWage: '-1' })).status).toBe(400);
    expect((await settings({ minimumMonthlyWage: '900' })).body).toEqual({ minimumMonthlyWage: '900.0000', source: null });
    // E-2's basic is 800, below 900, though housing takes the gross to 1000; E-1's basic 1000 is not.
    expect(await flags()).toEqual({ 'E-1': null, 'E-2': '900.0000' });
    expect((await settings({ minimumMonthlyWage: null })).body.minimumMonthlyWage).toBeNull();
    expect(await flags()).toEqual({ 'E-1': null, 'E-2': null });
  });

  it('pays overtime by the hour: hours typed on the line, kept when worked out again, refused for other items', async () => {
    expect((await addItem({ code: 'OT', name: 'Overtime', kind: 'EARNING', calculation: 'HOURLY', amount: '0', rate: '50' })).body.code).toBe('payroll_element_hourly_hours');
    expect((await addItem({ code: 'OT', name: 'Overtime', kind: 'DEDUCTION', calculation: 'HOURLY', amount: '200', rate: '50' })).body.code).toBe('payroll_element_hourly_earning');
    const ot = await addItem({ code: 'OT', name: 'Overtime', kind: 'EARNING', calculation: 'HOURLY', amount: '200', rate: '50' });
    expect(ot.status).toBe(201);
    const give = (body: Record<string, unknown>) => call(app, 'PUT', path(`payroll-employees/${emp['E-1']}/elements/${ot.body.id}`), { token: officerToken, body });
    expect((await give({ amount: '0' })).body.code).toBe('payroll_element_hourly_hours');
    expect((await give({})).status).toBe(200);
    const hours = (employee: string, h: string | null) => call(app, 'PUT', path(`payroll-runs/${runId}/lines/${employee}`), {
      token: officerToken, body: { hours: [{ elementId: ot.body.id, hours: h }] },
    });
    // E-2 is not paid with it; the housing item is not paid by the hour.
    expect((await hours(emp['E-2']!, '5')).body.code).toBe('payroll_element_not_hourly');
    expect((await call(app, 'PUT', path(`payroll-runs/${runId}/lines/${emp['E-1']}`), {
      token: officerToken, body: { hours: [{ elementId: item.housing, hours: '5' }] },
    })).body.code).toBe('payroll_element_not_hourly');
    expect((await hours(emp['E-1']!, '745')).status).toBe(400);
    // 1000 / 200 = 5 an hour; 10 hours at 150% = 75. Gross 1300 + 75; SS 3% of 1375 = 41.25; tax on 1333.75: 833.75 at 10% = 83.38.
    const typed = await hours(emp['E-1']!, '10');
    expect(typed.status, JSON.stringify(typed.body)).toBe(200);
    const e1 = line(typed.body, emp['E-1']!);
    expect(e1.items.find((i: { code: string }) => i.code === 'OT')).toMatchObject({ base: '5.0000', rate: '50.0000', amount: '75.0000' });
    expect(Number(e1.hours[ot.body.id])).toBe(10);
    expect(amounts(e1)).toEqual([1375, 124.63, 110, 1250.37]);
    const again = await call(app, 'POST', path(`payroll-runs/${runId}/recalculate`), { token: officerToken, body: {} });
    expect(amounts(line(again.body, emp['E-1']!))).toEqual([1375, 124.63, 110, 1250.37]);
    // Taken off again, and the item with it, so the run below is as before.
    expect(amounts(line((await hours(emp['E-1']!, null)).body, emp['E-1']!))).toEqual([1300, 115.1, 104, 1184.9]);
    expect((await call(app, 'DELETE', path(`payroll-employees/${emp['E-1']}/elements/${ot.body.id}`), { token: officerToken })).status).toBe(204);
    expect((await call(app, 'PATCH', path(`payroll-elements/${ot.body.id}`), { token: officerToken, body: { isActive: false } })).status).toBe(200);
    const after = await call(app, 'POST', path(`payroll-runs/${runId}/recalculate`), { token: officerToken, body: {} });
    expect(line(after.body, emp['E-1']!).items.map((i: { code: string }) => i.code)).not.toContain('OT');
  });

  it('shows approved unpaid leave in the run month on the line, without changing pay', async () => {
    const leave = async (start: string, end: string, days: string, leaveType = 'UNPAID') => {
      const made = await call(app, 'POST', path('employee-leave'), {
        token: officerToken, body: { employeeId: emp['E-1'], leaveType, startDate: start, endDate: end, days, idempotencyKey: randomUUID() },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect((await call(app, 'POST', path(`employee-leave/${made.body.id}/approve`), { token: chiefToken, body: {} })).status).toBe(200);
      return made.body.id as string;
    };
    const december = await leave('2026-11-30', '2026-12-02', '3');
    await leave('2026-11-10', '2026-11-11', '2');
    await leave('2026-12-14', '2026-12-14', '1', 'SICK');
    // Recorded but not approved: not shown.
    await call(app, 'POST', path('employee-leave'), {
      token: officerToken, body: { employeeId: emp['E-1'], leaveType: 'UNPAID', startDate: '2026-12-21', endDate: '2026-12-21', days: '1', idempotencyKey: randomUUID() },
    });
    const run = (await call(app, 'GET', path(`payroll-runs/${runId}`), { token: chiefToken })).body;
    expect(line(run, emp['E-1']!).unpaidLeave).toEqual([{ id: december, startDate: '2026-11-30', endDate: '2026-12-02', days: '3.00' }]);
    expect(line(run, emp['E-2']!).unpaidLeave).toEqual([]);
    expect(amounts(line(run, emp['E-1']!))).toEqual([1300, 115.1, 104, 1184.9]);

    // The payslip lists approved leave of every kind in the month, and the year's annual leave once an entitlement is set.
    const slip = async () => (await call(app, 'GET', path(`payroll-runs/${runId}/payslips/${emp['E-1']}`), { token: chiefToken })).body;
    expect(await slip()).toMatchObject({
      leave: [
        { leaveType: 'UNPAID', startDate: '2026-11-30', endDate: '2026-12-02', days: '3.00' },
        { leaveType: 'SICK', startDate: '2026-12-14', endDate: '2026-12-14', days: '1.00' },
      ],
      annualLeave: null,
    });
    await call(app, 'PUT', path(`payroll-employees/${emp['E-1']}/leave-entitlement`), { token: officerToken, body: { annualLeaveDays: '20' } });
    await leave('2026-08-03', '2026-08-05', '2.5', 'ANNUAL');
    expect((await slip()).annualLeave).toEqual({ year: 2026, entitlement: '20.00', taken: '2.50', left: '17.50' });
  });

  it('changes a draft: typed amounts, a changed salary worked in, an employee taken off and put back', async () => {
    const put = (employee: string, body: Record<string, unknown>) => call(app, 'PUT', path(`payroll-runs/${runId}/lines/${employee}`), { token: officerToken, body });
    const typed = await put(emp['E-2']!, { overrides: [{ elementId: item.housing, amount: '300' }] });
    expect(typed.status).toBe(200);
    expect(amounts(line(typed.body, emp['E-2']!))).toEqual([1100, 89.7, 88, 1010.3]);
    expect(line(typed.body, emp['E-2']!).items.find((i: { code: string }) => i.code === 'HOUSING')).toMatchObject({ overridden: true });
    expect((await put(emp['E-2']!, { overrides: [{ elementId: item.bonus, amount: '5' }] })).body.code).toBe('payroll_element_not_on_employee');
    expect((await put(emp['E-2']!, { grossPay: '1', employeeDeductions: '0', employerContributions: '0' })).body.code).toBe('payroll_line_calculated');
    const back = await put(emp['E-2']!, { overrides: [{ elementId: item.housing, amount: null }] });
    expect(amounts(line(back.body, emp['E-2']!))).toEqual([1000, 77, 80, 923]);

    // A raise, worked into the draft when it is recalculated.
    expect((await call(app, 'PATCH', path(`payroll-employees/${emp['E-2']}`), { token: officerToken, body: { grossSalary: '900' } })).status).toBe(200);
    const recalculated = await call(app, 'POST', path(`payroll-runs/${runId}/recalculate`), { token: officerToken, body: {} });
    expect(amounts(line(recalculated.body, emp['E-2']!))).toEqual([1100, 89.7, 88, 1010.3]);

    const off = await call(app, 'DELETE', path(`payroll-runs/${runId}/lines/${emp['E-2']}`), { token: officerToken });
    expect(off.body).toMatchObject({ employee_count: 1, gross_total: '1300.0000' });
    const on = await put(emp['E-2']!, { overrides: [] });
    expect(on.body).toMatchObject({ employee_count: 2, gross_total: '2400.0000' });
    // Someone who left before the run cannot be put on it.
    expect((await put(emp['E-4']!, { overrides: [] })).body.code).toBe('employee_inactive');
  });

  it('deletes a draft, but no posted run', async () => {
    const make = () => call(app, 'POST', path('payroll-runs'), {
      token: officerToken, body: { runNumber: '', payrollDate: '2026-12-25', idempotencyKey: randomUUID() },
    });
    await call(app, 'DELETE', `/entities/${T.entityId}/document-series/PAYROLL_RUN`, { token: adminToken });
    expect((await make()).body.code).toBe('payroll_run_number_needed');
    // Left empty, a run takes the series' next free number (a series cannot start on PR-12, already used).
    expect((await call(app, 'PUT', path('document-series/PAYROLL_RUN'), { token: adminToken, body: { prefix: 'PR-', nextNumber: 13, digits: 1 } })).status).toBe(200);
    const draft = await make();
    expect(draft.body.run_number).toBe('PR-13');
    expect((await call(app, 'DELETE', path(`payroll-runs/${draft.body.id}`), { token: auditorToken })).status).toBe(403);
    expect((await call(app, 'DELETE', path(`payroll-runs/${draft.body.id}`), { token: officerToken })).status).toBe(204);
    expect((await call(app, 'GET', path(`payroll-runs/${draft.body.id}`), { token: officerToken })).status).toBe(404);
  });

  it('posts the worked-out run when approved, with payslips', async () => {
    expect((await call(app, 'POST', path(`payroll-runs/${runId}/submit`), { token: officerToken, body: {} })).body.status).toBe('SUBMITTED');
    expect((await call(app, 'PUT', path(`payroll-runs/${runId}/lines/${emp['E-1']}`), { token: officerToken, body: { overrides: [] } })).body.code).toBe('payroll_run_status');
    const approved = await call(app, 'POST', path(`payroll-runs/${runId}/approve`), { token: chiefToken, body: {} });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'POSTED', gross_total: '2400.0000', journal_number: expect.stringMatching(/^PAYROLL-/) });
    // The people are named (by email when they have no profile name), for the printed register.
    expect(approved.body).toMatchObject({ created_by_name: officerEmail, submitted_by_name: officerEmail, approved_by_name: chiefEmail });

    const slip = await call(app, 'GET', path(`payroll-runs/${runId}/payslips/${emp['E-1']}`), { token: auditorToken });
    expect(slip.status).toBe(200);
    expect(slip.body).toMatchObject({
      run: { runNumber: 'PR-12', status: 'POSTED' },
      employee: { employeeNumber: 'E-1', nameAr: 'رنا', jobTitle: 'Clerk' },
      line: { calculated: true },
    });
    expect(slip.body.line.items.map((i: { code: string }) => i.code)).toEqual(['BASIC', 'BONUS', 'HOUSING', 'EMPCON', 'SS', 'TAX']);
    expect((await call(app, 'GET', path(`payroll-runs/${runId}/payslips/${emp['E-4']}`), { token: auditorToken })).body.code).toBe('payroll_line_not_found');

    // A contract cannot end before a run it was paid in.
    const end = await call(app, 'POST', path(`payroll-employees/${emp['E-1']}/terminate`), { token: officerToken, body: { endDate: '2026-12-20', reason: 'x' } });
    expect(end.body).toMatchObject({ code: 'employee_paid_after_end', details: { run: 'PR-12' } });
  });

  it('adds up what each employee was paid by item over posted runs in a window', async () => {
    const summary = (from: string, to: string) => call(app, 'GET', path(`payroll-summary?fromDate=${from}&toDate=${to}`), { token: auditorToken });
    const year = await summary('2026-01-01', '2026-12-31');
    expect(year.status).toBe(200);
    expect(year.body.runs.map((r: { runNumber: string }) => r.runNumber)).toEqual(['PR-12']);
    expect(year.body.items.map((i: { code: string }) => i.code)).toEqual(['BASIC', 'BONUS', 'HOUSING', 'SS', 'TAX', 'EMPCON']);
    expect(year.body.employees.map((e: { employeeNumber: string }) => e.employeeNumber)).toEqual(['E-1', 'E-2']);
    const e1 = year.body.employees[0];
    expect(e1).toMatchObject({ jobTitle: 'Clerk', runs: 1, typedRuns: 0, grossPay: '1300.0000', employeeDeductions: '115.1000', employerContributions: '104.0000', netPay: '1184.9000' });
    expect(e1.items[item.tax!]).toEqual({ amount: '76.1000', base: '1261.0000', allowance: '0.0000', hours: null });
    expect(e1.items.BASIC).toMatchObject({ amount: '1000.0000', base: null });
    expect(year.body.totals).toMatchObject({ grossPay: '2400.0000', netPay: '2195.2000' });
    // E-2 after the raise: 1100 gross, SS 33, tax on 1067 = 56.70.
    expect(year.body.totals.items[item.tax!]).toMatchObject({ amount: '132.8000', base: '2328.0000' });
    expect(year.body.totals.items[item.ss!]).toMatchObject({ amount: '72.0000', base: '2400.0000' });

    // Outside the window, nothing; dates the wrong way round or malformed are refused.
    expect((await summary('2026-01-01', '2026-11-30')).body).toMatchObject({ runs: [], employees: [], totals: { grossPay: '0' } });
    expect((await summary('2026-12-31', '2026-01-01')).body.code).toBe('dates_reversed');
    expect((await summary('2026-02-30', '2026-12-31')).status).toBe(400);
  });
});
