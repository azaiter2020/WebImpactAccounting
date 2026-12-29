/**
 * Opening balances: files of unpaid invoices, stock and fixed assets a company brings when it
 * starts. One person loads a file, someone else posts it, against a clearing account that ends
 * at zero once everything is in.
 */
import type { Access } from './access';
import { can } from './access';
import { ApiError, readApiError } from './api-error';
import { csvSample, runCsvImport, type CsvImportFile, type CsvImportOutcome, type CsvImportProblem } from './csv-import';
import { canTakePostings, type Account } from './fx-revaluation';

type Fetch = typeof fetch;

export const OPENING_KINDS = ['CUSTOMER_INVOICES', 'SUPPLIER_INVOICES', 'STOCK', 'ASSETS'] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];

export type OpeningRow = {
  line: number; reference: string; name: string; date: string | null; dueDate: string | null; currency: string; amount: string;
  quantity: string | null; depreciation: string | null; total: string;
};
export type OpeningBatch = {
  id: string; kind: OpeningKind; openingDate: string; fileName: string; rowCount: number; total: string; status: 'DRAFT' | 'POSTED';
  clearingAccount: { id: string; code: string; nameEn: string; nameAr: string | null };
  createdBy: { id: string; name: string | null }; createdAt: string; postedBy: { id: string; name: string | null } | null; postedAt: string | null;
  journals: Array<{ id: string; number: string }>;
};
export type OpeningBatchDetail = OpeningBatch & { rows: OpeningRow[]; problems: CsvImportProblem[] };
export type ClearingBalance = { id: string; code: string; nameEn: string; nameAr: string | null; balance: string };
export type OpeningList = { currency: string; batches: OpeningBatch[]; clearing: ClearingBalance[] };

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/opening-balances`;
const headers = (token: string) => (token ? { Authorization: `Bearer ${token}` } : {});

export async function listOpenings(token: string, entityId: string, fetcher: Fetch = fetch): Promise<OpeningList> {
  const response = await fetcher(base(entityId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the opening balances');
  return response.json();
}

export async function getOpening(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<OpeningBatchDetail> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the opening balances');
  return response.json();
}

/** Someone else than the loader posts the file: every document and its journal, all or none. */
export async function postOpening(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<OpeningBatch> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}/post`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers(token) }, body: '{}',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to post the opening balances');
  return response.json();
}

export async function deleteOpening(token: string, entityId: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(token) });
  if (!response.ok) throw await readApiError(response, 'Unable to delete the file');
}

export type OpeningOptions = { kind: OpeningKind; openingDate: string; clearingAccountId: string };

/** Checks the file (dryRun) or keeps it as a draft. `missing` is what to say while the date or account is not chosen. */
export async function loadOpening(
  token: string, entityId: string, options: OpeningOptions, file: CsvImportFile, dryRun: boolean, missing: string, fetcher: Fetch = fetch,
): Promise<CsvImportOutcome<OpeningRow>> {
  if (!options.openingDate || !options.clearingAccountId) throw new ApiError(missing);
  return runCsvImport<OpeningRow>(token, base(entityId), { ...file, ...options }, dryRun, { rowsKey: 'rows', subject: 'subject' }, fetcher);
}

export const openingSample = (token: string, entityId: string, kind: OpeningKind, fetcher: Fetch = fetch) =>
  csvSample(token, `${base(entityId)}/sample?kind=${kind}`, fetcher);

/** The accounts a file may post against (the API also refuses those customers, suppliers, stock or assets post to). */
export const clearingAccounts = (accounts: Account[], onDate: string): Account[] =>
  accounts.filter((a) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(a.accountType) && canTakePostings(a, onDate || undefined));

/** The last day of the month before `today` (YYYY-MM-DD): the day before starting, usually. */
export function lastMonthEnd(today: string): string {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** What the reader may do with a file: post one somebody else loaded, delete a draft. */
export function openingActions(batch: Pick<OpeningBatch, 'status' | 'createdBy'>, access: Access | null, userId: string | null): Array<'post' | 'delete'> {
  if (batch.status !== 'DRAFT') return [];
  return [
    ...(can(access, 'postOpeningBalances') && batch.createdBy.id !== userId ? ['post' as const] : []),
    ...(can(access, 'loadOpeningBalances') ? ['delete' as const] : []),
  ];
}
