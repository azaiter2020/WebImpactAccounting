import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { CsvImportError, csvProblemText } from './csv-import';
import { exportParties, importParties } from './party-import';
import { importItems } from './item-import';

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const ar = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ar', key, vars);

describe('importing customers, suppliers and items', () => {
  it('names the account kind in the reader language', () => {
    const problem = { line: 4, subject: 'C7', code: 'party_import_no_account', message: 'Give the receivable account', details: { controlKind: 'receivable' } };
    expect(csvProblemText(problem, en)).toBe('Give the receivable account in the account column, or choose one for the whole file.');
    expect(csvProblemText(problem, ar)).toContain('الذمم المدينة');
    expect(csvProblemText({ ...problem, code: 'something_new' }, en)).toBe('Give the receivable account');
  });

  it('sends suppliers to their own address, with the account for the whole file, and reads the refused rows', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      error: '1 problem', code: 'party_import_problems', details: { count: 1 },
      problems: [{ line: 2, party: 'S1', code: 'party_import_email', message: 'x', details: { value: 'x' } }],
    }), { status: 400 }));
    const file = { fileName: 's.csv', csv: 'x', idempotencyKey: '00000000-0000-4000-8000-000000000000' };
    const error = await importParties('t', 'e', 'ap', file, 'acc', false, fetcher as unknown as typeof fetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CsvImportError);
    expect((error as CsvImportError).problems).toEqual([{ line: 2, subject: 'S1', code: 'party_import_email', message: 'x', details: { value: 'x' } }]);
    const [url, init] = (fetcher as unknown as { mock: { calls: [string, { body: string }][] } }).mock.calls[0]!;
    expect(url).toBe('/api/v1/entities/e/suppliers/import');
    expect(JSON.parse(init.body)).toEqual({ ...file, accountId: 'acc', dryRun: false });
  });

  it('reads the rows of a check', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      dryRun: true, importId: null, fileName: 'i.csv', existed: false,
      items: [{ code: 'A', name: 'A', nameAr: null, itemType: 'STOCK', unit: 'KG', productionRole: null, newUnit: true }],
      problems: [],
    }), { status: 200 }));
    const outcome = await importItems('t', 'e', { fileName: 'i.csv', csv: 'x', idempotencyKey: 'k' }, true, fetcher as unknown as typeof fetch);
    expect(outcome).toEqual({ rows: [expect.objectContaining({ code: 'A', newUnit: true })], problems: [], existed: false });
  });

  it('asks for the export of the right list', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ csv: 'code,name\r\n', count: 0 }), { status: 200 }));
    expect(await exportParties('t', 'e', 'ar', fetcher as unknown as typeof fetch)).toEqual({ csv: 'code,name\r\n', count: 0 });
    expect((fetcher as unknown as { mock: { calls: [string][] } }).mock.calls[0]![0]).toBe('/api/v1/entities/e/customers/export');
  });
});
