import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { blankElement, elementForm, elementRequest, elementSummary, payslipGroups, loadPayrollSummary, payrollSummaryCsv, payslipsInOrder, payslipsPrintHref, runActions, runRegisterCsv, type PayrollSummary, type RunDetail } from './payroll';

describe('pay item form', () => {
  it('sends an hourly earning with its hours a month and premium, refusing no hours', () => {
    expect(elementRequest({ ...blankElement(), code: 'OT', name: 'Overtime', calculation: 'HOURLY', amount: '208', rate: '50', appliesToAll: false })).toMatchObject({
      body: { code: 'OT', kind: 'EARNING', calculation: 'HOURLY', amount: '208', rate: '50', appliesToAll: false },
    });
    expect(elementRequest({ ...blankElement(), code: 'OT', name: 'Overtime', calculation: 'HOURLY', amount: '208', rate: '' })).toMatchObject({ body: { rate: '0' } });
    for (const amount of ['', '0', '-1']) expect(elementRequest({ ...blankElement(), code: 'OT', name: 'Overtime', calculation: 'HOURLY', amount })).toEqual({ problem: 'hours' });
    expect(elementRequest({ ...blankElement(), code: 'OT', name: 'Overtime', calculation: 'HOURLY', amount: '208', rate: '150' })).toEqual({ problem: 'rate' });
    const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
    expect(elementSummary({ calculation: 'HOURLY', amount: '208.0000', rate: '50.0000', ceiling: null, brackets: [], roundUpTo: null }, en))
      .toBe('By the hour at 150% of the hourly basic (208 hours a month)');
  });


  it('sends a fixed earning, a capped percentage and a table', () => {
    expect(elementRequest({ ...blankElement(), code: ' HOUSING ', name: 'Housing', amount: '200' })).toEqual({
      body: { name: 'Housing', nameAr: null, amount: '200', sortOrder: 0, preTax: false, taxable: true, inGrossBase: true, appliesToAll: true, code: 'HOUSING', kind: 'EARNING', calculation: 'FIXED' },
    });
    const ss = elementRequest({ ...blankElement(), code: 'SS', name: 'SS', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', rate: '3', ceiling: '5000', preTax: true });
    expect(ss).toMatchObject({ body: { rate: '3', ceiling: '5000', preTax: true } });
    const tax = elementRequest({
      ...blankElement(), code: 'TAX', name: 'Tax', kind: 'DEDUCTION', calculation: 'BRACKETS', preTax: true,
      brackets: [{ upTo: '500', rate: '0' }, { upTo: '', rate: '10' }, { upTo: '', rate: '' }],
    });
    // A table is never itself taken before tax; the empty last row is ignored.
    expect(tax).toMatchObject({ body: { brackets: [{ upTo: '500', rate: '0' }, { upTo: null, rate: '10' }], preTax: false, amount: '0', roundUpTo: null } });
  });

  it('sends a tax-free allowance and a rounding step on a table, and an untaxed earning', () => {
    const tax = elementRequest({
      ...blankElement(), code: 'TAX', name: 'Tax', kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '37500000', roundUpTo: '10000', taxable: false,
      brackets: [{ upTo: '30000000', rate: '2' }, { upTo: '', rate: '4' }],
    });
    // Only an earning is left out of the tax base: a deduction always sends taxable.
    expect(tax).toMatchObject({ body: { amount: '37500000', roundUpTo: '10000', taxable: true } });
    expect(elementRequest({ ...blankElement(), code: 'TR', name: 'Transport', amount: '450000', taxable: false, inGrossBase: false })).toMatchObject({ body: { taxable: false, inGrossBase: false } });
    // Only an earning is left out of the gross base: a deduction always sends it in.
    expect(elementRequest({ ...blankElement(), code: 'D', name: 'D', kind: 'DEDUCTION', amount: '1', inGrossBase: false })).toMatchObject({ body: { inGrossBase: true } });
    expect(elementRequest({ ...blankElement(), code: 'TAX', name: 'Tax', kind: 'DEDUCTION', calculation: 'BRACKETS', roundUpTo: '0', brackets: [{ upTo: '', rate: '4' }] }))
      .toEqual({ problem: 'roundUpTo' });
    const back = elementForm({ id: '1', code: 'TAX', name: 'Tax', nameAr: null, kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '37500000.0000', rate: '0', ceiling: null,
      brackets: [{ upTo: null, rate: '4' }], preTax: false, appliesToAll: true, isActive: true, sortOrder: 0, taxable: true, roundUpTo: '10000.0000' });
    expect(back).toMatchObject({ amount: '37500000', roundUpTo: '10000', taxable: true });
  });

  it('sums up a table with its tax-free allowance and rounding, in both languages', () => {
    const tax = { calculation: 'BRACKETS' as const, amount: '37500000.0000', rate: '0', ceiling: null, brackets: Array(7).fill({ upTo: null, rate: '1' }), roundUpTo: '10000.0000' };
    const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
    const ar = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('ar', key, vars);
    expect(elementSummary(tax, en)).toBe('Table of 7 brackets, after a tax-free allowance of 37,500,000.00, rounded up to 10,000.00');
    expect(elementSummary(tax, ar)).toContain('37,500,000.00');
    expect(elementSummary({ ...tax, amount: '0', roundUpTo: null }, en)).toBe('Table of 7 brackets');
    expect(elementSummary({ ...tax, calculation: 'PERCENT_OF_GROSS', rate: '3.0000', ceiling: '120000000' }, en)).toBe('3% of gross (pay up to 120,000,000.00)');
  });

  it('says what is wrong', () => {
    const base = { ...blankElement(), code: 'X', name: 'X' };
    expect(elementRequest({ ...base, code: ' ' })).toEqual({ problem: 'code' });
    expect(elementRequest({ ...base, amount: '-1' })).toEqual({ problem: 'amount' });
    expect(elementRequest({ ...base, calculation: 'PERCENT_OF_BASIC', rate: '0' })).toEqual({ problem: 'rate' });
    expect(elementRequest({ ...base, calculation: 'PERCENT_OF_BASIC', rate: '101' })).toEqual({ problem: 'rate' });
    expect(elementRequest({ ...base, kind: 'DEDUCTION', calculation: 'BRACKETS', brackets: [{ upTo: '', rate: '5' }, { upTo: '100', rate: '5' }] })).toEqual({ problem: 'bracketOrder' });
    expect(elementRequest({ ...base, kind: 'DEDUCTION', calculation: 'BRACKETS', brackets: [{ upTo: '100', rate: '5' }, { upTo: '50', rate: '5' }] })).toEqual({ problem: 'bracketOrder' });
    expect(elementRequest({ ...base, kind: 'DEDUCTION', calculation: 'BRACKETS', brackets: [{ upTo: '', rate: '' }] })).toEqual({ problem: 'brackets' });
  });

  it('edits without the code, kind or calculation, which never change', () => {
    const form = elementForm({
      id: 'e', code: 'SS', name: 'SS', nameAr: null, kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', amount: '0.0000', rate: '3.0000', ceiling: null,
      brackets: [], preTax: true, appliesToAll: true, isActive: true, sortOrder: 1,
    });
    expect(form).toMatchObject({ rate: '3', amount: '', sortOrder: '1' });
    const sent = elementRequest({ ...form, isActive: false }, true);
    expect(sent).toMatchObject({ body: { rate: '3', isActive: false, ceiling: null } });
    expect('code' in (sent as { body: Record<string, unknown> }).body).toBe(false);
  });
});

describe('payroll run', () => {
  const run = { status: 'SUBMITTED', created_by: 'a', submitted_by: 'b', paid_date: null, journal_id: null, net_total: '10.0000' };
  it('lets no one approve a run they prepared, changed or submitted', () => {
    expect(runActions(run, 'c', { run: true, approve: true, pay: true })).toMatchObject({ approve: true, approveOwn: false, sendBack: true, edit: false });
    expect(runActions(run, 'a', { run: true, approve: true, pay: true })).toMatchObject({ approve: false, approveOwn: true });
    expect(runActions(run, 'b', { run: true, approve: true, pay: true })).toMatchObject({ approve: false, approveOwn: true });
    expect(runActions({ ...run, edited_by_all: ['d', 'a'] }, 'd', { run: true, approve: true, pay: true })).toMatchObject({ approve: false, approveOwn: true });
    expect(runActions({ ...run, status: 'DRAFT' }, 'a', { run: true, approve: false, pay: false })).toMatchObject({ edit: true, submit: true, remove: true, approve: false });
    expect(runActions({ ...run, status: 'POSTED', journal_id: 'j' }, 'a', { run: false, approve: false, pay: true }).pay).toBe(true);
    expect(runActions({ ...run, status: 'POSTED', journal_id: 'j', paid_date: '2026-12-28' }, 'a', { run: false, approve: false, pay: true }).pay).toBe(false);
  });

  const item = (code: string, kind: 'BASIC' | 'EARNING' | 'DEDUCTION' | 'CONTRIBUTION', amount: string) => ({
    elementId: kind === 'BASIC' ? null : code, code, name: code, nameAr: code === 'TAX' ? 'ضريبة' : null, kind,
    calculation: kind === 'BASIC' ? 'BASIC' as const : 'FIXED' as const, base: null, rate: null, amount, overridden: false,
  });
  const line = (n: string, items: ReturnType<typeof item>[]) => ({
    employeeId: n, employeeNumber: n, firstName: 'Rana', lastName: n, nameAr: 'رنا', jobTitle: null,
    grossPay: '1200.0000', employeeDeductions: '100.0000', employerContributions: '80.0000', netPay: '1100.0000',
    calculated: true, items, overrides: {},
  });
  const detail = {
    id: 'r', run_number: 'PR-1', payroll_date: '2026-12-25', status: 'POSTED', gross_total: '2200.0000', deduction_total: '100.0000',
    net_total: '2100.0000', employer_cost_total: '80.0000', journal_id: null, journal_number: null, paid_date: null, payment_journal_id: null,
    payment_journal_number: null, employee_count: 2,
    lines: [
      line('E-1', [item('BASIC', 'BASIC', '1000.00'), item('HOUSING', 'EARNING', '200.00'), item('TAX', 'DEDUCTION', '100.00'), item('EMPCON', 'CONTRIBUTION', '80.00')]),
      line('E-2', [item('BASIC', 'BASIC', '1000.00')]),
    ],
  } as unknown as RunDetail;

  it('writes the register with a column per item', () => {
    const csv = runRegisterCsv(detail, { number: 'No', name: 'Name', gross: 'Gross', deductions: 'Ded', contributions: 'Con', net: 'Net', total: 'Total' }, true).split('\r\n');
    expect(csv[0]).toBe('PR-1 2026-12-25');
    expect(csv[1]).toBe('No,Name,BASIC,HOUSING,ضريبة,EMPCON,Gross,Ded,Con,Net');
    expect(csv[2]).toBe('E-1,رنا,1000.00,200.00,100.00,80.00,1200.0000,100.0000,80.0000,1100.0000');
    expect(csv[3]).toBe('E-2,رنا,1000.00,,,,1200.0000,100.0000,80.0000,1100.0000');
    expect(csv[4]).toBe(',Total,,,,,2200.0000,100.0000,80.0000,2100.0000');
  });

  it('groups a payslip', () => {
    const groups = payslipGroups(detail.lines[0]!);
    expect(groups.earnings.map((i) => i.code)).toEqual(['BASIC', 'HOUSING']);
    expect(groups.deductions.map((i) => i.code)).toEqual(['TAX']);
    expect(groups.contributions.map((i) => i.code)).toEqual(['EMPCON']);
  });
});

describe('pay summary CSV', () => {
  it('writes a row per employee, item columns, then hours and taxable pay in item order, and a total row', () => {
    const none = { amount: '0', base: null, allowance: null, hours: null };
    const summary: PayrollSummary = {
      fromDate: '2026-01-01', toDate: '2026-12-31', currency: 'LBP',
      runs: [{ id: 'r1', runNumber: 'PR-1', payrollDate: '2026-01-31' }, { id: 'r2', runNumber: 'PR-2', payrollDate: '2026-02-28' }],
      items: [
        { key: 'BASIC', elementId: null, code: 'BASIC', name: 'Basic salary', nameAr: 'الراتب الأساسي', kind: 'BASIC', calculation: 'BASIC' },
        { key: 'ot', elementId: 'ot', code: 'OT', name: 'Overtime', nameAr: null, kind: 'EARNING', calculation: 'HOURLY' },
        { key: 'tax', elementId: 'tax', code: 'TAX', name: 'Salary tax', nameAr: null, kind: 'DEDUCTION', calculation: 'BRACKETS' },
      ],
      employees: [{
        employeeId: 'e1', employeeNumber: '=E-1', firstName: 'Rana', lastName: 'H', nameAr: null, runs: 2, typedRuns: 0,
        grossPay: '2100.0000', employeeDeductions: '30.0000', employerContributions: '0.0000', netPay: '2070.0000',
        items: { BASIC: { ...none, amount: '2000.0000' }, ot: { ...none, amount: '100.0000', hours: '12.5000' }, tax: { amount: '30.0000', base: '700.0000', allowance: '1400.0000', hours: null } },
      }],
      totals: {
        grossPay: '2100.0000', employeeDeductions: '30.0000', employerContributions: '0.0000', netPay: '2070.0000',
        items: { BASIC: { ...none, amount: '2000.0000' }, ot: { ...none, amount: '100.0000', hours: '12.5000' }, tax: { amount: '30.0000', base: '700.0000', allowance: '1400.0000', hours: null } },
      },
    };
    const labels = { number: 'No', name: 'Name', runs: 'Runs', gross: 'Gross', deductions: 'Ded', contributions: 'Con', net: 'Net', total: 'Total',
      base: (i: string) => `${i}: taxable`, hours: (i: string) => `${i}: hours` };
    const csv = payrollSummaryCsv(summary, labels).split('\r\n');
    expect(csv[0]).toBe('2026-01-01 – 2026-12-31,LBP');
    expect(csv[1]).toBe('No,Name,Runs,Basic salary,Overtime,Salary tax,Overtime: hours,Salary tax: taxable,Gross,Ded,Con,Net');
    // A number a spreadsheet would run as a formula is kept as text.
    expect(csv[2]).toBe("'=E-1,Rana H,2,2000.0000,100.0000,30.0000,12.5000,700.0000,2100.0000,30.0000,0.0000,2070.0000");
    expect(csv[3]).toBe(',Total,2,2000.0000,100.0000,30.0000,12.5000,700.0000,2100.0000,30.0000,0.0000,2070.0000');
    expect(payrollSummaryCsv(summary, labels, true).split('\r\n')[1]).toContain('الراتب الأساسي');
  });

  it('asks for the window of dates', async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => { urls.push(url); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    await loadPayrollSummary('t', 'e', '2026-01-01', '2026-12-31', fetcher);
    expect(urls).toEqual(['/api/v1/entities/e/payroll-summary?fromDate=2026-01-01&toDate=2026-12-31']);
  });
});

describe('all payslips of a run', () => {
  it('takes employees in number order, as people read numbers', () => {
    expect(payslipsInOrder([{ employeeId: 'c', employeeNumber: 'E-10' }, { employeeId: 'a', employeeNumber: 'E-2' }, { employeeId: 'b', employeeNumber: 'E-3' }])).toEqual(['a', 'b', 'c']);
    expect(payslipsPrintHref('r 1')).toBe('/phase4/payslips?run=r%201');
  });
});
