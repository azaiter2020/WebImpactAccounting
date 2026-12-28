import { describe, expect, it } from 'vitest';
import type { BudgetVsActual } from './budgets';
import { budgetReportDocument, budgetReportHref } from './budget-print';

const t4 = (budget: string, budgetToDate: string, actual: string, variance: string) => ({ budget, budgetToDate, actual, variance });
const line = (accountId: string, code: string, type: string, favourable: boolean, dims = {}) => ({
  accountId, accountCode: code, accountName: `${code} name`, accountNameAr: code === '7011' ? 'المبيعات' : null, accountType: type,
  ...t4('1200.0000', '1100.0000', '1000.0000', '-100.0000'), favourable, ...dims,
});
const c: BudgetVsActual = {
  budget: { id: 'b', name: 'Plan 2026', version: 'v2', status: 'DRAFT', fiscalYearName: 'FY 2026' },
  asOfDate: '2026-11-30', periodsStarted: 11, periods: 12,
  lines: [line('a1', '7011', 'REVENUE', false), line('a2', '6011', 'EXPENSE', true, { departmentId: 'd', departmentCode: 'OPS', departmentName: 'Operations' })],
  revenue: t4('1200', '1100', '1000', '-100'), expenses: t4('1200', '1100', '1000', '-100'), result: t4('0', '0', '0', '0'),
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('budgetReportDocument', () => {
  it('lists revenue then expenses with figures, assessment and dimension, then the totals', () => {
    const doc = budgetReportDocument(c, company);
    expect(doc).toMatchObject({ name: 'Plan 2026', version: 'v2', year: 'FY 2026', draft: true, asOf: '2026-11-30', started: 11, periods: 12, byDimension: true });
    expect(doc.sections.map((s) => [s.title, s.rows.map((r) => r.account)])).toEqual([['budprint.revenue', ['7011 7011 name']], ['budprint.expenses', ['6011 6011 name']]]);
    expect(doc.sections[0]!.rows[0]).toMatchObject({ budget: '1,200.00', toDate: '1,100.00', actual: '1,000.00', variance: '-100.00', assessment: 'bud.unfavourable', dimension: 'Whole company' });
    expect(doc.sections[1]!.rows[0]).toMatchObject({ assessment: 'bud.favourable', dimension: 'OPS Operations' });
    expect(doc.totals.map((x) => [x.label, x.variance])).toEqual([['bud.totalRevenue', '-100.00'], ['bud.totalExpenses', '-100.00'], ['bud.result', '0.00']]);
  });

  it('uses Arabic account names and links to the page', () => {
    expect(budgetReportDocument(c, company, 'ar').sections[0]!.rows[0]!.account).toBe('7011 المبيعات');
    expect(budgetReportHref('b 1', '2026-11-30')).toBe('/phase4/budget-report?id=b%201&asOf=2026-11-30');
  });
});
