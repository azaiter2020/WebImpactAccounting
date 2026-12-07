import fc from 'fast-check';
import { Decimal } from 'decimal.js';

/**
 * Accounting invariants as reusable checks and fast-check generators.
 * Nothing here registers tests on import; use these from *.test.ts files.
 */

export interface PrecisionPolicy {
  functionalCurrencyPrecision: number;
  transactionCurrencyPrecision: number;
  roundingMode: Decimal.Rounding;
  balancingTolerance: Decimal;
}

export const DEFAULT_POLICY: PrecisionPolicy = {
  functionalCurrencyPrecision: 4,
  transactionCurrencyPrecision: 6,
  roundingMode: Decimal.ROUND_HALF_UP,
  balancingTolerance: new Decimal('0.0001'),
};

/** Minimal line shape the invariants need; amounts are decimal strings to avoid float drift. */
export interface InvariantLine {
  accountId: string;
  debitFunc: string;
  creditFunc: string;
}

const sum = (values: string[]) => values.reduce((acc, v) => acc.plus(v || 0), new Decimal(0));

export function journalTotals(lines: InvariantLine[]): { debit: Decimal; credit: Decimal } {
  return { debit: sum(lines.map((l) => l.debitFunc)), credit: sum(lines.map((l) => l.creditFunc)) };
}

/** J1: total debits equal total credits in functional currency, within tolerance. */
export function isBalanced(lines: InvariantLine[], policy: PrecisionPolicy = DEFAULT_POLICY): boolean {
  const { debit, credit } = journalTotals(lines);
  return debit.minus(credit).abs().lessThanOrEqualTo(policy.balancingTolerance);
}

/** J2: every line has exactly one positive side and no negative amounts. */
export function hasOneSidedLines(lines: InvariantLine[]): boolean {
  return lines.every((l) => {
    const dr = new Decimal(l.debitFunc || 0);
    const cr = new Decimal(l.creditFunc || 0);
    return !dr.isNegative() && !cr.isNegative() && dr.isZero() !== cr.isZero();
  });
}

/** Converts a transaction amount to functional currency, rounded per policy. */
export function convert(amount: Decimal.Value, rate: Decimal.Value, policy: PrecisionPolicy = DEFAULT_POLICY): Decimal {
  return new Decimal(amount).times(rate).toDecimalPlaces(policy.functionalCurrencyPrecision, policy.roundingMode);
}

/** A positive amount with 4 decimal places, as a string. */
export const amountArb = fc
  .integer({ min: 1, max: 1_000_000_000 })
  .map((n) => new Decimal(n).dividedBy(10_000).toFixed(4));

/** A single one-sided journal line. */
export const journalLineArb: fc.Arbitrary<InvariantLine> = fc
  .record({ accountId: fc.uuid(), amount: amountArb, isDebit: fc.boolean() })
  .map(({ accountId, amount, isDebit }) => ({
    accountId,
    debitFunc: isDebit ? amount : '0',
    creditFunc: isDebit ? '0' : amount,
  }));

/**
 * A balanced journal: 1–9 random lines plus a balancing line when they don't
 * already net to zero, so every generated journal satisfies J1 and J2.
 */
export const balancedJournalArb: fc.Arbitrary<InvariantLine[]> = fc
  .tuple(fc.array(journalLineArb, { minLength: 1, maxLength: 9 }), fc.uuid())
  .map(([lines, balancingAccount]) => {
    const { debit, credit } = journalTotals(lines);
    const diff = debit.minus(credit);
    if (diff.isZero()) return lines;
    return [
      ...lines,
      {
        accountId: balancingAccount,
        debitFunc: diff.isNegative() ? diff.abs().toFixed(4) : '0',
        creditFunc: diff.isPositive() ? diff.toFixed(4) : '0',
      },
    ];
  });
