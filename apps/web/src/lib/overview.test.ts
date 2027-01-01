import { describe, expect, it } from 'vitest';
import { balanceSheetDate, calendarEnded, compactAmount, daysLeft, expenseBreakdown, partOfDay, profitMargin } from './overview';
import type { ProfitAndLoss } from './reports';

const section = (total: number) => ({ accounts: [], total: total.toFixed(4) });
function pnl(totals: Partial<Record<string, number>>, netProfit = 0): ProfitAndLoss {
  const s = (key: string) => section(totals[key] ?? 0);
  return {
    fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'LBP',
    revenue: s('revenue'), costOfSales: s('costOfSales'), grossProfit: '0', otherIncome: s('otherIncome'),
    distributionCosts: s('distributionCosts'), administrativeExpenses: s('administrativeExpenses'), otherExpenses: s('otherExpenses'),
    unclassifiedExpenses: s('unclassifiedExpenses'), operatingProfit: '0', financeIncome: s('financeIncome'), financeCosts: s('financeCosts'),
    profitBeforeTax: '0', incomeTax: s('incomeTax'), netProfit: netProfit.toFixed(4),
    otherComprehensiveIncome: { notReclassified: section(0), mayBeReclassified: section(0), total: '0' }, totalComprehensiveIncome: netProfit.toFixed(4),
  };
}

describe('compactAmount', () => {
  it('shortens by thousands with one decimal, dropping .0', () => {
    expect(compactAmount(1284)).toBe('1.3K');
    expect(compactAmount(12_000)).toBe('12K');
    expect(compactAmount(4_215_000)).toBe('4.2M');
    expect(compactAmount(1_800_000_000)).toBe('1.8B');
    expect(compactAmount(-45_000_000)).toBe('-45M');
  });

  it('rolls over to the next unit rather than showing 1000K, and only then', () => {
    expect(compactAmount(999_960)).toBe('1M');
    expect(compactAmount(953_500_000)).toBe('953.5M');
    expect(compactAmount(999)).toBe('999');
  });

  it('keeps small amounts as they are', () => {
    expect(compactAmount(512.5)).toBe('512.5');
    expect(compactAmount(0)).toBe('0');
    expect(compactAmount(0.001)).toBe('0');
  });
});

describe('expenseBreakdown', () => {
  it('lists expense lines largest first with their share, leaving out empty lines', () => {
    const rows = expenseBreakdown(pnl({ costOfSales: 700, administrativeExpenses: 200, distributionCosts: 60, financeCosts: 40 }));
    expect(rows.map((r) => r.label)).toEqual(['Cost of sales', 'Administrative expenses', 'Distribution costs', 'Finance costs']);
    expect(rows[0]!.share).toBeCloseTo(0.7);
    expect(rows.reduce((sum, r) => sum + r.share, 0)).toBeCloseTo(1);
  });

  it('is empty without expenses', () => {
    expect(expenseBreakdown(pnl({ revenue: 100 }))).toEqual([]);
  });
});

describe('profit figures', () => {
  it('gives the margin on revenue, or null without revenue', () => {
    expect(profitMargin(pnl({ revenue: 1800 }, 846.5))).toBe(47);
    expect(profitMargin(pnl({}, -10))).toBeNull();
  });
});

describe('dates', () => {
  it('counts the days left in the period, today included', () => {
    expect(daysLeft('2026-12-31', '2026-12-10')).toBe(22);
    expect(daysLeft('2026-12-31', '2026-12-31')).toBe(1);
    expect(daysLeft('2026-12-31', '2027-01-05')).toBe(0);
  });

  it('keeps the balance sheet date inside the period', () => {
    const period = { startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(balanceSheetDate(period, '2026-12-10')).toBe('2026-12-10');
    expect(balanceSheetDate(period, '2027-01-05')).toBe('2026-12-31');
    expect(balanceSheetDate(period, '2026-11-20')).toBe('2026-12-01');
  });

  it('says when the calendar ran out before today', () => {
    const november = { startDate: '2026-11-01', endDate: '2026-11-30' };
    const december = { startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(calendarEnded([december, november], '2026-12-31')).toBeNull();
    expect(calendarEnded([december, november], '2027-01-01')).toBe('2026-12-31');
    expect(calendarEnded([december], '2026-11-30')).toBeNull();
    expect(calendarEnded([], '2027-01-01')).toBeNull();
  });

  it('greets by the hour', () => {
    expect(partOfDay(8)).toBe('morning');
    expect(partOfDay(14)).toBe('afternoon');
    expect(partOfDay(20)).toBe('evening');
  });
});
