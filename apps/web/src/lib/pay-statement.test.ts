import { describe, expect, it } from 'vitest';
import { statementDocument, statementPrintHref } from './pay-statement';
import type { PayrollSummary } from './payroll';

const none = { base: null, allowance: null, hours: null };
const summary: PayrollSummary = {
  fromDate: '2026-01-01', toDate: '2026-12-31', currency: 'LBP',
  runs: [{ id: 'r1', runNumber: 'PR-1', payrollDate: '2026-01-31' }, { id: 'r2', runNumber: 'PR-2', payrollDate: '2026-02-28' }],
  items: [
    { key: 'BASIC', elementId: null, code: 'BASIC', name: 'Basic salary', nameAr: 'الراتب الأساسي', kind: 'BASIC', calculation: 'BASIC' },
    { key: 'ot', elementId: 'ot', code: 'OT', name: 'Overtime', nameAr: null, kind: 'EARNING', calculation: 'HOURLY' },
    { key: 'tax', elementId: 'tax', code: 'TAX', name: 'Salary tax', nameAr: 'ضريبة الرواتب', kind: 'DEDUCTION', calculation: 'BRACKETS' },
    { key: 'nssf', elementId: 'nssf', code: 'NSSF', name: 'NSSF', nameAr: null, kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS' },
  ],
  employees: [
    {
      employeeId: 'e1', employeeNumber: 'E-1', firstName: 'Rana', lastName: 'Haddad', nameAr: 'رنا حداد', jobTitle: ' Clerk ', runs: 2, typedRuns: 0,
      grossPay: '2100', employeeDeductions: '30', employerContributions: '45', netPay: '2070',
      items: { BASIC: { ...none, amount: '2000' }, ot: { ...none, amount: '100', hours: '12.5000' }, tax: { amount: '30', base: '700', allowance: '1400', hours: null }, nssf: { amount: '45', base: '2100', allowance: null, hours: null } },
    },
    {
      employeeId: 'e2', employeeNumber: 'E-2', firstName: 'Karim', lastName: 'S', nameAr: null, jobTitle: null, runs: 1, typedRuns: 1,
      grossPay: '900', employeeDeductions: '0', employerContributions: '0', netPay: '900', items: {},
    },
  ],
  totals: { grossPay: '3000', employeeDeductions: '30', employerContributions: '45', netPay: '2970', items: {} },
};
const company = { name: 'Impact', legalName: 'Impact SAL', taxId: '123', registrationNumber: null };

describe('earnings statement', () => {
  it('lists the employee\'s items in their groups with how each was worked out, and the totals', () => {
    const doc = statementDocument(summary, 'e1', company)!;
    expect(doc.company).toEqual({ name: 'Impact SAL', details: ['Tax number: 123'] });
    expect(doc.employee).toEqual({ number: 'E-1', name: 'Rana Haddad', jobTitle: 'Clerk' });
    expect([doc.from, doc.to, doc.currency, doc.runs]).toEqual(['2026-01-01', '2026-12-31', 'LBP', 'PR-1, PR-2']);
    expect(doc.earnings).toEqual([{ name: 'Basic salary', how: '', amount: '2,000.00' }, { name: 'Overtime', how: 'hours: 12.5', amount: '100.00' }]);
    expect(doc.deductions).toEqual([{ name: 'Salary tax', how: 'on 700.00', amount: '30.00' }]);
    expect(doc.contributions).toEqual([{ name: 'NSSF', how: '', amount: '45.00' }]);
    expect([doc.gross, doc.employeeDeductions, doc.employerContributions, doc.net, doc.typed]).toEqual(['2,100.00', '30.00', '45.00', '2,070.00', false]);
    expect(doc.netInWords).toBeTruthy();
    expect(statementDocument(summary, 'e1', company, 'ar')!.employee.name).toBe('رنا حداد');
    expect(statementDocument(summary, 'e1', company, 'ar')!.deductions[0]!.name).toBe('ضريبة الرواتب');
  });

  it('says when lines were typed in without items, and gives nothing for someone not paid in the window', () => {
    const doc = statementDocument(summary, 'e2', company)!;
    expect([doc.typed, doc.earnings, doc.net]).toEqual([true, [], '900.00']);
    expect(statementDocument(summary, 'nobody', company)).toBeNull();
    expect(statementPrintHref('e 1', '2026-01-01', '2026-12-31')).toBe('/phase4/pay-statement?employee=e%201&from=2026-01-01&to=2026-12-31');
  });
});
