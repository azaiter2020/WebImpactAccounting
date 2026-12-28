import { describe, expect, it, vi } from 'vitest';
import {
  approveBudget, blankBudget, budgetByPeriodCsv, budgetComparisonCsv, loadBudgetByPeriod, yearOf, changePercentOk, formLinesOf, loadBudgetProposal, budgetEditForm, budgetLineTotal, dimensionLabel, switchLineToPeriods, budgetFormProblem, budgetFormTotals, createBudget, loadBudgetVsActual, mayApproveBudget,
  replaceBudgetLines, type Budget, type BudgetDetail,
} from './budgets';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const budget = (over: Partial<Budget> = {}): Budget => ({
  id: 'b1', name: 'Plan', version: '1', status: 'DRAFT', fiscalYearId: 'fy', fiscalYear: 2026, fiscalYearName: 'FY2026',
  startDate: '2026-01-01', endDate: '2026-12-31', lineCount: 2, revenue: '1200.0000', expenses: '600.0000',
  createdBy: 'prep', lastEditedBy: null, approvedBy: null, approvedAt: null, ...over,
});
const line = (accountId: string, amount: string, periodId: string | null = null) => ({
  id: `l-${accountId}`, accountId, accountCode: accountId, accountName: accountId, accountNameAr: null, accountType: 'EXPENSE',
  periodId, periodNumber: null, periodName: null, amount,
});

/** A form line, for the whole company unless a department or centre is given. */
const bl = (accountId: string, amount: string, departmentId = '', costCenterId = '') => ({ accountId, amount, departmentId, costCenterId });

describe('budget form', () => {
  it('takes an account once per department and centre, budgeted the same way on all its lines', () => {
    const form = { ...blankBudget('fy'), name: 'Plan', lines: [bl('a', '1', 'd1'), bl('a', '2', 'd2'), bl('b', '3')] };
    expect(budgetFormProblem(form)).toBeNull();
    expect(budgetFormProblem({ ...form, lines: [bl('a', '1', 'd1'), bl('a', '2', 'd1')] })).toEqual({ problem: 'twice', line: 2 });
    expect(budgetFormProblem({ ...form, lines: [bl('a', '1'), bl('a', '2', 'd1')] })).toEqual({ problem: 'mixed', line: 2 });
    expect(budgetFormProblem({ ...form, lines: [bl('a', '1', 'd1'), bl('a', '2', '', 'c1')] })).toEqual({ problem: 'mixed', line: 2 });
  });

  it('sends a line\'s department and centre only when chosen, and names them for the reader', async () => {
    const fetcher = vi.fn(async () => reply(201, { id: 'b1' }));
    await createBudget('tok', 'e1', { name: 'P', fiscalYearId: 'fy', version: '1', lines: [bl('a', '5', 'd1', 'c1'), bl('b', '6')] }, fetcher);
    const body = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    expect(body.lines).toEqual([{ accountId: 'a', amount: '5', departmentId: 'd1', costCenterId: 'c1' }, { accountId: 'b', amount: '6' }]);
    expect(dimensionLabel({ departmentCode: 'SAL', departmentName: 'Sales', departmentNameAr: 'المبيعات', costCenterCode: null }, 'ar')).toBe('SAL المبيعات');
    expect(dimensionLabel({ departmentCode: 'SAL', departmentName: 'Sales', costCenterCode: 'C1', costCenterName: 'Shop' }, 'en')).toBe('SAL Sales · C1 Shop');
    expect(dimensionLabel({}, 'en')).toBe('');
  });

  it('asks for a name, a year, and each line an account once with an amount', () => {
    const form = { ...blankBudget('fy'), name: 'Plan', lines: [bl('a', '1200'), bl('b', '99.5')] };
    expect(budgetFormProblem(form)).toBeNull();
    expect(budgetFormProblem({ ...form, name: ' ' })).toEqual({ problem: 'name' });
    expect(budgetFormProblem({ ...form, fiscalYearId: '' })).toEqual({ problem: 'year' });
    expect(budgetFormProblem({ ...form, lines: [bl('', '1')] })).toEqual({ problem: 'account', line: 1 });
    expect(budgetFormProblem({ ...form, lines: [bl('a', '1.23456')] })).toEqual({ problem: 'amount', line: 1 });
    expect(budgetFormProblem({ ...form, lines: [bl('a', '1'), bl('a', '2')] })).toEqual({ problem: 'twice', line: 2 });
  });

  it('totals revenue and expenses exactly', () => {
    const form = { ...blankBudget('fy'), lines: [bl('r', '1000.25'), bl('e', '0.1'), bl('e2', 'x')] };
    const types: Record<string, string> = { r: 'REVENUE', e: 'EXPENSE', e2: 'EXPENSE' };
    expect(budgetFormTotals(form, (id) => types[id])).toEqual({ revenue: BigInt(10002500), expenses: BigInt(1000) });
  });

  it('edits a draft budgeted by year, or by period with one form line per account', () => {
    const detail: BudgetDetail = { ...budget(), lines: [line('a', '1200.0000'), line('b', '99.5000')] };
    expect(budgetEditForm(detail)).toEqual({ name: 'Plan', fiscalYearId: 'fy', version: '1', lines: [bl('a', '1200'), bl('b', '99.5')] });
    expect(budgetEditForm({ ...detail, lines: [line('a', '50.0000', 'p11'), line('a', '70.0000', 'p12'), line('b', '5.0000')] }).lines).toEqual([
      { ...bl('a', ''), periods: { p11: '50', p12: '70' } }, bl('b', '5'),
    ]);
  });

  it('budgets a line by period: checks, totals and sends one line per period with an amount', async () => {
    const byPeriod = { ...bl('e', ''), periods: { p1: '100', p2: '', p3: '20.5' } };
    const form = { ...blankBudget('fy'), name: 'Plan', lines: [byPeriod, bl('r', '1000')] };
    expect(budgetFormProblem(form)).toBeNull();
    expect(budgetLineTotal(byPeriod)).toBe(BigInt(1205000));
    expect(budgetFormTotals(form, (id) => (id === 'r' ? 'REVENUE' : 'EXPENSE'))).toEqual({ revenue: BigInt(10000000), expenses: BigInt(1205000) });
    expect(budgetFormProblem({ ...form, lines: [{ ...bl('e', ''), periods: { p1: '' } }] })).toEqual({ problem: 'amount', line: 1 });
    expect(budgetFormProblem({ ...form, lines: [{ ...bl('e', ''), periods: { p1: 'x' } }] })).toEqual({ problem: 'amount', line: 1 });
    const fetcher = vi.fn(async () => reply(201, { id: 'b1' }));
    await createBudget('tok', 'e1', form, fetcher);
    const body = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    expect(body.lines).toEqual([{ accountId: 'e', periodId: 'p1', amount: '100' }, { accountId: 'e', periodId: 'p3', amount: '20.5' }, { accountId: 'r', amount: '1000' }]);
    // Switching keeps what was typed for the year aside and back.
    expect(switchLineToPeriods(bl('e', '7'), true)).toEqual({ ...bl('e', '7'), periods: {} });
    expect(switchLineToPeriods(byPeriod, false)).toEqual(bl('e', ''));
  });

  it('lets only someone who neither prepared nor last edited a draft approve it', () => {
    expect(mayApproveBudget(budget(), 'other')).toBe(true);
    expect(mayApproveBudget(budget(), 'prep')).toBe(false);
    expect(mayApproveBudget(budget({ lastEditedBy: 'other' }), 'other')).toBe(false);
    expect(mayApproveBudget(budget({ lastEditedBy: 'prep', editedByIds: ['other', 'prep'] }), 'other')).toBe(false);
    expect(mayApproveBudget(budget({ status: 'APPROVED' }), 'other')).toBe(false);
    expect(mayApproveBudget(budget({ lineCount: 0 }), 'other')).toBe(false);
    expect(mayApproveBudget(budget(), null)).toBe(false);
  });
});

describe('budget requests', () => {
  it('sends the budget, its lines and the approval, and passes on refusals', async () => {
    const fetcher = vi.fn(async () => reply(201, { id: 'b1' }));
    const form = { name: ' Plan ', fiscalYearId: 'fy', version: '', lines: [bl('a', '1200.5')] };
    await createBudget('tok', 'e1', form, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/budgets', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'Plan', fiscalYearId: 'fy', version: '1', lines: [{ accountId: 'a', amount: '1200.5' }] }),
    }));
    await replaceBudgetLines('tok', 'e1', 'b1', form, fetcher);
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/budgets/b1/lines', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ lines: [{ accountId: 'a', amount: '1200.5' }] }),
    }));
    const refused = vi.fn(async () => reply(403, { error: 'You prepared or last edited this budget, so someone else must approve it' }));
    await expect(approveBudget('tok', 'e1', 'b1', refused)).rejects.toThrow('someone else must approve it');
    const approve = vi.fn(async () => reply(200, { id: 'b1', status: 'APPROVED' }));
    await approveBudget('tok', 'e1', 'b1', approve);
    expect(approve).toHaveBeenCalledWith('/api/v1/entities/e1/budgets/b1/approve', { method: 'POST', headers: { Authorization: 'Bearer tok' } });
  });

  it('asks for the comparison as of a date', async () => {
    const fetcher = vi.fn(async () => reply(200, { asOfDate: '2026-11-30', lines: [] }));
    expect((await loadBudgetVsActual('tok', 'e1', 'b 1', '2026-11-30', fetcher)).asOfDate).toBe('2026-11-30');
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/budget-vs-actual?budgetId=b%201&asOfDate=2026-11-30', expect.anything());
  });

  it('asks for lines to start from, and puts them on the form one line per account', async () => {
    const proposed = { lines: [
      { accountId: 'a', periodId: 'p1', amount: '15.0000', departmentId: null, costCenterId: null },
      { accountId: 'a', periodId: 'p2', amount: '5.5000', departmentId: null, costCenterId: null },
      { accountId: 'b', periodId: null, amount: '13.0000', departmentId: 'd', costCenterId: null },
    ], folded: 1, skipped: 0 };
    const fetcher = vi.fn(async () => reply(200, proposed));
    const got = await loadBudgetProposal('tok', 'e1', 'fy', { from: 'actuals', id: 'fy0', changePercent: ' 10 ', byPeriod: true }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/budget-proposal?fiscalYearId=fy&fromFiscalYearId=fy0&changePercent=10&byPeriod=true', expect.anything());
    expect(formLinesOf(got.lines)).toEqual([
      { accountId: 'a', amount: '', departmentId: '', costCenterId: '', periods: { p1: '15', p2: '5.5' } },
      { accountId: 'b', amount: '13', departmentId: 'd', costCenterId: '' },
    ]);
    await loadBudgetProposal('tok', 'e1', 'fy', { from: 'budget', id: 'b1', changePercent: '', byPeriod: true }, fetcher);
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/budget-proposal?fiscalYearId=fy&fromBudgetId=b1', expect.anything());
    await expect(loadBudgetProposal('tok', 'e1', 'fy', { from: 'budget', id: 'x', changePercent: '', byPeriod: false },
      vi.fn(async () => reply(404, { error: 'Budget not found', code: 'budget_not_found' })))).rejects.toThrow('Budget not found');
  });

  it('takes a change between -100 and 1000 percent, up to 2 decimals', () => {
    expect(['', '0', '10', '-100', '1000', '2.5', ' 7.25 '].every(changePercentOk)).toBe(true);
    expect(['-101', '1000.01', '1.234', 'ten', '5%'].some(changePercentOk)).toBe(false);
  });

  it('writes the comparison as a spreadsheet, revenue first, with a department column only when used', () => {
    const totals = (b: string) => ({ budget: b, budgetToDate: b, actual: '0', variance: `-${b}` });
    const row = (accountCode: string, accountType: string, over = {}) => ({
      accountId: accountCode, accountCode, accountName: `Name, ${accountCode}`, accountNameAr: `اسم ${accountCode}`, accountType,
      departmentId: null, departmentCode: null, departmentName: null, departmentNameAr: null, costCenterId: null, costCenterCode: null, costCenterName: null, costCenterNameAr: null,
      budget: '10.0000', budgetToDate: '5.0000', actual: '6.0000', variance: '1.0000', favourable: accountType === 'REVENUE', ...over,
    });
    const c = {
      budget: { id: 'b', name: 'Plan', version: '2', status: 'APPROVED', fiscalYearName: 'FY2026' }, asOfDate: '2026-06-30', periodsStarted: 6, periods: 12,
      lines: [row('6000', 'EXPENSE'), row('4000', 'REVENUE')],
      revenue: totals('10.0000'), expenses: totals('10.0000'), result: totals('0.0000'),
    };
    const csv = budgetComparisonCsv(c, (k) => k, 'en').split('\r\n');
    expect(csv[0]).toBe('Plan,bud.version 2,FY2026,cash.asOf 2026-06-30');
    expect(csv[2]).toBe('rep.code,bud.account,bud.colBudget,bud.colToDate,bud.colActual,bud.colVariance,bud.colAssessment');
    expect(csv[3]).toBe('4000,"Name, 4000",10.0000,5.0000,6.0000,1.0000,bud.favourable');
    expect(csv[4]).toBe('6000,"Name, 6000",10.0000,5.0000,6.0000,1.0000,bud.unfavourable');
    expect(csv[7]).toBe(',bud.result,0.0000,0.0000,0,-0.0000,');
    c.lines[0] = row('6000', 'EXPENSE', { departmentId: 'd', departmentCode: 'SAL', departmentName: 'Sales', departmentNameAr: 'المبيعات' });
    const ar = budgetComparisonCsv(c, (k) => k, 'ar').split('\r\n');
    expect(ar[2]).toContain('bud.account,bud.dimension,bud.colBudget');
    expect(ar[3]).toBe('4000,اسم 4000,bud.wholeCompany,10.0000,5.0000,6.0000,1.0000,bud.favourable');
    expect(ar[4]).toContain('6000,اسم 6000,');
  });

  it('loads the budget period by period and writes one measure as a spreadsheet with the year', async () => {
    const cell = (budget: string, actual: string, variance: string) => ({ budget, actual, variance });
    const c = {
      budget: { id: 'b', name: 'Plan', version: '1', status: 'DRAFT', fiscalYearName: 'FY2026' },
      periods: [{ id: 'p1', periodNumber: 1, name: 'January 2026', startDate: '2026-01-01', endDate: '2026-01-31' }, { id: 'p2', periodNumber: 2, name: null, startDate: '2026-02-01', endDate: '2026-02-28' }],
      lines: [
        { accountId: 'x', accountCode: '6000', accountName: 'Rent', accountNameAr: null, accountType: 'EXPENSE', periods: [cell('10', '12.5', '2.5'), cell('10', '0', '-10')] },
        { accountId: 'r', accountCode: '4000', accountName: 'Sales', accountNameAr: 'مبيعات', accountType: 'REVENUE', periods: [cell('100', '90', '-10'), cell('100', '130.25', '30.25')] },
      ],
      revenue: [cell('100', '90', '-10'), cell('100', '130.25', '30.25')],
      expenses: [cell('10', '12.5', '2.5'), cell('10', '0', '-10')],
      result: [cell('90', '77.5', '-12.5'), cell('90', '130.25', '40.25')],
    };
    const fetcher = vi.fn(async () => reply(200, c));
    expect((await loadBudgetByPeriod('tok', 'e1', 'b 1', fetcher)).periods).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/budget-vs-actual/by-period?budgetId=b%201', expect.anything());
    expect(yearOf(c.result, 'variance')).toBe('27.75');
    const csv = budgetByPeriodCsv(c, 'variance', (k, v) => (v ? `${k} ${v['n']}` : k), 'ar').split('\r\n');
    expect(csv[0]).toBe('Plan,bud.version 1,FY2026,bud.measure.variance');
    expect(csv[2]).toBe('rep.code,bud.account,January 2026,bud.periodLabel 2,bud.colYear');
    expect(csv.slice(3)).toEqual([
      '4000,مبيعات,-10,30.25,20.25', '6000,Rent,2.5,-10,-7.5',
      ',bud.totalRevenue,-10,30.25,20.25', ',bud.totalExpenses,2.5,-10,-7.5', ',bud.result,-12.5,40.25,27.75',
    ]);
  });
});
