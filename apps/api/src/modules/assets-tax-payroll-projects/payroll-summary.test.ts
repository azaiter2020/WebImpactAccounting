import { describe, expect, it } from 'vitest';
import type { PayDetail } from './payroll-calc.js';
import { summarisePayLines, type SummaryLine } from './payroll-summary.js';

const detail = (d: Partial<PayDetail> & Pick<PayDetail, 'code' | 'kind' | 'calculation' | 'amount'>): PayDetail =>
  ({ elementId: d.code === 'BASIC' ? null : `id-${d.code}`, name: d.code, nameAr: null, base: null, rate: null, overridden: false, ...d });
const line = (employeeNumber: string, runId: string, items: PayDetail[] | null, gross: string): SummaryLine => ({
  employeeId: `emp-${employeeNumber}`, employeeNumber, firstName: 'A', lastName: employeeNumber, nameAr: null, jobTitle: null, runId,
  grossPay: gross, employeeDeductions: '0', employerContributions: '0', netPay: gross, calculated: items !== null, items: items ?? [],
});

describe('summarisePayLines', () => {
  it('adds each item up per employee and in total, with bases, allowances and hours where they mean something', () => {
    const s = summarisePayLines([
      line('E-2', 'r1', [
        detail({ code: 'BASIC', kind: 'BASIC', calculation: 'BASIC', amount: '1000' }),
        detail({ code: 'OT', kind: 'EARNING', calculation: 'HOURLY', amount: '72.12', base: '4.8077', rate: '50', hours: '10' }),
        detail({ code: 'TAX', kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '20', base: '400', allowance: '600' }),
        detail({ code: 'NSSF', kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', amount: '21.5', base: '1072.12', rate: '2' }),
      ], '1072.12'),
      line('E-1', 'r1', [detail({ code: 'BASIC', kind: 'BASIC', calculation: 'BASIC', amount: '500' })], '500'),
      line('E-2', 'r2', [
        detail({ code: 'BASIC', kind: 'BASIC', calculation: 'BASIC', amount: '1000' }),
        detail({ code: 'OT', kind: 'EARNING', calculation: 'HOURLY', amount: '36.06', base: '4.8077', rate: '50', hours: '5', name: 'Overtime' }),
        detail({ code: 'TAX', kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '10', base: '300', allowance: '600' }),
      ], '1036.06'),
      // Typed in as three amounts: totals only.
      line('E-1', 'r2', null, '450'),
    ]);
    expect(s.items.map((i) => i.code)).toEqual(['BASIC', 'OT', 'TAX', 'NSSF']);
    // The latest run's name wins.
    expect(s.items.find((i) => i.code === 'OT')?.name).toBe('Overtime');
    expect(s.employees.map((e) => [e.employeeNumber, e.runs, e.typedRuns, e.grossPay])).toEqual([['E-1', 2, 1, '950.0000'], ['E-2', 2, 0, '2108.1800']]);
    const e2 = s.employees[1]!.items;
    expect(e2['BASIC']).toEqual({ amount: '2000.0000', base: null, allowance: null, hours: null });
    // An hourly rate is not added up; the hours are.
    expect(e2['id-OT']).toEqual({ amount: '108.1800', base: null, allowance: null, hours: '15.0000' });
    expect(e2['id-TAX']).toEqual({ amount: '30.0000', base: '700.0000', allowance: '1200.0000', hours: null });
    expect(e2['id-NSSF']).toEqual({ amount: '21.5000', base: '1072.1200', allowance: null, hours: null });
    expect(s.totals).toMatchObject({ grossPay: '3058.1800', netPay: '3058.1800' });
    expect(s.totals.items['BASIC']?.amount).toBe('2500.0000');
  });

  it('gives empty figures when nothing was posted', () => {
    expect(summarisePayLines([])).toEqual({ items: [], employees: [], totals: { grossPay: '0', employeeDeductions: '0', employerContributions: '0', netPay: '0', items: {} } });
  });
});
