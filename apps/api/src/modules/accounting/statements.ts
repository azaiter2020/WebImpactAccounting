import type { QueryResult } from 'pg';
import { Money } from '@impact-erp/domain';
import { refusal, type Refusal } from '../../utils/refusal.js';
import { buildBalanceSheet, type ClassifiedSection, type StatementGroup } from './balance-sheet.js';
import { buildCashFlow, type CashFlowLine } from './cash-flow.js';
import { buildChangesInEquity, type EquityMovements } from './changes-in-equity.js';
import { buildProfitAndLoss, type ProfitAndLossSection } from './profit-and-loss.js';
import { dimensionConditions, type DimensionFilter } from './dimension-filter.js';
import { YEAR_END_CLOSE_SOURCE } from './year-end-close.js';

/** Runs a query: fastify.pg or a transaction client. */
export type Query = (sql: string, params: unknown[]) => Promise<QueryResult>;

const n = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);
/** A zero amount as the statements write it. */
export const ZERO = n(0);

// ==================== STATEMENTS ====================
// Each returns the statement's response body (amounts as exact decimal strings) for a
// window or a date, so a route can build it twice: for the report and for
// its comparison.

/** The P&L over a window, amounts as Money (profitAndLossBody gives the response body). */
export async function profitAndLossOf(q: Query, entityId: string, fromDate: string, toDate: string, dimensions?: DimensionFilter) {
  const params: unknown[] = [entityId, fromDate, toDate];
  const tagged = dimensionConditions(dimensions, params);
  // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
  const result = await q(
    `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.pl_classification,
            a.oci_classification, SUM(jl.debit_func)::text AS debit, SUM(jl.credit_func)::text AS credit
     FROM journal_line jl
     JOIN journal_header jh ON jh.id = jl.journal_id
     JOIN account a ON a.id = jl.account_id
     WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL
       AND jh.accounting_date BETWEEN $2::date AND $3::date${tagged}
       AND (
         a.account_type IN ('REVENUE', 'EXPENSE')
         -- OCI: an OCI reserve's movements from journals that touch something
         -- outside equity (an equity-only journal is a transfer, not OCI).
         OR (a.oci_classification IS NOT NULL AND EXISTS (
           SELECT 1 FROM journal_line ol JOIN account oa ON oa.id = ol.account_id
           WHERE ol.journal_id = jh.id AND oa.account_type <> 'EQUITY'))
       )
       -- The closing journal moves the year's profit to retained earnings; it is not income or expense.
       AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
     GROUP BY a.id, a.code, a.name_en, a.account_type, a.pl_classification, a.oci_classification
     ORDER BY a.code`,
    params
  );
  return buildProfitAndLoss(result.rows);
}

export async function profitAndLossBody(q: Query, entityId: string, fromDate: string, toDate: string, dimensions?: DimensionFilter) {
  const pl = await profitAndLossOf(q, entityId, fromDate, toDate, dimensions);
  const section = (sec: ProfitAndLossSection) => ({
    accounts: sec.accounts.map((l) => ({ ...l, amount: n(l.amount) })),
    total: n(sec.total),
  });
  return {
    fromDate,
    toDate,
    revenue: section(pl.revenue),
    costOfSales: section(pl.costOfSales),
    grossProfit: n(pl.grossProfit),
    otherIncome: section(pl.otherIncome),
    distributionCosts: section(pl.distributionCosts),
    administrativeExpenses: section(pl.administrativeExpenses),
    otherExpenses: section(pl.otherExpenses),
    unclassifiedExpenses: section(pl.unclassifiedExpenses),
    operatingProfit: n(pl.operatingProfit),
    financeIncome: section(pl.financeIncome),
    financeCosts: section(pl.financeCosts),
    profitBeforeTax: n(pl.profitBeforeTax),
    incomeTax: section(pl.incomeTax),
    netProfit: n(pl.netProfit),
    otherComprehensiveIncome: {
      notReclassified: section(pl.otherComprehensiveIncome.notReclassified),
      mayBeReclassified: section(pl.otherComprehensiveIncome.mayBeReclassified),
      total: n(pl.otherComprehensiveIncome.total),
    },
    totalComprehensiveIncome: n(pl.totalComprehensiveIncome),
  };
}

export async function cashFlowBody(q: Query, entityId: string, fromDate: string, toDate: string) {
  // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
  const result = await q(
    `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.cash_flow_classification,
            COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date < $2::date), 0)::text AS before_debit,
            COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date < $2::date), 0)::text AS before_credit,
            COALESCE(SUM(jl.debit_func) FILTER (WHERE jh.accounting_date >= $2::date), 0)::text AS period_debit,
            COALESCE(SUM(jl.credit_func) FILTER (WHERE jh.accounting_date >= $2::date), 0)::text AS period_credit
     FROM journal_line jl
     JOIN journal_header jh ON jh.id = jl.journal_id
     JOIN account a ON a.id = jl.account_id
     WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
       -- A closing journal has no cash effect: leaving it out keeps net profit
       -- the year's profit rather than zero.
       AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
     GROUP BY a.id, a.code, a.name_en, a.account_type, a.cash_flow_classification
     ORDER BY a.code`,
    [entityId, fromDate, toDate]
  );

  const cf = buildCashFlow(result.rows);
  const lines = (l: CashFlowLine[]) => l.map((x) => ({ ...x, amount: n(x.amount) }));
  return {
    fromDate,
    toDate,
    method: 'INDIRECT' as const,
    operating: {
      netProfit: n(cf.operating.netProfit),
      reclassified: lines(cf.operating.reclassified),
      changes: lines(cf.operating.changes),
      total: n(cf.operating.total),
    },
    investing: { accounts: lines(cf.investing.accounts), total: n(cf.investing.total) },
    financing: { accounts: lines(cf.financing.accounts), total: n(cf.financing.total) },
    unclassified: { accounts: lines(cf.unclassified.accounts), total: n(cf.unclassified.total) },
    netChange: n(cf.netChange),
    openingCash: n(cf.openingCash),
    closingCash: n(cf.closingCash),
    difference: n(cf.difference),
    balanced: cf.balanced,
  };
}

export async function changesInEquityBody(q: Query, entityId: string, fromDate: string, toDate: string) {
  // Posted journals (posted_at stays set on a REVERSED one; its reversal
  // offsets it). A journal made only of equity lines, or a year-end close,
  // moves amounts between equity components: a transfer.
  const result = await q(
    `WITH j AS (
       SELECT jh.id, jh.accounting_date,
              bool_and(a.account_type = 'EQUITY') OR bool_or(jh.source = '${YEAR_END_CLOSE_SOURCE}') AS transfer
       FROM journal_header jh
       JOIN journal_line jl ON jl.journal_id = jh.id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
       GROUP BY jh.id, jh.accounting_date
     )
     SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, a.account_type, a.oci_classification,
            COALESCE(SUM(jl.credit_func - jl.debit_func) FILTER (WHERE j.accounting_date < $2::date), 0)::text AS before_net,
            COALESCE(SUM(jl.credit_func) FILTER (WHERE j.accounting_date >= $2::date AND NOT j.transfer), 0)::text AS increases,
            COALESCE(SUM(jl.debit_func) FILTER (WHERE j.accounting_date >= $2::date AND NOT j.transfer), 0)::text AS decreases,
            COALESCE(SUM(jl.credit_func - jl.debit_func) FILTER (WHERE j.accounting_date >= $2::date AND j.transfer), 0)::text AS transfer_net
     FROM j
     JOIN journal_line jl ON jl.journal_id = j.id
     JOIN account a ON a.id = jl.account_id
     WHERE a.account_type IN ('EQUITY', 'REVENUE', 'EXPENSE')
     GROUP BY a.id, a.code, a.name_en, a.account_type, a.oci_classification
     ORDER BY a.code`,
    [entityId, fromDate, toDate]
  );

  const soce = buildChangesInEquity(result.rows);
  const movements = (m: EquityMovements) => ({
    opening: n(m.opening),
    profit: n(m.profit),
    otherComprehensiveIncome: n(m.otherComprehensiveIncome),
    comprehensiveIncome: n(m.comprehensiveIncome),
    contributions: n(m.contributions),
    distributions: n(m.distributions),
    transfers: n(m.transfers),
    closing: n(m.closing),
  });
  return {
    fromDate,
    toDate,
    components: soce.components.map((c) => ({ accountId: c.accountId, accountCode: c.accountCode, name: c.name, ...movements(c) })),
    total: movements(soce.total),
  };
}

/** The balance sheet at a date, amounts as Money (balanceSheetBody gives the response body). */
export async function balanceSheetOf(q: Query, entityId: string, asOf: string) {
  // Every journal that reached the ledger: posted_at is set on POSTED journals
  // and stays set when a journal is later REVERSED (its reversal offsets it).
  const result = await q(
    `SELECT a.code AS account_code, a.name_en AS account_name, a.account_type, a.balance_sheet_classification,
            SUM(jl.debit_func)::text AS debit, SUM(jl.credit_func)::text AS credit
     FROM journal_line jl
     JOIN journal_header jh ON jh.id = jl.journal_id
     JOIN account a ON a.id = jl.account_id
     WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
     GROUP BY a.id, a.code, a.name_en, a.account_type, a.balance_sheet_classification
     ORDER BY a.code`,
    [entityId, asOf]
  );
  return buildBalanceSheet(result.rows);
}

export async function balanceSheetBody(q: Query, entityId: string, asOf: string) {
  const sheet = await balanceSheetOf(q, entityId, asOf);
  const lines = (l: Array<{ accountCode: string; accountName: string; amount: Money }>) =>
    l.map((x) => ({ ...x, amount: n(x.amount) }));
  const group = (g: StatementGroup) => ({ accounts: lines(g.accounts), total: n(g.total) });
  const section = (c: ClassifiedSection) => ({
    current: group(c.current),
    nonCurrent: group(c.nonCurrent),
    unclassified: group(c.unclassified),
    total: n(c.total),
  });
  return {
    reportDate: asOf,
    assets: section(sheet.assets),
    liabilities: section(sheet.liabilities),
    equity: {
      accounts: lines(sheet.equity.accounts),
      currentEarnings: n(sheet.equity.currentEarnings),
      total: n(sheet.equity.total),
    },
    totalLiabilitiesAndEquity: n(sheet.totalLiabilitiesAndEquity),
    difference: n(sheet.difference),
    balanced: sheet.balanced,
  };
}

// ==================== COMPARISON ====================

export const FLOW_COMPARISONS = ['PREVIOUS_PERIOD', 'PREVIOUS_YEAR'] as const;
export const POINT_COMPARISONS = ['PREVIOUS_PERIOD', 'PREVIOUS_YEAR', 'PREVIOUS_YEAR_END'] as const;
export type Comparison = (typeof POINT_COMPARISONS)[number];

const day = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The day before a date. */
export function dayBefore(date: string): string {
  const d = day(date);
  d.setUTCDate(d.getUTCDate() - 1);
  return iso(d);
}

/** The same day a year earlier; 29 February becomes 28 February. */
export function yearBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${String(y - 1).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

/**
 * The comparison window of a flow statement (P&L, cash flow, changes in
 * equity). PREVIOUS_YEAR: the same dates a year earlier. PREVIOUS_PERIOD:
 * the fiscal period before, when the report covers exactly one fiscal period.
 */
export async function comparisonWindow(
  q: Query, entityId: string, fromDate: string, toDate: string, compareTo: Comparison
): Promise<{ fromDate: string; toDate: string } | Refusal> {
  if (compareTo === 'PREVIOUS_YEAR') {
    // A window ending on a month end ends on that month's end a year earlier
    // (28 Feb 2029 compares with 29 Feb 2028).
    const prevTo = yearBefore(toDate);
    const endsMonth = new Date(day(toDate).getTime() + 86_400_000).getUTCDate() === 1;
    const monthEnd = iso(new Date(Date.UTC(Number(prevTo.slice(0, 4)), Number(prevTo.slice(5, 7)), 0)));
    return { fromDate: yearBefore(fromDate), toDate: endsMonth ? monthEnd : prevTo };
  }
  if (compareTo !== 'PREVIOUS_PERIOD') return refusal('comparison_balance_sheet_only', `${compareTo} only applies to the balance sheet; use PREVIOUS_YEAR or PREVIOUS_PERIOD`);
  const exact = await q(
    `SELECT 1 FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
     WHERE fc.legal_entity_id = $1 AND p.start_date = $2::date AND p.end_date = $3::date`,
    [entityId, fromDate, toDate]
  );
  if (exact.rows.length === 0) {
    return refusal('comparison_not_whole_period',
      `PREVIOUS_PERIOD compares a whole fiscal period, and ${fromDate} to ${toDate} is not one; use PREVIOUS_YEAR`, { from: fromDate, to: toDate });
  }
  const previous = await q(
    `SELECT p.start_date::text AS start_date, p.end_date::text AS end_date
     FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
     WHERE fc.legal_entity_id = $1 AND p.end_date = $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [entityId, dayBefore(fromDate)]
  );
  if (previous.rows.length === 0) return refusal('comparison_no_period_before', `No fiscal period ends on ${dayBefore(fromDate)}, the day before this one starts`, { day: dayBefore(fromDate) });
  return { fromDate: previous.rows[0].start_date, toDate: previous.rows[0].end_date };
}

/**
 * The comparison date of the balance sheet. PREVIOUS_YEAR: the same date a
 * year earlier. PREVIOUS_PERIOD: the end of the fiscal period before the one
 * containing the date. PREVIOUS_YEAR_END: the end of the fiscal year before
 * the one containing the date (the usual comparison of an interim report).
 */
export async function comparisonDate(
  q: Query, entityId: string, asOf: string, compareTo: Comparison
): Promise<{ date: string } | Refusal> {
  if (compareTo === 'PREVIOUS_YEAR') return { date: yearBefore(asOf) };
  if (compareTo === 'PREVIOUS_YEAR_END') {
    const year = await q(
      `SELECT start_date::text AS start_date FROM fiscal_calendar
       WHERE legal_entity_id = $1 AND $2::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1`,
      [entityId, asOf]
    );
    if (year.rows.length === 0) return refusal('comparison_no_year', `No fiscal year covers ${asOf}, so there is no previous year end`, { day: asOf });
    return { date: dayBefore(year.rows[0].start_date) };
  }
  const period = await q(
    `SELECT p.start_date::text AS start_date
     FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
     WHERE fc.legal_entity_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date
     ORDER BY p.start_date DESC LIMIT 1`,
    [entityId, asOf]
  );
  if (period.rows.length === 0) return refusal('comparison_no_period', `No fiscal period covers ${asOf}, so there is no previous period`, { day: asOf });
  return { date: dayBefore(period.rows[0].start_date) };
}

export interface Variance {
  /** current - comparative */
  amount: string;
  /** The change as a percentage of the comparative's size (2 decimals); null when the comparative is zero. */
  percent: number | null;
  /** P&L only: whether the change raises profit; null when there is no change. */
  favourable?: boolean | null;
}

/** current - comparative, and that as a percentage of |comparative|: positive is an increase. */
export function varianceOf(current: string | number, comparative: string | number): Variance {
  const amount = Money.sub(current, comparative);
  const base = Money.abs(comparative);
  return {
    amount: n(amount),
    percent: Money.isZero(base) ? null : Money.toNumber(Money.div(Money.mul(amount, 100), base), 2),
  };
}

type Line = {
  accountId?: string | null; accountCode: string; amount: string;
  comparativeAmount?: string; variance?: string; variancePercent?: number | null;
};
const isLine = (x: unknown): x is Line => !!x && typeof x === 'object' && 'accountCode' in x && 'amount' in x;

/** A component of the statement of changes in equity: a name and its movements, no single amount. */
type Component = { accountId: string | null; accountCode: string | null; name: string } & Record<string, unknown>;
const isComponent = (x: unknown): x is Component => !!x && typeof x === 'object' && 'name' in x && 'closing' in x && !('amount' in x);
const COMPONENT_LABELS = ['accountId', 'accountCode', 'name'];

/**
 * Adds the comparison and variance columns to a statement body: every account
 * line gets comparativeAmount (zero when the account had no amount then),
 * variance and variancePercent, and accounts that appear only in the
 * comparison get a line with a zero amount, so both columns list the same
 * accounts. A component of the statement of changes in equity gets
 * comparative (its movements in the comparison, zero when it had none) and
 * variance (one per movement), components only in the comparison included.
 * Totals and subtotals come from the comparative statement itself (and their
 * variances from totalsVariance). Lists of lines are matched by path, so both
 * bodies must be the same statement.
 */
export function addComparativeColumn<T>(current: T, comparative: T): T {
  return merge(current, comparative) as T;
}

function merge(cur: unknown, prev: unknown): unknown {
  if (Array.isArray(cur) && Array.isArray(prev)) {
    if ([...cur, ...prev].some(isComponent)) return mergeComponents(cur as Component[], prev as Component[]);
    if (![...cur, ...prev].some(isLine)) return cur;
    const key = (l: Line) => l.accountId ?? l.accountCode;
    const before = new Map((prev as Line[]).map((l) => [key(l), l]));
    const now = new Set((cur as Line[]).map(key));
    const withColumns = (l: Line, amount: string, comparativeAmount: string): Line => {
      const v = varianceOf(amount, comparativeAmount);
      return { ...l, amount, comparativeAmount, variance: v.amount, variancePercent: v.percent };
    };
    const lines = [
      ...(cur as Line[]).map((l) => withColumns(l, l.amount, before.get(key(l))?.amount ?? ZERO)),
      ...(prev as Line[]).filter((l) => !now.has(key(l))).map((l) => withColumns(l, ZERO, l.amount)),
    ];
    return lines.sort((a, b) => (a.accountCode < b.accountCode ? -1 : a.accountCode > b.accountCode ? 1 : 0));
  }
  if (cur && prev && typeof cur === 'object' && typeof prev === 'object' && !Array.isArray(cur)) {
    return Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, merge(v, (prev as Record<string, unknown>)[k])]));
  }
  return cur;
}

function mergeComponents(cur: Component[], prev: Component[]): Component[] {
  const key = (c: Component) => c.accountId ?? c.name;
  const movements = (c: Component) =>
    Object.fromEntries(Object.entries(c).filter(([k, v]) => !COMPONENT_LABELS.includes(k) && typeof v === 'string')) as Record<string, string>;
  const zeroed = (m: Record<string, string>) => Object.fromEntries(Object.keys(m).map((k) => [k, ZERO])) as Record<string, string>;
  const before = new Map(prev.map((c) => [key(c), c]));
  const now = new Set(cur.map(key));
  const withColumns = (c: Component, current: Record<string, string>, comparative: Record<string, string>) => ({
    ...c,
    ...current,
    comparative,
    variance: Object.fromEntries(Object.keys(current).map((k) => [k, varianceOf(current[k] ?? ZERO, comparative[k] ?? ZERO)])),
  });
  const shape = cur[0] ?? prev[0];
  const empty = shape ? zeroed(movements(shape)) : {};
  return [
    ...cur.map((c) => {
      const p = before.get(key(c));
      return withColumns(c, movements(c), p ? movements(p) : empty);
    }),
    // Components only in the comparison (an account emptied since), in their order.
    ...prev.filter((c) => !now.has(key(c))).map((c) => withColumns(c, empty, movements(c))),
  ];
}

/** P&L sections whose amounts are expenses: an increase lowers profit. */
const PL_EXPENSE_SECTIONS = ['costOfSales', 'distributionCosts', 'administrativeExpenses', 'otherExpenses', 'unclassifiedExpenses', 'financeCosts', 'incomeTax'];

const favourable = (variance: string, expense: boolean): boolean | null =>
  Money.isZero(variance) ? null : expense ? Money.isNegative(variance) : Money.isPositive(variance);

/**
 * Marks each P&L variance favourable or not, by its effect on profit: more
 * income, profit or OCI is favourable, more of an expense section is not.
 * Lines get varianceFavourable; totals get favourable in the variance record.
 */
export function markProfitAndLossFavourable<T extends object>(merged: T, variance: Record<string, Variance>): { body: T; variance: Record<string, Variance> } {
  const isExpense = (path: string) => PL_EXPENSE_SECTIONS.includes(path.split('.')[0] ?? '');
  const body = Object.fromEntries(
    Object.entries(merged).map(([k, v]) => {
      const section = v as { accounts?: Line[] };
      if (!section || typeof section !== 'object' || Array.isArray(section)) return [k, v];
      const mark = (s: { accounts?: Line[] }) =>
        Array.isArray(s.accounts)
          ? { ...s, accounts: s.accounts.map((l) => ({ ...l, varianceFavourable: favourable(l.variance ?? '0', isExpense(k)) })) }
          : s;
      // OCI nests its two sections one level down.
      const nested = Object.fromEntries(Object.entries(mark(section)).map(([nk, nv]) =>
        [nk, nv && typeof nv === 'object' && !Array.isArray(nv) ? mark(nv as { accounts?: Line[] }) : nv]));
      return [k, nested];
    })
  ) as T;
  const marked = Object.fromEntries(
    Object.entries(variance).map(([path, v]) => [path, { ...v, favourable: favourable(v.amount, isExpense(path)) }])
  );
  return { body, variance: marked };
}

/**
 * The variance of every total and subtotal of a statement (every amount
 * outside the account lines), keyed by its path: "netProfit",
 * "revenue.total", "assets.current.total", "total.closing"...
 */
/** An amount in a statement body: an exact decimal string (dates, codes and names are not). */
const isAmount = (x: unknown): x is string => typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x);

export function totalsVariance(current: unknown, comparative: unknown): Record<string, Variance> {
  const out: Record<string, Variance> = {};
  const walk = (cur: unknown, prev: unknown, path: string) => {
    if (isAmount(cur) && isAmount(prev)) {
      out[path] = varianceOf(cur, prev);
    } else if (cur && prev && typeof cur === 'object' && typeof prev === 'object' && !Array.isArray(cur) && !Array.isArray(prev)) {
      for (const [k, v] of Object.entries(cur)) walk(v, (prev as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
    }
  };
  walk(current, comparative, '');
  return out;
}
