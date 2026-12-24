/**
 * The printable employee clearance: what is still outstanding with an employee who is leaving
 * (assets they hold, open advances and claims, what is owed either way, leave), as a form each
 * department ticks and signs off. Worked out from the employee, the clearance and the company; the
 * page (app/phase4/clearance) only lays it out. Amounts are in the company's currency.
 */
import { formatAmount, isZeroAmount } from './amounts';
import { dayCount } from './employee-leave';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { Employee, EmployeeClearance } from './payroll';

export type ClearanceDocument = {
  company: { name: string; details: string[] };
  employee: { number: string; name: string; jobTitle: string | null; start: string; end: string | null; reason: string | null };
  currency: string;
  /** One row per thing to settle, under the department that settles it. */
  items: Array<{ area: MessageKey; text: string }>;
  clear: boolean;
  /** Across the page while the contract has no end date. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function clearanceDocument(employee: Employee, clearance: EmployeeClearance, company: PrintSeller, currency: string, locale: Locale = 'en'): ClearanceDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const money = (amount: string) => `${formatAmount(amount)} ${currency}`.trim();
  const status = (s: string) => T(`clr.status.${s}` as MessageKey);
  const items: ClearanceDocument['items'] = [
    ...clearance.assets.map((a) => ({ area: 'clrprint.area.assets' as const, text: T('clrprint.asset', { number: a.number, name: a.name, date: a.since }) })),
    ...clearance.advances.map((a) => ({ area: 'clrprint.area.finance' as const, text: `${a.number} ${T('clr.advance', { status: status(a.status), open: money(a.open) })}` })),
    ...clearance.claims.map((c) => ({ area: 'clrprint.area.finance' as const, text: `${c.number} ${T('clr.claim', { status: status(c.status), amount: money(c.amount) })}` })),
    ...(isZeroAmount(clearance.balance.owes) ? [] : [{ area: 'clrprint.area.finance' as const, text: T('clr.owes', { amount: money(clearance.balance.owes) }) }]),
    ...(isZeroAmount(clearance.balance.owed) ? [] : [{ area: 'clrprint.area.finance' as const, text: T('clr.owed', { amount: money(clearance.balance.owed) }) }]),
    ...clearance.waitingLeave.map((l) => ({
      area: 'clrprint.area.people' as const,
      text: T('clr.leaveWaiting', { type: T(`leave.type.${l.leaveType}` as MessageKey), from: l.startDate, to: l.endDate, days: dayCount(l.days) }),
    })),
  ];
  const leave = clearance.leave;
  if (leave && Number(leave.left) > 0) {
    items.push({ area: 'clrprint.area.people', text: T('clrprint.leaveLeft', { left: dayCount(leave.left), year: String(leave.year), taken: dayCount(leave.taken), entitlement: dayCount(leave.entitlement) }) });
  } else if (leave && Number(leave.left) < 0) {
    items.push({ area: 'clrprint.area.people', text: T('clr.leaveOver', { over: dayCount(-Number(leave.left)), year: String(leave.year), entitlement: dayCount(leave.entitlement) }) });
  }
  return {
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    employee: {
      number: employee.employee_number,
      name: (locale === 'ar' && present(employee.name_ar) ? employee.name_ar : `${employee.first_name} ${employee.last_name}`).trim(),
      jobTitle: present(employee.job_title) ? employee.job_title.trim() : null,
      start: employee.contract_start_date, end: employee.contract_end_date,
      reason: present(employee.termination_reason) ? employee.termination_reason.trim() : null,
    },
    currency: currency.trim(), items, clear: clearance.clear,
    stamp: employee.contract_end_date ? null : 'clrprint.stamp.active',
  };
}

export const clearancePrintHref = (employeeId: string) => `/phase4/clearance?employee=${encodeURIComponent(employeeId)}`;
