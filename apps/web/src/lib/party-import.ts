/**
 * Customers or suppliers from a CSV file (API: /api/v1/entities/:entityId/{customers|suppliers}/import):
 * check a file, add its rows (all or none), and the sample file.
 */

import type { Kind } from './ar-ap';
import { csvExport, csvSample, runCsvImport, type CsvImportFile, type CsvImportOutcome } from './csv-import';

type Fetch = typeof fetch;

export type ImportedParty = {
  code: string; name: string; nameAr: string | null; currency: string | null; paymentTermDays: number; account: string | null; id?: string;
};

const base = (entityId: string, kind: Kind) => `/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'customers' : 'suppliers'}/import`;

/** Checks the file (dryRun) or adds its rows, all or none; `accountId` is the account of rows that name none. */
export function importParties(
  token: string, entityId: string, kind: Kind, file: CsvImportFile, accountId: string, dryRun: boolean, fetcher: Fetch = fetch,
): Promise<CsvImportOutcome<ImportedParty>> {
  return runCsvImport<ImportedParty>(token, base(entityId, kind), { ...file, ...(accountId ? { accountId } : {}) }, dryRun,
    { rowsKey: 'parties', subject: 'party' }, fetcher);
}

export const samplePartyCsv = (token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch) => csvSample(token, `${base(entityId, kind)}/sample`, fetcher);

/** The customers or suppliers as CSV, in the import's columns. */
export const exportParties = (token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch) =>
  csvExport(token, `/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ar' ? 'customers' : 'suppliers'}/export`, fetcher);
