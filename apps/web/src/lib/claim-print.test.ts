import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import { claimDocument, claimPrintHref } from './claim-print';
import type { Claim } from './expense-claims';

const rana = { id: 'u1', name: 'Rana Haddad' };
const sami = { id: 'u2', name: 'Sami Khoury' };
const base: Claim = {
  id: 'c1', number: 'EC-4', employeeId: 'e1', employeeNumber: 'E007', employeeName: 'Maya Saad', claimDate: '2026-12-10', description: ' Client visit ',
  payableAccountId: 'a9', payableAccount: '2150 Claims payable', total: '75.5000', status: 'PAID', journalId: 'j1', journalNumber: 'JE-31',
  payment: { id: 'p1', number: 'PV-9', date: '2026-12-14', journalId: 'j2', cashAccount: 'Petty cash' },
  createdBy: rana, createdAt: '2026-12-10T08:00:00Z', lastEditedBy: null, submittedBy: rana, submittedAt: '2026-12-10T09:00:00Z',
  approvedBy: sami, approvedAt: '2026-12-11T10:00:00Z', rejectedBy: null, rejectedAt: null, rejectionReason: null, cancelledBy: null, cancelledAt: null, version: 4,
  lines: [
    { id: 'l1', lineNumber: 1, expenseDate: '2026-12-09', accountId: 'x', account: '6100 Travel', description: 'Taxi', amount: '25.5000', projectId: 'p', project: 'DEMO' },
    { id: 'l2', lineNumber: 2, expenseDate: '2026-12-09', accountId: 'y', account: '6200 Meals', description: 'Lunch', amount: '50.0000', projectId: null, project: null },
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('claimDocument', () => {
  it('lays out the claim, its expenses and total in words, and who prepared, approved and paid it', () => {
    const doc = claimDocument(base, company, 'USD');
    expect(doc).toMatchObject({
      number: 'EC-4', date: '2026-12-10', status: 'Paid', currency: 'USD', employee: 'E007 Maya Saad', description: 'Client visit',
      payableAccount: '2150 Claims payable', total: '75.50', inWords: amountInWords('75.5000', 'USD'), sentBack: null, stamp: null,
      company: { name: 'Impact SAL', details: ['Tax number: 123'] },
    });
    expect(doc.lines).toEqual([
      { number: 1, date: '2026-12-09', account: '6100 Travel', description: 'Taxi', project: 'DEMO', amount: '25.50' },
      { number: 2, date: '2026-12-09', account: '6200 Meals', description: 'Lunch', project: '', amount: '50.00' },
    ]);
    expect(doc.steps).toEqual([
      { label: 'ec.preparedBy', name: 'Rana Haddad', on: '2026-12-10' },
      { label: 'ec.submittedBy', name: 'Rana Haddad', on: '2026-12-10' },
      { label: 'ec.approvedBy', name: 'Sami Khoury', on: '2026-12-11' },
      { label: 'ec.paidBy', name: 'PV-9 on 2026-12-14 from Petty cash', on: '' },
    ]);
    expect(claimPrintHref('a b')).toBe('/ap/expense-claims/print?id=a%20b');
  });

  it('stamps a claim not approved, says why one was sent back, and words it in Arabic', () => {
    const back = claimDocument({ ...base, status: 'REJECTED', approvedBy: null, approvedAt: null, payment: null, rejectedBy: sami, rejectionReason: 'No receipt' }, company, 'USD', 'ar');
    expect(back).toMatchObject({ stamp: 'ecprint.stamp.sentBack', inWords: amountInWords('75.5000', 'USD', 'ar') });
    expect(back.sentBack).toContain('No receipt');
    expect(back.steps.map((s) => s.label)).toEqual(['ec.preparedBy', 'ec.submittedBy']);
    expect(claimDocument({ ...base, status: 'DRAFT' }, company, 'USD').stamp).toBe('ecprint.stamp.draft');
    expect(claimDocument({ ...base, status: 'SUBMITTED' }, company, 'USD').stamp).toBe('ecprint.stamp.waiting');
    expect(claimDocument({ ...base, status: 'APPROVED' }, company, '').inWords).toBeNull();
  });
});
