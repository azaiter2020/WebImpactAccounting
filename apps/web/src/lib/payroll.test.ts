import { describe, expect, it, vi } from 'vitest';
import {
  blankEmployee, blankPayrollAccounts, blankRun, employeeChanges, employeeRequest, loadPayrollAccounts, payRun, payrollAccountsProblem, payrollState,
  instalmentRecoveries, lineToPay, loadClearance, runActions, runFormTotals, runRecovers, runRequest, setRecoveries, unpaidLeaveDays, type Employee, type PayrollReconciliation, type RunForm,
} from './payroll';

const employee = (over: Partial<Employee>): Employee => ({
  id: 'e1', employee_number: 'E-1', first_name: 'Rana', last_name: 'Haddad', employment_status: 'ACTIVE',
  contract_start_date: '2026-01-01', contract_end_date: null, gross_salary: '1000.0000', ...over,
});

describe('payroll runs', () => {
  const form = (over: Partial<RunForm> = {}): RunForm => ({
    runNumber: ' PR-12 ', payrollDate: '2026-12-25',
    lines: [
      { employeeId: 'e1', include: true, grossPay: '1000', deductions: '150', contributions: '215' },
      { employeeId: 'e2', include: false, grossPay: '800', deductions: '', contributions: '' },
    ],
    ...over,
  });

  it('starts a run with every active employee at their salary', () => {
    const run = blankRun([employee({}), employee({ id: 'e2', employment_status: 'TERMINATED' }), employee({ id: 'e3', gross_salary: '0.0000' })], '2026-12-25');
    expect(run.lines).toEqual([
      { employeeId: 'e1', include: true, grossPay: '1000', deductions: '', contributions: '' },
      { employeeId: 'e3', include: true, grossPay: '', deductions: '', contributions: '' },
    ]);
  });

  it('sends the included employees only, blanks as zero', () => {
    expect(runRequest(form(), 'k')).toEqual({
      body: {
        runNumber: 'PR-12', payrollDate: '2026-12-25', idempotencyKey: 'k',
        lines: [{ employeeId: 'e1', grossPay: '1000', employeeDeductions: '150', employerContributions: '215' }],
      },
    });
  });

  it('refuses deductions above gross pay, bad amounts, and a run that pays nothing', () => {
    const line = (over: object) => form({ lines: [{ employeeId: 'e1', include: true, grossPay: '100', deductions: '', contributions: '', ...over }] });
    expect(runRequest(line({ deductions: '100.01' }), 'k')).toEqual({ problem: 'deductions' });
    expect(runRequest(line({ grossPay: '-1' }), 'k')).toEqual({ problem: 'amount' });
    expect(runRequest(line({ grossPay: 'abc' }), 'k')).toEqual({ problem: 'amount' });
    expect(runRequest(line({ grossPay: '0' }), 'k')).toEqual({ problem: 'nothing' });
    expect(runRequest(form({ runNumber: ' ' }), 'k')).toEqual({ problem: 'number' });
    expect(runRequest(form({ runNumber: ' ' }), 'k', true)).toHaveProperty('body.runNumber', '');
    expect(runRequest(form({ lines: [] }), 'k')).toEqual({ problem: 'noLines' });
  });

  it('totals what is included, without float drift', () => {
    const totals = runFormTotals(form({
      lines: [
        { employeeId: 'a', include: true, grossPay: '0.1', deductions: '0.05', contributions: '0.2' },
        { employeeId: 'b', include: true, grossPay: '0.2', deductions: '', contributions: '0.1' },
        { employeeId: 'c', include: false, grossPay: '99', deductions: '', contributions: '' },
      ],
    }));
    expect(totals).toEqual({ gross: 0.3, deductions: 0.05, net: 0.25, contributions: 0.3 });
  });
});

describe('employees and payroll accounts', () => {
  it('asks for a number, a name and a start date', () => {
    const ok = { ...blankEmployee(), employeeNumber: ' E-7 ', firstName: 'Rana', lastName: 'Haddad', contractStartDate: '2026-01-01' };
    expect(employeeRequest(ok)).toEqual({ body: { employeeNumber: 'E-7', firstName: 'Rana', lastName: 'Haddad', contractStartDate: '2026-01-01', grossSalary: '0' } });
    expect(employeeRequest({ ...ok, lastName: '' })).toEqual({ problem: 'name' });
    expect(employeeRequest({ ...ok, employeeNumber: ' ' })).toEqual({ problem: 'number' });
    expect(employeeRequest({ ...ok, employeeNumber: ' ' }, true)).toEqual({ body: { employeeNumber: '', firstName: 'Rana', lastName: 'Haddad', contractStartDate: '2026-01-01', grossSalary: '0' } });
    expect(employeeRequest({ ...ok, contractStartDate: '' })).toEqual({ problem: 'start' });
    expect(employeeRequest({ ...ok, grossSalary: '-5' })).toEqual({ problem: 'salary' });
  });

  it('needs all five accounts, net pay on its own', () => {
    const all = { wagesExpenseAccountId: 'w', employerCostExpenseAccountId: 'e', netPayAccountId: 'n', deductionsAccountId: 'd', contributionsAccountId: 'd' };
    expect(payrollAccountsProblem(all)).toBeNull();
    expect(payrollAccountsProblem(blankPayrollAccounts())).toBe('missing');
    expect(payrollAccountsProblem({ ...all, deductionsAccountId: 'n' })).toBe('netPayShared');
  });

  it('reads no accounts yet as null, and sends a payment to the run', async () => {
    const missing = vi.fn(async () => new Response('{}', { status: 404 }));
    expect(await loadPayrollAccounts('t', 'ent', missing)).toBeNull();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'r1', paid_date: '2026-12-28' }), { status: 201 }));
    await payRun('t', 'ent', 'r1', { paymentDate: '2026-12-28', paidFromAccountId: 'bank' }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/ent/payroll-runs/r1/payment', expect.objectContaining({ method: 'POST' }));
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'Payroll run PR-1 was paid on 2026-12-28' }), { status: 409 }));
    await expect(payRun('t', 'ent', 'r1', { paymentDate: '2026-12-29', paidFromAccountId: 'bank' }, refused)).rejects.toThrow('was paid on');
  });

  it('says whether payroll agrees with the ledger', () => {
    const r = (over: Partial<PayrollReconciliation>) => ({ difference: '0.0000', unexplained: '0.0000', ...over }) as PayrollReconciliation;
    expect(payrollState(r({}))).toBe('agrees');
    expect(payrollState(r({ difference: '-230.0000' }))).toBe('explained');
    expect(payrollState(r({ difference: '5.0000', unexplained: '5.0000' }))).toBe('unexplained');
  });
});

describe('advances recovered through payroll', () => {
  it('pays the net pay less what is recovered, and offers no payment when nothing is left', () => {
    expect(lineToPay({ netPay: '900.0000', advanceRecovery: '250.0000' })).toBe('650');
    expect(lineToPay({ netPay: '900.0000' })).toBe('900');
    expect(runRecovers({ advance_recovery_total: '0.0000' })).toBe(false);
    expect(runRecovers({ advance_recovery_total: '250.0000' })).toBe(true);
    const posted = { status: 'POSTED', created_by: 'a', submitted_by: 'b', paid_date: null, journal_id: 'j', net_total: '900.0000' };
    expect(runActions({ ...posted, net_to_pay: '650.0000' }, 'c', { run: true, approve: true, pay: true }).pay).toBe(true);
    expect(runActions({ ...posted, net_to_pay: '0.0000' }, 'c', { run: true, approve: true, pay: true }).pay).toBe(false);
  });

  it('proposes each agreed instalment, oldest advance first, within what is open and the net pay', () => {
    const adv = (id: string, employeeId: string, advanceDate: string, open: string, instalment: string | null) => ({ id, employeeId, advanceDate, number: id, open, instalment });
    const lines = [{ employeeId: 'e1', netPay: '500.0000' }, { employeeId: 'e2', netPay: '900.0000' }];
    expect(instalmentRecoveries([
      adv('A2', 'e1', '2026-11-01', '1000.0000', '400.0000'),
      adv('A1', 'e1', '2026-10-01', '300.0000', '350.0000'), // older: first, only 300 open
      adv('A3', 'e2', '2026-10-01', '1000.0000', null), // no instalment
      adv('A4', 'e2', '2026-10-01', '0.0000', '50.0000'), // nothing open
      adv('A5', 'e3', '2026-10-01', '1000.0000', '50.0000'), // not on the run
    ], lines)).toEqual({ A1: '300', A2: '200' }); // 500 net: 300 then the 200 left
  });

  it('replaces the run’s recoveries', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    await setRecoveries('tok', 'ent', 'r1', [{ employeeId: 'e1', advanceId: 'a1', amount: '250' }], fetcher as unknown as typeof fetch);
    const [url, init] = (fetcher.mock.calls as unknown as Array<[string, NonNullable<Parameters<typeof fetch>[1]>]>)[0]!;
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
      '/api/v1/entities/ent/payroll-runs/r1/advance-recoveries', 'PUT', { recoveries: [{ employeeId: 'e1', advanceId: 'a1', amount: '250' }] },
    ]);
  });
});

describe('what is outstanding with an employee', () => {
  it('reads it from the employee', async () => {
    const body = { assets: [], advances: [], claims: [], balance: { owes: '0.0000', owed: '0.0000' }, clear: true };
    const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    expect(await loadClearance('tok', 'ent', 'e 1', fetcher as unknown as typeof fetch)).toEqual(body);
    expect((fetcher.mock.calls as unknown as Array<[string]>)[0]![0]).toBe('/api/v1/entities/ent/payroll-employees/e%201/clearance');
  });
});

describe('unpaid leave on a run line', () => {
  it('adds up the approved requests, none when there are none', () => {
    expect(unpaidLeaveDays({})).toBe(0);
    expect(unpaidLeaveDays({ unpaidLeave: [{ id: 'a', startDate: '2026-12-01', endDate: '2026-12-02', days: '2.00' }, { id: 'b', startDate: '2026-12-10', endDate: '2026-12-10', days: '0.50' }] })).toBe(2.5);
  });
});

describe('employeeChanges', () => {
  it('sends only what was changed since the form was opened', () => {
    const opened = { firstName: 'Rana', grossSalary: '1000', bankAccountRef: 'LB12', jobTitle: '' };
    expect(employeeChanges(opened, { ...opened, jobTitle: ' Clerk ' })).toEqual({ jobTitle: 'Clerk' });
    expect(employeeChanges(opened, { ...opened, bankAccountRef: '', grossSalary: '' })).toEqual({ bankAccountRef: null, grossSalary: '0' });
    expect(employeeChanges(opened, { ...opened, firstName: ' ' })).toEqual({ firstName: '' });
    expect(employeeChanges(opened, opened)).toEqual({});
  });
});
