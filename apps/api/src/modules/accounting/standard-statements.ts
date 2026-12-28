import type { FastifyInstance } from 'fastify';
import { refusal, type Refusal } from '../../utils/refusal.js';
import { dimensionFilter, dimensionFilterProblem, hasDimensionFilter, type DimensionFilter } from './dimension-filter.js';
import { resolveAsOf, resolveStatementWindow } from './report-windows.js';
import {
  addComparativeColumn, balanceSheetBody, cashFlowBody, changesInEquityBody, comparisonDate, comparisonWindow,
  markProfitAndLossFavourable, profitAndLossBody, totalsVariance, type Comparison, type Query, type Variance,
} from './statements.js';

// The fixed (IAS 1) statements: what a report runs on (prepareStandard) and
// the report built from that (buildStandard). The report routes, saved runs
// and their reproduction share them, so a run reproduces exactly.

export const STANDARD_STATEMENTS = {
  'balance-sheet': 'BALANCE_SHEET',
  'profit-and-loss': 'PROFIT_AND_LOSS',
  'cash-flow': 'CASH_FLOW',
  'changes-in-equity': 'CHANGES_IN_EQUITY',
} as const;
export type StandardStatement = (typeof STANDARD_STATEMENTS)[keyof typeof STANDARD_STATEMENTS];

const NAMES: Record<StandardStatement, string> = {
  BALANCE_SHEET: 'balance sheet',
  PROFIT_AND_LOSS: 'profit and loss statement',
  CASH_FLOW: 'cash flow statement',
  CHANGES_IN_EQUITY: 'statement of changes in equity',
};

export type StatementWindow = { fromDate?: string; toDate: string };
export interface StandardOptions {
  periodId?: string; accountingDate?: string; yearToDate?: boolean; fromDate?: string; toDate?: string;
  currency?: string; compareTo?: Comparison;
  branchId?: string; departmentId?: string; costCenterId?: string; profitCenterId?: string; projectId?: string;
}
export interface PreparedStandard {
  baseCurrency: string;
  /** The balance sheet's date (toDate), or a flow statement's window. */
  window: StatementWindow;
  comparison: StatementWindow | null;
  /** The P&L only: the dimensions its lines are narrowed to. */
  dimensions?: DimensionFilter;
}

/**
 * The dates a fixed statement runs on: the balance sheet as of a date (the
 * given date, the period's end, or today), a flow statement over a window;
 * and the comparison's date or window for compareTo.
 */
export async function prepareStandard(
  fastify: FastifyInstance, entityId: string, statement: StandardStatement, o: StandardOptions
): Promise<PreparedStandard | Refusal> {
  const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
  const baseCurrency = entity.rows[0].base_currency as string;
  if (o.currency && o.currency !== baseCurrency) {
    return refusal('statement_functional_currency', `The ${NAMES[statement]} is only available in the entity's functional currency (${baseCurrency})`, { currency: baseCurrency });
  }
  const q: Query = (sql, params) => fastify.pg.query(sql, params);

  // A branch, department or centre narrows the P&L; the other statements need the whole ledger to hold together.
  const dimensions = dimensionFilter(o);
  if (hasDimensionFilter(dimensions)) {
    if (statement !== 'PROFIT_AND_LOSS') return refusal('statement_whole_company', `The ${NAMES[statement]} covers the whole company: only the profit and loss statement and the trial balance can be narrowed to a branch, department, cost centre or profit centre`);
    const problem = await dimensionFilterProblem(fastify.pg, entityId, dimensions);
    if (problem) return problem;
  }
  const tagged = hasDimensionFilter(dimensions) ? { dimensions } : {};

  if (statement === 'BALANCE_SHEET') {
    if (o.yearToDate || o.fromDate || o.toDate) return refusal('balance_sheet_as_of', 'The balance sheet reports as of a date: pass periodId or accountingDate');
    const resolved = await resolveAsOf(fastify, entityId, o.periodId, o.accountingDate);
    if ('error' in resolved) return resolved;
    if (!o.compareTo) return { baseCurrency, window: { toDate: resolved.asOf }, comparison: null };
    const other = await comparisonDate(q, entityId, resolved.asOf, o.compareTo);
    if ('error' in other) return other;
    return { baseCurrency, window: { toDate: resolved.asOf }, comparison: { toDate: other.date } };
  }

  const window = await resolveStatementWindow(fastify, entityId, o);
  if ('error' in window) return window;
  if (!o.compareTo) return { baseCurrency, window, comparison: null, ...tagged };
  const other = await comparisonWindow(q, entityId, window.fromDate, window.toDate, o.compareTo);
  if ('error' in other) return other;
  return { baseCurrency, window, comparison: other, ...tagged };
}

/**
 * A fixed statement's report: the statement in the entity's currency and,
 * with a comparison, the comparison and variance columns, the comparative
 * statement and the totals' variances (on the P&L, marked favourable or not).
 */
export async function buildStandard(fastify: FastifyInstance, entityId: string, statement: StandardStatement, p: PreparedStandard) {
  const q: Query = (sql, params) => fastify.pg.query(sql, params);
  const build = (w: StatementWindow): Promise<object> =>
    statement === 'BALANCE_SHEET' ? balanceSheetBody(q, entityId, w.toDate)
    : statement === 'PROFIT_AND_LOSS' ? profitAndLossBody(q, entityId, w.fromDate!, w.toDate, p.dimensions)
    : statement === 'CASH_FLOW' ? cashFlowBody(q, entityId, w.fromDate!, w.toDate)
    : changesInEquityBody(q, entityId, w.fromDate!, w.toDate);

  const body = await build(p.window);
  if (!p.comparison) return { ...body, currency: p.baseCurrency };
  const comparative = await build(p.comparison);
  const merged = addComparativeColumn(body, comparative);
  const variance = totalsVariance(body, comparative);
  const marked: { body: object; variance: Record<string, Variance> } = statement === 'PROFIT_AND_LOSS'
    ? markProfitAndLossFavourable(merged, variance)
    : { body: merged, variance };
  return {
    ...marked.body,
    currency: p.baseCurrency,
    comparative: { ...comparative, currency: p.baseCurrency },
    variance: marked.variance,
  };
}
