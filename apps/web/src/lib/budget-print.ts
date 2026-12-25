/**
 * The printable budget against actual report, to a date: for each budgeted account (and department or
 * cost centre) the annual budget, the budget to date, the actual, the variance and whether it helps
 * profit, revenue first and then expenses, the totals and the result, and an empty column for the
 * preparer's explanation of each variance. Worked out from GET budget-vs-actual; the page
 * (app/phase4/budget-report) only lays it out.
 */
import { formatAmount } from './amounts';
import { dimensionLabel, type BudgetVsActual } from './budgets';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

type Figures = { budget: string; toDate: string; actual: string; variance: string };
export type BudgetReportRow = Figures & { key: string; account: string; dimension: string; assessment: MessageKey };
export type BudgetReportDocument = {
  name: string; version: string; year: string; draft: boolean; asOf: string; started: number; periods: number;
  company: { name: string; details: string[] };
  byDimension: boolean;
  sections: Array<{ title: MessageKey; rows: BudgetReportRow[] }>;
  totals: Array<{ label: MessageKey } & Figures>;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const figures = (x: { budget: string; budgetToDate: string; actual: string; variance: string }): Figures => ({
  budget: formatAmount(x.budget), toDate: formatAmount(x.budgetToDate), actual: formatAmount(x.actual), variance: formatAmount(x.variance),
});

export function budgetReportDocument(c: BudgetVsActual, company: PrintSeller, locale: Locale = 'en'): BudgetReportDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const byDimension = c.lines.some((l) => dimensionLabel(l, locale));
  const rows = (type: 'REVENUE' | 'EXPENSE') => c.lines.filter((l) => l.accountType === type).map((l): BudgetReportRow => ({
    key: `${l.accountId}/${l.departmentId ?? ''}/${l.costCenterId ?? ''}`,
    account: `${l.accountCode} ${locale === 'ar' && present(l.accountNameAr) ? l.accountNameAr : l.accountName}`,
    dimension: dimensionLabel(l, locale) || T('bud.wholeCompany'),
    ...figures(l), assessment: l.favourable ? 'bud.favourable' : 'bud.unfavourable',
  }));
  return {
    name: c.budget.name, version: c.budget.version, year: c.budget.fiscalYearName ?? '', draft: c.budget.status === 'DRAFT',
    asOf: c.asOfDate, started: c.periodsStarted, periods: c.periods,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    byDimension,
    sections: [{ title: 'budprint.revenue', rows: rows('REVENUE') }, { title: 'budprint.expenses', rows: rows('EXPENSE') }],
    totals: [
      { label: 'bud.totalRevenue', ...figures(c.revenue) }, { label: 'bud.totalExpenses', ...figures(c.expenses) }, { label: 'bud.result', ...figures(c.result) },
    ],
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const budgetReportHref = (budgetId: string, asOf: string) =>
  `/phase4/budget-report?id=${encodeURIComponent(budgetId)}&asOf=${encodeURIComponent(asOf)}`;
