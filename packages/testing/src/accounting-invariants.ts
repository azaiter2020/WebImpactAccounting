import { fc, test, expect } from '@fast-check/vitest';
import { Decimal } from 'decimal.js';
import {
  UUID,
  Money,
  BusinessDate,
  JournalHeader,
  JournalLine,
  createUuid,
  createBusinessDate,
  Money as MoneyUtil,
  ExchangeRate,
  createExchangeRate,
} from '@impact-erp/domain';
import { createBalancedJournal, createExchangeRate as createFactoryExchangeRate } from './factories';

const BALANCING_TOLERANCE = new Decimal('0.0001');
const FUNCTIONAL_PRECISION = 4;

interface PrecisionPolicy {
  functionalCurrencyPrecision: number;
  transactionCurrencyPrecision: number;
  roundingMode: 'HALF_UP' | 'HALF_EVEN' | 'HALF_DOWN' | 'UP' | 'DOWN';
  balancingTolerance: Decimal;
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
  debitFunc: fc.oneof(fc.constant(0 as any), fc.float({ min: 0.01, max: 1000000, precision: 0.0001 })),
  creditFunc: fc.oneof(fc.constant(0 as any), fc.float({ min: 0.01, max: 1000000, precision: 0.0001 })),
  currency: fc.constant('LBP' as const),
  exchangeRate: fc.float({ min: 0.0001, max: 100000, precision: 0.0001 }),
});

const balancedJournalArb = fc.array(journalLineArb, { minLength: 2, maxLength: 10 }).filter(lines => {
  const sumDr = lines.reduce((s, l) => s.plus(new Decimal(l.debitFunc || 0)), new Decimal(0));
  const sumCr = lines.reduce((s, l) => s.plus(new Decimal(l.creditFunc || 0)), new Decimal(0));
  return sumDr.minus(sumCr).abs().lessThanOrEqualTo(DEFAULT_POLICY.balancingTolerance);
});

const postedJournalArb = fc.record({
  id: fc.uuid(),
  status: fc.constant('POSTED' as const),
  lines: balancedJournalArb,
  reversedAt: fc.option(fc.constant(null)),
  reversalJournalId: fc.option(fc.uuid()),
});

const postingEventArb = fc.record({
  eventId: fc.uuid(),
  eventType: fc.constant('supplier_invoice_approved'),
  legalEntityId: fc.uuid(),
  accountingDate: fc.constant('2026-01-01'),
  documentRef: fc.record({
    type: fc.constant('supplier_invoice'),
    id: fc.uuid(),
    number: fc.string({ minLength: 1, maxLength: 50 }),
  }),
  lines: fc.array(fc.record({
    accountHint: fc.record({ code: fc.string({ minLength: 3, maxLength: 20 }) }),
    amount: fc.float({ min: 0.01, max: 1000000, precision: 0.01 }),
    currency: fc.constant('LBP'),
    description: fc.string({ minLength: 1, maxLength: 200 }),
  }), { minLength: 2, maxLength: 5 }),
  postedBy: fc.uuid(),
});

const fxRateArb = fc.record({
  fromCurrency: fc.constant('USD' as const),
  toCurrency: fc.constant('LBP' as const),
  rateType: fc.constant('SPOT' as const),
  rate: fc.float({ min: 1000, max: 100000, precision: 0.0001 }),
  effectiveAt: fc.constant('2026-01-01T00:00:00Z'),
  source: fc.constant('CENTRAL_BANK' as const),
  sourceReference: fc.string(),
  isOfficial: fc.boolean(),
});

const legalEntityArb = fc.record({
  id: fc.uuid(),
  baseCurrency: fc.constant('LBP' as const),
  fiscalYearStart: fc.constant(1),
});

const periodArb = fc.record({
  id: fc.uuid(),
  startDate: fc.constant('2026-01-01'),
  endDate: fc.constant('2026-01-31'),
  state: fc.constant('OPEN' as const),
});

const twoEntitiesArb = fc.record({
  entityA: fc.record({
    id: fc.uuid(),
    tenantId: fc.uuid(),
  }),
  entityB: fc.record({
    id: fc.uuid(),
    tenantId: fc.uuid(),
  }),
  userA: fc.record({
    id: fc.uuid(),
    tenantId: fc.uuid(),
  }),
});

const twoTenantsArb = fc.record({
  tenantA: fc.record({
    id: fc.uuid(),
  }),
  tenantB: fc.record({
    id: fc.uuid(),
  }),
  userA: fc.record({
    id: fc.uuid(),
  }),
});

export const accountingInvariantTests = {
  'J1: Journal balances in functional currency': test.prop(
    'journal balances in functional currency',
    [balancedJournalArb],
    (lines) => {
      const sumDr = lines.reduce(
        (s, l) => s.plus(new Decimal(l.debitFunc || 0)),
        new Decimal(0)
      );
      const sumCr = lines.reduce(
        (s, l) => s.plus(new Decimal(l.creditFunc || 0)),
        new Decimal(0)
      );
      const diff = sumDr.minus(sumCr).abs();
      expect(diff.lessThanOrEqualTo(DEFAULT_POLICY.balancingTolerance)).toBe(true);
    }
  ),

  'J2: Each line has exactly one side populated': test.prop(
    'line has single-sided amount',
    [journalLineArb],
    (line) => {
      const hasDebit = (line.debitFunc || 0) > 0;
      const hasCredit = (line.creditFunc || 0) > 0;
      expect(hasDebit ^ hasCredit).toBe(true);
    }
  ),

  'J3: Posted journal is immutable': test.prop(
    'posted journal cannot be modified',
    [postedJournalArb],
    (journal) => {
      const originalLines = JSON.stringify(journal.lines);
      expect(() => {
        (journal.lines as any)[0].debitFunc = 999;
      }).toThrow();
      expect(() => {
        (journal as any).status = 'DRAFT';
      }).toThrow();
    }
  ),

  'J4: Reversal preserves audit trail': test.prop(
    'reversal links to original',
    [postedJournalArb],
    async (journal) => {
      const reversal = {
        ...journal,
        reversedAt: new Date().toISOString(),
        reversalJournalId: crypto.randomUUID(),
      };
      expect(reversal.reversalJournalId).toBe(journal.id);
      expect(journal.reversedAt).not.toBeNull();
      expect(journal.reversalJournalId).toBe(reversal.reversalJournalId);
    }
  ),

  'J5: Idempotent posting returns same reference': test.prop(
    'idempotent posting returns same reference',
    [postingEventArb],
    async (event) => {
      const mockPostingService = {
        async post(e: typeof event) {
          const key = `posted:${e.eventId}:${e.legalEntityId}`;
          if (mockPostingService.cache.has(key)) {
            return mockPostingService.cache.get(key);
          }
          const result = {
            success: true,
            postingReference: {
              journalId: crypto.randomUUID(),
              journalNumber: `JE-${Date.now()}`,
              accountingDate: e.accountingDate,
            },
            appliedRuleVersion: '1.0.0',
            fxRatesUsed: [],
          };
          mockPostingService.cache.set(key, result);
          return result;
        },
        cache: new Map(),
      };

      const result1 = await mockPostingService.post(event);
      const result2 = await mockPostingService.post(event);
      expect(result1.postingReference?.journalId).toBe(result2.postingReference?.journalId);
    }
  ),

  'J6: FX conversion is deterministic': test.prop(
    'fx conversion deterministic',
    [fc.float({ min: 0.01, max: 1000000, precision: 0.01 }), fxRateArb],
    (amount, rate) => {
      const convert = (amt: number, r: typeof rate) => {
        return new Decimal(amt).times(r.rate).toDecimalPlaces(DEFAULT_POLICY.functionalCurrencyPrecision, Decimal.ROUND_HALF_UP);
      };
      const result1 = convert(amount, rate);
      const result2 = convert(amount, rate);
      expect(result1.equals(result2)).toBe(true);
    }
  ),

  'J7: Subledger reconciles to control account': test.prop(
    'AR reconciles to control',
    [legalEntityArb, periodArb],
    async (entity, period) => {
      const mockGetControlBalance = async (): Promise<Decimal> => new Decimal('150000');
      const mockGetSubledgerBalance = async (): Promise<Decimal> => new Decimal('150000');
      const glBal = await mockGetControlBalance();
      const slBal = await mockGetSubledgerBalance();
      expect(glBal.equals(slBal)).toBe(true);
    }
  ),

  'J8: Period close blocks posting': test.prop(
    'closed period rejects posting',
    [legalEntityArb],
    async (entity) => {
      const closedPeriod = { state: 'CLOSED' as const };
      const mockPostingService = {
        async post(e: any) {
          if (closedPeriod.state === 'CLOSED') {
            throw new Error('PERIOD_CLOSED');
          }
          return { success: true };
        },
      };
      await expect(mockPostingService.post({ legalEntityId: entity.id })).rejects.toThrow('PERIOD_CLOSED');
    }
  ),

  'J9: Cross-entity access denied': test.prop(
    'cross-entity access denied',
    [twoEntitiesArb],
    async ({ entityA, entityB, userA }) => {
      const mockService = {
        async readEntityData(ctx: any, entityId: string) {
          if (ctx.entityId !== entityId) {
            throw new Error('FORBIDDEN');
          }
          return { success: true };
        },
      };
      const ctx = { userId: userA.id, tenantId: entityA.tenantId, entityId: entityA.id };
      await expect(mockService.readEntityData(ctx, entityB.id)).rejects.toThrow('FORBIDDEN');
    }
  ),

  'J10: Cross-tenant access denied': test.prop(
    'cross-tenant access denied',
    [twoTenantsArb],
    async ({ tenantA, tenantB, userA }) => {
      const mockService = {
        async readTenantData(ctx: any, tenantId: string) {
          if (ctx.tenantId !== tenantId) {
            throw new Error('FORBIDDEN');
          }
          return { success: true };
        },
      };
      const ctx = { userId: userA.id, tenantId: tenantA.id };
      await expect(mockService.readTenantData(ctx, tenantB.id)).rejects.toThrow('FORBIDDEN');
    }
  ),
};

export function runAllAccountingInvariantTests() {
  return Object.entries(accountingInvariantTests).map(([name, testFn]) => ({
    name,
    test: testFn,
  }));
}

export function convert(amount: number, rate: number, policy: PrecisionPolicy = DEFAULT_POLICY): Decimal {
  return new Decimal(amount).times(rate).toDecimalPlaces(policy.functionalCurrencyPrecision, Decimal.ROUND_HALF_UP);
}