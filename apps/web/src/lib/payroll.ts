/**
 * Payroll: employees, the company's payroll accounts, runs and their journals,
 * paying a run's net pay, and payroll's liabilities against the general ledger.
 */
import { readApiError } from './api-error';
import type { ReconciliationEntry } from './reconciliation';
import { amountString, formatAmount, parseAmount, typedAmount } from './amounts';
import type { Translate } from './i18n';
import { toCsv } from './reports';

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
  /** Null: the reader may not see what people are paid. */
  gross_salary: string | null;
  name_ar?: string | null;
  job_title?: string | null;
  termination_reason?: string | null;
  social_security_number?: string | null;
  bank_account_ref?: string | null;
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
  /** Of the net pay, what is taken back for employees' advances; the rest is what is paid. */
  advance_recovery_total?: string;
  net_to_pay?: string;
  journal_id: string | null;
  journal_number: string | null;
  paid_date: string | null;
  payment_journal_id: string | null;
  payment_journal_number: string | null;
  employee_count: number;
  created_by?: string;
  submitted_by?: string | null;
  /** Everyone who changed what it pays. */
  edited_by_all?: string[];
  approved_by?: string | null;
  submitted_at?: string | null;
  approved_at?: string | null;
  /** The people's names (profile name, else email). */
  created_by_name?: string | null;
  submitted_by_name?: string | null;
  approved_by_name?: string | null;
  returned_reason?: string | null;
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

export type EmployeeForm = { employeeNumber: string; firstName: string; lastName: string; contractStartDate: string; grossSalary: string; nameAr?: string; jobTitle?: string };
export const blankEmployee = (): EmployeeForm => ({ employeeNumber: '', firstName: '', lastName: '', contractStartDate: '', grossSalary: '', nameAr: '', jobTitle: '' });

export function employeeRequest(form: EmployeeForm, /** The company numbers employees left without one. */ numbered = false): { body: Record<string, unknown> } | { problem: 'number' | 'name' | 'start' | 'salary' } {
  if (!form.employeeNumber.trim() && !numbered) return { problem: 'number' };
  if (!form.firstName.trim() || !form.lastName.trim()) return { problem: 'name' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.contractStartDate)) return { problem: 'start' };
  const salary = form.grossSalary.trim() === '' ? 0 : Number(form.grossSalary);
  if (!Number.isFinite(salary) || salary < 0) return { problem: 'salary' };
  return {
    body: {
      employeeNumber: form.employeeNumber.trim(), firstName: form.firstName.trim(), lastName: form.lastName.trim(),
      contractStartDate: form.contractStartDate, grossSalary: salary > 0 ? typedAmount(form.grossSalary) : '0',
      ...(form.nameAr?.trim() ? { nameAr: form.nameAr.trim() } : {}),
      ...(form.jobTitle?.trim() ? { jobTitle: form.jobTitle.trim() } : {}),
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
export function runRequest(form: RunForm, idempotencyKey: string, /** The company numbers these left empty. */ numbered = false): { body: Record<string, unknown> } | { problem: RunProblem } {
  if (!form.runNumber.trim() && !numbered) return { problem: 'number' };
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

/** The company's payroll settings: the minimum monthly wage runs compare basic pay with (null: no check). */
export type PayrollSettings = { minimumMonthlyWage: string | null; source: string | null };

export async function loadPayrollSettings(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<PayrollSettings> {
  const response = await fetcher(`${base(entityId)}/payroll-settings`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the payroll settings');
  return response.json();
}

/** One item's total over the window: for a percentage or a table also what it was applied to, a table's allowance, an hourly item's hours. */
export type SummaryItemTotal = { amount: string; base: string | null; allowance: string | null; hours: string | null };
type SummaryFigures = { grossPay: string; employeeDeductions: string; employerContributions: string; netPay: string; items: Record<string, SummaryItemTotal> };
/** What each employee was paid over a window, by item, from the posted runs dated in it (GET …/payroll-summary). */
export type PayrollSummary = {
  fromDate: string; toDate: string; currency: string;
  runs: Array<{ id: string; runNumber: string; payrollDate: string }>;
  /** key: the item id, or BASIC for the basic salary. */
  items: Array<{ key: string; elementId: string | null; code: string; name: string; nameAr: string | null; kind: string; calculation: string }>;
  employees: Array<SummaryFigures & {
    employeeId: string; employeeNumber: string; firstName: string; lastName: string; nameAr: string | null; jobTitle?: string | null;
    /** Runs the employee was on; typedRuns of them were typed in as three amounts, without items. */
    runs: number; typedRuns: number;
  }>;
  totals: SummaryFigures;
};

export async function loadPayrollSummary(token: string | null, entityId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch): Promise<PayrollSummary> {
  const query = `fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`;
  const response = await fetcher(`${base(entityId)}/payroll-summary?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the pay summary');
  return response.json();
}

/**
 * The summary as CSV: one row per employee, each item a column, then for each tax table the taxable pay it was
 * applied to and for each hourly item the hours, then the four totals; a total row last.
 */
export function payrollSummaryCsv(
  summary: PayrollSummary,
  labels: { number: string; name: string; runs: string; gross: string; deductions: string; contributions: string; net: string; total: string; base: (item: string) => string; hours: (item: string) => string },
  arabic = false,
): string {
  const itemName = (i: PayrollSummary['items'][number]) => (arabic && i.nameAr) || i.name;
  const extra = summary.items.flatMap((i): Array<{ key: string; field: 'base' | 'hours'; label: string }> =>
    i.calculation === 'BRACKETS' ? [{ key: i.key, field: 'base' as const, label: labels.base(itemName(i)) }]
      : i.calculation === 'HOURLY' ? [{ key: i.key, field: 'hours' as const, label: labels.hours(itemName(i)) }] : []);
  const figures = (f: SummaryFigures) => [
    ...summary.items.map((i) => f.items[i.key]?.amount ?? ''),
    ...extra.map((x) => f.items[x.key]?.[x.field] ?? ''),
    f.grossPay, f.employeeDeductions, f.employerContributions, f.netPay,
  ];
  const text = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  return toCsv([
    [`${summary.fromDate} – ${summary.toDate}`, summary.currency],
    [labels.number, labels.name, labels.runs, ...summary.items.map(itemName), ...extra.map((x) => x.label), labels.gross, labels.deductions, labels.contributions, labels.net],
    ...summary.employees.map((e) => [text(e.employeeNumber), text((arabic && e.nameAr) || `${e.firstName} ${e.lastName}`), e.runs, ...figures(e)]),
    ['', labels.total, summary.runs.length, ...figures(summary.totals)],
  ]);
}

/** Saving takes off a loaded value's source: the company now owns it. */
export async function savePayrollSettings(token: string | null, entityId: string, minimumMonthlyWage: string | null, fetcher: Fetch = fetch): Promise<PayrollSettings> {
  const response = await fetcher(`${base(entityId)}/payroll-settings`, { method: 'PUT', headers: headers(token, true), body: JSON.stringify({ minimumMonthlyWage }) });
  if (!response.ok) throw await failure(response, 'Unable to save the payroll settings');
  return response.json();
}

/** A typed minimum wage: empty is no check (null), else an amount of at least zero with up to 4 decimals; undefined when it is not one. */
export function typedMinimumWage(typed: string): string | null | undefined {
  const value = typed.trim().replace(/,/g, '');
  if (value === '') return null;
  return /^\d+(\.\d{1,4})?$/.test(value) ? value : undefined;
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

/* ---------------------------------------------------------------------------
 * Pay items, employees' own items, the run's life (draft, submitted, posted),
 * payslips and paying deductions and contributions over (remittances).
 * ------------------------------------------------------------------------- */

export const ELEMENT_KINDS = ['EARNING', 'DEDUCTION', 'CONTRIBUTION'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];
/** HOURLY: an earning paid for hours typed on the run (overtime), at the hourly basic plus a premium. */
export const ELEMENT_CALCULATIONS = ['FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS', 'HOURLY'] as const;
export type ElementCalculation = (typeof ELEMENT_CALCULATIONS)[number];
/** The calculations each kind can use (the API checks the same). */
export const CALCULATIONS_FOR: Record<ElementKind, readonly ElementCalculation[]> = {
  EARNING: ['FIXED', 'PERCENT_OF_BASIC', 'HOURLY'],
  DEDUCTION: ['FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS', 'BRACKETS'],
  CONTRIBUTION: ['FIXED', 'PERCENT_OF_BASIC', 'PERCENT_OF_GROSS'],
};

export type Bracket = { upTo: string | null; rate: string };
export type PayElement = {
  id: string; code: string; name: string; nameAr: string | null; kind: ElementKind; calculation: ElementCalculation;
  amount: string; rate: string; ceiling: string | null; brackets: Bracket[];
  preTax: boolean; appliesToAll: boolean; isActive: boolean; sortOrder: number;
  /** An earning left out of the tax base when false. */
  taxable?: boolean;
  /** An earning left out of the pay that percentages of gross (social security) apply to when false. */
  inGrossBase?: boolean;
  /** A table's result is rounded up to a multiple of this. */
  roundUpTo?: string | null;
  /** Loaded from public sources and not yet accepted by the company. */
  source?: string | null;
};

/**
 * How a pay item is worked out, in a few words: "200.00", "3% of gross (pay up to 5,000.00)",
 * "Table of 7 brackets, after a tax-free allowance of 37,500,000.00, rounded up to 10,000.00".
 */
export function elementSummary(e: Pick<PayElement, 'calculation' | 'amount' | 'rate' | 'ceiling' | 'brackets' | 'roundUpTo'>, t: Translate): string {
  if (e.calculation === 'FIXED') return t('pi.sum.fixed', { amount: formatAmount(e.amount) });
  if (e.calculation === 'HOURLY') return t('pi.sum.hourly', { hours: String(Number(e.amount)), percent: String(100 + Number(e.rate)) });
  if (e.calculation === 'BRACKETS') {
    return [
      t('pi.sum.brackets', { count: e.brackets.length }),
      Number(e.amount) > 0 ? t('pi.sum.allowance', { amount: formatAmount(e.amount) }) : null,
      e.roundUpTo && Number(e.roundUpTo) > 0 ? t('pi.sum.roundUp', { amount: formatAmount(e.roundUpTo) }) : null,
    ].filter(Boolean).join(t('pi.sum.and'));
  }
  const text = t(e.calculation === 'PERCENT_OF_BASIC' ? 'pi.sum.ofBasic' : 'pi.sum.ofGross', { rate: String(Number(e.rate)) });
  return e.ceiling ? `${text} ${t('pi.sum.ceiling', { amount: formatAmount(e.ceiling) })}` : text;
}

export type ElementForm = {
  code: string; name: string; nameAr: string; kind: ElementKind; calculation: ElementCalculation;
  amount: string; rate: string; ceiling: string; brackets: Array<{ upTo: string; rate: string }>;
  preTax: boolean; appliesToAll: boolean; sortOrder: string; isActive: boolean;
  taxable: boolean; inGrossBase: boolean; roundUpTo: string;
};

export const blankElement = (): ElementForm => ({
  code: '', name: '', nameAr: '', kind: 'EARNING', calculation: 'FIXED', amount: '', rate: '', ceiling: '',
  brackets: [{ upTo: '', rate: '' }], preTax: false, appliesToAll: true, sortOrder: '0', isActive: true,
  taxable: true, inGrossBase: true, roundUpTo: '',
});

export function elementForm(e: PayElement): ElementForm {
  return {
    code: e.code, name: e.name, nameAr: e.nameAr ?? '', kind: e.kind, calculation: e.calculation,
    amount: Number(e.amount) ? String(Number(e.amount)) : '', rate: Number(e.rate) ? String(Number(e.rate)) : '',
    ceiling: e.ceiling ? String(Number(e.ceiling)) : '',
    brackets: e.brackets.length ? e.brackets.map((b) => ({ upTo: b.upTo === null ? '' : String(Number(b.upTo)), rate: String(Number(b.rate)) })) : [{ upTo: '', rate: '' }],
    preTax: e.preTax, appliesToAll: e.appliesToAll, sortOrder: String(e.sortOrder), isActive: e.isActive,
    taxable: e.taxable !== false, inGrossBase: e.inGrossBase !== false, roundUpTo: e.roundUpTo ? String(Number(e.roundUpTo)) : '',
  };
}

export type ElementProblem = 'code' | 'name' | 'amount' | 'hours' | 'rate' | 'ceiling' | 'brackets' | 'bracketOrder' | 'roundUpTo' | 'sortOrder';
const PERCENT = (typed: string) => {
  const scaled = parseAmount(typed.trim());
  return scaled !== null && scaled >= BigInt(0) && scaled <= BigInt(100) * BigInt(10000);
};

/** The pay item to send, or the first problem. `editing` leaves out what cannot change (code, kind, calculation). */
export function elementRequest(form: ElementForm, editing = false): { body: Record<string, unknown> } | { problem: ElementProblem } {
  if (!editing && !form.code.trim()) return { problem: 'code' };
  if (!form.name.trim()) return { problem: 'name' };
  const body: Record<string, unknown> = { name: form.name.trim(), nameAr: form.nameAr.trim() || null };
  // A fixed item's amount, or a tax table's tax-free allowance.
  if (form.calculation === 'FIXED' || form.calculation === 'BRACKETS') {
    const amount = form.amount.trim() === '' ? BigInt(0) : parseAmount(form.amount.trim());
    if (amount === null || amount < BigInt(0)) return { problem: 'amount' };
    body['amount'] = form.amount.trim() === '' ? '0' : typedAmount(form.amount);
  }
  // An hourly item: the hours a month the basic covers (above zero) and the premium (0 to 100%).
  if (form.calculation === 'HOURLY') {
    const hours = parseAmount(form.amount.trim());
    if (!form.amount.trim() || hours === null || hours <= BigInt(0)) return { problem: 'hours' };
    body['amount'] = typedAmount(form.amount);
    if (form.rate.trim() && !PERCENT(form.rate)) return { problem: 'rate' };
    body['rate'] = form.rate.trim() || '0';
  }
  if (form.calculation === 'PERCENT_OF_BASIC' || form.calculation === 'PERCENT_OF_GROSS') {
    if (!PERCENT(form.rate) || parseAmount(form.rate.trim()) === BigInt(0)) return { problem: 'rate' };
    body['rate'] = form.rate.trim();
    if (form.ceiling.trim()) {
      const ceiling = parseAmount(form.ceiling.trim());
      if (ceiling === null || ceiling <= BigInt(0)) return { problem: 'ceiling' };
      body['ceiling'] = typedAmount(form.ceiling);
    } else body['ceiling'] = null;
  }
  if (form.calculation === 'BRACKETS') {
    const rows = form.brackets.filter((b) => b.upTo.trim() || b.rate.trim());
    if (rows.length === 0) return { problem: 'brackets' };
    let previous = BigInt(0);
    const brackets: Bracket[] = [];
    for (const [i, b] of rows.entries()) {
      if (!PERCENT(b.rate)) return { problem: 'brackets' };
      const last = i === rows.length - 1;
      if (!b.upTo.trim()) {
        if (!last) return { problem: 'bracketOrder' };
        brackets.push({ upTo: null, rate: b.rate.trim() });
        continue;
      }
      const upTo = parseAmount(b.upTo.trim());
      if (upTo === null || upTo <= previous) return { problem: 'bracketOrder' };
      previous = upTo;
      brackets.push({ upTo: typedAmount(b.upTo), rate: b.rate.trim() });
    }
    body['brackets'] = brackets;
    if (form.roundUpTo.trim()) {
      const step = parseAmount(form.roundUpTo.trim());
      if (step === null || step <= BigInt(0)) return { problem: 'roundUpTo' };
      body['roundUpTo'] = typedAmount(form.roundUpTo);
    } else body['roundUpTo'] = null;
  }
  const sortOrder = Number(form.sortOrder || '0');
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) return { problem: 'sortOrder' };
  body['sortOrder'] = sortOrder;
  body['preTax'] = form.kind === 'DEDUCTION' && form.calculation !== 'BRACKETS' && form.preTax;
  body['taxable'] = form.kind !== 'EARNING' || form.taxable;
  body['inGrossBase'] = form.kind !== 'EARNING' || form.inGrossBase;
  body['appliesToAll'] = form.appliesToAll;
  if (editing) body['isActive'] = form.isActive;
  else Object.assign(body, { code: form.code.trim(), kind: form.kind, calculation: form.calculation });
  return { body };
}

/** One run line as the API gives it, with how it was worked out. */
export type PayDetail = {
  elementId: string | null; code: string; name: string; nameAr: string | null;
  kind: 'BASIC' | ElementKind; calculation: ElementCalculation | 'BASIC';
  base: string | null; rate: string | null; amount: string; overridden: boolean;
  /** A table's tax-free allowance, taken off before the brackets. */
  allowance?: string | null;
  /** An hourly item's hours typed on the run; its base is then the hourly basic and its rate the premium. */
  hours?: string | null;
};
export type RunLine = {
  employeeId: string; employeeNumber: string; firstName: string; lastName: string; nameAr: string | null; jobTitle: string | null;
  grossPay: string; employeeDeductions: string; employerContributions: string; netPay: string;
  calculated: boolean; items: PayDetail[]; overrides: Record<string, string>;
  /** Hours typed for hourly items (overtime), by item id. */
  hours?: Record<string, string>;
  /** What comes out of the net pay towards the employee's open advances. */
  advanceRecovery?: string; advanceRecoveries?: Array<{ advanceId: string; advanceNumber: string; amount: string }>;
  /** Approved unpaid leave overlapping the run's month. Shown for the officer; pay is not reduced on its own. */
  unpaidLeave?: Array<{ id: string; startDate: string; endDate: string; days: string }>;
  /** The company's minimum monthly wage when the line's basic pay is below it; flagged, not refused. */
  belowMinimumWage?: string | null;
};

/** Days of approved unpaid leave on a line (whole requests, as recorded). */
export const unpaidLeaveDays = (l: Pick<RunLine, 'unpaidLeave'>) =>
  Math.round((l.unpaidLeave ?? []).reduce((sum, u) => sum + Number(u.days), 0) * 100) / 100;

/** What is paid to the employee: the net pay less what is recovered for advances. */
export const lineToPay = (l: Pick<RunLine, 'netPay' | 'advanceRecovery'>) =>
  amountString((parseAmount(l.netPay) ?? BigInt(0)) - (parseAmount(l.advanceRecovery ?? '0') ?? BigInt(0)));
export const runRecovers = (run: Pick<PayrollRun, 'advance_recovery_total'>) => (parseAmount(run.advance_recovery_total ?? '0') ?? BigInt(0)) > BigInt(0);
export type RunDetail = PayrollRun & { lines: RunLine[] };

/**
 * What each open advance's agreed instalment proposes to take out of pay on a run: per employee, oldest
 * advance first, the smallest of the instalment, what is still open and the net pay not yet taken.
 * Advances without an instalment, and employees not on the run, are left out. Amounts as typed text.
 */
export function instalmentRecoveries(
  advances: Array<{ id: string; employeeId: string; advanceDate: string; number: string; open: string; instalment?: string | null }>,
  lines: Array<Pick<RunLine, 'employeeId' | 'netPay'>>,
): Record<string, string> {
  const left = new Map(lines.map((l) => [l.employeeId, parseAmount(l.netPay) ?? BigInt(0)]));
  const proposed: Record<string, string> = {};
  const oldestFirst = [...advances].sort((a, b) => a.advanceDate.localeCompare(b.advanceDate) || a.number.localeCompare(b.number));
  for (const a of oldestFirst) {
    const net = left.get(a.employeeId);
    const instalment = a.instalment ? parseAmount(a.instalment) : null;
    if (net === undefined || instalment === null || instalment <= BigInt(0)) continue;
    const open = parseAmount(a.open) ?? BigInt(0);
    const take = [instalment, open, net].reduce((x, y) => (y < x ? y : x));
    if (take <= BigInt(0)) continue;
    proposed[a.id] = amountString(take);
    left.set(a.employeeId, net - take);
  }
  return proposed;
}

/** What a person may do with a run now. Whoever prepared or submitted it cannot approve it. */
export function runActions(run: Pick<PayrollRun, 'status' | 'created_by' | 'submitted_by' | 'edited_by_all' | 'paid_date' | 'journal_id' | 'net_total' | 'net_to_pay'>, userId: string | null, can: { run: boolean; approve: boolean; pay: boolean }) {
  const draft = run.status === 'DRAFT';
  const submitted = run.status === 'SUBMITTED';
  const own = userId !== null && (run.created_by === userId || run.submitted_by === userId || (run.edited_by_all ?? []).includes(userId));
  return {
    edit: draft && can.run,
    submit: draft && can.run,
    remove: draft && can.run,
    approve: submitted && can.approve && !own,
    approveOwn: submitted && can.approve && own,
    sendBack: submitted && can.approve,
    pay: run.status === 'POSTED' && Boolean(run.journal_id) && !run.paid_date && can.pay && !(parseAmount(String(run.net_to_pay ?? run.net_total)) === BigInt(0)),
  };
}

/** The register of a run: one row per employee, each item a column. */
export function runRegisterCsv(run: RunDetail, labels: { number: string; name: string; gross: string; deductions: string; contributions: string; net: string; total: string }, arabic = false): string {
  const codes: Array<{ code: string; name: string }> = [];
  for (const line of run.lines) {
    for (const item of line.items) {
      if (!codes.some((c) => c.code === item.code)) codes.push({ code: item.code, name: (arabic && item.nameAr) || item.name });
    }
  }
  const header = [labels.number, labels.name, ...codes.map((c) => c.name), labels.gross, labels.deductions, labels.contributions, labels.net];
  const rows = run.lines.map((l) => [
    l.employeeNumber, (arabic && l.nameAr) || `${l.firstName} ${l.lastName}`,
    ...codes.map((c) => l.items.find((i) => i.code === c.code)?.amount ?? ''),
    l.grossPay, l.employeeDeductions, l.employerContributions, l.netPay,
  ]);
  const total = ['', labels.total, ...codes.map(() => ''), run.gross_total, run.deduction_total, run.employer_cost_total, run.net_total];
  return toCsv([[`${run.run_number} ${run.payroll_date}`], header, ...rows, total]);
}

export type Payslip = {
  company: { name: string; currency: string };
  run: { id: string; runNumber: string; payrollDate: string; status: string };
  employee: { id: string; employeeNumber: string; firstName: string; lastName: string; nameAr: string | null; jobTitle: string | null; socialSecurityNumber: string | null; bankAccountRef: string | null };
  line: RunLine;
  /** Approved leave of every kind overlapping the month of the payroll date. */
  leave?: Array<{ leaveType: string; startDate: string; endDate: string; days: string }>;
  /** The year's annual leave, when the company set an entitlement for the employee. */
  annualLeave?: { year: number; entitlement: string; taken: string; left: string } | null;
};

/** A payslip's items grouped as earnings, deductions and the employer's contributions. */
export function payslipGroups(line: RunLine) {
  return {
    earnings: line.items.filter((i) => i.kind === 'BASIC' || i.kind === 'EARNING'),
    deductions: line.items.filter((i) => i.kind === 'DEDUCTION'),
    contributions: line.items.filter((i) => i.kind === 'CONTRIBUTION'),
  };
}

export type EmployeeDetail = Employee & {
  assignments: Array<{ elementId: string; code: string; name: string; nameAr: string | null; kind: ElementKind; calculation: ElementCalculation; amount: string | null; rate: string | null; excluded: boolean }>;
  items: Array<{ elementId: string; code: string; name: string; nameAr: string | null; kind: ElementKind }>;
};

export type Remittance = {
  id: string; kind: 'DEDUCTIONS' | 'CONTRIBUTIONS'; payment_date: string; amount: string; reference: string | null;
  journal_id: string; journal_number: string;
  /** The payable it settles, the account paid from and who recorded it (older APIs leave these out). */
  liability_account_code?: string; liability_account_name?: string; liability_account_name_ar?: string | null;
  paid_from_account_code?: string; paid_from_account_name?: string; paid_from_account_name_ar?: string | null;
  created_by_name?: string | null; created_at?: string;
};
export type Remittances = { remittances: Remittance[]; outstanding: { deductions: string; contributions: string } };

async function send<T>(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, {
    method, headers: headers(token, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: 'no-store',
  });
  if (!response.ok) throw await failure(response, fallback);
  return (response.status === 204 ? null : await response.json()) as T;
}
const runUrl = (entityId: string, runId: string, rest = '') => `${base(entityId)}/payroll-runs/${encodeURIComponent(runId)}${rest}`;

export const listElements = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ elements: PayElement[] }>(token, `${base(entityId)}/payroll-elements`, 'GET', undefined, 'Unable to load the pay items', fetcher)).elements;
export const createElement = (token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<PayElement>(token, `${base(entityId)}/payroll-elements`, 'POST', body, 'Unable to add the pay item', fetcher);
export const updateElement = (token: string | null, entityId: string, id: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<PayElement>(token, `${base(entityId)}/payroll-elements/${encodeURIComponent(id)}`, 'PATCH', body, 'Unable to change the pay item', fetcher);

export const getEmployee = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<EmployeeDetail>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(id)}`, 'GET', undefined, 'Unable to load the employee', fetcher);
/**
 * What to send when an employee's form is saved: only the fields changed since it was opened,
 * so that a salary or bank account someone else saved meanwhile is not put back.
 */
export function employeeChanges(opened: Record<string, string>, form: Record<string, string>): Record<string, string | null> {
  const value = (key: string, text: string) => {
    const typed = text.trim();
    if (key === 'firstName' || key === 'lastName') return typed;
    return key === 'grossSalary' ? typed || '0' : typed || null;
  };
  return Object.fromEntries(Object.entries(form).filter(([key, text]) => text !== opened[key]).map(([key, text]) => [key, value(key, text)]));
}

export const updateEmployee = (token: string | null, entityId: string, id: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<Employee>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(id)}`, 'PATCH', body, 'Unable to change the employee', fetcher);
export const terminateEmployee = (token: string | null, entityId: string, id: string, body: { endDate: string; reason: string }, fetcher: Fetch = fetch) =>
  send<Employee>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(id)}/terminate`, 'POST', body, 'Unable to end the contract', fetcher);
export const setEmployeeItem = (token: string | null, entityId: string, employeeId: string, elementId: string, body: { amount?: string | null; rate?: string | null; excluded?: boolean }, fetcher: Fetch = fetch) =>
  send<unknown>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(employeeId)}/elements/${encodeURIComponent(elementId)}`, 'PUT', body, 'Unable to change the pay item', fetcher);
export const removeEmployeeItem = (token: string | null, entityId: string, employeeId: string, elementId: string, fetcher: Fetch = fetch) =>
  send<null>(token, `${base(entityId)}/payroll-employees/${encodeURIComponent(employeeId)}/elements/${encodeURIComponent(elementId)}`, 'DELETE', undefined, 'Unable to change the pay item', fetcher);

export const getRun = (token: string | null, entityId: string, runId: string, fetcher: Fetch = fetch) =>
  send<RunDetail>(token, runUrl(entityId, runId), 'GET', undefined, 'Unable to load the payroll run', fetcher);
export const changeRunLine = (token: string | null, entityId: string, runId: string, employeeId: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<RunDetail>(token, runUrl(entityId, runId, `/lines/${encodeURIComponent(employeeId)}`), 'PUT', body, 'Unable to change the line', fetcher);
export const removeRunLine = (token: string | null, entityId: string, runId: string, employeeId: string, fetcher: Fetch = fetch) =>
  send<RunDetail>(token, runUrl(entityId, runId, `/lines/${encodeURIComponent(employeeId)}`), 'DELETE', undefined, 'Unable to change the line', fetcher);
export type RunStep = 'recalculate' | 'submit' | 'approve' | 'return';
export const runStep = (token: string | null, entityId: string, runId: string, step: RunStep, body: Record<string, unknown> = {}, fetcher: Fetch = fetch) =>
  send<RunDetail>(token, runUrl(entityId, runId, `/${step}`), 'POST', body, 'Unable to change the payroll run', fetcher);
/** Replaces the run's advance recoveries (a draft only). */
export const setRecoveries = (token: string | null, entityId: string, runId: string, recoveries: Array<{ employeeId: string; advanceId: string; amount: string }>, fetcher: Fetch = fetch) =>
  send<RunDetail>(token, runUrl(entityId, runId, '/advance-recoveries'), 'PUT', { recoveries }, 'Unable to change the advance recoveries', fetcher);
export const deleteRun = (token: string | null, entityId: string, runId: string, fetcher: Fetch = fetch) =>
  send<null>(token, runUrl(entityId, runId), 'DELETE', undefined, 'Unable to delete the payroll run', fetcher);
/** The employees of a run in employee number order (numbers compared as people read them: E-2 before E-10). */
export const payslipsInOrder = (lines: ReadonlyArray<Pick<RunLine, 'employeeId' | 'employeeNumber'>>) =>
  [...lines].sort((a, b) => a.employeeNumber.localeCompare(b.employeeNumber, 'en', { numeric: true })).map((l) => l.employeeId);
export const payslipsPrintHref = (runId: string) => `/phase4/payslips?run=${encodeURIComponent(runId)}`;
export const getPayslip = (token: string | null, entityId: string, runId: string, employeeId: string, fetcher: Fetch = fetch) =>
  send<Payslip>(token, runUrl(entityId, runId, `/payslips/${encodeURIComponent(employeeId)}`), 'GET', undefined, 'Unable to load the payslip', fetcher);

export const listRemittances = (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  send<Remittances>(token, `${base(entityId)}/payroll-remittances`, 'GET', undefined, 'Unable to load the payments to the authorities', fetcher);
export const createRemittance = (token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch) =>
  send<Remittance>(token, `${base(entityId)}/payroll-remittances`, 'POST', body, 'Unable to record the payment', fetcher);

/** What is still outstanding with an employee before they leave (GET …/payroll-employees/:id/clearance). */
export type EmployeeClearance = {
  assets: Array<{ id: string; number: string; name: string; since: string }>;
  advances: Array<{ id: string; number: string; status: string; amount: string; open: string }>;
  claims: Array<{ id: string; number: string; status: string; amount: string }>;
  /** From the ledger: what they owe the company, and what it owes them. */
  balance: { owes: string; owed: string };
  /** Leave requests not yet approved or refused. */
  waitingLeave: Array<{ id: string; leaveType: string; startDate: string; endDate: string; days: string }>;
  /** Annual leave in the year the contract ends (this year without an end date); null without a set entitlement. */
  leave: { year: number; entitlement: string; taken: string; left: string } | null;
  clear: boolean;
};

export async function loadClearance(token: string | null, entityId: string, employeeId: string, fetcher: Fetch = fetch): Promise<EmployeeClearance> {
  const response = await fetcher(`${base(entityId)}/payroll-employees/${encodeURIComponent(employeeId)}/clearance`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load what is outstanding');
  return response.json();
}
