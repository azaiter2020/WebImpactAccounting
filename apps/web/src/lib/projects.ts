/**
 * Projects (Assets, payroll & projects screen): budgets in the company's
 * currency and the costs tracked against them. Costs are a management record
 * and do not post to the ledger.
 */
import { readApiError } from './api-error';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

export type ProjectStatus = 'ACTIVE' | 'CLOSED';
export type Project = {
  id: string;
  code: string;
  name: string;
  name_ar: string | null;
  start_date: string | null;
  end_date: string | null;
  budget_amount: string | null;
  budget_currency: string | null;
  status: ProjectStatus;
  actual_cost: string;
  cost_count: number;
};
export type ProjectCost = {
  id: string;
  cost_date: string;
  cost_type: 'LABOR' | 'MATERIAL' | 'EXPENSE' | 'OTHER';
  amount: string;
  document_reference: string | null;
  created_by_name: string | null;
  /** The task the cost went to (older APIs leave these out). */
  task_code?: string | null;
  task_name?: string | null;
};

/** A part of a project's work with a budget of its own; a cost may name it. */
export type ProjectTask = {
  id: string; code: string; name: string; budget_amount: string; status: ProjectStatus; actual_cost: string; cost_count: number;
};
export type ProjectTaskChange = { name?: string; budgetAmount?: string; status?: ProjectStatus };

export async function listProjectTasks(token: string | null, entityId: string, projectId: string, fetcher: Fetch = fetch): Promise<ProjectTask[]> {
  const response = await fetcher(`${base(entityId)}/projects/${encodeURIComponent(projectId)}/tasks`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the project tasks');
  return (await response.json()).tasks;
}

export async function createProjectTask(
  token: string | null, entityId: string, projectId: string, task: { code: string; name: string; budgetAmount: string }, fetcher: Fetch = fetch,
): Promise<ProjectTask> {
  const response = await fetcher(`${base(entityId)}/projects/${encodeURIComponent(projectId)}/tasks`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(task),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to add the task');
  return response.json();
}

export async function changeProjectTask(
  token: string | null, entityId: string, projectId: string, taskId: string, change: ProjectTaskChange, fetcher: Fetch = fetch,
): Promise<ProjectTask> {
  const response = await fetcher(`${base(entityId)}/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to change the task');
  return response.json();
}
export type ProjectChange = { status?: ProjectStatus; budgetAmount?: number; endDate?: string | null; name?: string; nameAr?: string | null };

export async function listProjectCosts(token: string | null, entityId: string, projectId: string, fetcher: Fetch = fetch): Promise<ProjectCost[]> {
  const response = await fetcher(`${base(entityId)}/projects/${encodeURIComponent(projectId)}/costs`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the project costs');
  return (await response.json()).costs;
}

export async function changeProject(token: string | null, entityId: string, projectId: string, change: ProjectChange, fetcher: Fetch = fetch): Promise<Project> {
  const response = await fetcher(`${base(entityId)}/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change),
  });
  if (!response.ok) throw await readApiError(response, 'Unable to change the project');
  return response.json();
}

/** One project's profit over a window of dates, from posted journals tagged with it (company currency, exact decimal strings). */
export type ProjectProfitRow = {
  projectId: string; code: string; name: string; nameAr: string | null; status: ProjectStatus;
  income: string; costs: string; profit: string;
  /** The budget, the costs posted from the start up to the window's last day, and what is left (negative when overspent). */
  budget: string; costsToDate: string; budgetLeft: string;
};
export type ProjectProfit = {
  fromDate: string; toDate: string; currency: string; projects: ProjectProfitRow[];
  totals: { income: string; costs: string; profit: string };
};

export async function loadProjectProfit(token: string | null, entityId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch): Promise<ProjectProfit> {
  const q = new globalThis.URLSearchParams({ fromDate, toDate });
  const response = await fetcher(`${base(entityId)}/project-profit?${q.toString()}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the project profit');
  return response.json();
}

/** One project's drill-down: its posted income and expense lines in the window (at most `max`; `count` says how many there are). */
export type ProjectLines = {
  fromDate: string; toDate: string; currency: string; count: number; max: number;
  project: { projectId: string; code: string; name: string; nameAr: string | null };
  lines: Array<{
    journalId: string; journalNumber: string; source: string; accountingDate: string; lineNumber: number;
    accountCode: string; accountNameEn: string; accountNameAr: string | null; accountType: 'REVENUE' | 'EXPENSE';
    description: string | null; debit: string; credit: string;
  }>;
};

export async function loadProjectLines(token: string | null, entityId: string, projectId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch): Promise<ProjectLines> {
  const q = new globalThis.URLSearchParams({ fromDate, toDate });
  const response = await fetcher(`${base(entityId)}/project-profit/${encodeURIComponent(projectId)}/lines?${q.toString()}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the project lines');
  return response.json();
}

/** The columns of the profit table and its spreadsheet, by label key. */
export const PROFIT_COLUMNS = [
  ['p4.pp.income', 'income'], ['p4.pp.costs', 'costs'], ['p4.pp.profit', 'profit'],
  ['p4.budget', 'budget'], ['p4.pp.costsToDate', 'costsToDate'], ['p4.pp.budgetLeft', 'budgetLeft'],
] as const;

/** The report as a spreadsheet: a row per project (code, name, then the figures) and the totals. */
export function projectProfitCsv(p: ProjectProfit, label: (key: (typeof PROFIT_COLUMNS)[number][0] | 'p4.pp.project' | 'p4.sch.total') => string, locale: string): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows: string[][] = [[label('p4.pp.project'), '', ...PROFIT_COLUMNS.map(([key]) => label(key))]];
  for (const r of p.projects) rows.push([r.code, locale === 'ar' && r.nameAr ? r.nameAr : r.name, ...PROFIT_COLUMNS.map(([, f]) => r[f])]);
  rows.push([label('p4.sch.total'), '', p.totals.income, p.totals.costs, p.totals.profit, '', '', '']);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Budget left (negative when overspent), and the share used in whole percent (null without a budget). */
export function budgetUse(project: Pick<Project, 'budget_amount' | 'actual_cost'>): { remaining: number; usedPercent: number | null } {
  const budget = Number(project.budget_amount ?? 0);
  const spent = Number(project.actual_cost ?? 0);
  return { remaining: budget - spent, usedPercent: budget > 0 ? Math.round((spent / budget) * 100) : null };
}

/** The project's name in the reader's language (the English one when there is no Arabic). */
export function projectName(project: Pick<Project, 'name' | 'name_ar'>, locale: string): string {
  return locale === 'ar' && project.name_ar ? project.name_ar : project.name;
}
