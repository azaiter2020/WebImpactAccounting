/**
 * The printable project statement: one project's posted income and costs over a window of dates,
 * beside its budget, then each posted line under Income or Costs with its subtotal, and lines for who
 * prepared and who reviewed it. Income lines count credit less debit, cost lines debit less credit,
 * so the subtotals agree with the project profit screen. A list the server cut short is not printed
 * (the subtotals would be wrong): the page asks for fewer dates instead. Worked out from GET
 * project-profit and its lines; the page (app/phase4/project-statement) only lays it out.
 */
import { amountString, formatAmount, isZeroAmount, scaledAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { ProjectLines, ProjectProfitRow } from './projects';
import { sourceLabel } from './reports';

export type StatementLine = { key: string; date: string; journal: string; source: string | null; account: string; description: string; amount: string };
export type StatementSection = { title: MessageKey; lines: StatementLine[]; total: string };
export type ProjectStatementDocument = {
  project: string; closed: boolean; fromDate: string; toDate: string; currency: string;
  company: { name: string; details: string[] };
  /** The project's row on the profit report (absent when the report did not list it). */
  summary: Array<{ label: MessageKey; value: string }> | null;
  sections: [StatementSection, StatementSection]; profit: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

/** Whether every posted line came back (otherwise the statement would be incomplete). */
export const statementComplete = (data: ProjectLines) => data.count <= data.lines.length;

export function projectStatementDocument(
  data: ProjectLines, row: ProjectProfitRow | null, company: PrintSeller, locale: Locale = 'en',
): ProjectStatementDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const local = (name: string, nameAr: string | null) => (locale === 'ar' && present(nameAr) ? nameAr : name);
  const section = (type: 'REVENUE' | 'EXPENSE', title: MessageKey): { section: StatementSection; sum: bigint } => {
    let sum = BigInt(0);
    const lines = data.lines.filter((l) => l.accountType === type).map((l) => {
      const amount = type === 'REVENUE' ? scaledAmount(l.credit) - scaledAmount(l.debit) : scaledAmount(l.debit) - scaledAmount(l.credit);
      sum += amount;
      return {
        key: `${l.journalId}-${l.lineNumber}`, date: l.accountingDate, journal: l.journalNumber,
        source: l.source === 'MANUAL' ? null : sourceLabel(l.source, locale),
        account: `${l.accountCode} ${local(l.accountNameEn, l.accountNameAr)}`, description: l.description ?? '',
        amount: formatAmount(amountString(amount)),
      };
    });
    return { section: { title, lines, total: formatAmount(amountString(sum)) }, sum };
  };
  const income = section('REVENUE', 'p4.pp.income');
  const costs = section('EXPENSE', 'p4.pp.costs');
  return {
    project: `${data.project.code} ${local(data.project.name, data.project.nameAr)}`, closed: row?.status === 'CLOSED',
    fromDate: data.fromDate, toDate: data.toDate, currency: data.currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    summary: row ? [
      { label: 'p4.pp.income', value: formatAmount(row.income) }, { label: 'p4.pp.costs', value: formatAmount(row.costs) },
      { label: 'p4.pp.profit', value: formatAmount(row.profit) },
      { label: 'p4.budget', value: isZeroAmount(row.budget) ? '—' : formatAmount(row.budget) },
      { label: 'p4.pp.costsToDate', value: formatAmount(row.costsToDate) },
      { label: 'p4.pp.budgetLeft', value: isZeroAmount(row.budget) ? '—' : formatAmount(row.budgetLeft) },
    ] : null,
    sections: [income.section, costs.section], profit: formatAmount(amountString(income.sum - costs.sum)),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const projectStatementHref = (projectId: string, fromDate: string, toDate: string) =>
  `/phase4/project-statement?id=${encodeURIComponent(projectId)}&from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
