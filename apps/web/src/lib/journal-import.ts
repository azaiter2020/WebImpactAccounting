/**
 * Journals from a CSV file (API: /api/v1/entities/:entityId/journal-imports): check a file,
 * save its journals as drafts (all or none), the sample file, and past imports.
 */

import { ApiError, apiErrorOf, errorText, readApiError } from './api-error';
import { sumAmounts } from './amounts';
import type { Translate } from './i18n';

type Fetch = typeof fetch;

export type JournalImportProblem = { line: number; journal: string; code: string; message: string; details?: Record<string, string | number> };
export type ImportedJournal = {
  reference: string; date: string; description: string; currency: string; lines: number; amount: string;
  journal?: { id: string; number: string };
};
export type JournalImportResult = {
  dryRun: boolean; importId: string | null; fileName: string; journals: ImportedJournal[]; problems: JournalImportProblem[]; existed: boolean;
};
export type JournalImportFile = { fileName: string; csv: string; idempotencyKey: string };
export type PastImport = {
  id: string; fileName: string; status: string; journals: number; lines: number; createdBy: { id: string; name: string }; createdAt: string;
};

/** A refused import, with the rows at fault. */
export class JournalImportError extends ApiError {
  constructor(message: string, readonly problems: JournalImportProblem[], code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
  }
}

/** The longest file the screen sends (the API takes 5,000 lines). */
export const MAX_IMPORT_BYTES = 3_000_000;

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/journal-imports`;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function failure(response: Response, fallback: string): Promise<ApiError> {
  const body = await response.clone().json().catch(() => null);
  if (Array.isArray(body?.problems)) {
    const known = apiErrorOf(body, typeof body?.error === 'string' ? body.error : fallback);
    return new JournalImportError(known.message, body.problems, known.code, known.details);
  }
  return readApiError(response, fallback);
}

/** Checks the file (dryRun) or saves its journals as drafts, all or none. A refused import throws JournalImportError. */
export async function importJournals(
  token: string, entityId: string, file: JournalImportFile, dryRun: boolean, fetcher: Fetch = fetch,
): Promise<JournalImportResult> {
  const response = await fetcher(base(entityId), {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ ...file, dryRun }),
  });
  if (!response.ok) throw await failure(response, dryRun ? 'Unable to check the file' : 'Unable to import the journals');
  return response.json();
}

export async function listJournalImports(token: string, entityId: string, fetcher: Fetch = fetch): Promise<PastImport[]> {
  const response = await fetcher(base(entityId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the imports');
  return (await response.json()).imports;
}

export async function sampleJournalCsv(token: string, entityId: string, fetcher: Fetch = fetch): Promise<string> {
  const response = await fetcher(`${base(entityId)}/sample`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the sample');
  return (await response.json()).csv;
}

/** A problem in the reader's language: its code's message with its details, else the API's English. */
export function problemText(problem: JournalImportProblem, t: Translate): string {
  return errorText(apiErrorOf({ code: problem.code, details: problem.details ?? {} }, problem.message), t, problem.message);
}

/** The total of the journals' debits in the company's currency, added exactly. */
export const importTotal = (journals: ImportedJournal[]): string => sumAmounts(journals.map((j) => j.amount));
