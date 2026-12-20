import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { PartyImportError, importParties, partyProblemText } from './party-import';

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const ar = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ar', key, vars);

describe('customer and supplier import', () => {
  it('names the account kind in the reader language', () => {
    const problem = { line: 4, party: 'C7', code: 'party_import_no_account', message: 'Give the receivable account', details: { controlKind: 'receivable' } };
    expect(partyProblemText(problem, en)).toBe('Give the receivable account in the account column, or choose one for the whole file.');
    expect(partyProblemText(problem, ar)).toContain('الذمم المدينة');
  });

  it('sends suppliers to their own address, with the account for the whole file', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      error: '1 problem', code: 'party_import_problems', details: { count: 1 },
      problems: [{ line: 2, party: 'S1', code: 'party_import_email', message: 'x', details: { value: 'x' } }],
    }), { status: 400 }));
    const file = { fileName: 's.csv', csv: 'x', idempotencyKey: '00000000-0000-4000-8000-000000000000', accountId: 'acc' };
    const error = await importParties('t', 'e', 'ap', file, true, fetcher as unknown as typeof fetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PartyImportError);
    const [url, init] = (fetcher as unknown as { mock: { calls: [string, { body: string }][] } }).mock.calls[0]!;
    expect(url).toBe('/api/v1/entities/e/suppliers/import');
    expect(JSON.parse(init.body)).toEqual({ fileName: 's.csv', csv: 'x', idempotencyKey: file.idempotencyKey, accountId: 'acc', dryRun: true });
  });
});
