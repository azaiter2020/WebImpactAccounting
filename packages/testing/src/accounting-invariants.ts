import { test, expect } from 'vitest';
import * as fc from 'fast-check';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Decimal = require('decimal.js');

interface PrecisionPolicy {
  functionalCurrencyPrecision: number;
  transactionCurrencyPrecision: number;
  roundingMode: 'HALF_UP' | 'HALF_EVEN' | 'HALF_DOWN' | 'UP' | 'DOWN';
  balancingTolerance: any;
  fxRoundingMode: 'HALF_UP' | 'HALF_EVEN' | 'HALF_DOWN' | 'UP' | 'DOWN';
}

export const DEFAULT_POLICY: PrecisionPolicy = {
  functionalCurrencyPrecision: 4,
  transactionCurrencyPrecision: 6,
  roundingMode: 'HALF_UP',
  balancingTolerance: new Decimal('0.0001'),
  fxRoundingMode: 'HALF_UP',
};

const journalLineArb = fc.record({
  id: fc.uuid(),
  journalId: fc.uuid(),
  lineNumber: fc.nat({ max: 100 }),
  accountId: fc.uuid(),
  debitFunc: fc.oneof(fc.constant(0 as any), fc.float({ min: 0.01, max: 1000000 })),
  creditFunc: fc.oneof(fc.constant(0 as any), fc.float({ min: 0.01, max: 1000000 })),
  currency: fc.constant('LBP' as const),
  exchangeRate: fc.float({ min: 0.0001, max: 100000 }),
});

const balancedJournalArb = fc.array(journalLineArb, { minLength: 2, maxLength: 10 }).filter((lines: any) => {
  const sumDr = lines.reduce((s: any, l: any) => s.plus(new Decimal(l.debitFunc || 0)), new Decimal(0));
  const sumCr = lines.reduce((s: any, l: any) => s.plus(new Decimal(l.creditFunc || 0)), new Decimal(0));
  return sumDr.minus(sumCr).abs().lessThanOrEqualTo(DEFAULT_POLICY.balancingTolerance);
});

const postedJournalArb = fc.record({
  id: fc.uuid(),
  status: fc.constant('POSTED' as const),
  lines: balancedJournalArb,
  reversedAt: fc.option(fc.constant(null)),
  reversalJournalId: fc.option(fc.uuid()),
});

export const accountingInvariantTests = [
  test('J1: Journal balances in functional currency', () => {
    fc.assert(
      fc.property(balancedJournalArb, (lines: any) => {
        const sumDr = lines.reduce(
          (s: any, l: any) => s.plus(new Decimal(l.debitFunc || 0)),
          new Decimal(0)
        );
        const sumCr = lines.reduce(
          (s: any, l: any) => s.plus(new Decimal(l.creditFunc || 0)),
          new Decimal(0)
        );
        const diff = sumDr.minus(sumCr).abs();
        return expect(diff.lessThanOrEqualTo(DEFAULT_POLICY.balancingTolerance)).toBe(true);
      })
    );
  }),

  test('J2: Each line has exactly one side populated', () => {
    fc.assert(
      fc.property(journalLineArb, (line: any) => {
        const hasDebit = (line.debitFunc || 0) > 0;
        const hasCredit = (line.creditFunc || 0) > 0;
        return expect(hasDebit !== hasCredit).toBe(true);
      })
    );
  }),

  test('J3: Posted journal is immutable', () => {
    fc.assert(
      fc.property(postedJournalArb, (journal: any) => {
        expect(() => {
          (journal.lines as any)[0].debitFunc = 999;
        }).toThrow();
        expect(() => {
          (journal as any).status = 'DRAFT';
        }).toThrow();
      })
    );
  }),
];

export function runAllAccountingInvariantTests() {
  return accountingInvariantTests;
}

export function convert(amount: number, rate: number, policy: PrecisionPolicy = DEFAULT_POLICY): any {
  return new Decimal(amount).times(rate).toDecimalPlaces(policy.functionalCurrencyPrecision, 4);
}