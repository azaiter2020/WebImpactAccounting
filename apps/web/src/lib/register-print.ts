/**
 * The printable payroll register: every employee on a payroll run with their gross pay, deductions,
 * employer contributions and net pay (less any advance taken back), the run's totals and the total to
 * pay in words, for whoever approves and pays the run to sign. Worked out from the run and the
 * company; the page (app/phase4/payroll-register) only lays it out. Amounts are in the company's currency.
 */
import { amountInWords } from './amount-words';
import { amountString, formatAmount, parseAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { lineToPay, runRecovers, type RunDetail } from './payroll';
import { localToday } from './periods';

export type RegisterDocument = {
  number: string; date: string; status: string; currency: string;
  company: { name: string; details: string[] };
  journal: string | null; paidOn: string | null;
  /** Shown only when some advance is taken back from pay on this run. */
  recovers: boolean;
  lines: Array<{ number: string; name: string; jobTitle: string | null; gross: string; deductions: string; contributions: string; net: string; recovered: string; toPay: string }>;
  totals: { gross: string; deductions: string; contributions: string; net: string; recovered: string; toPay: string };
  inWords: string | null;
  /** Who prepared, submitted and approved the run, with the day of each step taken. */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Across the page while the run is not approved. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? localToday(new Date(value)) : '');

export function registerDocument(run: RunDetail, company: PrintSeller, currency: string, locale: Locale = 'en'): RegisterDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const lines = [...run.lines].sort((a, b) => a.employeeNumber.localeCompare(b.employeeNumber, 'en', { numeric: true }));
  const toPayTotal = amountString(lines.reduce((sum, l) => sum + (parseAmount(lineToPay(l)) ?? BigInt(0)), BigInt(0)));
  return {
    number: run.run_number, date: run.payroll_date, status: T(`pr.status.${run.status}` as MessageKey), currency: currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    journal: run.journal_number, paidOn: run.paid_date,
    recovers: runRecovers(run),
    lines: lines.map((l) => ({
      number: l.employeeNumber, name: (locale === 'ar' && present(l.nameAr) ? l.nameAr : `${l.firstName} ${l.lastName}`).trim(),
      jobTitle: present(l.jobTitle) ? l.jobTitle.trim() : null,
      gross: formatAmount(l.grossPay), deductions: formatAmount(l.employeeDeductions), contributions: formatAmount(l.employerContributions),
      net: formatAmount(l.netPay), recovered: formatAmount(l.advanceRecovery ?? '0'), toPay: formatAmount(lineToPay(l)),
    })),
    totals: {
      gross: formatAmount(run.gross_total), deductions: formatAmount(run.deduction_total), contributions: formatAmount(run.employer_cost_total),
      net: formatAmount(run.net_total), recovered: formatAmount(run.advance_recovery_total ?? '0'), toPay: formatAmount(toPayTotal),
    },
    inWords: currency.trim() ? amountInWords(toPayTotal, currency.trim(), locale) : null,
    steps: [
      { label: 'regprint.preparedBy' as MessageKey, name: run.created_by_name, on: '' },
      { label: 'regprint.submittedBy' as MessageKey, name: run.submitted_by_name, on: day(run.submitted_at) },
      { label: 'regprint.approvedBy' as MessageKey, name: run.approved_by_name, on: day(run.approved_at) },
    ].filter((s): s is { label: MessageKey; name: string; on: string } => present(s.name)),
    stamp: run.status === 'POSTED' ? null : 'regprint.stamp.unapproved',
  };
}

export const registerPrintHref = (runId: string) => `/phase4/payroll-register?run=${encodeURIComponent(runId)}`;
