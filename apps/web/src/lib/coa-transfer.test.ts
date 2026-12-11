import { describe, expect, it, vi } from 'vitest';
import { ImportError, chartFileName, exportChart, importChart, importSummary, listTemplates, templateText, type ChartTemplate, type ImportResult } from './coa-transfer';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const result = (over: Partial<ImportResult> = {}): ImportResult => ({ dryRun: true, created: 0, activeFrom: '2026-01-01', accounts: [], problems: [], ...over });
const account = (code: string, heading = false) => ({ code, parentCode: null, accountType: 'ASSET', nameEn: code, nameAr: code, heading });

describe('importChart', () => {
  it('sends a template or the CSV text, with dryRun', async () => {
    const fetcher = vi.fn(async () => json(200, result()));
    await importChart('t', 'e1', { kind: 'template', code: 'IFRS', name: 'IFRS' }, true, fetcher);
    await importChart('t', 'e1', { kind: 'csv', fileName: 'a.csv', text: 'code,type,name_en' }, false, fetcher);
    expect(fetcher.mock.calls.map((c) => [String((c as unknown[])[0]), JSON.parse(String(((c as unknown[])[1] as Parameters<typeof fetch>[1])!.body))])).toEqual([
      ['/api/v1/entities/e1/accounts/import', { template: 'IFRS', dryRun: true }],
      ['/api/v1/entities/e1/accounts/import', { csv: 'code,type,name_en', dryRun: false }],
    ]);
  });

  it('throws the problems of a refused import', async () => {
    const problems = [{ line: 3, code: '1150', message: 'Parent 9 is neither in the file nor in the chart' }];
    const error = await importChart('t', 'e1', { kind: 'template', code: 'IFRS', name: 'IFRS' }, false, async () => json(400, { error: '1 problem: nothing was added', problems }))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).message).toBe('1 problem: nothing was added');
    expect((error as ImportError).problems).toEqual(problems);
  });
});

describe('templates and export', () => {
  it('reads the templates and the exported CSV', async () => {
    expect(await listTemplates('t', async () => json(200, { templates: [{ code: 'IFRS' }] }))).toEqual([{ code: 'IFRS' }]);
    expect(await exportChart('t', 'e1', async () => json(200, { csv: 'code\r\n', count: 0 }))).toEqual({ csv: 'code\r\n', count: 0 });
    await expect(exportChart('t', 'e1', async () => json(403, { error: 'Insufficient permissions' }))).rejects.toThrow('Insufficient permissions');
  });

  it('names the file after the entity and the day', () => {
    expect(chartFileName('Integration Entity', '2026-12-10')).toBe('chart-of-accounts-integration-entity-2026-12-10.csv');
    expect(chartFileName(null, '2026-12-10')).toBe('chart-of-accounts-2026-12-10.csv');
  });
});

describe('importSummary', () => {
  it('counts the accounts and headings to add, or the problems to fix', () => {
    expect(importSummary(result({ accounts: [account('1', true), account('2'), account('3')] })))
      .toBe('3 accounts to add (1 heading that takes no postings), taking postings from 2026-01-01.');
    expect(importSummary(result({ problems: [{ line: 2, code: '1', message: 'x' }, { line: 3, code: '2', message: 'y' }] })))
      .toBe('2 problems to fix first: nothing will be added until the file is clean.');
  });

  it('speaks Arabic', () => {
    expect(importSummary(result({ accounts: [account('1', true), account('2')] }), 'ar')).toBe('2 حسابات للإضافة (عنوان واحد لا يقبل القيود)، وتقبل القيود ابتداءً من \u20662026-01-01\u2069.');
  });
});

describe('templateText', () => {
  const tpl: ChartTemplate = { code: 'LEBANON', name: 'Lebanese', nameAr: 'لبناني', description: 'Draft', descriptionAr: 'مسودة', framework: 'LOCAL_GAAP', draft: true, accountCount: 3 };
  it('gives the name and description in the reader\'s language', () => {
    expect(templateText(tpl)).toEqual({ name: 'Lebanese', description: 'Draft' });
    expect(templateText(tpl, 'ar')).toEqual({ name: 'لبناني', description: 'مسودة' });
    expect(templateText({ ...tpl, nameAr: '', descriptionAr: '' }, 'ar')).toEqual({ name: 'Lebanese', description: 'Draft' });
  });
});
