import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Decimal } from 'decimal.js';
import {
  DEFAULT_POLICY,
  balancedJournalArb,
  convert,
  hasOneSidedLines,
  isBalanced,
  journalLineArb,
  journalTotals,
} from './accounting-invariants.js';
import { createBalancedJournal } from './factories.js';
import { createUuid } from '@impact-erp/domain';

describe('accounting invariants', () => {
  it('J1: generated journals balance in functional currency', () => {
    fc.assert(fc.property(balancedJournalArb, (lines) => isBalanced(lines)));
  });

  it('J2: every generated line has exactly one positive side', () => {
    fc.assert(fc.property(balancedJournalArb, (lines) => hasOneSidedLines(lines)));
  });

  it('J1 detects imbalance beyond the tolerance, and only then', () => {
    const lines = [
      { accountId: 'a', debitFunc: '100.0000', creditFunc: '0' },
      { accountId: 'b', debitFunc: '0', creditFunc: '99.9999' },
    ];
    expect(isBalanced(lines)).toBe(true); // 0.0001 is within tolerance
    lines[1]!.creditFunc = '99.9998';
    expect(isBalanced(lines)).toBe(false);
  });

  it('J1: adding a line larger than the tolerance to a balanced journal unbalances it', () => {
    fc.assert(
      fc.property(balancedJournalArb, journalLineArb, (lines, extra) => {
        const amount = new Decimal(extra.debitFunc).plus(extra.creditFunc);
        fc.pre(amount.greaterThan(DEFAULT_POLICY.balancingTolerance));
        return !isBalanced([...lines, extra]);
      })
    );
  });

  it('J2 rejects two-sided, empty and negative lines', () => {
    expect(hasOneSidedLines([{ accountId: 'a', debitFunc: '1', creditFunc: '1' }])).toBe(false);
    expect(hasOneSidedLines([{ accountId: 'a', debitFunc: '0', creditFunc: '0' }])).toBe(false);
    expect(hasOneSidedLines([{ accountId: 'a', debitFunc: '-5', creditFunc: '0' }])).toBe(false);
  });

  it('totals are exact decimal sums (no float drift)', () => {
    const lines = Array.from({ length: 10 }, () => ({ accountId: 'a', debitFunc: '0.1', creditFunc: '0' }));
    expect(journalTotals(lines).debit.toString()).toBe('1');
  });
});

describe('convert', () => {
  it('rounds HALF_UP to functional precision', () => {
    expect(convert('1.00005', 1).toFixed()).toBe('1.0001');
    expect(convert('1.00004', 1).toFixed()).toBe('1');
    expect(convert('100', '89500').toFixed()).toBe('8950000');
    expect(convert('-1.00005', 1).toFixed()).toBe('-1.0001');
  });

  it('respects a custom policy', () => {
    const policy = { ...DEFAULT_POLICY, functionalCurrencyPrecision: 2, roundingMode: Decimal.ROUND_HALF_EVEN };
    expect(convert('2.345', 1, policy).toFixed()).toBe('2.34');
    expect(convert('2.355', 1, policy).toFixed()).toBe('2.36');
  });
});

describe('createBalancedJournal factory', () => {
  it('produces balanced, one-sided lines that belong to the header', () => {
    for (let i = 0; i < 50; i++) {
      const { header, lines } = createBalancedJournal(createUuid(), 2 + (i % 6));
      const asStrings = lines.map((l) => ({
        accountId: l.accountId,
        debitFunc: String(l.debitFunc),
        creditFunc: String(l.creditFunc),
      }));
      expect(isBalanced(asStrings)).toBe(true);
      expect(hasOneSidedLines(asStrings)).toBe(true);
      expect(lines.every((l) => l.journalId === header.id)).toBe(true);
    }
  });
});
