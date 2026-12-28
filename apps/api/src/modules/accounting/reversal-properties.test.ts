import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Money } from '@impact-erp/domain';
import { buildReversalLines, type OriginalLine, type ReversalLine } from './reversal.js';

/**
 * Properties of reversals (invariant J4, T-022): a reversal mirrors what it undoes, never
 * takes more of a line than is left across several reversals, and always balances.
 */

/** A decimal with 4 places from a whole number of ten-thousandths. */
const money = (units: number) => Money.toString(Money.div(units, 10_000));

const line = (id: string, account: string, debit: string, credit: string): OriginalLine => ({
  id, account_id: account,
  debit_txn: Money.isPositive(debit) ? debit : null, credit_txn: Money.isPositive(credit) ? credit : null,
  debit_func: debit, credit_func: credit, tax_amount_func: null, description: `line ${id}`,
  currency: 'USD', exchange_rate: '1.00000000', customer_id: null, supplier_id: null, employee_id: null, asset_id: null,
  project_id: null, cost_center_id: null, department_id: null, profit_center_id: null, branch_id: null,
  tax_code_id: null, tax_classification: null, description_ar: null,
});

/**
 * A balanced journal built from pairs: each pair debits one account and credits another by
 * the same amount, and `taken` of it was already reversed on both sides (a balanced earlier
 * partial reversal).
 */
const pairs = fc.array(
  fc.record({
    amount: fc.integer({ min: 1, max: 1_000_000_000_000 }),
    share: fc.double({ min: 0, max: 1, noNaN: true }),
    debitAccount: fc.constantFrom('A', 'B', 'C'),
    creditAccount: fc.constantFrom('D', 'E', 'F'),
  }),
  { minLength: 1, maxLength: 8 }
).map((ps) => {
  const lines: OriginalLine[] = [];
  const taken = new Map<string, string>();
  ps.forEach((p, i) => {
    const amount = money(p.amount);
    lines.push(line(`d${i}`, p.debitAccount, amount, '0.0000'), line(`c${i}`, p.creditAccount, '0.0000', amount));
    const t = money(Math.floor(p.amount * p.share));
    taken.set(`d${i}`, t);
    taken.set(`c${i}`, t);
  });
  return { lines, taken, amounts: ps.map((p) => money(p.amount)) };
});

const sum = (lines: ReversalLine[], side: 'debit_func' | 'credit_func') =>
  lines.reduce((total, l) => Money.add(total, l[side]), Money.ZERO);

const linesOf = (r: ReturnType<typeof buildReversalLines>) => {
  if (!('lines' in r)) throw new Error(`refused: ${r.error}`);
  return r.lines;
};

describe('reversal properties (J4)', () => {
  it('a full reversal mirrors every line and nets each account to zero', () => {
    fc.assert(fc.property(pairs, ({ lines }) => {
      const reversal = linesOf(buildReversalLines(lines, 'FULL', undefined));
      expect(reversal).toHaveLength(lines.length);
      const net = new Map<string, Money>();
      const add = (account: string, debit: string, credit: string) =>
        net.set(account, Money.add(net.get(account) ?? Money.ZERO, Money.sub(debit, credit)));
      lines.forEach((original, i) => {
        const r = reversal[i]!;
        expect(r.source_line_reference).toBe(original.id);
        expect(r.account_id).toBe(original.account_id);
        expect(Money.eq(r.debit_func, original.credit_func) && Money.eq(r.credit_func, original.debit_func)).toBe(true);
        add(original.account_id, original.debit_func, original.credit_func);
        add(r.account_id, r.debit_func, r.credit_func);
      });
      for (const total of net.values()) expect(Money.isZero(total)).toBe(true);
      expect(Money.eq(sum(reversal, 'debit_func'), sum(reversal, 'credit_func'))).toBe(true);
    }));
  });

  it('after earlier reversals, takes exactly what is left of each line, and still balances', () => {
    fc.assert(fc.property(pairs, ({ lines, taken }) => {
      const result = buildReversalLines(lines, 'FULL', undefined, taken);
      const left = lines.filter((l) => Money.gt(Money.add(l.debit_func, l.credit_func), taken.get(l.id)!));
      if (left.length === 0) {
        expect(result).toMatchObject({ code: 'reversal_nothing_left' });
        return;
      }
      const reversal = linesOf(result);
      expect(reversal.map((r) => r.source_line_reference)).toEqual(left.map((l) => l.id));
      for (const r of reversal) {
        const original = lines.find((l) => l.id === r.source_line_reference)!;
        const whole = Money.add(original.debit_func, original.credit_func);
        // Earlier reversals plus this one make exactly the line.
        expect(Money.eq(Money.add(taken.get(original.id)!, Money.add(r.debit_func, r.credit_func)), whole)).toBe(true);
      }
      expect(Money.eq(sum(reversal, 'debit_func'), sum(reversal, 'credit_func'))).toBe(true);
    }));
  });

  it('a partial reversal takes a balanced request up to what is left, and refuses more or an unbalanced one', () => {
    fc.assert(fc.property(pairs, fc.nat(), fc.double({ min: 0, max: 1.5, noNaN: true }), ({ lines, taken, amounts }, pick, share) => {
      const i = pick % amounts.length;
      const left = Money.sub(amounts[i]!, taken.get(`d${i}`)!);
      const ask = Money.round(Money.mul(left, share));
      const request = [{ lineId: `d${i}`, debitFunc: Money.toString(ask) }, { lineId: `c${i}`, creditFunc: Money.toString(ask) }];
      const result = buildReversalLines(lines, 'PARTIAL', request, taken);
      if (!Money.isPositive(ask)) {
        expect(result).toMatchObject({ code: 'reversal_amount_positive' });
      } else if (Money.gt(ask, left)) {
        expect('code' in result && ['reversal_more_than_line', 'reversal_more_than_left'].includes(result.code as string)).toBe(true);
      } else {
        const reversal = linesOf(result);
        expect(reversal.map((r) => [r.source_line_reference, r.debit_func, r.credit_func]))
          .toEqual([[`d${i}`, '0.0000', Money.toString(ask)], [`c${i}`, Money.toString(ask), '0.0000']]);
        // One side alone does not balance.
        expect(buildReversalLines(lines, 'PARTIAL', [request[0]!], taken)).toMatchObject({ code: 'reversal_unbalanced' });
      }
    }));
  });
});
