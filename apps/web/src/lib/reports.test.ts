import { describe, expect, it, vi } from 'vitest';
import {
  balanceSheetRows, cashFlowRows, componentLabel, compareChoices, csvFileName, defaultOptions, defaultPeriodId, fetchAccountLines, fetchReport, money,
  narrowed, optionsProblem, percent, periodLabel, profitAndLossRows, reportCsv, reportQuery, sourceLabel, toCsv, ReportError, formatKpi, kpiWorking,
  type KpiReport,
  type BalanceSheet, type CashFlow, type GeneralLedger, type ChangesInEquity, type PeriodChoice, type ProfitAndLoss, type ReportOptions, type TrialBalance,
} from './reports';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const period = (id: string, startDate: string, endDate: string): PeriodChoice => ({ id, startDate, endDate, name: null, periodNumber: 1, fiscalYear: 2026 });
const options = (over: Partial<ReportOptions> = {}): ReportOptions => ({
  periodId: 'p', mode: 'PERIOD', date: '', fromDate: '', toDate: '', compareTo: '', includeZero: false, ...over,
});
const section = (accounts: { accountCode: string; accountName: string; amount: string; accountId?: string }[] = [], total: number | string = 0) => ({ accounts, total: String(total) });

describe('report options', () => {
  const periods = [period('nov', '2026-11-01', '2026-11-30'), period('dec', '2026-12-01', '2026-12-31'), period('jan', '2027-01-01', '2027-01-31')];

  it('starts on the period covering today, else the latest started, else the first', () => {
    expect(defaultPeriodId(periods, '2026-12-09')).toBe('dec');
    expect(defaultPeriodId([periods[0]!], '2026-12-09')).toBe('nov');
    expect(defaultPeriodId([periods[2]!], '2026-12-09')).toBe('jan');
    expect(defaultPeriodId([], '2026-12-09')).toBe('');
    expect(defaultOptions('balance-sheet', periods, '2026-12-09')).toMatchObject({ periodId: 'dec', date: '2026-12-09' });
    expect(defaultOptions('trial-balance', periods, '2026-12-09').date).toBe('');
  });

  it('builds each report query', () => {
    expect(reportQuery('trial-balance', options({ date: '2026-12-09', includeZero: true, compareTo: 'PREVIOUS_YEAR' })))
      .toBe('periodId=p&accountingDate=2026-12-09&includeZeroBalances=true');
    expect(reportQuery('balance-sheet', options({ date: '2026-12-31', compareTo: 'PREVIOUS_YEAR_END' })))
      .toBe('accountingDate=2026-12-31&compareTo=PREVIOUS_YEAR_END');
    expect(reportQuery('profit-and-loss', options({ mode: 'YEAR_TO_DATE', compareTo: 'PREVIOUS_YEAR' })))
      .toBe('periodId=p&yearToDate=true&compareTo=PREVIOUS_YEAR');
    expect(reportQuery('cash-flow', options({ mode: 'CUSTOM', fromDate: '2026-01-01', toDate: '2026-06-30' })))
      .toBe('fromDate=2026-01-01&toDate=2026-06-30');
    // Branches and dimensions narrow the trial balance and the P&L only.
    const tagged = { branchId: 'b1', departmentId: '', costCenterId: 'c1', profitCenterId: '', projectId: '' };
    expect(reportQuery('trial-balance', options({ dimensions: tagged }))).toBe('periodId=p&branchId=b1&costCenterId=c1');
    expect(reportQuery('profit-and-loss', options({ dimensions: tagged }))).toBe('periodId=p&branchId=b1&costCenterId=c1');
    expect(reportQuery('balance-sheet', options({ date: '2026-12-31', dimensions: tagged }))).toBe('accountingDate=2026-12-31');
    // A project narrows them the same way.
    expect(reportQuery('profit-and-loss', options({ dimensions: { ...tagged, branchId: '', costCenterId: '', projectId: 'p1' } }))).toBe('periodId=p&projectId=p1');
    expect(narrowed(options({ dimensions: tagged }))).toBe(true);
    expect(narrowed(options())).toBe(false);
    // The general ledger: the trial balance's window, an account range and the same dimensions.
    expect(reportQuery('general-ledger', options({ date: '2026-12-09', includeZero: true, fromAccount: '1000', toAccount: '4999', dimensions: tagged, compareTo: 'PREVIOUS_YEAR' })))
      .toBe('periodId=p&accountingDate=2026-12-09&fromAccount=1000&toAccount=4999&branchId=b1&costCenterId=c1');
    expect(reportQuery('general-ledger', options({ fromAccount: '', toAccount: '' }))).toBe('periodId=p');
    // A comparison the report does not take is left out.
    expect(reportQuery('changes-in-equity', options({ compareTo: 'PREVIOUS_YEAR_END' }))).toBe('periodId=p');
  });

  it('says what is missing before asking', () => {
    expect(optionsProblem('trial-balance', options({ periodId: '' }))).toBe('rep.problem.period');
    expect(optionsProblem('balance-sheet', options({ periodId: '', date: '2026-12-31' }))).toBeNull();
    expect(optionsProblem('balance-sheet', options({ date: '' }))).toBe('rep.problem.date');
    expect(optionsProblem('profit-and-loss', options({ mode: 'CUSTOM', fromDate: '2026-02-01' }))).toBe('rep.problem.bothDates');
    expect(optionsProblem('profit-and-loss', options({ mode: 'CUSTOM', fromDate: '2026-02-01', toDate: '2026-01-01' }))).toBe('rep.problem.order');
    expect(optionsProblem('profit-and-loss', options({ mode: 'CUSTOM', periodId: '', fromDate: '2026-01-01', toDate: '2026-02-01' }))).toBeNull();
    expect(compareChoices('trial-balance')).toEqual([]);
    expect(compareChoices('general-ledger')).toEqual([]);
    expect(optionsProblem('general-ledger', options({ periodId: '' }))).toBe('rep.problem.period');
    expect(compareChoices('balance-sheet')).toContain('PREVIOUS_YEAR_END');
  });
});

describe('statement rows', () => {
  const classified = (current: number) => ({ current: section([{ accountCode: '1100', accountName: 'Cash', amount: String(current) }], current), nonCurrent: section(), unclassified: section(), total: String(current) });
  const bs: BalanceSheet = {
    reportDate: '2026-12-31', currency: 'USD', assets: classified(500), liabilities: classified(200),
    equity: { accounts: [{ accountCode: '3100', accountName: 'Capital', amount: '250' }], currentEarnings: '50', total: '300' },
    totalLiabilitiesAndEquity: '500', difference: '0', balanced: true,
  };

  it('lays out the balance sheet, skipping an empty unclassified group', () => {
    const rows = balanceSheetRows(bs);
    expect(rows.map((r) => [r.kind, r.label, r.amount])).toEqual([
      ['section', 'Assets', undefined],
      ['heading', 'Current assets', undefined], ['line', 'Cash', '500'], ['subtotal', 'Total current assets', '500'],
      ['heading', 'Non-current assets', undefined], ['subtotal', 'Total non-current assets', '0'],
      ['total', 'Total assets', '500'],
      ['section', 'Liabilities', undefined],
      ['heading', 'Current liabilities', undefined], ['line', 'Cash', '200'], ['subtotal', 'Total current liabilities', '200'],
      ['heading', 'Non-current liabilities', undefined], ['subtotal', 'Total non-current liabilities', '0'],
      ['total', 'Total liabilities', '200'],
      ['section', 'Equity', undefined], ['line', 'Capital', '250'], ['line', 'Earnings not yet closed to equity', '50'],
      ['total', 'Total equity', '300'], ['grand', 'Total liabilities and equity', '500'],
    ]);
    expect(rows.some((r) => r.comparative !== undefined)).toBe(false);
  });

  it('carries the comparison of lines and totals', () => {
    const compared: BalanceSheet = {
      ...bs,
      assets: { ...classified(500), current: section([{ accountCode: '1100', accountName: 'Cash', amount: '500', comparativeAmount: '400', variance: '100', variancePercent: 25 } as never], 500) },
      comparative: { ...bs, assets: classified(400) },
      variance: { 'assets.total': { amount: '100', percent: 25 } },
    };
    const rows = balanceSheetRows(compared);
    expect(rows.find((r) => r.label === 'Cash')).toMatchObject({ amount: '500', comparative: '400', variance: { amount: '100', percent: 25 } });
    expect(rows.find((r) => r.label === 'Total assets')).toMatchObject({ amount: '500', comparative: '400', variance: { amount: '100', percent: 25 } });
    // A total the variance record leaves out is worked out.
    expect(rows.find((r) => r.label === 'Total equity')).toMatchObject({ comparative: '300', variance: { amount: '0', percent: null } });
  });

  const pl: ProfitAndLoss = {
    fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD',
    revenue: section([{ accountId: 'r', accountCode: '4100', accountName: 'Sales', amount: '1000' }], 1000), costOfSales: section(), grossProfit: '1000',
    otherIncome: section(), distributionCosts: section(), administrativeExpenses: section([{ accountCode: '6100', accountName: 'Rent', amount: '300' }], 300),
    otherExpenses: section(), unclassifiedExpenses: section(), operatingProfit: '700', financeIncome: section(), financeCosts: section(),
    profitBeforeTax: '700', incomeTax: section(), netProfit: '700',
    otherComprehensiveIncome: { notReclassified: section(), mayBeReclassified: section(), total: '0' }, totalComprehensiveIncome: '700',
  };

  it('lays out the profit and loss by function, leaving out empty sections', () => {
    expect(profitAndLossRows(pl).map((r) => [r.kind, r.label, r.amount ?? null])).toEqual([
      ['heading', 'Revenue', null], ['line', 'Sales', '1000'], ['subtotal', 'Total revenue', '1000'],
      ['heading', 'Cost of sales', null], ['subtotal', 'Total cost of sales', '0'],
      ['total', 'Gross profit', '1000'],
      ['heading', 'Administrative expenses', null], ['line', 'Rent', '300'], ['subtotal', 'Total administrative expenses', '300'],
      ['total', 'Operating profit', '700'], ['total', 'Profit before tax', '700'],
      ['grand', 'Net profit for the period', '700'], ['grand', 'Total comprehensive income', '700'],
    ]);
    expect(profitAndLossRows(pl)[1]).toMatchObject({ accountId: 'r', code: '4100' });
  });

  it('lays out the same statement in Arabic, with Arabic totals, and exports it in Arabic', () => {
    expect(profitAndLossRows(pl, 'ar').map((r) => [r.kind, r.label])).toEqual([
      ['heading', 'الإيرادات'], ['line', 'Sales'], ['subtotal', 'مجموع الإيرادات'],
      ['heading', 'تكلفة المبيعات'], ['subtotal', 'مجموع تكلفة المبيعات'],
      ['total', 'مجمل الربح'],
      ['heading', 'المصاريف الإدارية'], ['line', 'Rent'], ['subtotal', 'مجموع المصاريف الإدارية'],
      ['total', 'الربح التشغيلي'], ['total', 'الربح قبل الضريبة'],
      ['grand', 'صافي ربح الفترة'], ['grand', 'مجموع الدخل الشامل'],
    ]);
    expect(reportCsv('profit-and-loss', pl, 'ar').split('\r\n')[0]).toBe('الرمز,البند,المبلغ');
  });

  it('shows other comprehensive income when there is some', () => {
    const withOci = { ...pl, otherComprehensiveIncome: { notReclassified: section([{ accountCode: '3500', accountName: 'Revaluation reserve', amount: '40' }], 40), mayBeReclassified: section(), total: '40' }, totalComprehensiveIncome: '740' };
    const labels = profitAndLossRows(withOci).map((r) => r.label);
    expect(labels).toContain('Other comprehensive income');
    expect(labels).toContain('Revaluation reserve');
    expect(labels).not.toContain('May be reclassified to profit');
  });

  it('lays out the cash flow from net profit to closing cash', () => {
    const cf: CashFlow = {
      fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', method: 'INDIRECT',
      operating: { netProfit: '700', reclassified: [], changes: [{ accountCode: '1200', accountName: 'Receivables', amount: '-200' }], total: '500' },
      investing: section(), financing: section([{ accountCode: '2600', accountName: 'Loan', amount: '1000' }], 1000), unclassified: section(),
      netChange: '1500', openingCash: '100', closingCash: '1600', difference: '0', balanced: true,
    };
    expect(cashFlowRows(cf).map((r) => [r.kind, r.label, r.amount ?? null])).toEqual([
      ['section', 'Operating activities', null], ['line', 'Net profit', '700'],
      ['heading', 'Changes in working capital and other items', null], ['line', 'Receivables', '-200'],
      ['total', 'Net cash from operating activities', '500'],
      ['section', 'Investing activities', null], ['total', 'Net cash from investing activities', '0'],
      ['section', 'Financing activities', null], ['line', 'Loan', '1000'], ['total', 'Net cash from financing activities', '1000'],
      ['grand', 'Net change in cash', '1500'], ['line', 'Cash at the start', '100'], ['grand', 'Cash at the end', '1600'],
    ]);
  });
});

describe('formatting and export', () => {
  it('shows amounts the accounting way', () => {
    expect(money(1234.5)).toBe('1,234.50');
    expect(money(-1234.5)).toBe('(1,234.50)');
    expect(money(0)).toBe('0.00');
    expect(money(-0.001)).toBe('0.00');
    expect(money(undefined)).toBe('');
    // Exact decimal strings from the API (G-14): every digit kept, negatives in brackets.
    expect(money('-1234.5000')).toBe('(1,234.50)');
    expect(money('123456789012345.6789')).toBe('123,456,789,012,345.68');
    expect(money('-0.0010')).toBe('0.00');
    expect(percent(12.345)).toBe('+12.3%');
    expect(percent(-5)).toBe('-5.0%');
    expect(percent(null)).toBe('—');
  });

  it('names journal sources the way people say them', () => {
    expect(sourceLabel('AR_RECEIPT')).toBe('Customer receipt');
    expect(sourceLabel('CASH_TRANSFER', 'ar')).toBe('تحويل بين الحسابات');
    expect(sourceLabel('PAYROLL_REMITTANCE', 'ar')).toBe('سداد اقتطاعات الرواتب');
    expect(sourceLabel('SOMETHING_NEW')).toBe('Something new');
  });

  it('quotes CSV cells that need it', () => {
    expect(toCsv([['a', 'b,c', 'say "hi"', 1, null]])).toBe('a,"b,c","say ""hi""",1,');
    // Formulas are defused; numbers, negative ones too, are not.
    expect(toCsv([['=HYPERLINK("x")', '@SUM(A1)', '+1+1', '-2+3', '-1,250.00', '-5%', '+7', -3]]))
      .toBe(`"'=HYPERLINK(""x"")",'@SUM(A1),'+1+1,'-2+3,"-1,250.00",-5%,+7,-3`);
  });

  it('exports each report with raw numbers', () => {
    const tb: TrialBalance = {
      reportDate: '2026-12-31', fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD',
      accounts: [{ accountId: 'a', accountCode: '1100', accountNameEn: 'Cash, bank', accountNameAr: '', accountType: 'ASSET', openingDebit: '1', openingCredit: '0', periodDebit: '2', periodCredit: '0', closingDebit: '3', closingCredit: '0' }],
      totals: { totalOpeningDebit: '1', totalOpeningCredit: '0', totalPeriodDebit: '2', totalPeriodCredit: '0', totalClosingDebit: '3', totalClosingCredit: '0' },
    };
    expect(reportCsv('trial-balance', tb).split('\r\n')).toEqual([
      'Code,Account,Type,Opening debit,Opening credit,Period debit,Period credit,Closing debit,Closing credit',
      '1100,"Cash, bank",ASSET,1,0,2,0,3,0',
      ',Total,,1,0,2,0,3,0',
    ]);
    const zero = { opening: '0', profit: '0', otherComprehensiveIncome: '0', comprehensiveIncome: '0', contributions: '0', distributions: '0', transfers: '0', closing: '0' };
    const ce: ChangesInEquity = {
      fromDate: '2026-01-01', toDate: '2026-12-31', currency: 'USD',
      components: [{ ...zero, accountId: 'c', accountCode: '3100', name: 'Capital', opening: '100', closing: '100' }], total: { ...zero, opening: '100', closing: '100' },
    };
    expect(reportCsv('changes-in-equity', ce).split('\r\n').slice(0, 2)).toEqual([',Capital,Total', 'Opening balance,100,100']);
    expect(componentLabel({ accountCode: null, name: 'Unclosed earnings' })).toBe('Unclosed earnings');
    expect(componentLabel({ accountCode: null, name: 'Unclosed earnings' }, 'ar')).toBe('أرباح غير مقفلة');
    expect(componentLabel({ accountCode: '3100', name: 'Unclosed earnings' }, 'ar')).toBe('Unclosed earnings');
    // A narrowed report says so above its rows.
    expect(reportCsv('trial-balance', tb, 'en', 'Branch: Beirut').split('\r\n').slice(0, 3))
      .toEqual(['Branch: Beirut', '', 'Code,Account,Type,Opening debit,Opening credit,Period debit,Period credit,Closing debit,Closing credit']);
    expect(csvFileName('trial-balance', tb)).toBe('trial-balance_2026-12-01_2026-12-31.csv');
    expect(csvFileName('balance-sheet', { reportDate: '2026-12-31' })).toBe('balance-sheet_2026-12-31.csv');

    const line = { journalId: 'j', journalNumber: 'JE-1', journalStatus: 'POSTED', source: 'MANUAL', journalDescription: 'Rent', lineNumber: 1, description: null, transactionCurrency: 'USD' };
    const gl: GeneralLedger = {
      reportDate: '2026-12-31', fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', fromAccount: null, toAccount: null, lineCount: 1,
      accounts: [{ accountId: 'a', accountCode: '1100', accountNameEn: 'Cash', accountNameAr: 'النقد', accountType: 'ASSET',
        opening: { debit: '100', credit: '0' }, period: { debit: '0', credit: '30' }, closing: { debit: '70', credit: '0' },
        lines: [{ ...line, accountingDate: '2026-12-05', debit: '0', credit: '30', runningBalance: '70' }] }],
      totals: { opening: { debit: '100', credit: '100' }, period: { debit: '30', credit: '30' }, closing: { debit: '100', credit: '100' } },
    };
    expect(reportCsv('general-ledger', gl).split('\r\n')).toEqual([
      'Code,Account,Date,Journal,Description,Debit,Credit,Balance',
      '1100,Cash,2026-12-01,,Opening balance,,,100',
      '1100,Cash,2026-12-05,JE-1,Rent,0,30,70',
      '1100,Cash,2026-12-31,,Closing balance,0,30,70',
      ',Total,,,,30,30,',
    ]);
    expect(reportCsv('general-ledger', gl, 'ar').split('\r\n')[1]).toContain('النقد');
    expect(csvFileName('general-ledger', gl)).toBe('general-ledger_2026-12-01_2026-12-31.csv');
  });
});

describe('report requests', () => {
  it('asks for a report and passes the reason it was refused on', async () => {
    const ok = vi.fn().mockResolvedValueOnce(reply(200, { reportDate: '2026-12-31' }));
    await fetchReport('balance-sheet', 'tok', 'ent', options({ date: '2026-12-31' }), ok);
    expect(ok.mock.calls[0]![0]).toBe('/api/v1/entities/ent/reports/balance-sheet?accountingDate=2026-12-31');

    const refused = vi.fn().mockResolvedValueOnce(reply(400, { error: 'No fiscal period covers 2026-12-09; pass a periodId or a date inside a fiscal period' }));
    const error = await fetchReport('trial-balance', 'tok', 'ent', options({ periodId: '' }), refused).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReportError);
    expect(error).toMatchObject({ status: 400, message: expect.stringMatching(/No fiscal period/) });
    expect(refused.mock.calls[0]![0]).toBe('/api/v1/entities/ent/reports/trial-balance');
  });

  it("loads an account's lines in the trial balance window, page by page", async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { lines: [] }));
    await fetchAccountLines('tok', 'ent', 'acc', { periodId: 'p', date: '2026-12-09' }, 100, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/ent/reports/trial-balance/accounts/acc/lines?periodId=p&accountingDate=2026-12-09&limit=100&offset=100');
    await fetchAccountLines('tok', 'ent', 'acc', { periodId: 'p', date: '', dimensions: { branchId: '', departmentId: 'd1', costCenterId: '', profitCenterId: '', projectId: '' } }, 0, fetcher);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/ent/reports/trial-balance/accounts/acc/lines?periodId=p&departmentId=d1&limit=100');
  });
});

describe('period picker text', () => {
  const p: PeriodChoice = { id: 'p', name: 'January 2026', periodNumber: 1, fiscalYear: 2026, startDate: '2026-01-01', endDate: '2026-01-31' };
  it('keeps the English text and gives Arabic month names in Arabic', () => {
    expect(periodLabel(p)).toBe('January 2026 · FY2026 (2026-01-01 – 2026-01-31)');
    expect(periodLabel(p, 'ar').startsWith('كانون الثاني 2026 · FY2026')).toBe(true);
    expect(periodLabel({ ...p, name: null }, 'ar').startsWith('الفترة 1 ·')).toBe(true);
  });
});

describe('key ratios', () => {
  const report: KpiReport = {
    legalEntityId: 'e', fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', unclassified: [],
    inputs: { days: 31, currentAssets: '1380.0000', currentLiabilities: '200.0000' },
    kpis: [
      { code: 'current_ratio', unit: 'ratio', value: '6.9000', numerator: '1380.0000', denominator: '200.0000' },
      { code: 'working_capital', unit: 'amount', value: '1180.0000', numerator: '1180.0000', denominator: null },
      { code: 'net_margin', unit: 'percent', value: '-5.2500', numerator: '-105.0000', denominator: '2000.0000' },
      { code: 'receivable_days', unit: 'days', value: '6.2000', numerator: '400.0000', denominator: '2000.0000' },
      { code: 'payable_days', unit: 'days', value: null, numerator: '0.0000', denominator: '0.0000' },
    ],
  };

  it('shows each ratio in its unit, and n/a when there is nothing to divide by', () => {
    expect(report.kpis.map((k) => formatKpi(k))).toEqual(['6.90', '1,180.00', '-5.3%', '6.2 days', 'n/a']);
    expect(formatKpi(report.kpis[3]!, 'ar')).toBe('6.2 يوم');
    expect(formatKpi(report.kpis[4]!, 'ar')).toBe('غير متاح');
    expect(formatKpi({ unit: 'days', value: '-0.0003' })).toBe('0.0 days');
    expect(formatKpi({ unit: 'ratio', value: '-0.001' })).toBe('0.00');
  });

  it('shows how each was worked out', () => {
    expect(report.kpis.map((k) => kpiWorking(k, report.inputs))).toEqual([
      '1,380.00 ÷ 200.00', '1,380.00 − 200.00', '-105.00 ÷ 2,000.00 × 100', '400.00 ÷ 2,000.00 × 31', '0.00 ÷ 0.00 × 31',
    ]);
  });

  it('asks for the window like a flow statement, with no comparison', () => {
    expect(compareChoices('kpis')).toEqual([]);
    expect(reportQuery('kpis', options({ mode: 'YEAR_TO_DATE', compareTo: 'PREVIOUS_YEAR' }))).toBe('periodId=p&yearToDate=true');
    expect(reportQuery('kpis', options({ mode: 'CUSTOM', fromDate: '2026-01-01', toDate: '2026-12-31' }))).toBe('fromDate=2026-01-01&toDate=2026-12-31');
    expect(optionsProblem('kpis', options({ mode: 'CUSTOM' }))).toBe('rep.problem.bothDates');
  });

  it('exports the ratios as CSV, values as worked out', () => {
    const csv = reportCsv('kpis', report);
    expect(csv.split('\r\n').slice(0, 3)).toEqual(['Ratio,Value,Numerator,Denominator', 'Current ratio,6.9000,1380.0000,200.0000', 'Working capital,1180.0000,1180.0000,']);
    expect(csv).toContain('Payable days,,0.0000,0.0000');
    expect(csvFileName('kpis', report)).toBe('kpis_2026-12-01_2026-12-31.csv');
  });
});
