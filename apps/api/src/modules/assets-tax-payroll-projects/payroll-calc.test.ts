import { describe, expect, it } from 'vitest';
import { bracketAmount, calculatePay, elementProblem, type EmployeeElement, type PayResult } from './payroll-calc.js';

const item = (over: Partial<EmployeeElement> & Pick<EmployeeElement, 'id' | 'kind' | 'calculation'>): EmployeeElement => ({
  code: over.id.toUpperCase(), name: over.id, nameAr: null, amount: '0', rate: '0', ceiling: null, brackets: [], preTax: false, sortOrder: 0, ...over,
});

// Rates and ceilings below are made up for the tests: the company enters its own (PD-007).
const transport = item({ id: 'transport', kind: 'EARNING', calculation: 'FIXED', amount: '200' });
const housing = item({ id: 'housing', kind: 'EARNING', calculation: 'PERCENT_OF_BASIC', rate: '10' });
const social = item({ id: 'social', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', rate: '3', ceiling: '1000', preTax: true });
const employer = item({ id: 'employer', kind: 'CONTRIBUTION', calculation: 'PERCENT_OF_GROSS', rate: '21.5' });
const tax = item({ id: 'tax', kind: 'DEDUCTION', calculation: 'BRACKETS', brackets: [{ upTo: '500', rate: '2' }, { upTo: '1500', rate: '4' }, { upTo: null, rate: '7' }] });

describe('payroll calculation', () => {
  it('works out gross, deductions (pre-tax first), contributions and net, with each step', () => {
    const pay = calculatePay('1500', [tax, employer, social, housing, transport]) as PayResult;
    // Gross 1500 + 200 + 150 = 1850; social 3% of min(1850, 1000) = 30; taxable 1820:
    // 500 x 2% + 1000 x 4% + 320 x 7% = 10 + 40 + 22.40 = 72.40; employer 21.5% of 1850 = 397.75.
    expect(pay).toMatchObject({ gross: '1850.0000', deductions: '102.4000', contributions: '397.7500', net: '1747.6000' });
    expect(pay.details.map((d) => [d.code, d.kind, d.base, d.rate, d.amount])).toEqual([
      ['BASIC', 'BASIC', null, null, '1500.0000'],
      ['HOUSING', 'EARNING', '1500.0000', '10.0000', '150.0000'],
      ['TRANSPORT', 'EARNING', null, null, '200.0000'],
      ['EMPLOYER', 'CONTRIBUTION', '1850.0000', '21.5000', '397.7500'],
      ['SOCIAL', 'DEDUCTION', '1000.0000', '3.0000', '30.0000'],
      ['TAX', 'DEDUCTION', '1820.0000', null, '72.4000'],
    ]);
  });

  it('uses the employee\'s own amount or rate, and an amount typed on the run', () => {
    const own = calculatePay('1000', [{ ...transport, ownAmount: '50' }, { ...housing, ownRate: '20' }]) as PayResult;
    expect(own.gross).toBe('1250.0000');
    const typed = calculatePay('1000', [transport, social], { transport: '0', social: '12.345' }) as PayResult;
    expect(typed).toMatchObject({ gross: '1000.0000', deductions: '12.3500', net: '987.6500' });
    expect(typed.details.find((d) => d.code === 'SOCIAL')).toMatchObject({ overridden: true, base: null, rate: null });
  });

  it('rounds each item to cents', () => {
    const pay = calculatePay('333.33', [item({ id: 'p', kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASIC', rate: '3.3333' })]) as PayResult;
    expect(pay.deductions).toBe('11.1100');
  });

  it('refuses deductions above gross pay', () => {
    expect(calculatePay('100', [item({ id: 'loan', kind: 'DEDUCTION', calculation: 'FIXED', amount: '150' })]))
      .toEqual({ code: 'payroll_deductions_exceed', problem: expect.stringContaining('more than their gross pay') });
  });

  it('works a progressive table bracket by bracket', () => {
    const brackets = [{ upTo: '500', rate: '2' }, { upTo: '1500', rate: '4' }, { upTo: null, rate: '7' }];
    expect(['0', '400', '500', '1000', '1500', '3000'].map((b) => bracketAmount(b, brackets)))
      .toEqual(['0.0000', '8.0000', '10.0000', '30.0000', '50.0000', '155.0000']);
    expect(bracketAmount('5000', [{ upTo: '1000', rate: '10' }])).toBe('100.0000');
  });

  it('says what cannot be set up', () => {
    expect(elementProblem({ kind: 'EARNING', calculation: 'PERCENT_OF_GROSS', rate: '5', brackets: [], preTax: false })?.code).toBe('payroll_element_earning_calculation');
    expect(elementProblem({ kind: 'CONTRIBUTION', calculation: 'BRACKETS', rate: '0', brackets: [{ upTo: null, rate: '1' }], preTax: false })?.code).toBe('payroll_element_brackets_deduction');
    expect(elementProblem({ kind: 'EARNING', calculation: 'FIXED', rate: '0', brackets: [], preTax: true })?.code).toBe('payroll_element_pre_tax');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASIC', rate: '0', brackets: [], preTax: false })?.code).toBe('payroll_element_rate_missing');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'BRACKETS', rate: '0', brackets: [], preTax: false })?.code).toBe('payroll_element_brackets_missing');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'BRACKETS', rate: '0', brackets: [{ upTo: null, rate: '1' }, { upTo: '10', rate: '2' }], preTax: false })?.code).toBe('payroll_element_brackets_order');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'BRACKETS', rate: '0', brackets: [{ upTo: '10', rate: '2' }, { upTo: '5', rate: '2' }], preTax: false })?.code).toBe('payroll_element_brackets_order');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'BRACKETS', rate: '0', brackets: [{ upTo: null, rate: '120' }], preTax: false })?.code).toBe('payroll_element_brackets_rate');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'BRACKETS', rate: '0', brackets: [{ upTo: '10', rate: '2' }, { upTo: null, rate: '5' }], preTax: false })).toBeNull();
  });
});
