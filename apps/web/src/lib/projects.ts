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
};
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
