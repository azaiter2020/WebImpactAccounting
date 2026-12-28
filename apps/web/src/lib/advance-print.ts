/**
 * The printable employee advance: money handed to an employee ahead of spending it (or as a loan
 * repaid from pay), as the employee signs for it. Worked out from the advance and the company; the
 * page (app/ap/employee-advances/print) only lays it out. Amounts are in the company's currency.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import type { Advance } from './employee-advances';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type AdvanceDocument = {
  number: string; date: string; status: string; currency: string;
  company: { name: string; details: string[] };
  employee: string; purpose: string; account: string;
  amount: string; inWords: string | null;
  /** How much comes out of each pay; null when none was agreed. */
  instalment: string | null;
  /** What has become of it: set against claims, handed back, still open. */
  used: string[]; returned: string[]; open: string;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Across the page when the advance is not (or no longer) approved: waiting, cancelled. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');

export function advanceDocument(advance: Advance, company: PrintSeller, currency: string, locale: Locale = 'en'): AdvanceDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const steps: AdvanceDocument['steps'] = [];
  if (advance.createdBy) steps.push({ label: 'ec.preparedBy', name: advance.createdBy.name ?? '', on: day(advance.createdAt) });
  if (advance.approvedBy && advance.approvedAt) steps.push({ label: 'ec.approvedBy', name: advance.approvedBy.name ?? '', on: day(advance.approvedAt) });
  if (advance.payment) steps.push({ label: 'ec.paidBy', name: T('ec.paidValue', { number: advance.payment.number, date: advance.payment.date, account: advance.payment.cashAccount }), on: '' });
  return {
    number: advance.number, date: advance.advanceDate, status: T(`adv.status.${advance.status}` as MessageKey), currency: currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    employee: `${advance.employeeNumber} ${advance.employeeName}`, purpose: advance.description.trim(), account: advance.advanceAccount,
    amount: formatAmount(advance.amount), inWords: currency.trim() ? amountInWords(advance.amount, currency.trim(), locale) : null,
    instalment: present(advance.instalment) ? formatAmount(advance.instalment) : null,
    used: advance.claims.map((c) => `${c.number} ${formatAmount(c.amount)}`),
    returned: advance.returns.map((x) => (x.payrollRunId
      ? T('adv.returnPayroll', { amount: formatAmount(x.amount), number: x.number, date: x.date })
      : T('adv.returnValue', { number: x.number, date: x.date, amount: formatAmount(x.amount), account: x.cashAccount ?? '' }))),
    open: formatAmount(advance.open),
    steps,
    stamp: advance.status === 'DRAFT' ? 'advprint.stamp.waiting' : advance.status === 'CANCELLED' ? 'advprint.stamp.cancelled' : null,
  };
}

export const advancePrintHref = (id: string) => `/ap/employee-advances/print?id=${encodeURIComponent(id)}`;
