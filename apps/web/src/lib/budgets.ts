/**
 * Budgets (GET/POST /entities/:entityId/budgets, PUT …/budgets/:id/lines, POST …/approve)
 * and the budget against actual as of a date (GET …/budget-vs-actual). A budget is for one
 * of the company's fiscal years; its lines are revenue and expense accounts for the year
 * or by period; someone other than who prepared or edited a
 * draft approves it, and an approved budget no longer changes. A line may budget its
 * account for one department and/or cost centre; an account's lines are all
 * company-wide or all by the same kind of dimension.
 */

import { readApiError } from './api-error';
import { amountString, scaledAmount, typedAmount } from './amounts';
import { toCsv } from './reports';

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
  editedByIds?: string[];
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

/** One period's figures: actual less budget for the variance. */
export type PeriodCell = { budget: string; actual: string; variance: string };
export type PeriodMeasure = keyof PeriodCell;
/** The budget against actuals period by period over its fiscal year (GET …/budget-vs-actual/by-period). */
export type BudgetByPeriod = {
  budget: BudgetVsActual['budget'];
  periods: Array<{ id: string; periodNumber: number; name: string | null; startDate: string; endDate: string }>;
  lines: Array<BudgetDimensions & {
    accountId: string; accountCode: string; accountName: string; accountNameAr: string | null; accountType: string; periods: PeriodCell[];
  }>;
  revenue: PeriodCell[];
  expenses: PeriodCell[];
  result: PeriodCell[];
};

export async function loadBudgetByPeriod(token: string | null, entityId: string, budgetId: string, fetcher: Fetch = fetch): Promise<BudgetByPeriod> {
  const response = await fetcher(`${base(entityId)}/budget-vs-actual/by-period?budgetId=${encodeURIComponent(budgetId)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to compare the budget with actuals');
  return response.json();
}

/** The year's figure of a row of period cells: the sum of its periods' measure. */
export const yearOf = (cells: PeriodCell[], measure: PeriodMeasure): string =>
  amountString(cells.reduce((sum, c) => sum + scaledAmount(c[measure]), BigInt(0)));

/** The by-period view as a spreadsheet: one measure, a column per period and the year, revenue first, then the totals. */
export function budgetByPeriodCsv(
  c: BudgetByPeriod, measure: PeriodMeasure, label: (key: ComparisonCsvKey | 'bud.periodLabel' | 'bud.colYear' | `bud.measure.${PeriodMeasure}`, values?: Record<string, string | number>) => string, locale: string,
): string {
  const byDimension = c.lines.some((l) => dimensionLabel(l, locale));
  const dims = (text: string) => (byDimension ? [text] : []);
  // Every figure written the same way ('1500900000.0000' as 1500900000), the year with them.
  const values = (cells: PeriodCell[]) => [...cells.map((x) => amountString(scaledAmount(x[measure]))), yearOf(cells, measure)];
  const rows: string[][] = [
    [c.budget.name, `${label('bud.version')} ${c.budget.version}`, c.budget.fiscalYearName ?? '', label(`bud.measure.${measure}`)],
    [],
    [label('rep.code'), label('bud.account'), ...dims(label('bud.dimension')), ...c.periods.map((p) => p.name || label('bud.periodLabel', { n: p.periodNumber })), label('bud.colYear')],
  ];
  for (const type of ['REVENUE', 'EXPENSE']) {
    for (const l of c.lines.filter((x) => x.accountType === type)) {
      rows.push([l.accountCode, locale === 'ar' && l.accountNameAr ? l.accountNameAr : l.accountName, ...dims(dimensionLabel(l, locale) || label('bud.wholeCompany')), ...values(l.periods)]);
    }
  }
  for (const [key, cells] of [['bud.totalRevenue', c.revenue], ['bud.totalExpenses', c.expenses], ['bud.result', c.result]] as const) {
    rows.push(['', label(key), ...dims(''), ...values(cells)]);
  }
  return toCsv(rows);
}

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

/** Labels the comparison spreadsheet needs, by key. */
export type ComparisonCsvKey = 'rep.code' | 'bud.account' | 'bud.dimension' | 'bud.wholeCompany' | 'bud.colBudget' | 'bud.colToDate' | 'bud.colActual'
  | 'bud.colVariance' | 'bud.colAssessment' | 'bud.favourable' | 'bud.unfavourable' | 'bud.totalRevenue' | 'bud.totalExpenses' | 'bud.result'
  | 'bud.version' | 'cash.asOf';

/**
 * The comparison as a spreadsheet: the budget and date it is as of, a row per account (and
 * department and centre, in a column when any line has one), revenue first, then the totals.
 */
export function budgetComparisonCsv(c: BudgetVsActual, label: (key: ComparisonCsvKey) => string, locale: string): string {
  const byDimension = c.lines.some((l) => dimensionLabel(l, locale));
  const dims = (text: string) => (byDimension ? [text] : []);
  const figures = (x: Totals) => [x.budget, x.budgetToDate, x.actual, x.variance];
  const rows: string[][] = [
    [c.budget.name, `${label('bud.version')} ${c.budget.version}`, c.budget.fiscalYearName ?? '', `${label('cash.asOf')} ${c.asOfDate}`],
    [],
    [label('rep.code'), label('bud.account'), ...dims(label('bud.dimension')), label('bud.colBudget'), label('bud.colToDate'), label('bud.colActual'), label('bud.colVariance'), label('bud.colAssessment')],
  ];
  for (const type of ['REVENUE', 'EXPENSE']) {
    for (const l of c.lines.filter((x) => x.accountType === type)) {
      rows.push([l.accountCode, locale === 'ar' && l.accountNameAr ? l.accountNameAr : l.accountName, ...dims(dimensionLabel(l, locale) || label('bud.wholeCompany')),
        l.budget, l.budgetToDate, l.actual, l.variance, label(l.favourable ? 'bud.favourable' : 'bud.unfavourable')]);
    }
  }
  for (const [key, x] of [['bud.totalRevenue', c.revenue], ['bud.totalExpenses', c.expenses], ['bud.result', c.result]] as const) {
    rows.push(['', label(key), ...dims(''), ...figures(x), '']);
  }
  return toCsv(rows);
}

export const approveBudget = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets/${encodeURIComponent(id)}/approve`, 'POST', token, undefined, 'Unable to approve the budget');

// ---------- The form: an amount per account for the year, or one per period ----------

/**
 * departmentId and costCenterId: '' for none. With `periods` the line is budgeted by period
 * (period id to amount, '' for none) and `amount` is not used; without it, `amount` is for the year.
 */
export type BudgetLineForm = { accountId: string; amount: string; departmentId: string; costCenterId: string; periods?: Record<string, string> };
export type BudgetForm = { name: string; fiscalYearId: string; version: string; lines: BudgetLineForm[] };

export const blankBudgetLine = (): BudgetLineForm => ({ accountId: '', amount: '', departmentId: '', costCenterId: '' });
export const blankBudget = (fiscalYearId = ''): BudgetForm => ({ name: '', fiscalYearId, version: '1', lines: [blankBudgetLine()] });

/** A stored or proposed line: an account (department, centre) for the year or one period. */
type StoredLine = { accountId: string; periodId: string | null; amount: string; departmentId?: string | null; costCenterId?: string | null };

/** Lines as the form edits them: one form line per account (and department and centre), by period when stored so. */
export function formLinesOf(stored: StoredLine[]): BudgetLineForm[] {
  const lines: BudgetLineForm[] = [];
  const byTarget = new Map<string, BudgetLineForm>();
  for (const l of stored) {
    const key = `${l.accountId}/${l.departmentId ?? ''}/${l.costCenterId ?? ''}`;
    let line = byTarget.get(key);
    if (!line) {
      line = { accountId: l.accountId, amount: '', departmentId: l.departmentId ?? '', costCenterId: l.costCenterId ?? '', ...(l.periodId ? { periods: {} } : {}) };
      byTarget.set(key, line);
      lines.push(line);
    }
    if (l.periodId) line.periods = { ...line.periods, [l.periodId]: plain(l.amount) };
    else line.amount = plain(l.amount);
  }
  return lines;
}

/** The draft as the form edits it. */
export const budgetEditForm = (budget: BudgetDetail): BudgetForm =>
  ({ name: budget.name, fiscalYearId: budget.fiscalYearId ?? '', version: budget.version, lines: formLinesOf(budget.lines) });

// ---------- Starting a new budget from another budget or a year's actuals ----------

/** Where the lines come from: another budget, or a fiscal year's posted actuals (by period or for the year). */
export type BudgetStart = { from: 'budget' | 'actuals'; id: string; changePercent: string; byPeriod: boolean };
/** Lines for the year, with how many accounts were put on one yearly amount (`folded`) and left out as nothing (`skipped`). */
export type BudgetProposal = { lines: StoredLine[]; folded: number; skipped: number };

/** A percentage change the API takes: -100 to 1000, up to 2 decimals ('' is none). */
export function changePercentOk(value: string): boolean {
  const v = value.trim();
  if (v === '') return true;
  return /^-?\d{1,4}(\.\d{1,2})?$/.test(v) && Number(v) >= -100 && Number(v) <= 1000;
}

export async function loadBudgetProposal(
  token: string | null, entityId: string, fiscalYearId: string, start: BudgetStart, fetcher: Fetch = fetch,
): Promise<BudgetProposal> {
  const query = new globalThis.URLSearchParams({ fiscalYearId, [start.from === 'budget' ? 'fromBudgetId' : 'fromFiscalYearId']: start.id });
  if (start.changePercent.trim()) query.set('changePercent', start.changePercent.trim());
  if (start.from === 'actuals' && start.byPeriod) query.set('byPeriod', 'true');
  const response = await fetcher(`${base(entityId)}/budget-proposal?${query}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to fill the lines');
  return response.json();
}

/** A line's amounts as typed: the year's, or each period's that has one. */
const typedAmounts = (line: BudgetLineForm): string[] =>
  (line.periods ? Object.values(line.periods).filter((v) => v.trim() !== '') : [line.amount]);

/** The line switched to amounts by period (the year's amount spread evenly is left to the reader) or back to one for the year. */
export function switchLineToPeriods(line: BudgetLineForm, byPeriod: boolean): BudgetLineForm {
  if (byPeriod) return { ...line, periods: line.periods ?? {} };
  const { periods: _dropped, ...rest } = line;
  return rest;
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
    const amounts = typedAmounts(line);
    if (amounts.length === 0 || amounts.some((a) => !/^\d+(\.\d{1,4})?$/.test(a.trim()))) return { problem: 'amount', line: index + 1 };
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

/** One request line for the year, or one per period with an amount. */
const requestLines = (form: BudgetForm) => form.lines.flatMap((l) => {
  const dims = { ...(l.departmentId ? { departmentId: l.departmentId } : {}), ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}) };
  if (!l.periods) return [{ accountId: l.accountId, amount: typedAmount(l.amount), ...dims }];
  return Object.entries(l.periods).filter(([, v]) => v.trim() !== '').map(([periodId, v]) => ({ accountId: l.accountId, periodId, amount: typedAmount(v), ...dims }));
});

export const createBudget = (token: string | null, entityId: string, form: BudgetForm, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets`, 'POST', token, {
    name: form.name.trim(), fiscalYearId: form.fiscalYearId, version: form.version.trim() || '1', lines: requestLines(form),
  }, 'Unable to save the budget');

export const replaceBudgetLines = (token: string | null, entityId: string, id: string, form: BudgetForm, fetcher: Fetch = fetch) =>
  send<BudgetDetail>(fetcher, `${base(entityId)}/budgets/${encodeURIComponent(id)}/lines`, 'PUT', token, { lines: requestLines(form) }, 'Unable to save the budget');

/** A line's amount for the year, or the sum of its periods', in ten-thousandths (amounts not yet valid count as nothing). */
export function budgetLineTotal(line: BudgetLineForm): bigint {
  let total = BigInt(0);
  for (const typed of typedAmounts(line)) {
    const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(typed.trim());
    if (match) total += BigInt(match[1]!) * BigInt(10000) + BigInt((match[2] ?? '').padEnd(4, '0') || '0');
  }
  return total;
}

/** The form's revenue and expense totals, in ten-thousandths. */
export function budgetFormTotals(form: BudgetForm, typeOf: (accountId: string) => string | undefined): { revenue: bigint; expenses: bigint } {
  let revenue = BigInt(0);
  let expenses = BigInt(0);
  for (const line of form.lines) {
    const type = typeOf(line.accountId);
    if (type === 'REVENUE') revenue += budgetLineTotal(line);
    if (type === 'EXPENSE') expenses += budgetLineTotal(line);
  }
  return { revenue, expenses };
}

/** Whether this user prepared or edited the budget, so someone else approves it. */
export function isOwnBudget(budget: Budget, userId: string | null): boolean {
  return userId !== null && [budget.createdBy, budget.lastEditedBy, ...(budget.editedByIds ?? [])].includes(userId);
}

/** Whether this user may approve the draft: not who prepared it nor anyone who edited it. */
export function mayApproveBudget(budget: Budget, userId: string | null): boolean {
  return budget.status === 'DRAFT' && budget.lineCount > 0 && userId !== null && !isOwnBudget(budget, userId);
}
