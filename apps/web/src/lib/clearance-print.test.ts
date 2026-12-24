import { describe, expect, it } from 'vitest';
import { clearanceDocument, clearancePrintHref } from './clearance-print';
import type { Employee, EmployeeClearance } from './payroll';

const employee: Employee = {
  id: 'e1', employee_number: 'E007', first_name: 'Maya', last_name: 'Saad', employment_status: 'TERMINATED', contract_start_date: '2024-01-01',
  contract_end_date: '2026-12-31', gross_salary: '1500.0000', name_ar: 'مايا سعد', job_title: ' Storekeeper ', termination_reason: 'Resigned',
};
const clearance: EmployeeClearance = {
  assets: [{ id: 'a', number: 'FA-9', name: 'Laptop', since: '2025-03-01' }],
  advances: [{ id: 'v', number: 'ADV-3', status: 'APPROVED', amount: '200.0000', open: '120.0000' }],
  claims: [{ id: 'c', number: 'EC-4', status: 'SUBMITTED', amount: '35.5000' }],
  balance: { owes: '0.0000', owed: '80.0000' },
  waitingLeave: [{ id: 'l', leaveType: 'ANNUAL', startDate: '2026-12-20', endDate: '2026-12-22', days: '3' }],
  leave: { year: 2026, entitlement: '15', taken: '9.5', left: '5.5' },
  clear: false,
};
const company = { name: 'Impact', legalName: '', taxId: null, registrationNumber: 'R-9' };

describe('clearanceDocument', () => {
  it('lists what is outstanding under the department that settles it', () => {
    const doc = clearanceDocument(employee, clearance, company, 'USD');
    expect(doc).toMatchObject({
      company: { name: 'Impact', details: ['Registration number: R-9'] }, currency: 'USD', clear: false, stamp: null,
      employee: { number: 'E007', name: 'Maya Saad', jobTitle: 'Storekeeper', start: '2024-01-01', end: '2026-12-31', reason: 'Resigned' },
    });
    expect(doc.items).toEqual([
      { area: 'clrprint.area.assets', text: 'Holds asset FA-9 Laptop (since 2025-03-01): to be handed back.' },
      { area: 'clrprint.area.finance', text: 'ADV-3 advance, approved, not paid: 120.00 USD still open.' },
      { area: 'clrprint.area.finance', text: 'EC-4 expense claim, submitted: 35.50 USD.' },
      { area: 'clrprint.area.finance', text: 'The company owes them 80.00 USD in the ledger.' },
      { area: 'clrprint.area.people', text: 'Annual leave from 2026-12-20 to 2026-12-22 (3 days) is waiting for a decision.' },
      { area: 'clrprint.area.people', text: '5.5 days of annual leave left for 2026 (9.5 taken of 15).' },
    ]);
    expect(clearancePrintHref('a b')).toBe('/phase4/clearance?employee=a%20b');
  });

  it('uses the Arabic name, notes leave taken beyond the entitlement, and stamps a contract not ended', () => {
    const doc = clearanceDocument({ ...employee, contract_end_date: null, job_title: null },
      { ...clearance, assets: [], advances: [], claims: [], waitingLeave: [], balance: { owes: '0', owed: '0' }, leave: { year: 2026, entitlement: '15', taken: '17', left: '-2' } },
      company, 'USD', 'ar');
    expect(doc).toMatchObject({ stamp: 'clrprint.stamp.active', employee: { name: 'مايا سعد', jobTitle: null, end: null } });
    expect(doc.items).toHaveLength(1);
    expect(doc.items[0]!.area).toBe('clrprint.area.people');
    const clear = clearanceDocument(employee, { ...clearance, assets: [], advances: [], claims: [], waitingLeave: [], balance: { owes: '0', owed: '0' }, leave: null, clear: true }, company, 'USD');
    expect(clear).toMatchObject({ clear: true, items: [] });
  });
});
