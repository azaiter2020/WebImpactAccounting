/**
 * Importing records from a CSV file through the API's import routes (customers, suppliers, items):
 * check a file (dryRun) or add its rows, all or none; and the sample file.
 */

import { ApiError, apiErrorOf, errorText, readApiError } from './api-error';
import type { Translate } from './i18n';

type Fetch = typeof fetch;

/** A row of the file that can't be taken: its line (1 = the header), the record it names, and why. */
export type CsvImportProblem = { line: number; subject: string; code: string; message: string; details?: Record<string, string | number> };
/** What the API answered for a check (dryRun) or an import. */
export type CsvImportOutcome<Row> = { rows: Row[]; problems: CsvImportProblem[]; existed: boolean };
export type CsvImportFile = { fileName: string; csv: string; idempotencyKey: string };

/** A refused import, with the rows at fault. */
export class CsvImportError extends ApiError {
  constructor(message: string, readonly problems: CsvImportProblem[], code?: string, details?: Record<string, string | number>) {
    super(message, code, details);
  }
}

/** The longest file the screens send (the APIs take 5,000 rows). */
export const MAX_CSV_BYTES = 3_000_000;

/** A problem in the reader's language: its code's message with its details, else the API's English. */
export const csvProblemText = (problem: CsvImportProblem, t: Translate) =>
  errorText(apiErrorOf({ code: problem.code, details: problem.details ?? {} }, problem.message), t, problem.message);

type ApiProblem = Omit<CsvImportProblem, 'subject'> & Record<string, unknown>;
const asProblems = (list: ApiProblem[], subject: string): CsvImportProblem[] =>
  list.map(({ line, code, message, details, ...rest }) => ({ line, code, message, subject: String(rest[subject] ?? ''), ...(details ? { details } : {}) }));

/**
 * Sends the file to `url` (an import route). `rowsKey` names the reply's list of rows, `subject`
 * the field of its problems that names the record. A refusal listing rows throws CsvImportError.
 */
export async function runCsvImport<Row>(
  token: string, url: string, file: CsvImportFile & Record<string, unknown>, dryRun: boolean, names: { rowsKey: string; subject: string },
  fetcher: Fetch = fetch,
): Promise<CsvImportOutcome<Row>> {
  const response = await fetcher(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ ...file, dryRun }),
  });
  if (!response.ok) {
    const body = await response.clone().json().catch(() => null);
    const fallback = dryRun ? 'Unable to check the file' : 'Unable to import the file';
    if (Array.isArray(body?.problems)) {
      const known = apiErrorOf(body, typeof body?.error === 'string' ? body.error : fallback);
      throw new CsvImportError(known.message, asProblems(body.problems, names.subject), known.code, known.details);
    }
    throw await readApiError(response, fallback);
  }
  const body = await response.json();
  return { rows: body[names.rowsKey] ?? [], problems: asProblems(body.problems ?? [], names.subject), existed: Boolean(body.existed) };
}

export async function csvSample(token: string, url: string, fetcher: Fetch = fetch): Promise<string> {
  const response = await fetcher(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the sample');
  return (await response.json()).csv;
}

/** A list as CSV in its import's columns (an export route), and how many rows it has. */
export async function csvExport(token: string, url: string, fetcher: Fetch = fetch): Promise<{ csv: string; count: number }> {
  const response = await fetcher(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to export the list');
  return response.json();
}
