import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { JournalImportError, importJournals, importTotal, problemText } from './journal-import';

const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const ar = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ar', key, vars);

describe('journal import', () => {
  it('adds the journals exactly', () => {
    expect(importTotal([
      { reference: 'A', date: '2026-12-01', description: '', currency: 'USD', lines: 2, amount: '0.1000' },
      { reference: 'B', date: '2026-12-01', description: '', currency: 'USD', lines: 2, amount: '0.2000' },
    ])).toBe('0.3');
  });

  it('shows a problem in the reader language, else the English from the API', () => {
    const problem = { line: 3, journal: 'A', code: 'journal_import_account', message: 'No account 9 in this company chart', details: { account: '9' } };
    expect(problemText(problem, en)).toBe("No account 9 in this company's chart.");
    expect(problemText(problem, ar)).toContain('9');
    expect(problemText(problem, ar)).not.toBe(problemText(problem, en));
    const missing = { line: 3, journal: 'A', code: 'journal_import_record', message: 'No cost center X in this company', details: { record: 'cost_center', value: 'X' } };
    expect(problemText(missing, en)).toBe('No cost centre X in this company.');
    expect(problemText(missing, ar)).toContain('مركز التكلفة');
    expect(problemText({ ...problem, code: 'something_new' }, en)).toBe('No account 9 in this company chart');
  });

  it('sends the file and turns a refusal into its problems', async () => {
    const refused = vi.fn(async () => new Response(JSON.stringify({
      error: '1 problem: no journal was saved', code: 'journal_import_problems', details: { count: 1 },
      problems: [{ line: 2, journal: 'A', code: 'journal_import_one_line', message: 'A journal needs at least two lines' }],
    }), { status: 400 }));
    const file = { fileName: 'a.csv', csv: 'x', idempotencyKey: '00000000-0000-4000-8000-000000000000' };
    const error = await importJournals('t', 'e', file, false, refused as unknown as typeof fetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JournalImportError);
    expect((error as JournalImportError).problems[0]!.code).toBe('journal_import_one_line');
    const [url, init] = (refused as unknown as { mock: { calls: [string, { body: string }][] } }).mock.calls[0]!;
    expect(url).toBe('/api/v1/entities/e/journal-imports');
    expect(JSON.parse(init.body)).toEqual({ ...file, dryRun: false });
  });
});
