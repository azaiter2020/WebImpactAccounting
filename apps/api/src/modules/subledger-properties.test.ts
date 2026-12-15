import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money } from '@impact-erp/domain';
import { matchedLinePosting } from './ar-ap-cash/goods-receipt-matching.js';
import { payrollJournalLines, payrollLineAmounts, payrollTotals } from './assets-tax-payroll-projects/payroll.js';
import { QUANTITY_SCALE, valueMovement, type MovementInput, type StockPosition } from './sales-procurement-inventory/inventory-valuation.js';

/**
 * Properties the subledgers rely on to reconcile with the ledger (T-022): what
 * each posts balances, and the inventory valuation never strands value.
 */

/** A decimal with `places` decimals from a whole number of its smallest units. */
const decimal = (units: number | bigint, places: number) => {
  const n = BigInt(units);
  const sign = n < 0n ? '-' : '';
  const digits = (n < 0n ? -n : n).toString().padStart(places + 1, '0');
  return `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}`;
};
const amount = (max = 10_000_000_000) => fc.integer({ min: 0, max }).map((u) => decimal(u, 4));
const positiveQuantity = fc.integer({ min: 1, max: 5_000_000_000 }).map((u) => decimal(u, QUANTITY_SCALE));
const unitCost = fc.integer({ min: 0, max: 50_000_000 }).map((u) => decimal(u, 4));

const debits = (lines: Array<{ side: string; func: string }>) => Money.sum(lines.filter((l) => l.side === 'debit').map((l) => l.func));
const credits = (lines: Array<{ side: string; func: string }>) => Money.sum(lines.filter((l) => l.side === 'credit').map((l) => l.func));

describe('inventory at moving weighted average', () => {
  const movement: fc.Arbitrary<MovementInput> = fc.oneof(
    fc.record({ kind: fc.constant('RECEIPT' as const), quantity: positiveQuantity, unitCost }),
    fc.record({ kind: fc.constantFrom('ISSUE' as const, 'TRANSFER' as const), quantity: positiveQuantity }),
    fc.record({ kind: fc.constant('ADJUSTMENT' as const), direction: fc.constantFrom('INCREASE' as const, 'DECREASE' as const), quantity: positiveQuantity, unitCost: fc.option(unitCost, { nil: undefined }) }),
    fc.record({ kind: fc.constant('COUNT' as const), counted: fc.integer({ min: 0, max: 5_000_000_000 }).map((u) => decimal(u, QUANTITY_SCALE)), unitCost: fc.option(unitCost, { nil: undefined }) }),
  );

  it('never leaves negative stock, negative value, or value with no stock, and refuses only what it must', () => {
    fc.assert(fc.property(fc.array(movement, { maxLength: 40 }), (movements) => {
      let stock: StockPosition = { quantity: '0', value: '0' };
      for (const m of movements) {
        const result = valueMovement(stock, m);
        const outQuantity = m.kind === 'ISSUE' || m.kind === 'TRANSFER' || (m.kind === 'ADJUSTMENT' && m.direction === 'DECREASE') ? m.quantity : null;
        if ('refusal' in result) {
          // Refused only for taking out more than is held, or bringing stock in with no cost to value it at.
          const tooMuch = outQuantity !== null && Money.gt(outQuantity, stock.quantity);
          const noCost = !Money.isPositive(stock.quantity) && (
            (m.kind === 'ADJUSTMENT' && m.direction === 'INCREASE' && m.unitCost === undefined)
            || (m.kind === 'COUNT' && m.unitCost === undefined && Money.gt(m.counted, stock.quantity)));
          expect(tooMuch || noCost).toBe(true);
          continue;
        }
        if (outQuantity !== null) {
          // Out at no more than what is held, and the last unit takes the rest.
          expect(!Money.gt(Money.neg(result.valueChange), stock.value)).toBe(true);
        }
        stock = { quantity: Money.toString(Money.add(stock.quantity, result.quantityChange), QUANTITY_SCALE), value: Money.toString(Money.add(stock.value, result.valueChange)) };
        expect(Money.isNegative(stock.quantity)).toBe(false);
        expect(Money.isNegative(stock.value)).toBe(false);
        if (Money.isZero(stock.quantity)) expect(Money.isZero(stock.value)).toBe(true);
        if (m.kind === 'COUNT') expect(Money.eq(stock.quantity, m.counted)).toBe(true);
        if (m.kind === 'RECEIPT') expect(result.valueChange).toBe(Money.toString(Money.round(Money.mul(m.quantity, m.unitCost))));
      }
    }), { numRuns: 300 });
  });

  it('takes stock out at the average cost, to the nearest ten-thousandth', () => {
    fc.assert(fc.property(positiveQuantity, amount(), positiveQuantity, (held, value, wanted) => {
      fc.pre(Money.lt(wanted, held));
      const result = valueMovement({ quantity: held, value }, { kind: 'ISSUE', quantity: wanted });
      if ('refusal' in result) return false;
      const exact = Money.div(Money.mul(value, wanted), held);
      return !Money.gt(Money.abs(Money.sub(Money.neg(result.valueChange), exact)), '0.00005');
    }), { numRuns: 300 });
  });
});

describe('payroll journal', () => {
  const line = fc.record({
    gross: amount(1_000_000_000),
    deductionShare: fc.integer({ min: 0, max: 100 }),
    contributions: amount(500_000_000),
  }).map(({ gross, deductionShare, contributions }) => ({
    employeeId: 'e',
    grossPay: gross,
    employeeDeductions: Money.toString(Money.round(Money.div(Money.mul(gross, deductionShare), 100))),
    employerContributions: contributions,
  }));
  const accounts = { wagesExpenseAccountId: 'w', employerCostExpenseAccountId: 'c', netPayAccountId: 'n', deductionsAccountId: 'd', contributionsAccountId: 'p' };

  it('balances, with net pay what is left of gross pay after deductions', () => {
    fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 30 }), (lines) => {
      const amounts = lines.map(payrollLineAmounts);
      if (amounts.some((a) => 'problem' in a)) return false;
      const totals = payrollTotals(amounts as Array<Exclude<(typeof amounts)[number], { problem: string }>>);
      const journal = payrollJournalLines(totals, accounts);
      expect(Money.eq(debits(journal), credits(journal))).toBe(true);
      expect(Money.eq(totals.net, Money.sub(totals.gross, totals.deductions))).toBe(true);
      expect(journal.every((l) => Money.isPositive(l.func))).toBe(true);
      // The liabilities posted are net pay, deductions and contributions, no more and no less.
      expect(Money.eq(credits(journal), Money.add(Money.add(totals.net, totals.deductions), totals.contributions))).toBe(true);
      return true;
    }), { numRuns: 300 });
  });

  it('refuses deductions above gross pay', () => {
    fc.assert(fc.property(amount(), amount(), (gross, deductions) => {
      const result = payrollLineAmounts({ employeeId: 'e', grossPay: gross, employeeDeductions: deductions, employerContributions: '0' });
      return ('problem' in result) === Money.gt(deductions, gross);
    }), { numRuns: 300 });
  });
});

describe('a supplier invoice line matched to a goods receipt', () => {
  it('debits GRNI at the value received and the rest to price variance, so the line posts in full', () => {
    fc.assert(fc.property(amount(), amount(), (invoiced, received) => {
      const lines = matchedLinePosting({ txn: invoiced, func: invoiced, receiptValue: received, grniAccountId: 'grni', varianceAccountId: 'var', supplierId: 's' });
      expect(lines[0]).toMatchObject({ accountId: 'grni', side: 'debit', func: Money.toString(received) });
      expect(Money.eq(Money.sub(debits(lines), credits(lines)), invoiced)).toBe(true);
      expect(lines.length).toBe(Money.eq(invoiced, received) ? 1 : 2);
    }), { numRuns: 300 });
  });

  it('needs a variance account only when the prices differ', () => {
    fc.assert(fc.property(amount(), amount(), (invoiced, received) => {
      const post = () => matchedLinePosting({ txn: invoiced, func: invoiced, receiptValue: received, grniAccountId: 'grni', varianceAccountId: null, supplierId: 's' });
      if (Money.eq(invoiced, received)) expect(post()).toHaveLength(1);
      else expect(post).toThrow();
    }), { numRuns: 200 });
  });
});
