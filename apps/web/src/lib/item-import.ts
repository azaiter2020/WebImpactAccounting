/**
 * Items from a CSV file (API: /api/v1/entities/:entityId/items/import): check a file, add its
 * items (all or none), and the sample file. Stock on hand comes in by receipts or counts, not here.
 */

import { csvExport, csvSample, runCsvImport, type CsvImportFile, type CsvImportOutcome } from './csv-import';

type Fetch = typeof fetch;

export type ImportedItem = {
  code: string; name: string; nameAr: string | null; itemType: string; unit: string; productionRole: string | null; newUnit: boolean; id?: string;
};

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/items/import`;

export function importItems(token: string, entityId: string, file: CsvImportFile, dryRun: boolean, fetcher: Fetch = fetch): Promise<CsvImportOutcome<ImportedItem>> {
  return runCsvImport<ImportedItem>(token, base(entityId), file, dryRun, { rowsKey: 'items', subject: 'item' }, fetcher);
}

export const sampleItemCsv = (token: string, entityId: string, fetcher: Fetch = fetch) => csvSample(token, `${base(entityId)}/sample`, fetcher);

/** The items as CSV, in the import's columns. */
export const exportItems = (token: string, entityId: string, fetcher: Fetch = fetch) =>
  csvExport(token, `/api/v1/entities/${encodeURIComponent(entityId)}/items/export`, fetcher);
