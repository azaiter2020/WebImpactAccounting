import { describe, expect, it } from 'vitest';
import { advanceDocument, advancePrintHref } from './advance-print';
import { amountInWords } from './amount-words';
import type { Advance } from './employee-advances';

const base: Advance = {
  id: 'a1', number: 'ADV-3', employeeId: 'e1', employeeName: 'Maya Saad', employeeNumber: 'E007', advanceDate: '2026-12-01', description: ' Trip to Tripoli ',
  amount: '200.0000', settled: '75.5000', returned: '24.5000', open: '100.0000', status: 'PAID', instalment: '50.0000',
  advanceAccountId: 'x', advanceAccount: '1450 Employee advances',
  payment: { id: 'p', number: 'PV-2', date: '2026-12-02', journalId: 'j', cashAccount: 'Petty cash' },
  claims: [{ id: 'c', number: 'EC-4', amount: '75.5000' }],
  returns: [
    { id: 'r1', number: 'RV-1', date: '2026-12-05', amount: '20.0000', journalId: 'j2', cashAccount: 'Petty cash' },
    { id: 'r2', number: 'PAY-12', date: '2026-12-28', amount: '4.5000', journalId: null, cashAccount: null, payrollRunId: 'run' },
  ],
  createdBy: { id: 'u1', name: 'Rana Haddad' }, createdAt: '2026-12-01T08:00:00Z', lastEditedBy: null,
  approvedBy: { id: 'u2', name: 'Sami Khoury' }, approvedAt: '2026-12-01T12:00:00Z', cancelledBy: null, cancelledAt: null, version: 3,
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: 'R-9' };

describe('advanceDocument', () => {
  it('lays out the advance in figures and words, what became of it, and who approved and paid it', () => {
    const doc = advanceDocument(base, company, 'USD');
    expect(doc).toMatchObject({
      number: 'ADV-3', date: '2026-12-01', status: 'Paid, open', currency: 'USD', employee: 'E007 Maya Saad', purpose: 'Trip to Tripoli',
      account: '1450 Employee advances', amount: '200.00', inWords: amountInWords('200.0000', 'USD'), instalment: '50.00', open: '100.00', stamp: null,
      company: { name: 'Impact SAL', details: ['Registration number: R-9'] }, used: ['EC-4 75.50'],
    });
    expect(doc.returned).toEqual(['RV-1 on 2026-12-05: 20.00 into Petty cash', '4.50 taken from pay on payroll run PAY-12 (2026-12-28)']);
    expect(doc.steps.map((s) => [s.label, s.name])).toEqual([
      ['ec.preparedBy', 'Rana Haddad'], ['ec.approvedBy', 'Sami Khoury'], ['ec.paidBy', 'PV-2 on 2026-12-02 from Petty cash'],
    ]);
    expect(advancePrintHref('a b')).toBe('/ap/employee-advances/print?id=a%20b');
  });

  it('stamps an advance waiting for approval or cancelled', () => {
    const waiting = advanceDocument({ ...base, status: 'DRAFT', approvedBy: null, approvedAt: null, payment: null, instalment: null }, company, 'USD', 'ar');
    expect(waiting).toMatchObject({ stamp: 'advprint.stamp.waiting', instalment: null, status: 'بانتظار الاعتماد' });
    expect(waiting.steps).toHaveLength(1);
    expect(advanceDocument({ ...base, status: 'CANCELLED' }, company, 'USD').stamp).toBe('advprint.stamp.cancelled');
  });
});
