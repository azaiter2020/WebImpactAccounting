/**
 * The printable earnings statement: what one employee was paid between two dates, item by item, from the
 * approved payroll runs dated in them (GET payroll-summary), for a salary certificate or the employee's
 * own records. Worked out from the summary and the company; the page (app/phase4/pay-statement) only
 * lays it out. Amounts are in the company's currency.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { PayrollSummary } from './payroll';

export type StatementLine = { name: string; how: string; amount: string };
export type StatementDocument = {
  company: { name: string; details: string[] };
  employee: { number: string; name: string; jobTitle: string | null };
  from: string; to: string; currency: string; runs: string;
  earnings: StatementLine[]; deductions: StatementLine[]; contributions: StatementLine[];
  gross: string; employeeDeductions: string; employerContributions: string; net: string;
  /** Some runs were typed in as three amounts: their pay is in the totals, not in the items. */
  typed: boolean;
  netInWords: string | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

/** The statement of one employee in the summary; null when they were on none of its runs. */
export function statementDocument(summary: PayrollSummary, employeeId: string, company: PrintSeller, locale: Locale = 'en'): StatementDocument | null {
  const e = summary.employees.find((x) => x.employeeId === employeeId);
  if (!e) return null;
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const lines = (kinds: string[]) => summary.items
    .filter((i) => kinds.includes(i.kind) && e.items[i.key])
    .map((i) => {
      const v = e.items[i.key]!;
      const how = i.calculation === 'BRACKETS' && v.base !== null ? T('ps.baseShort', { amount: formatAmount(v.base) })
        : i.calculation === 'HOURLY' && v.hours !== null ? T('ps.hoursShort', { hours: String(Number(v.hours)) }) : '';
      return { name: (locale === 'ar' && present(i.nameAr) ? i.nameAr : i.name).trim(), how, amount: formatAmount(v.amount) };
    });
  const currency = summary.currency.trim();
  return {
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    employee: {
      number: e.employeeNumber, name: (locale === 'ar' && present(e.nameAr) ? e.nameAr : `${e.firstName} ${e.lastName}`).trim(),
      jobTitle: present(e.jobTitle) ? e.jobTitle.trim() : null,
    },
    from: summary.fromDate, to: summary.toDate, currency,
    runs: summary.runs.map((r) => r.runNumber).join(', '),
    earnings: lines(['BASIC', 'EARNING']), deductions: lines(['DEDUCTION']), contributions: lines(['CONTRIBUTION']),
    gross: formatAmount(e.grossPay), employeeDeductions: formatAmount(e.employeeDeductions),
    employerContributions: formatAmount(e.employerContributions), net: formatAmount(e.netPay),
    typed: e.typedRuns > 0,
    netInWords: currency ? amountInWords(e.netPay, currency, locale) : null,
  };
}

export const statementPrintHref = (employeeId: string, from: string, to: string) =>
  `/phase4/pay-statement?employee=${encodeURIComponent(employeeId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
