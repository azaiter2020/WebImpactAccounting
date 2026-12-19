import { describe, expect, it, vi } from 'vitest';
import {
  approveBudget, blankBudget, budgetEditForm, budgetFormProblem, budgetFormTotals, createBudget, loadBudgetVsActual, mayApproveBudget,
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

describe('budget form', () => {
  it('asks for a name, a year, and each line an account once with an amount', () => {
    const form = { ...blankBudget('fy'), name: 'Plan', lines: [{ accountId: 'a', amount: '1200' }, { accountId: 'b', amount: '99.5' }] };
    expect(budgetFormProblem(form)).toBeNull();
    expect(budgetFormProblem({ ...form, name: ' ' })).toEqual({ problem: 'name' });
    expect(budgetFormProblem({ ...form, fiscalYearId: '' })).toEqual({ problem: 'year' });
    expect(budgetFormProblem({ ...form, lines: [{ accountId: '', amount: '1' }] })).toEqual({ problem: 'account', line: 1 });
    expect(budgetFormProblem({ ...form, lines: [{ accountId: 'a', amount: '1.23456' }] })).toEqual({ problem: 'amount', line: 1 });
    expect(budgetFormProblem({ ...form, lines: [{ accountId: 'a', amount: '1' }, { accountId: 'a', amount: '2' }] })).toEqual({ problem: 'twice', line: 2 });
  });

  it('totals revenue and expenses exactly', () => {
    const form = { ...blankBudget('fy'), lines: [{ accountId: 'r', amount: '1000.25' }, { accountId: 'e', amount: '0.1' }, { accountId: 'e2', amount: 'x' }] };
    const types: Record<string, string> = { r: 'REVENUE', e: 'EXPENSE', e2: 'EXPENSE' };
    expect(budgetFormTotals(form, (id) => types[id])).toEqual({ revenue: BigInt(10002500), expenses: BigInt(1000) });
  });

  it('edits a draft budgeted by year; one by period is left to the API', () => {
    const detail: BudgetDetail = { ...budget(), lines: [line('a', '1200.0000'), line('b', '99.5000')] };
    expect(budgetEditForm(detail)).toEqual({ name: 'Plan', fiscalYearId: 'fy', version: '1', lines: [{ accountId: 'a', amount: '1200' }, { accountId: 'b', amount: '99.5' }] });
    expect(budgetEditForm({ ...detail, lines: [line('a', '50.0000', 'p11')] })).toBeNull();
  });

  it('lets only someone who neither prepared nor last edited a draft approve it', () => {
    expect(mayApproveBudget(budget(), 'other')).toBe(true);
    expect(mayApproveBudget(budget(), 'prep')).toBe(false);
    expect(mayApproveBudget(budget({ lastEditedBy: 'other' }), 'other')).toBe(false);
    expect(mayApproveBudget(budget({ status: 'APPROVED' }), 'other')).toBe(false);
    expect(mayApproveBudget(budget({ lineCount: 0 }), 'other')).toBe(false);
    expect(mayApproveBudget(budget(), null)).toBe(false);
  });
});

describe('budget requests', () => {
  it('sends the budget, its lines and the approval, and passes on refusals', async () => {
    const fetcher = vi.fn(async () => reply(201, { id: 'b1' }));
    const form = { name: ' Plan ', fiscalYearId: 'fy', version: '', lines: [{ accountId: 'a', amount: '1200.5' }] };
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
});
