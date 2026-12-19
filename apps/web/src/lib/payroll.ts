/**
 * Payroll: employees, the company's payroll accounts, runs and their journals,
 * paying a run's net pay, and payroll's liabilities against the general ledger.
 */
import { readApiError } from './api-error';
import type { ReconciliationEntry } from './reconciliation';
import { typedAmount } from './amounts';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

export type Employee = {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
  employment_status: string;
  contract_start_date: string;
  contract_end_date: string | null;
  gross_salary: string;
};

export type PayrollRun = {
  id: string;
  run_number: string;
  payroll_date: string;
  status: string;
  gross_total: string;
  deduction_total: string;
  net_total: string;
  employer_cost_total: string;
  journal_id: string | null;
  journal_number: string | null;
  paid_date: string | null;
  payment_journal_id: string | null;
  payment_journal_number: string | null;
  employee_count: number;
};

export const PAYROLL_ACCOUNT_FIELDS = [
  { field: 'wagesExpenseAccountId', type: 'EXPENSE' },
  { field: 'employerCostExpenseAccountId', type: 'EXPENSE' },
  { field: 'netPayAccountId', type: 'LIABILITY' },
  { field: 'deductionsAccountId', type: 'LIABILITY' },
  { field: 'contributionsAccountId', type: 'LIABILITY' },
] as const;
export type PayrollAccountField = (typeof PAYROLL_ACCOUNT_FIELDS)[number]['field'];
export type PayrollAccounts = Record<PayrollAccountField, string>;

export const blankPayrollAccounts = (): PayrollAccounts => ({
  wagesExpenseAccountId: '', employerCostExpenseAccountId: '', netPayAccountId: '', deductionsAccountId: '', contributionsAccountId: '',
});

/** The accounts to save, or the first problem (the API checks the same). */
export function payrollAccountsProblem(form: PayrollAccounts): 'missing' | 'netPayShared' | null {
  if (PAYROLL_ACCOUNT_FIELDS.some(({ field }) => !form[field])) return 'missing';
  if (form.netPayAccountId === form.deductionsAccountId || form.netPayAccountId === form.contributionsAccountId) return 'netPayShared';
  return null;
}

export type EmployeeForm = { employeeNumber: string; firstName: string; lastName: string; contractStartDate: string; grossSalary: string };
export const blankEmployee = (): EmployeeForm => ({ employeeNumber: '', firstName: '', lastName: '', contractStartDate: '', grossSalary: '' });

export function employeeRequest(form: EmployeeForm): { body: Record<string, unknown> } | { problem: 'number' | 'name' | 'start' | 'salary' } {
  if (!form.employeeNumber.trim()) return { problem: 'number' };
  if (!form.firstName.trim() || !form.lastName.trim()) return { problem: 'name' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.contractStartDate)) return { problem: 'start' };
  const salary = form.grossSalary.trim() === '' ? 0 : Number(form.grossSalary);
  if (!Number.isFinite(salary) || salary < 0) return { problem: 'salary' };
  return {
    body: {
      employeeNumber: form.employeeNumber.trim(), firstName: form.firstName.trim(), lastName: form.lastName.trim(),
      contractStartDate: form.contractStartDate, grossSalary: salary > 0 ? typedAmount(form.grossSalary) : '0',
    },
  };
}

/** One employee's line on a run being prepared; the amounts as typed. */
export type RunLineForm = { employeeId: string; include: boolean; grossPay: string; deductions: string; contributions: string };
export type RunForm = { runNumber: string; payrollDate: string; lines: RunLineForm[] };

/** A run for every active employee, at their salary. */
export function blankRun(employees: Employee[], payrollDate: string): RunForm {
  return {
    runNumber: '',
    payrollDate,
    lines: employees.filter((e) => e.employment_status === 'ACTIVE').map((e) => ({
      employeeId: e.id, include: true, grossPay: String(Number(e.gross_salary) || ''), deductions: '', contributions: '',
    })),
  };
}

const amountOf = (typed: string) => (typed.trim() === '' ? 0 : Number(typed));
const cents = (n: number) => Math.round(n * 10000);

export type RunProblem = 'number' | 'date' | 'noLines' | 'amount' | 'deductions' | 'nothing';

/** The run to send, or the first problem. Deductions may not exceed gross pay (the API checks the same). */
export function runRequest(form: RunForm, idempotencyKey: string): { body: Record<string, unknown> } | { problem: RunProblem } {
  if (!form.runNumber.trim()) return { problem: 'number' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.payrollDate)) return { problem: 'date' };
  const included = form.lines.filter((l) => l.include);
  if (included.length === 0) return { problem: 'noLines' };
  const lines = [];
  let nothing = 0;
  for (const line of included) {
    const grossPay = amountOf(line.grossPay);
    const employeeDeductions = amountOf(line.deductions);
    const employerContributions = amountOf(line.contributions);
    if (![grossPay, employeeDeductions, employerContributions].every((n) => Number.isFinite(n) && n >= 0)) return { problem: 'amount' };
    if (cents(employeeDeductions) > cents(grossPay)) return { problem: 'deductions' };
    if (grossPay === 0 && employerContributions === 0) nothing += 1;
    // Sent as typed, exact (gap G-14).
    lines.push({ employeeId: line.employeeId, grossPay: typedAmount(line.grossPay), employeeDeductions: typedAmount(line.deductions), employerContributions: typedAmount(line.contributions) });
  }
  if (nothing === lines.length) return { problem: 'nothing' };
  return { body: { runNumber: form.runNumber.trim(), payrollDate: form.payrollDate, lines, idempotencyKey } };
}

/** The run's totals as typed, for showing before it is sent. */
export function runFormTotals(form: RunForm): { gross: number; deductions: number; net: number; contributions: number } {
  const sum = (pick: (l: RunLineForm) => string) =>
    form.lines.filter((l) => l.include).reduce((total, l) => total + (Number.isFinite(amountOf(pick(l))) ? cents(amountOf(pick(l))) : 0), 0) / 10000;
  const gross = sum((l) => l.grossPay);
  const deductions = sum((l) => l.deductions);
  return { gross, deductions, net: (cents(gross) - cents(deductions)) / 10000, contributions: sum((l) => l.contributions) };
}

export async function listEmployees(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Employee[]> {
  const response = await fetcher(`${base(entityId)}/payroll-employees`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the employees');
  return (await response.json()).employees;
}

export async function createEmployee(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<Employee> {
  const response = await fetcher(`${base(entityId)}/payroll-employees`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the employee');
  return response.json();
}

/** The company's payroll accounts, or null when none are set yet. */
export async function loadPayrollAccounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<PayrollAccounts | null> {
  const response = await fetcher(`${base(entityId)}/payroll-accounts`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'Unable to load the payroll accounts');
  return response.json();
}

export async function savePayrollAccounts(token: string | null, entityId: string, body: PayrollAccounts, fetcher: Fetch = fetch): Promise<PayrollAccounts> {
  const response = await fetcher(`${base(entityId)}/payroll-accounts`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to save the payroll accounts');
  return response.json();
}

export async function listRuns(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<PayrollRun[]> {
  const response = await fetcher(`${base(entityId)}/payroll-runs`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the payroll runs');
  return (await response.json()).runs;
}

export async function createRun(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<PayrollRun> {
  const response = await fetcher(`${base(entityId)}/payroll-runs`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to run payroll');
  return response.json();
}

export async function payRun(
  token: string | null, entityId: string, runId: string, body: { paymentDate: string; paidFromAccountId: string }, fetcher: Fetch = fetch
): Promise<PayrollRun> {
  const response = await fetcher(`${base(entityId)}/payroll-runs/${encodeURIComponent(runId)}/payment`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to pay the run');
  return response.json();
}

export type PayrollReconciliation = {
  asOfDate: string;
  currency: string;
  runCount: number;
  unpaidNetPay: string;
  register: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{
    accountId: string; code: string; name: string;
    netPay: string; deductions: string; contributions: string; register: string; ledger: string; difference: string;
  }>;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unpostedRuns: Array<{ runId: string; runNumber: string; payrollDate: string; gross: string; net: string }>;
  unexplained: string;
};

export async function loadPayrollReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<PayrollReconciliation | null> {
  const response = await fetcher(`${base(entityId)}/payroll-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`, {
    headers: headers(token), cache: 'no-store',
  });
  if (!response.ok) return null;
  return response.json();
}

/** Agrees with the ledger; differs only by what is listed; or differs by more than that. */
export function payrollState(r: PayrollReconciliation): 'agrees' | 'explained' | 'unexplained' {
  if (Number(r.unexplained) !== 0) return 'unexplained';
  return Number(r.difference) === 0 ? 'agrees' : 'explained';
}
