/**
 * Chart of accounts templates, import and export (API: /api/v1/coa-templates,
 * /api/v1/entities/:entityId/accounts/import and /export).
 */

import { translate, type Locale } from './i18n';
import { ApiError, apiErrorOf, readApiError } from './api-error';

type Fetch = typeof fetch;

/** draft: not yet reviewed by a qualified professional (the Lebanese chart, PD-006). */
export type ChartTemplate = {
  code: string; name: string; nameAr: string; description: string; descriptionAr: string; framework: string; draft: boolean; accountCount: number;
};

/** The template's name and description in the reader's language. */
export const templateText = (t: ChartTemplate, locale: Locale = 'en') =>
  locale === 'ar' ? { name: t.nameAr || t.name, description: t.descriptionAr || t.description } : { name: t.name, description: t.description };
export type ImportedAccount = { code: string; parentCode: string | null; accountType: string; nameEn: string; nameAr: string; heading: boolean };
export type ImportProblem = { line: number; code: string; message: string };
export type ImportResult = { dryRun: boolean; created: number; activeFrom: string; accounts: ImportedAccount[]; problems: ImportProblem[] };

/** Where the accounts come from: a template by code, or a CSV file's text. */
export type ImportSource = { kind: 'template'; code: string; name: string } | { kind: 'csv'; fileName: string; text: string };

/** A refusal that lists the rows at fault. */
export class ImportError extends ApiError {
  constructor(message: string, readonly problems: ImportProblem[], code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
  }
}

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function failure(response: Response, fallback: string): Promise<ApiError> {
  const body = await response.clone().json().catch(() => null);
  if (Array.isArray(body?.problems)) {
    const message = body?.issues?.[0]?.message ?? body?.error;
    const known = apiErrorOf(body, typeof message === 'string' ? message : fallback);
    return new ImportError(known.message, body.problems, known.code, known.details);
  }
  return readApiError(response, fallback);
}

export async function listTemplates(token: string, fetcher: Fetch = fetch): Promise<ChartTemplate[]> {
  const response = await fetcher('/api/v1/coa-templates', { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the templates');
  return (await response.json()).templates;
}

/** Checks the accounts (dryRun) or adds them, all or none. A refused import throws ImportError with the problems. */
export async function importChart(
  token: string, entityId: string, source: ImportSource, dryRun: boolean, fetcher: Fetch = fetch,
): Promise<ImportResult> {
  const body = source.kind === 'template' ? { template: source.code, dryRun } : { csv: source.text, dryRun };
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/accounts/import`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, dryRun ? 'Unable to check the accounts' : 'Unable to add the accounts');
  return response.json();
}

/** The entity's chart as CSV text, parents before their sub-accounts. */
export async function exportChart(token: string, entityId: string, fetcher: Fetch = fetch): Promise<{ csv: string; count: number }> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/accounts/export`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to export the chart of accounts');
  return response.json();
}

/** "chart-of-accounts-integration-entity-2026-12-10.csv" */
export function chartFileName(entityName: string | null | undefined, today: string): string {
  const slug = (entityName ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `chart-of-accounts${slug ? `-${slug}` : ''}-${today}.csv`;
}

/** The import's outcome in a sentence. */
export function importSummary(result: ImportResult, locale: Locale = 'en'): string {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars);
  const p = result.problems.length;
  if (p > 0) return t(p === 1 ? 'cimp.problemsOne' : 'cimp.problemsMany', { n: p });
  const n = result.accounts.length;
  const headings = result.accounts.filter((a) => a.heading).length;
  const summary = t(n === 1 ? 'cimp.addOne' : 'cimp.addMany', { n })
    + (headings === 0 ? '' : headings === 1 ? t('cimp.headingOne') : t('cimp.headingMany', { n: headings }));
  return t('cimp.from', { summary, date: result.activeFrom });
}

/** The longest CSV file the screen reads (the API takes at most 2,000 accounts). */
export const MAX_FILE_BYTES = 1_000_000;
