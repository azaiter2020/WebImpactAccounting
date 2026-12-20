/**
 * Customers or suppliers from a CSV file (API: /api/v1/entities/:entityId/{customers|suppliers}/import):
 * check a file, add its rows (all or none), and the sample file.
 */

import { ApiError, apiErrorOf, errorText, readApiError } from './api-error';
import type { Kind } from './ar-ap';
import type { Translate } from './i18n';

type Fetch = typeof fetch;

export type PartyImportProblem = { line: number; party: string; code: string; message: string; details?: Record<string, string | number> };
export type ImportedParty = {
  code: string; name: string; nameAr: string | null; currency: string | null; paymentTermDays: number; account: string | null; id?: string;
};
export type PartyImportResult = {
  dryRun: boolean; importId: string | null; fileName: string; parties: ImportedParty[]; problems: PartyImportProblem[]; existed: boolean;
};
export type PartyImportFile = { fileName: string; csv: string; idempotencyKey: string; accountId?: string };

/** A refused import, with the rows at fault. */
export class PartyImportError extends ApiError {
  constructor(message: string, readonly problems: PartyImportProblem[], code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
  }
}

/** The longest file the screen sends (the API takes 5,000 rows). */
export const MAX_PARTY_FILE_BYTES = 3_000_000;

const base = (entityId: string, kind: Kind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'customers' : 'suppliers'}/import`;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

/** Checks the file (dryRun) or adds its rows, all or none. A refusal listing rows throws PartyImportError. */
export async function importParties(
  token: string, entityId: string, kind: Kind, file: PartyImportFile, dryRun: boolean, fetcher: Fetch = fetch,
): Promise<PartyImportResult> {
  const { accountId, ...rest } = file;
  const response = await fetcher(base(entityId, kind), {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ ...rest, ...(accountId ? { accountId } : {}), dryRun }),
  });
  if (!response.ok) {
    const body = await response.clone().json().catch(() => null);
    const fallback = dryRun ? 'Unable to check the file' : 'Unable to import the file';
    if (Array.isArray(body?.problems)) {
      const known = apiErrorOf(body, typeof body?.error === 'string' ? body.error : fallback);
      throw new PartyImportError(known.message, body.problems, known.code, known.details);
    }
    throw await readApiError(response, fallback);
  }
  return response.json();
}

export async function samplePartyCsv(token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch): Promise<string> {
  const response = await fetcher(`${base(entityId, kind)}/sample`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the sample');
  return (await response.json()).csv;
}

/** A problem in the reader's language: its code's message with its details, else the API's English. */
export function partyProblemText(problem: PartyImportProblem, t: Translate): string {
  return errorText(apiErrorOf({ code: problem.code, details: problem.details ?? {} }, problem.message), t, problem.message);
}
