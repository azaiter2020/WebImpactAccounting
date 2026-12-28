/**
 * The printable leave form: an employee's days off as the employee and the approver sign it, with the
 * kind of leave, the dates and days, the note, who recorded it and who decided it (with the reason
 * given), and the employee's annual leave for the year (days a year, taken, waiting, left) so the
 * approver sees what is left. A form not (or no longer) approved carries a stamp across the page.
 * Worked out from GET employee-leave and its balances; the page (app/phase4/leave) only lays it out.
 */
import { dayCount, type Leave, type LeaveBalance } from './employee-leave';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type LeaveDocument = {
  year: string; company: { name: string; details: string[] };
  employee: string; kind: MessageKey; from: string; to: string; days: string; note: string;
  status: MessageKey; recorded: string; decided: string; decisionNote: string;
  /** The year's annual leave for the employee; null when the balance is not known. */
  balance: { entitlement: string; taken: string; waiting: string; left: string } | null;
  stamp: MessageKey | null;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');

export function leaveDocument(leave: Leave, balance: LeaveBalance | null, company: PrintSeller, locale: Locale = 'en'): LeaveDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  return {
    year: leave.startDate.slice(0, 4),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    employee: `${leave.employee.number} ${locale === 'ar' && present(leave.employee.nameAr) ? leave.employee.nameAr : leave.employee.name}`,
    kind: `leave.type.${leave.leaveType}`, from: leave.startDate, to: leave.endDate, days: dayCount(leave.days), note: leave.note?.trim() ?? '',
    status: `leave.status.${leave.status}`,
    recorded: [leave.createdBy, day(leave.createdAt)].filter(present).join(' · '),
    decided: leave.decidedBy ? [leave.decidedBy, day(leave.decidedAt)].filter(present).join(' · ') : '',
    decisionNote: leave.decisionNote?.trim() ?? '',
    balance: balance ? {
      entitlement: balance.entitlement === null ? '—' : dayCount(balance.entitlement), taken: dayCount(balance.annualTaken),
      waiting: dayCount(balance.annualWaiting), left: balance.annualLeft === null ? '—' : dayCount(balance.annualLeft),
    } : null,
    stamp: leave.status === 'APPROVED' ? null : `leave.status.${leave.status}`,
    signatures: ['lvprint.employee', 'ec.approvedBy'],
  };
}

export const leavePrintHref = (id: string, year: string) => `/phase4/leave?id=${encodeURIComponent(id)}&year=${encodeURIComponent(year)}`;
