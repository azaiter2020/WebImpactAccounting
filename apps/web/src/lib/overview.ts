/**
 * The overview screen's figures: headline numbers from the current period's
 * statements, where the period's expenses went, and how the period stands.
 * Pure helpers; the screen fetches the reports with lib/reports.ts.
 */
import type { ProfitAndLoss } from './reports';

/**
 * An amount shortened for a stat tile: 1,284 / 12.9K / 4.2M / 1.8B, negatives with
 * a minus sign. Under a thousand keeps up to two places; above, one significant
 * decimal, dropped when it is zero (12K, not 12.0K).
 */
export function compactAmount(amount: string | number): string {
  // A tile shows a few figures, so a JSON number is close enough here; the exact amount goes in its title.
  const value = Number(amount);
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const units: [number, string][] = [[1e3, 'K'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
  // The largest unit the amount reaches; then the next one up when rounding makes it 1000 (999,960 is 1M, not 1000K).
  let index = units.findLastIndex(([size]) => abs >= size);
  if (index >= 0) {
    let scaled = Math.round((abs / units[index]![0]) * 10) / 10;
    if (scaled >= 1000 && index < units.length - 1) {
      index += 1;
      scaled = Math.round((abs / units[index]![0]) * 10) / 10;
    }
    return `${sign}${scaled % 1 === 0 ? scaled.toFixed(0) : scaled.toFixed(1)}${units[index]![1]}`;
  }
  const rounded = Math.round(abs * 100) / 100;
  if (rounded === 0) return '0';
  return `${sign}${rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/**
 * The last day of the newest period before today, when no period covers today:
 * nothing dated today can be posted until the next year is added. Null while a
 * period covers today, and when no period has ended yet.
 */
export function calendarEnded(periods: { startDate: string; endDate: string }[], today: string): string | null {
  if (periods.some((p) => p.startDate <= today && today <= p.endDate)) return null;
  return periods.reduce<string | null>((last, p) => (p.endDate < today && (!last || p.endDate > last) ? p.endDate : last), null);
}

export type ExpenseShare = { key: string; label: string; amount: number; share: number };

/**
 * The period's expenses by P&L line, largest first, each with its share of the
 * total. Lines with nothing on them are left out; an empty list when there are
 * no expenses. Amounts are as the P&L reports them (expenses positive).
 */
export function expenseBreakdown(pnl: ProfitAndLoss): ExpenseShare[] {
  const lines: [keyof ProfitAndLoss, string][] = [
    ['costOfSales', 'Cost of sales'],
    ['administrativeExpenses', 'Administrative expenses'],
    ['distributionCosts', 'Distribution costs'],
    ['otherExpenses', 'Other expenses'],
    ['unclassifiedExpenses', 'Unclassified expenses'],
    ['financeCosts', 'Finance costs'],
    ['incomeTax', 'Income tax'],
  ];
  const amounts = lines
    .map(([key, label]) => ({ key: String(key), label, amount: Number((pnl[key] as { total: string } | undefined)?.total ?? 0) }))
    .filter((line) => Math.abs(line.amount) >= 0.005);
  const total = amounts.reduce((sum, line) => sum + Math.abs(line.amount), 0);
  if (total === 0) return [];
  return amounts
    .map((line) => ({ ...line, share: Math.abs(line.amount) / total }))
    .sort((a, b) => b.share - a.share);
}

/** Net profit as a share of revenue, as a percentage with one decimal; null without revenue. */
export function profitMargin(pnl: ProfitAndLoss): number | null {
  const revenue = Number(pnl.revenue.total);
  if (Math.abs(revenue) < 0.005) return null;
  return Math.round((Number(pnl.netProfit) / revenue) * 1000) / 10;
}

/** Whole days from today to the period's last day, counting today; 0 once it has ended. */
export function daysLeft(endDate: string, today: string): number {
  const end = Date.parse(`${endDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  return Math.max(0, Math.round((end - now) / 86_400_000) + 1);
}

/** The balance sheet's date for the overview: today, or the period's end once it is over. */
export function balanceSheetDate(period: { startDate: string; endDate: string }, today: string): string {
  if (today > period.endDate) return period.endDate;
  if (today < period.startDate) return period.startDate;
  return today;
}

/** The part of the day, for the greeting (local hour). */
export function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}
