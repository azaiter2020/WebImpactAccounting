/**
 * The printable expense claim: what an employee spent for the company, as it goes round for
 * signature and into the file with the receipts. Worked out from the claim and the company; the
 * page (app/ap/expense-claims/print) only lays it out. Amounts are in the company's currency.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import type { Claim } from './expense-claims';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type ClaimPrintLine = { number: number; date: string; account: string; description: string; project: string; amount: string };

export type ClaimDocument = {
  number: string; date: string; status: string; currency: string;
  company: { name: string; details: string[] };
  employee: string; description: string; payableAccount: string;
  lines: ClaimPrintLine[];
  total: string; inWords: string | null;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Sent back: by whom and why. */
  sentBack: string | null;
  /** Across the page when the claim is not (or no longer) approved: draft, waiting, sent back, cancelled. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');

const STAMPS: Partial<Record<Claim['status'], MessageKey>> = {
  DRAFT: 'ecprint.stamp.draft', SUBMITTED: 'ecprint.stamp.waiting', REJECTED: 'ecprint.stamp.sentBack', CANCELLED: 'ecprint.stamp.cancelled',
};

export function claimDocument(claim: Claim, company: PrintSeller, currency: string, locale: Locale = 'en'): ClaimDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const steps: ClaimDocument['steps'] = [];
  const step = (label: MessageKey, who: Claim['createdBy'], at: string | null | undefined) => { if (who && at) steps.push({ label, name: who.name ?? '', on: day(at) }); };
  step('ec.preparedBy', claim.createdBy, claim.createdAt);
  step('ec.submittedBy', claim.submittedBy, claim.submittedAt);
  step('ec.approvedBy', claim.approvedBy, claim.approvedAt);
  if (claim.payment) steps.push({ label: 'ec.paidBy', name: T('ec.paidValue', { number: claim.payment.number, date: claim.payment.date, account: claim.payment.cashAccount }), on: '' });
  else if (claim.paidDate) steps.push({ label: 'ec.paidBy', name: T('ec.settledOn', { date: claim.paidDate }), on: '' });
  return {
    number: claim.number, date: claim.claimDate, status: T(`ec.status.${claim.status}` as MessageKey), currency: currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    employee: `${claim.employeeNumber} ${claim.employeeName}`, description: claim.description.trim(), payableAccount: claim.payableAccount,
    lines: claim.lines.map((l) => ({
      number: l.lineNumber, date: l.expenseDate, account: l.account, description: l.description, project: l.project ?? '', amount: formatAmount(l.amount),
    })),
    total: formatAmount(claim.total), inWords: currency.trim() ? amountInWords(claim.total, currency.trim(), locale) : null,
    steps,
    sentBack: claim.status === 'REJECTED' && present(claim.rejectionReason)
      ? T('ec.sentBack', { name: claim.rejectedBy?.name ?? '—', reason: claim.rejectionReason.trim() }) : null,
    stamp: STAMPS[claim.status] ?? null,
  };
}

export const claimPrintHref = (id: string) => `/ap/expense-claims/print?id=${encodeURIComponent(id)}`;
