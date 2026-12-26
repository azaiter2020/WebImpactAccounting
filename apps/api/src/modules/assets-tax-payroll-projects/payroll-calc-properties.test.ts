import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LEBANON_PAYROLL_ITEMS } from '../masterdata/lebanon-pack.js';
import { bracketAmount, calculatePay, type EmployeeElement, type PayResult } from './payroll-calc.js';

/**
 * Properties of the payroll engine over the Lebanese pack's items as loaded (LBP, not reviewed by a CPA):
 * the tax-free allowance, the untaxed transport allowance left outside the NSSF base, the ceilings and
 * rounding the tax up. Random salaries, allowances and transport amounts; what must always hold.
 */

const items: EmployeeElement[] = LEBANON_PAYROLL_ITEMS.map((i) => ({
  id: i.code, code: i.code, name: i.name, nameAr: i.nameAr, kind: i.kind, calculation: i.calculation,
  amount: i.amount, rate: i.rate, ceiling: i.ceiling, brackets: i.brackets, preTax: false, sortOrder: i.sortOrder,
  taxable: i.taxable, inGrossBase: i.inGrossBase, roundUpTo: i.roundUpTo,
}));
const tax = items.find((i) => i.code === 'LB-SALARY-TAX')!;
const transport = items.find((i) => i.code === 'LB-TRANSPORT')!;
/** Every item but transport, which an employee has only when given it. */
const forEveryone = items.filter((i) => i.code !== transport.code);

/** Pay for one employee: basic, their own allowance (null: the item's 37.5M), and transport (0: not given). */
function pay(basic: number, allowance: number | null, transportAmount: number): PayResult {
  const list: EmployeeElement[] = forEveryone.map((i) => (i.code === tax.code && allowance !== null ? { ...i, ownAmount: String(allowance) } : i));
  if (transportAmount > 0) list.push({ ...transport, ownAmount: String(transportAmount) });
  const result = calculatePay(String(basic), list);
  if (!('gross' in result)) throw new Error(`refused: ${result.code}`);
  return result;
}
const amountOf = (p: PayResult, code: string) => Number(p.details.find((d) => d.code === code)?.amount ?? 0);
const NSSF = ['LB-NSSF-EE', 'LB-NSSF-SICK', 'LB-NSSF-FAM', 'LB-NSSF-EOS'];

// Whole LBP: salaries from 1M to 2bn a month (below that a tax rounded up to 10,000 can exceed the pay, which the
// engine refuses: see the last test), family allowances up to the 75M most, transport up to 30M.
const basic = fc.integer({ min: 1_000_000, max: 2_000_000_000 });
const allowance = fc.option(fc.integer({ min: 0, max: 75_000_000 }), { nil: null });
const transportAmount = fc.integer({ min: 0, max: 30_000_000 });

describe('payroll properties over the Lebanese items', () => {
  it('rounds the tax up to the next 10,000, never down, and never below zero', () => {
    fc.assert(fc.property(basic, allowance, transportAmount, (b, a, tr) => {
      const p = pay(b, a, tr);
      const taxed = Math.max(b - (a ?? 37_500_000), 0);
      const exact = Number(bracketAmount(String(taxed), tax.brackets));
      const charged = amountOf(p, tax.code);
      expect(charged % 10_000).toBe(0);
      expect(charged).toBeGreaterThanOrEqual(exact);
      expect(charged).toBeLessThan(exact + 10_000);
      expect(p.details.find((d) => d.code === tax.code)).toMatchObject({ base: `${taxed}.0000`, allowance: `${a ?? 37_500_000}.0000` });
    }), { numRuns: 500 });
  });

  it('pays transport in full, but it changes neither the tax nor any NSSF item', () => {
    fc.assert(fc.property(basic, allowance, transportAmount, (b, a, tr) => {
      const without = pay(b, a, 0);
      const withTransport = pay(b, a, tr);
      for (const code of [tax.code, ...NSSF]) expect(amountOf(withTransport, code)).toBe(amountOf(without, code));
      expect(Number(withTransport.gross) - Number(without.gross)).toBeCloseTo(tr, 2);
      expect(Number(withTransport.net) - Number(without.net)).toBeCloseTo(tr, 2);
    }), { numRuns: 300 });
  });

  it('never taxes more for a bigger allowance, nor less for a bigger salary', () => {
    fc.assert(fc.property(basic, fc.integer({ min: 0, max: 50_000_000 }), fc.integer({ min: 0, max: 25_000_000 }), fc.integer({ min: 0, max: 500_000_000 }),
      (b, a, more, raise) => {
        expect(amountOf(pay(b, a + more, 0), tax.code)).toBeLessThanOrEqual(amountOf(pay(b, a, 0), tax.code));
        expect(amountOf(pay(b + raise, a, 0), tax.code)).toBeGreaterThanOrEqual(amountOf(pay(b, a, 0), tax.code));
      }), { numRuns: 300 });
  });

  it('keeps NSSF to its rates and ceilings, and net pay to gross less deductions', () => {
    fc.assert(fc.property(basic, allowance, transportAmount, (b, a, tr) => {
      const p = pay(b, a, tr);
      const share = (rate: number, ceiling: number | null) => Math.round((ceiling === null ? b : Math.min(b, ceiling)) * rate) / 100;
      expect(amountOf(p, 'LB-NSSF-EE')).toBeCloseTo(share(3, 120_000_000), 2);
      expect(amountOf(p, 'LB-NSSF-SICK')).toBeCloseTo(share(8, 120_000_000), 2);
      expect(amountOf(p, 'LB-NSSF-FAM')).toBeCloseTo(share(6, 28_000_000), 2);
      expect(amountOf(p, 'LB-NSSF-EOS')).toBeCloseTo(share(8.5, null), 2);
      expect(Number(p.gross)).toBeCloseTo(b + tr, 2);
      expect(Number(p.net)).toBeCloseTo(Number(p.gross) - amountOf(p, 'LB-NSSF-EE') - amountOf(p, tax.code), 2);
      expect(Number(p.contributions)).toBeCloseTo(amountOf(p, 'LB-NSSF-SICK') + amountOf(p, 'LB-NSSF-FAM') + amountOf(p, 'LB-NSSF-EOS'), 2);
    }), { numRuns: 300 });
  });

  it('refuses pay whose rounded-up tax and NSSF would exceed it, rather than paying a negative net', () => {
    const result = calculatePay('1', forEveryone.map((i) => (i.code === tax.code ? { ...i, ownAmount: '0' } : i)));
    expect(result).toMatchObject({ code: 'payroll_deductions_exceed' });
  });
});
