import { describe, expect, it } from 'vitest';
import { bracketAmount, calculatePay, elementProblem, roundUp, type EmployeeElement, type PayResult } from './payroll-calc.js';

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
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'FIXED', rate: '0', brackets: [], preTax: false, taxable: false })?.code).toBe('payroll_element_taxable_earning');
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'FIXED', rate: '0', brackets: [], preTax: false, roundUpTo: '10' })?.code).toBe('payroll_element_round_up_table');
    expect(elementProblem({ kind: 'EARNING', calculation: 'FIXED', rate: '0', brackets: [], preTax: false, taxable: false })).toBeNull();
    expect(elementProblem({ kind: 'CONTRIBUTION', calculation: 'FIXED', rate: '0', brackets: [], preTax: false, inGrossBase: false })?.code).toBe('payroll_element_gross_base_earning');
    expect(elementProblem({ kind: 'EARNING', calculation: 'FIXED', rate: '0', brackets: [], preTax: false, inGrossBase: false })).toBeNull();
  });

  it('rounds a table\'s result up to a step', () => {
    expect(['0', '1', '10000', '10000.01', '1150493.8'].map((a) => roundUp(a, '10000')))
      .toEqual(['0.0000', '10000.0000', '10000.0000', '20000.0000', '1160000.0000']);
    expect(roundUp('12.345', null)).toBe('12.3500');
  });

  // The Lebanese salary tax as public sources give it (docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md, not reviewed by a CPA):
  // monthly brackets, a family allowance taken off the base, the transport allowance left out, the tax rounded up to 10,000 LBP.
  const lebaneseTax = item({
    id: 'income-tax', kind: 'DEDUCTION', calculation: 'BRACKETS', amount: '37500000', roundUpTo: '10000',
    brackets: [
      { upTo: '30000000', rate: '2' }, { upTo: '75000000', rate: '4' }, { upTo: '150000000', rate: '7' }, { upTo: '300000000', rate: '11' },
      { upTo: '600000000', rate: '15' }, { upTo: '1125000000', rate: '20' }, { upTo: null, rate: '25' },
    ],
  });
  const lebaneseTransport = item({ id: 'transport-allowance', kind: 'EARNING', calculation: 'FIXED', amount: '9900000', taxable: false });

  it('takes a tax-free allowance off the base, leaves untaxed earnings out, and rounds the tax up', () => {
    // Married, non-working spouse: 37.5M + 18.75M = 56.25M a month. Base 100,012,345 - 56,250,000 = 43,762,345:
    // 30M x 2% + 13,762,345 x 4% = 600,000 + 550,493.80 = 1,150,493.80, rounded up to 1,160,000.
    const pay = calculatePay('100012345', [{ ...lebaneseTax, ownAmount: '56250000' }, lebaneseTransport]) as PayResult;
    expect(pay).toMatchObject({ gross: '109912345.0000', deductions: '1160000.0000', net: '108752345.0000' });
    expect(pay.details.find((d) => d.code === 'INCOME-TAX')).toMatchObject({ base: '43762345.0000', amount: '1160000.0000', allowance: '56250000.0000' });
    // A typed tax amount was not worked out from an allowance.
    const typed = calculatePay('100012345', [{ ...lebaneseTax, ownAmount: '56250000' }], { 'income-tax': '5' }) as PayResult;
    expect(typed.details.find((d) => d.code === 'INCOME-TAX')).toMatchObject({ overridden: true, allowance: null });
    // Single, on the item's own allowance: 50M - 37.5M = 12.5M at 2% = 250,000.
    expect((calculatePay('50000000', [lebaneseTax]) as PayResult).deductions).toBe('250000.0000');
    // Left out of the base percentages of gross apply to: NSSF 3% of 100,012,345, not of 109,912,345.
    const nssf = item({ id: 'nssf', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS', rate: '3', ceiling: '120000000' });
    const outside = calculatePay('100012345', [nssf, { ...lebaneseTransport, inGrossBase: false }]) as PayResult;
    expect(outside.details.find((d) => d.code === 'NSSF')).toMatchObject({ base: '100012345.0000', amount: '3000370.3500' });
    expect(outside.gross).toBe('109912345.0000');
    expect((calculatePay('100012345', [nssf, lebaneseTransport]) as PayResult).details.find((d) => d.code === 'NSSF')!.base).toBe('109912345.0000');
    // Pay below the allowance pays no tax.
    expect((calculatePay('30000000', [lebaneseTax, lebaneseTransport]) as PayResult).deductions).toBe('0.0000');
  });
});

describe('pay by the hour (overtime)', () => {
  const overtime = item({ id: 'overtime', kind: 'EARNING', calculation: 'HOURLY', amount: '208', rate: '50' });

  it('pays the hourly basic for the hours typed, plus the premium, into gross and the percentages of gross', () => {
    // 2,080 / 208 = 10 an hour; 12 hours at 150% = 180.
    const pay = calculatePay('2080', [overtime, social], {}, undefined, { overtime: '12' }) as PayResult;
    expect(pay.details.find((d) => d.code === 'OVERTIME')).toMatchObject({ base: '10.0000', rate: '50.0000', hours: '12.0000', amount: '180.0000' });
    expect(pay.gross).toBe('2260.0000');
    expect(pay.details.find((d) => d.code === 'SOCIAL')!.base).toBe('1000.0000');
    // An hourly basic that does not divide evenly is rounded once, on the amount: 1,000 / 208 x 7.5 x 1.5 = 54.0865 -> 54.09.
    expect((calculatePay('1000', [overtime], {}, undefined, { overtime: '7.5' }) as PayResult).details[1]).toMatchObject({ base: '4.8077', amount: '54.0900' });
  });

  it('pays nothing without hours, takes an employee\'s own hours a month, and a typed amount still wins', () => {
    expect((calculatePay('2080', [overtime]) as PayResult).details[1]).toMatchObject({ amount: '0.0000', hours: '0.0000' });
    // Part-time on 104 hours a month: 20 an hour.
    expect((calculatePay('2080', [{ ...overtime, ownAmount: '104' }], {}, undefined, { overtime: '1' }) as PayResult).details[1]!.amount).toBe('30.0000');
    expect((calculatePay('2080', [overtime], { overtime: '99' }, undefined, { overtime: '12' }) as PayResult).details[1]).toMatchObject({ amount: '99.0000', overridden: true, base: null });
  });

  it('is only an earning, with the hours a month given', () => {
    expect(elementProblem({ kind: 'DEDUCTION', calculation: 'HOURLY', rate: '0', brackets: [], preTax: false, amount: '208' })?.code).toBe('payroll_element_hourly_earning');
    expect(elementProblem({ kind: 'EARNING', calculation: 'HOURLY', rate: '50', brackets: [], preTax: false, amount: '0' })?.code).toBe('payroll_element_hourly_hours');
    expect(elementProblem({ kind: 'EARNING', calculation: 'HOURLY', rate: '50', brackets: [], preTax: false, amount: '208' })).toBeNull();
  });
});
