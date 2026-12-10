/**
 * Chart of accounts templates, import and export (API: /api/v1/coa-templates,
 * /api/v1/entities/:entityId/accounts/import and /export).
 */

type Fetch = typeof fetch;

export type ChartTemplate = { code: string; name: string; description: string; framework: string; accountCount: number };
export type ImportedAccount = { code: string; parentCode: string | null; accountType: string; nameEn: string; nameAr: string; heading: boolean };
export type ImportProblem = { line: number; code: string; message: string };
export type ImportResult = { dryRun: boolean; created: number; activeFrom: string; accounts: ImportedAccount[]; problems: ImportProblem[] };

/** Where the accounts come from: a template by code, or a CSV file's text. */
export type ImportSource = { kind: 'template'; code: string; name: string } | { kind: 'csv'; fileName: string; text: string };

/** A refusal that lists the rows at fault. */
export class ImportError extends Error {
  constructor(message: string, readonly problems: ImportProblem[]) {
    super(message);
  }
}

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (Array.isArray(body?.problems)) return new ImportError(typeof message === 'string' ? message : fallback, body.problems);
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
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
export function importSummary(result: ImportResult): string {
  if (result.problems.length > 0) {
    return `${result.problems.length} problem${result.problems.length === 1 ? '' : 's'} to fix first: nothing will be added until the file is clean.`;
  }
  const n = result.accounts.length;
  const headings = result.accounts.filter((a) => a.heading).length;
  return `${n} account${n === 1 ? '' : 's'} to add${headings > 0 ? ` (${headings === 1 ? '1 heading that takes' : `${headings} headings that take`} no postings)` : ''}, taking postings from ${result.activeFrom}.`;
}

/** The longest CSV file the screen reads (the API takes at most 2,000 accounts). */
export const MAX_FILE_BYTES = 1_000_000;
