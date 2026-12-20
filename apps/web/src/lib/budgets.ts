/**
 * Budgets (GET/POST /entities/:entityId/budgets, PUT …/budgets/:id/lines, POST …/approve)
 * and the budget against actual as of a date (GET …/budget-vs-actual). A budget is for one
 * of the company's fiscal years; its lines are revenue and expense accounts for the year
 * (this screen) or by period (the API); someone other than who prepared or last edited a
 * draft approves it, and an approved budget no longer changes. A line may budget its
 * account for one department and/or cost centre; an account's lines are all
 * company-wide or all by the same kind of dimension.
 */

import { readApiError } from './api-error';
import { typedAmount } from './amounts';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

async function send<T>(fetcher: Fetch, url: string, method: string, token: string | null, body: unknown, fallback: string): Promise<T> {
  // No body, no JSON content type: the API refuses an empty JSON body.
  const response = await fetcher(url, { method, headers: headers(token, body !== undefined), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}

export const BUDGET_ACCOUNT_TYPES: readonly string[] = ['REVENUE', 'EXPENSE'];

export type Budget = {
  id: string;
  name: string;
  version: string;
  status: 'DRAFT' | 'APPROVED';
  fiscalYearId: string | null;
  fiscalYear: number;
  fiscalYearName: string | null;
  startDate: string | null;
  endDate: string | null;
  lineCount: number;
  revenue: string;
  expenses: string;
  createdBy: string;
  lastEditedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
};

/** A line's department and cost centre (null when it budgets the account company-wide; older APIs leave them out). */
export type BudgetDimensions = {
  departmentId?: string | null; departmentCode?: string | null; departmentName?: string | null; departmentNameAr?: string | null;
  costCenterId?: string | null; costCenterCode?: string | null; costCenterName?: string | null; costCenterNameAr?: string | null;
};

export type BudgetLine = BudgetDimensions & {
  id: string; accountId: string; accountCode: string; accountName: string; accountNameAr: string | null; accountType: string;
  periodId: string | null; periodNumber: number | null; periodName: string | null; amount: string;
};

/** The department and centre a line budgets, as one label ('' for none). */
export function dimensionLabel(l: BudgetDimensions, locale: string): string {
  const one = (code?: string | null, name?: string | null, nameAr?: string | null) =>
    (code || name ? [code, locale === 'ar' && nameAr ? nameAr : name].filter(Boolean).join(' ') : '');
  return [one(l.departmentCode, l.departmentName, l.departmentNameAr), one(l.costCenterCode, l.costCenterName, l.costCenterNameAr)].filter(Boolean).join(' · ');
}

export type BudgetDetail = Budget & { lines: BudgetLine[] };

/** variance: actual less budget to date (for the result, revenue's variance less expenses'). */
type Totals = { budget: string; budgetToDate: string; actual: string; variance: string };
export type BudgetVsActual = {
  budget: { id: string; name: string; version: string; status: string; fiscalYearName: string | null };
  asOfDate: string;
  periodsStarted: number;
  periods: number;
  lines: Array<BudgetDimensions & {
    accountId: string; accountCode: string; accountName: string; accountNameAr: string | null; accountType: string;
    budget: string; budgetToDate: string; actual: string; variance: string; favourable: boolean;
  }>;
  revenue: Totals;
  expenses: Totals;
  result: Totals;
};

export async function listBudgets(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Budget[]> {
  const response = await fetcher(`${base(entityId)}/budgets`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the budgets');
  return (await response.json()).budgets;
}

export async function getBudget(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<BudgetDetail> {
  const response = await fetcher(`${base(entityId)}/budgets/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the budget');
  return response.json();
}

export async function loadBudgetVsActual(
  token: string | null, entityId: string, budgetId: string, asOfDate: string, fetcher: Fetch = fetch,
): Promise<BudgetVsActual> {
  const query = `budgetId=${encodeURIComponent(budgetId)}&asOfDate=${encodeURIComponent(asOfDate)}`;
  const response = await fetcher(`${base(entityId)}/budget-vs-actual?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to compare the budget with actuals');
  return response.json();
}

export const approveBudget = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets/${encodeURIComponent(id)}/approve`, 'POST', token, undefined, 'Unable to approve the budget');

// ---------- The form: annual amounts per account ----------

/** departmentId and costCenterId: '' for none. */
export type BudgetLineForm = { accountId: string; amount: string; departmentId: string; costCenterId: string };
export type BudgetForm = { name: string; fiscalYearId: string; version: string; lines: BudgetLineForm[] };

export const blankBudgetLine = (): BudgetLineForm => ({ accountId: '', amount: '', departmentId: '', costCenterId: '' });
export const blankBudget = (fiscalYearId = ''): BudgetForm => ({ name: '', fiscalYearId, version: '1', lines: [blankBudgetLine()] });

/** The draft's lines as the form edits them; null when some are by period (this form budgets the year). */
export function budgetEditForm(budget: BudgetDetail): BudgetForm | null {
  if (budget.lines.some((l) => l.periodId !== null)) return null;
  return {
    name: budget.name, fiscalYearId: budget.fiscalYearId ?? '', version: budget.version,
    lines: budget.lines.map((l) => ({ accountId: l.accountId, amount: plain(l.amount), departmentId: l.departmentId ?? '', costCenterId: l.costCenterId ?? '' })),
  };
}

/** A stored decimal as typed: '120.5000' -> '120.5', '100.0000' -> '100'. */
const plain = (value: string) => (value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

export type BudgetProblem = 'name' | 'year' | 'account' | 'amount' | 'twice' | 'mixed';

/** The first thing missing or wrong, with the line it is on (1-based) when it is a line's. */
export function budgetFormProblem(form: BudgetForm): { problem: BudgetProblem; line?: number } | null {
  if (!form.name.trim()) return { problem: 'name' };
  if (!form.fiscalYearId) return { problem: 'year' };
  const seen = new Set<string>();
  const shapes = new Map<string, string>();
  for (const [index, line] of form.lines.entries()) {
    if (!line.accountId) return { problem: 'account', line: index + 1 };
    if (!/^\d+(\.\d{1,4})?$/.test(line.amount.trim())) return { problem: 'amount', line: index + 1 };
    // An account is budgeted the same way on all its lines: company-wide, or by the same kind of dimension.
    const shape = `${line.departmentId ? 'D' : ''}${line.costCenterId ? 'C' : ''}`;
    if ((shapes.get(line.accountId) ?? shape) !== shape) return { problem: 'mixed', line: index + 1 };
    shapes.set(line.accountId, shape);
    const key = `${line.accountId}/${line.departmentId}/${line.costCenterId}`;
    if (seen.has(key)) return { problem: 'twice', line: index + 1 };
    seen.add(key);
  }
  return null;
}

const requestLines = (form: BudgetForm) => form.lines.map((l) => ({
  accountId: l.accountId, amount: typedAmount(l.amount),
  ...(l.departmentId ? { departmentId: l.departmentId } : {}), ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
}));

export const createBudget = (token: string | null, entityId: string, form: BudgetForm, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets`, 'POST', token, {
    name: form.name.trim(), fiscalYearId: form.fiscalYearId, version: form.version.trim() || '1', lines: requestLines(form),
  }, 'Unable to save the budget');

export const replaceBudgetLines = (token: string | null, entityId: string, id: string, form: BudgetForm, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets/${encodeURIComponent(id)}/lines`, 'PUT', token, { lines: requestLines(form) }, 'Unable to save the budget');

/** The form's revenue and expense totals, in ten-thousandths. */
export function budgetFormTotals(form: BudgetForm, typeOf: (accountId: string) => string | undefined): { revenue: bigint; expenses: bigint } {
  let revenue = BigInt(0);
  let expenses = BigInt(0);
  for (const line of form.lines) {
    const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(line.amount.trim());
    if (!match) continue;
    const value = BigInt(match[1]!) * BigInt(10000) + BigInt((match[2] ?? '').padEnd(4, '0') || '0');
    const type = typeOf(line.accountId);
    if (type === 'REVENUE') revenue += value;
    if (type === 'EXPENSE') expenses += value;
  }
  return { revenue, expenses };
}

/** Whether this user may approve the draft: not who prepared it nor who last edited it. */
export function mayApproveBudget(budget: Budget, userId: string | null): boolean {
  return budget.status === 'DRAFT' && budget.lineCount > 0 && userId !== null && budget.createdBy !== userId && budget.lastEditedBy !== userId;
}
