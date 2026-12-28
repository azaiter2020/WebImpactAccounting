import { describe, expect, it } from 'vitest';
import type { Leave, LeaveBalance } from './employee-leave';
import { leaveDocument, leavePrintHref } from './leave-print';

const rana = { id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: 'رنا حداد' };
const leave: Leave = {
  id: 'l1', employee: rana, leaveType: 'ANNUAL', startDate: '2026-08-03', endDate: '2026-08-07', days: '5.00', note: ' Summer ', status: 'APPROVED',
  createdBy: 'HR Clerk', createdAt: '2026-07-20T08:00:00.000Z', lastEditedBy: null, lastEditedAt: null,
  decidedBy: 'Line Manager', decidedAt: '2026-07-21T09:00:00.000Z', decisionNote: null,
};
const balance: LeaveBalance = { employee: rana, active: true, entitlement: '15.00', annualTaken: '5.00', annualWaiting: '2.50', annualLeft: '7.50', sick: '0', unpaid: '0', other: '0' };
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: null };

describe('leaveDocument', () => {
  it('shows the leave, who recorded and decided it, and the annual balance', () => {
    expect(leaveDocument(leave, balance, company)).toEqual({
      year: '2026', company: { name: 'Impact', details: [] },
      employee: 'E-1 Rana Haddad', kind: 'leave.type.ANNUAL', from: '2026-08-03', to: '2026-08-07', days: '5', note: 'Summer',
      status: 'leave.status.APPROVED', recorded: 'HR Clerk · 2026-07-20', decided: 'Line Manager · 2026-07-21', decisionNote: '',
      balance: { entitlement: '15', taken: '5', waiting: '2.5', left: '7.5' }, stamp: null,
      signatures: ['lvprint.employee', 'ec.approvedBy'],
    });
  });

  it('stamps a form not approved, copes without a balance or entitlement, and links to the page', () => {
    const waiting = leaveDocument({ ...leave, status: 'DRAFT', decidedBy: null, decidedAt: null }, null, company, 'ar');
    expect(waiting).toMatchObject({ employee: 'E-1 رنا حداد', stamp: 'leave.status.DRAFT', decided: '', balance: null });
    const refused = leaveDocument({ ...leave, status: 'REJECTED', decisionNote: 'Busy month' }, { ...balance, entitlement: null, annualLeft: null }, company);
    expect(refused).toMatchObject({ stamp: 'leave.status.REJECTED', decisionNote: 'Busy month', balance: { entitlement: '—', left: '—' } });
    expect(leavePrintHref('l 1', '2026')).toBe('/phase4/leave?id=l%201&year=2026');
  });
});
