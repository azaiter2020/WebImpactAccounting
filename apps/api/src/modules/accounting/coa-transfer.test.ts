import { describe, expect, it } from 'vitest';
import { CHART_TEMPLATES } from './coa-templates.js';
import { chartFromCsv, chartProblems, chartToCsv, parentsFirst, parseCsvRecords, type ChartRow } from './coa-transfer.js';

const row = (code: string, parentCode: string | null, accountType: ChartRow['accountType'], extra: Partial<ChartRow> = {}): ChartRow => ({
  code, parentCode, accountType, normalBalance: accountType === 'ASSET' || accountType === 'EXPENSE' ? 'DEBIT' : 'CREDIT',
  nameEn: `Account ${code}`, nameAr: `حساب ${code}`, isControlAccount: false, blockedForPosting: false, reconciliationRequired: false,
  currencyRestriction: null, balanceSheetClassification: null, plClassification: null, cashFlowClassification: null, ociClassification: null,
  ...extra,
});
const messages = (rows: ChartRow[], existing = [] as { code: string; accountType: string }[]) => chartProblems(rows, existing).map((p) => `${p.code}: ${p.message}`);

describe('templates', () => {
  it.each(CHART_TEMPLATES.map((t) => [t.code, t] as const))('%s passes the import checks and survives a CSV round trip', (_code, template) => {
    expect(chartProblems(template.rows, [])).toEqual([]);
    const back = chartFromCsv(chartToCsv(template.rows));
    expect(back.problems).toEqual([]);
    expect(back.rows).toEqual(template.rows);
  });

  it.each(CHART_TEMPLATES.map((t) => [t.code, t] as const))('%s names every account in English and Arabic', (_code, template) => {
    expect(template.rows.filter((r) => !r.nameEn || !r.nameAr)).toEqual([]);
    expect(template.nameAr && template.descriptionAr).toBeTruthy();
  });

  it('offers the Lebanese chart as a draft laid out on the seven classes, with the Lebanese accounts', () => {
    const lb = CHART_TEMPLATES.find((t) => t.code === 'LEBANON')!;
    expect(lb.draft).toBe(true);
    expect(CHART_TEMPLATES.filter((t) => t.draft).map((t) => t.code)).toEqual(['LEBANON']);
    expect(new Set(lb.rows.map((r) => r.code[0]))).toEqual(new Set(['1', '2', '3', '4', '5', '6', '7']));
    const byCode = new Map(lb.rows.map((r) => [r.code, r]));
    const kind = (code: string) => { const r = byCode.get(code)!; return [r.accountType, r.normalBalance]; };
    expect(kind('101')).toEqual(['EQUITY', 'CREDIT']);
    expect(kind('164')).toEqual(['LIABILITY', 'CREDIT']);
    expect(kind('282')).toEqual(['ASSET', 'CREDIT']);
    expect(kind('401')).toEqual(['LIABILITY', 'CREDIT']);
    expect(kind('411')).toEqual(['ASSET', 'DEBIT']);
    expect(kind('431')).toEqual(['LIABILITY', 'CREDIT']);
    expect(kind('4426')).toEqual(['ASSET', 'DEBIT']);
    expect(kind('471')).toEqual(['ASSET', 'DEBIT']);
    expect(kind('4427')).toEqual(['LIABILITY', 'CREDIT']);
    expect(kind('512')).toEqual(['ASSET', 'DEBIT']);
    expect(kind('641')).toEqual(['EXPENSE', 'DEBIT']);
    expect(kind('701')).toEqual(['REVENUE', 'CREDIT']);
    expect(byCode.get('401')!.isControlAccount && byCode.get('411')!.isControlAccount).toBe(true);
    expect(byCode.get('512')!.cashFlowClassification).toBe('CASH');
    // Each class's accounts are of the types that class holds.
    const types = (cls: string) => [...new Set(lb.rows.filter((r) => r.code[0] === cls).map((r) => r.accountType))].sort();
    expect(types('2')).toEqual(['ASSET']);
    expect(types('3')).toEqual(['ASSET']);
    expect(types('5')).toEqual(['ASSET']);
    expect(types('6')).toEqual(['EXPENSE']);
    expect(types('7')).toEqual(['REVENUE']);
  });
});

describe('parseCsvRecords', () => {
  it('reads quoted fields with commas, quotes and line breaks, a BOM, CRLF and blank lines', () => {
    expect(parseCsvRecords('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n"two\nlines",z')).toEqual([
      ['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z'],
    ]);
  });
});

describe('chartFromCsv', () => {
  it('matches columns by name in any order, and fills the defaults', () => {
    const { rows, lines, problems } = chartFromCsv('Name EN,type,code,parent_code\nCash,asset,1110,1100\nSales,Revenue,4100,\n');
    expect(problems).toEqual([]);
    expect(lines).toEqual([2, 3]);
    expect(rows[0]).toMatchObject({ code: '1110', parentCode: '1100', accountType: 'ASSET', normalBalance: 'DEBIT', nameAr: 'Cash', isControlAccount: false });
    expect(rows[1]).toMatchObject({ code: '4100', parentCode: null, accountType: 'REVENUE', normalBalance: 'CREDIT' });
  });

  it('refuses unknown or missing columns as a whole', () => {
    expect(chartFromCsv('code,type,colour\n1,ASSET,red').problems[0]!.message).toMatch(/unknown column colour and missing column name_en/);
  });

  it('reports rows it cannot read by their line, and keeps the others', () => {
    const { rows, lines, problems } = chartFromCsv('code,type,name_en,control\n1,ASSET,A,\n2,THING,B,\n3,ASSET,C,maybe\n4,ASSET,D,yes');
    expect(problems.map((p) => [p.line, p.code])).toEqual([[3, '2'], [4, '3']]);
    expect(rows.map((r) => r.code)).toEqual(['1', '4']);
    expect(lines).toEqual([2, 5]);
    expect(rows[1]!.isControlAccount).toBe(true);
  });
});

describe('chartProblems', () => {
  it('accepts a chart whose parents come after their sub-accounts, or are already in the chart', () => {
    expect(messages([row('1110', '1100', 'ASSET'), row('1100', null, 'ASSET'), row('1200', '1000', 'ASSET')], [{ code: '1000', accountType: 'ASSET' }])).toEqual([]);
  });

  it('finds repeated, existing and missing codes and missing names', () => {
    expect(messages([row('1', null, 'ASSET'), row('1', null, 'ASSET'), row('2', null, 'ASSET'), row('', null, 'ASSET'), row('3', null, 'ASSET', { nameEn: '' })], [{ code: '2', accountType: 'ASSET' }]))
      .toEqual(['1: Code 1 appears more than once', '2: Account 2 already exists', ': The code is missing', '3: The English name is missing']);
  });

  it('finds missing parents, parents of another type, and loops', () => {
    expect(messages([row('1', '9', 'ASSET'), row('2', '3', 'ASSET'), row('3', '2', 'ASSET'), row('4', '5', 'ASSET'), row('5', null, 'LIABILITY')])).toEqual([
      '1: Parent 9 is neither in the file nor in the chart',
      '2: Parents loop back to 2',
      '3: Parents loop back to 3',
      '4: Parent 5 is liability, not asset: an account sits under an account of the same type',
    ]);
  });

  it('finds classifications that do not fit the account type', () => {
    expect(messages([
      row('1', null, 'EQUITY', { balanceSheetClassification: 'CURRENT' }),
      row('2', null, 'REVENUE', { plClassification: 'COST_OF_SALES' }),
      row('3', null, 'LIABILITY', { cashFlowClassification: 'CASH' }),
      row('4', null, 'ASSET', { ociClassification: 'NOT_RECLASSIFIED' }),
      row('5', null, 'EXPENSE', { plClassification: 'BOGUS' }),
      row('6', null, 'ASSET', { currencyRestriction: 'DOLLARS' }),
    ])).toEqual([
      '1: Only asset and liability accounts are current or non-current',
      '2: P&L classification COST_OF_SALES does not fit a revenue account',
      '3: Only asset accounts are CASH',
      '4: Only equity accounts take an OCI classification',
      expect.stringMatching(/^5: P&L classification BOGUS is not one of/),
      '6: Currency "DOLLARS" is not a 3-letter code',
    ]);
  });
});

describe('parentsFirst', () => {
  it('moves each parent before its sub-accounts and keeps the order otherwise', () => {
    const ordered = parentsFirst([row('1110', '1100', 'ASSET'), row('2000', null, 'LIABILITY'), row('1100', '1000', 'ASSET'), row('1000', null, 'ASSET')]);
    expect(ordered.map((r) => r.code)).toEqual(['1000', '1100', '1110', '2000']);
  });
});
