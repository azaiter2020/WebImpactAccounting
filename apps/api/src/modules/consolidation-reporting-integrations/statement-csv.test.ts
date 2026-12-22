import { describe, expect, it } from 'vitest';
import { statementCsv, statementCsvName, statementRows, toCsv, words } from './statement-csv.js';

const balanceSheet = {
  reportDate: '2026-12-31',
  assets: {
    current: { accounts: [{ accountCode: '1100', accountName: 'Cash, main account', amount: 1500 }], total: 1500 },
    nonCurrent: { accounts: [], total: 0 },
    unclassified: { accounts: [], total: 0 },
    total: 1500,
  },
  liabilities: { current: { accounts: [], total: 0 }, nonCurrent: { accounts: [], total: 0 }, unclassified: { accounts: [], total: 0 }, total: 0 },
  equity: { accounts: [{ accountCode: '3000', accountName: 'Share capital', amount: 1000 }], currentEarnings: 500, total: 1500 },
  totalLiabilitiesAndEquity: 1500,
  difference: 0,
  balanced: true,
  currency: 'USD',
};

describe('statement CSV', () => {
  it('lists account lines and totals under their sections, in order', () => {
    const { compared, rows } = statementRows(balanceSheet);
    expect(compared).toBe(false);
    expect(rows.slice(0, 2)).toEqual([
      ['Assets › Current', '1100', 'Cash, main account', '1500'],
      ['Assets › Current', '', 'Total', '1500'],
    ]);
    expect(rows).toContainEqual(['Equity', '3000', 'Share capital', '1000']);
    expect(rows).toContainEqual(['Equity', '', 'Current earnings', '500']);
    expect(rows.at(-2)).toEqual(['', '', 'Total liabilities and equity', '1500']);
    // Flags and dates are not figures.
    expect(rows.flat()).not.toContain(true);
    expect(rows.flat()).not.toContain('2026-12-31');
  });

  it('adds the comparison and the variance when the run has one', () => {
    const pl = {
      fromDate: '2026-12-01', toDate: '2026-12-31',
      revenue: { accounts: [{ accountCode: '4000', accountName: 'Sales', amount: 900, comparativeAmount: 600, variance: 300 }], total: 900 },
      netProfit: 400,
      comparative: { fromDate: '2025-12-01', toDate: '2025-12-31', revenue: { accounts: [], total: 600 }, netProfit: 250 },
      variance: { netProfit: { amount: 150 } },
    };
    const { compared, rows } = statementRows(pl);
    expect(compared).toBe(true);
    expect(rows).toEqual([
      ['Revenue', '4000', 'Sales', '900', '600', '300.0000'],
      ['Revenue', '', 'Total', '900', '600', '300.0000'],
      ['', '', 'Net profit', '400', '250', '150.0000'],
    ]);
    const csv = statementCsv(pl, { report: 'Profit and loss', company: 'Cedar Trading', currency: 'LBP' });
    expect(csv).toContain('Period,2026-12-01 to 2026-12-31\r\nCompared with,2025-12-01 to 2025-12-31\r\nCurrency,LBP');
    expect(csv).toContain('Section,Code,Line,Amount,Comparative,Variance');

    // In Arabic: the headings and the statement's own sections and totals; account names as kept.
    const ar = statementCsv(pl, { report: 'الأرباح والخسائر', company: 'Cedar Trading', currency: 'LBP' }, 'ar');
    expect(ar).toContain('التقرير,الأرباح والخسائر\r\nالشركة,Cedar Trading\r\nالفترة,2026-12-01 إلى 2026-12-31\r\nمقارنة مع,2025-12-01 إلى 2025-12-31\r\nالعملة,LBP');
    expect(ar).toContain('القسم,الرمز,البند,المبلغ,المقارنة,الفرق\r\nالإيرادات,4000,Sales,900,600,300.0000\r\nالإيرادات,,المجموع,900');
    expect(ar).toContain(',صافي الربح,400,250,150.0000');
  });

  it('lists each equity component by movement', () => {
    const soce = {
      fromDate: '2026-01-01', toDate: '2026-12-31',
      components: [{ accountId: 'a', accountCode: '3000', name: 'Share capital', opening: 1000, profit: 0, closing: 1000 }],
      total: { opening: 1000, profit: 0, closing: 1000 },
    };
    const { rows } = statementRows(soce);
    expect(rows.slice(0, 3)).toEqual([
      ['Components › Share capital', '3000', 'Opening', '1000'],
      ['Components › Share capital', '3000', 'Profit', '0'],
      ['Components › Share capital', '3000', 'Closing', '1000'],
    ]);
    expect(rows).toContainEqual(['Total', '', 'Closing', '1000']);
  });

  it('lists a custom layout by its lines, indented, with their accounts and the accounts on no line', () => {
    const layout = {
      reportDate: '2026-12-31',
      lines: [
        { code: 'A', label: 'Assets', labelAr: null, kind: 'HEADING', level: 0, amount: null },
        { code: 'CASH', label: 'Cash', labelAr: null, kind: 'ACCOUNTS', level: 1, amount: 1500,
          accounts: [{ accountId: 'x', accountCode: '1100', accountName: 'Bank', amount: 1500 }] },
      ],
      unmappedAccounts: [{ accountId: 'y', accountCode: '9999', accountName: 'Suspense', balance: 5 }],
      complete: false,
    };
    expect(statementRows(layout).rows).toEqual([
      ['', 'A', 'Assets', null],
      ['', 'CASH', '  Cash', '1500'],
      ['', '1100', '    Bank', '1500'],
      ['Unmapped accounts', '9999', 'Suspense', '5'],
    ]);
  });

  it('starts with a BOM and a heading, and defuses text a spreadsheet would run', () => {
    const csv = statementCsv(
      { ...balanceSheet, equity: { accounts: [{ accountCode: '3000', accountName: '=HYPERLINK("x")', amount: 1 }], total: 1 } },
      { report: 'Balance sheet', company: 'شركة الأرز', currency: 'USD' }
    );
    expect(csv.startsWith('﻿Report,Balance sheet\r\nCompany,شركة الأرز\r\nAs of,2026-12-31\r\nCurrency,USD\r\n\r\n')).toBe(true);
    expect(csv).toContain(`Equity,3000,"'=HYPERLINK(""x"")",1`);
    expect(toCsv([['-5 note', -5]])).toBe(`'-5 note,-5`);
  });

  it('writes amounts exactly, negative ones as numbers, not defused (G-14)', () => {
    const pl = {
      fromDate: '2026-12-01', toDate: '2026-12-31',
      revenue: { accounts: [{ accountCode: '4000', accountName: 'Sales', amount: '987654321012345.6789' }], total: '987654321012345.6789' },
      netProfit: '-1250.5000',
    };
    expect(statementRows(pl).rows).toEqual([
      ['Revenue', '4000', 'Sales', '987654321012345.6789'],
      ['Revenue', '', 'Total', '987654321012345.6789'],
      ['', '', 'Net profit', '-1250.5000'],
    ]);
    expect(statementCsv(pl, { report: 'P&L', company: 'C', currency: 'LBP' })).toContain(',Net profit,-1250.5000\r\n');
  });

  it('names the file after the report and its date', () => {
    expect(statementCsvName('Balance sheet: monthly/USD', { reportDate: '2026-12-31' })).toBe('Balance sheet monthly USD 2026-12-31.csv');
    expect(statementCsvName('', {})).toBe('Report.csv');
    expect(words('totalLiabilitiesAndEquity')).toBe('Total liabilities and equity');
  });
});
