import { describe, expect, it } from 'vitest';
import { amountInWords } from './amount-words';
import type { RunDetail, RunLine } from './payroll';
import { registerDocument, registerPrintHref } from './register-print';

const line = (n: string, first: string, gross: string, deductions: string, contributions: string, net: string, extra: Partial<RunLine> = {}): RunLine => ({
  employeeId: n, employeeNumber: n, firstName: first, lastName: 'Saad', nameAr: null, jobTitle: null,
  grossPay: gross, employeeDeductions: deductions, employerContributions: contributions, netPay: net, calculated: true, items: [], overrides: {}, ...extra,
});
const run: RunDetail = {
  id: 'r1', run_number: 'PAY-7', payroll_date: '2026-12-25', status: 'POSTED', gross_total: '2300.0000', deduction_total: '192.1000', net_total: '2107.9000',
  employer_cost_total: '184.0000', advance_recovery_total: '50.0000', net_to_pay: '2057.9000', journal_id: 'j', journal_number: 'JE-000040',
  paid_date: null, payment_journal_id: null, payment_journal_number: null, employee_count: 2,
  lines: [
    line('E-10', 'Omar', '1000.0000', '77.0000', '80.0000', '923.0000', { nameAr: 'عمر سعد', jobTitle: ' Driver ' }),
    line('E-2', 'Maya', '1300.0000', '115.1000', '104.0000', '1184.9000', { advanceRecovery: '50.0000' }),
  ],
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: null, registrationNumber: null };

describe('registerDocument', () => {
  it('lists every employee by number with their pay, the totals, and the total to pay in words', () => {
    const doc = registerDocument(run, company, 'USD');
    expect(doc).toMatchObject({ number: 'PAY-7', date: '2026-12-25', status: 'Approved and posted', currency: 'USD', journal: 'JE-000040', recovers: true, stamp: null });
    expect(doc.lines.map((l) => [l.number, l.name, l.jobTitle, l.net, l.recovered, l.toPay])).toEqual([
      ['E-2', 'Maya Saad', null, '1,184.90', '50.00', '1,134.90'],
      ['E-10', 'Omar Saad', 'Driver', '923.00', '0.00', '923.00'],
    ]);
    expect(doc.totals).toEqual({ gross: '2,300.00', deductions: '192.10', contributions: '184.00', net: '2,107.90', recovered: '50.00', toPay: '2,057.90' });
    expect(doc.inWords).toBe(amountInWords('2057.9000', 'USD'));
    expect(registerPrintHref('a b')).toBe('/phase4/payroll-register?run=a%20b');
  });

  it('uses Arabic names, hides advance columns when nothing is taken back, and stamps a run not approved', () => {
    const doc = registerDocument({ ...run, status: 'SUBMITTED', advance_recovery_total: '0.0000', lines: [run.lines[0]!] }, company, 'USD', 'ar');
    expect(doc).toMatchObject({ recovers: false, stamp: 'regprint.stamp.unapproved', status: 'بانتظار الاعتماد' });
    expect(doc.lines[0]!.name).toBe('عمر سعد');
  });

  it('names who prepared, submitted and approved the run, leaving out steps not taken', () => {
    const named = { ...run, created_by_name: 'Rana', submitted_by_name: 'Rana', submitted_at: '2026-12-20T12:00:00.000Z', approved_by_name: 'chief@x.test', approved_at: '2026-12-22T12:00:00.000Z' };
    expect(registerDocument(named, company, 'USD').steps).toEqual([
      { label: 'regprint.preparedBy', name: 'Rana', on: '' },
      { label: 'regprint.submittedBy', name: 'Rana', on: '2026-12-20' },
      { label: 'regprint.approvedBy', name: 'chief@x.test', on: '2026-12-22' },
    ]);
    expect(registerDocument({ ...named, approved_by_name: null, approved_at: null }, company, 'USD').steps.map((s) => s.label)).toEqual(['regprint.preparedBy', 'regprint.submittedBy']);
    expect(registerDocument(run, company, 'USD').steps).toEqual([]);
  });
});
