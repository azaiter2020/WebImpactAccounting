import { describe, expect, it } from 'vitest';
import { readCsvTable, toCsv } from './csv-table.js';
import { chartFromCsv, chartToCsv } from '../modules/accounting/coa-transfer.js';

describe('CSV tables', () => {
  it('writes values a spreadsheet would run as formulas after an apostrophe, and reads them back as they were', () => {
    const csv = toCsv(['code', 'phone', 'note'], [['A', '+961 1 234567', '=HYPERLINK("x")'], ['B', null, 'say "hi", then go']]);
    expect(csv).toBe(`code,phone,note\r\nA,'+961 1 234567,"'=HYPERLINK(""x"")"\r\nB,,"say ""hi"", then go"\r\n`);
    const { rows, problems } = readCsvTable(csv, { prefix: 't', columns: ['code', 'phone', 'note'], required: ['code'], maxRows: 10 });
    expect(problems).toEqual([]);
    expect(rows.map((r) => [r.get('code'), r.get('phone'), r.get('note')])).toEqual([
      ['A', '+961 1 234567', '=HYPERLINK("x")'], ['B', '', 'say "hi", then go'],
    ]);
  });

  it('keeps a chart the same through export and import', () => {
    const row = { code: '1000', parentCode: null, accountType: 'ASSET' as const, normalBalance: 'DEBIT' as const, nameEn: '-Cash on hand', nameAr: '=نقد',
      isControlAccount: false, blockedForPosting: false, reconciliationRequired: false, currencyRestriction: null,
      balanceSheetClassification: null, plClassification: null, cashFlowClassification: null, ociClassification: null };
    const csv = chartToCsv([row]);
    expect(csv).toContain("'-Cash on hand");
    expect(chartFromCsv(csv).rows[0]).toEqual(row);
  });

  it('refuses unknown, missing and repeated columns, and rows longer than the header', () => {
    const options = { prefix: 't', columns: ['a', 'b'], required: ['a'], aliases: { 'أ': 'a' }, maxRows: 1 };
    expect(readCsvTable('b,c\n1,2\n', options).problems[0]).toMatchObject({ code: 't_header', details: { unknown: 'c', missing: 'a' } });
    expect(readCsvTable('أ,a\n1,2\n', options).problems[0]).toMatchObject({ code: 't_header', details: { unknown: 'a' } });
    expect(readCsvTable('a\n1\n2\n', options).problems[0]).toMatchObject({ code: 't_too_many', details: { max: 1, count: 2 } });
    expect(readCsvTable('a\n1,2\n', options).problems[0]).toMatchObject({ line: 2, code: 't_fields' });
    expect(readCsvTable('a\n', options).problems[0]!.code).toBe('t_empty');
  });
});
