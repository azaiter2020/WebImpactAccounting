import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { BudgetByPeriodOut, BudgetListOut, BudgetOut, BudgetProposalOut, BudgetRefused, BudgetVsActualOut } from './budget-schemas.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import type { Queryable } from '../../plugins/queryable.js';

/**
 * Budgets: one of the company's fiscal years, lines on revenue and expense accounts
 * for the whole year (no period) or for one period, prepared as a DRAFT and approved
 * by someone else; and the budget against actual as of a date.
 *
 * A line may budget its account for one department and/or cost centre. An
 * account's lines are all company-wide or all by the same kind of dimension
 * (department, centre, or both), so no two of its lines count the same entry;
 * a line's actual is what posted to the account tagged with its department
 * and centre.
 *
 * Actuals are posted journals (as the reports read them: a reversed journal stays
 * and its reversal offsets it) dated in the fiscal year up to the date, the
 * year-end close left out. Both sides read positive: revenue as credit less debit,
 * expenses as debit less credit.
 */

export const BUDGET_ACCOUNT_TYPES: readonly string[] = ['REVENUE', 'EXPENSE'];

export type BudgetLineInput = {
  accountId: string; periodId?: string | null | undefined; amount: number | string;
  departmentId?: string | null | undefined; costCenterId?: string | null | undefined;
};

/** Which kind of dimension a line budgets by: none, department, centre, or both. */
const shapeOf = (line: BudgetLineInput) => `${line.departmentId ? 'D' : ''}${line.costCenterId ? 'C' : ''}`;
/** The account and the dimensions a line budgets: lines with the same target must not overlap. */
const targetOf = (line: BudgetLineInput) => `${line.accountId}/${line.departmentId ?? '-'}/${line.costCenterId ?? '-'}`;

/**
 * Why the lines can't be a budget: an account (for the same department and centre) twice for a
 * period, or both for the year and for a period; or an account budgeted company-wide on one line
 * and by department or centre on another.
 */
export function budgetLinesProblem(lines: BudgetLineInput[]): RefusalBody | null {
  const seen = new Set<string>();
  const annual = new Set<string>();
  const periodic = new Set<string>();
  const shapes = new Map<string, string>();
  for (const [index, line] of lines.entries()) {
    const shape = shapes.get(line.accountId);
    if (shape !== undefined && shape !== shapeOf(line)) {
      return refusal('budget_line_dimensions_mixed', `Line ${index + 1}: the account is budgeted on other lines ${shape === '' ? 'for the whole company' : 'by another kind of dimension'}; budget it the same way on every line`, { line: index + 1 });
    }
    shapes.set(line.accountId, shapeOf(line));
    const key = `${targetOf(line)}/${line.periodId ?? 'year'}`;
    if (seen.has(key)) {
      return line.periodId
        ? refusal('budget_line_period_twice', `Line ${index + 1}: the account is already budgeted for that period`, { line: index + 1 })
        : refusal('budget_line_year_twice', `Line ${index + 1}: the account is already budgeted for the year`, { line: index + 1 });
    }
    seen.add(key);
    (line.periodId ? periodic : annual).add(targetOf(line));
  }
  for (const account of annual) {
    if (periodic.has(account)) return refusal('budget_year_and_periods', 'An account is budgeted either for the whole year or by period, not both');
  }
  return null;
}

export type BudgetLineRow = { accountId: string; periodId: string | null; amount: MoneyInput };
export type PeriodRow = { id: string; startDate: string };

/**
 * The budget up to a date: period lines of the periods started by then in full, and
 * year lines by the share of the year's periods started (none started: nothing).
 */
export function budgetToDate(lines: BudgetLineRow[], periods: PeriodRow[], asOf: string): Money {
  const started = new Set(periods.filter((p) => p.startDate <= asOf).map((p) => p.id));
  const yearShare = (amount: MoneyInput) => (periods.length === 0 ? Money.ZERO : Money.round(Money.div(Money.mul(amount, started.size), periods.length), 4));
  return Money.sum(lines.map((l) => (l.periodId === null
    ? yearShare(l.amount)
    : started.has(l.periodId) ? Money.of(l.amount) : Money.ZERO)));
}

/**
 * A target's budget for each period: its period lines as they are, and a year line spread
 * evenly over the year's periods to 4 places, the last period taking what rounding leaves
 * so the periods add up to the year.
 */
export function budgetByPeriod(lines: BudgetLineRow[], periods: PeriodRow[]): Money[] {
  return periods.map((p, index) => Money.sum(lines.map((l) => {
    if (l.periodId !== null) return l.periodId === p.id ? Money.of(l.amount) : Money.ZERO;
    const share = Money.round(Money.div(l.amount, periods.length), 4);
    return index === periods.length - 1 ? Money.sub(l.amount, Money.mul(share, periods.length - 1)) : share;
  })));
}

/** Better than budget: revenue above it, expenses below it (or on it). */
export function favourable(accountType: string, variance: MoneyInput): boolean {
  return accountType === 'REVENUE' ? !Money.isNegative(variance) : !Money.isPositive(variance);
}

/** An amount (another budget's, or a year's actual) to start a line from; periodNumber null for the whole year. */
export type ProposalSource = {
  accountId: string; periodNumber: number | null; amount: number | string;
  departmentId?: string | null | undefined; costCenterId?: string | null | undefined;
};

/**
 * Budget lines for a fiscal year, started from amounts of another budget or year: each
 * changed by the percentage and rounded to 2 places. An account (with its department
 * and centre) by period keeps its periods where the year has periods of the same numbers;
 * otherwise its amounts are added into one for the year (`folded`). Amounts that come
 * to nothing or less are left out (`skipped`, counting accounts), as are a by-period
 * account's empty periods.
 */
export function proposeBudgetLines(source: ProposalSource[], periods: Array<{ id: string; periodNumber: number }>, changePercent: MoneyInput = 0) {
  const factor = Money.div(Money.add(100, changePercent), 100);
  const periodOf = new Map(periods.map((p) => [p.periodNumber, p.id]));
  const groups = new Map<string, ProposalSource[]>();
  for (const line of source) groups.set(targetOf(line), [...(groups.get(targetOf(line)) ?? []), line]);
  const lines: Array<{ accountId: string; periodId: string | null; amount: string; departmentId: string | null; costCenterId: string | null }> = [];
  let folded = 0;
  let skipped = 0;
  for (const group of groups.values()) {
    const first = group[0]!;
    const make = (periodId: string | null, amount: Money) => ({
      accountId: first.accountId, periodId, amount: Money.toString(amount), departmentId: first.departmentId ?? null, costCenterId: first.costCenterId ?? null,
    });
    const scaled = (amount: MoneyInput) => Money.round(Money.mul(amount, factor), 2);
    const total = scaled(Money.sum(group.map((l) => l.amount)));
    if (!Money.isPositive(total)) { skipped++; continue; }
    const byPeriod = group.every((l) => l.periodNumber !== null);
    if (byPeriod && group.every((l) => periodOf.has(l.periodNumber!))) {
      const sums = new Map<number, Money>();
      for (const l of group) sums.set(l.periodNumber!, Money.add(sums.get(l.periodNumber!) ?? Money.ZERO, l.amount));
      const kept = [...sums.entries()].sort(([a], [b]) => a - b).map(([n, amount]) => make(periodOf.get(n)!, scaled(amount))).filter((l) => Money.isPositive(l.amount));
      if (kept.length > 0) { lines.push(...kept); continue; }
    }
    if (group.some((l) => l.periodNumber !== null)) folded++;
    lines.push(make(null, total));
  }
  return { lines, folded, skipped };
}

const dateSchema = isoDate;
const LinesSchema = z.array(z.object({
  accountId: z.string().uuid(),
  periodId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  costCenterId: z.string().uuid().nullable().optional(),
  amount: decimal('nonnegative'),
})).max(5000);

const BudgetSchema = z.object({
  name: z.string().trim().min(1).max(255),
  fiscalYearId: z.string().uuid(),
  version: z.string().trim().min(1).max(50).default('1'),
  lines: LinesSchema.default([]),
});

const ProposalQuery = z.object({
  fiscalYearId: z.string().uuid(),
  fromBudgetId: z.string().uuid().optional(),
  fromFiscalYearId: z.string().uuid().optional(),
  changePercent: z.string().regex(/^-?\d{1,4}(\.\d{1,2})?$/).refine((v) => Number(v) >= -100 && Number(v) <= 1000, 'Between -100 and 1000').default('0'),
  byPeriod: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
}).refine((q) => Boolean(q.fromBudgetId) !== Boolean(q.fromFiscalYearId), 'Start from either a budget or a fiscal year');

type EntityParams = { entityId: string };
type BudgetParams = { entityId: string; budgetId: string };

const userOf = (request: FastifyRequest) => (request as unknown as { tenantContext: { tenantId: string; userId: string } }).tenantContext;

async function fiscalYear(db: Queryable, entityId: string, id: string) {
  return (await db.query(
    `SELECT id, year, start_date::text AS start_date, end_date::text AS end_date FROM fiscal_calendar WHERE id = $1 AND legal_entity_id = $2`,
    [id, entityId]
  )).rows[0] as { id: string; year: number; start_date: string; end_date: string } | undefined;
}

/** Each account a revenue or expense account of the company, each period one of the fiscal year's. */
async function checkLines(db: Queryable, entityId: string, fiscalYearId: string, lines: BudgetLineInput[]): Promise<void> {
  const problem = budgetLinesProblem(lines);
  if (problem) throw new Refusal(400, problem);
  const accountIds = [...new Set(lines.map((l) => l.accountId))];
  const accounts = new Map((await db.query(
    `SELECT a.id, a.code, a.account_type FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE a.id = ANY($1::uuid[]) AND c.legal_entity_id = $2`,
    [accountIds, entityId]
  )).rows.map((r) => [r.id as string, r as { code: string; account_type: string }]));
  const periodIds = [...new Set(lines.flatMap((l) => (l.periodId ? [l.periodId] : [])))];
  const periods = new Set((await db.query(
    'SELECT id FROM period WHERE id = ANY($1::uuid[]) AND fiscal_calendar_id = $2', [periodIds, fiscalYearId]
  )).rows.map((r) => r.id as string));
  const owned = async (table: 'department' | 'cost_center', ids: Array<string | null | undefined>) => new Set((await db.query(
    `SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2`, [[...new Set(ids.filter(Boolean))], entityId]
  )).rows.map((r) => r.id as string));
  const departments = await owned('department', lines.map((l) => l.departmentId));
  const centres = await owned('cost_center', lines.map((l) => l.costCenterId));
  for (const [index, line] of lines.entries()) {
    if ((line.departmentId && !departments.has(line.departmentId)) || (line.costCenterId && !centres.has(line.costCenterId))) {
      throw new Refusal(400, refusal('budget_line_dimension_other', `Line ${index + 1}: the department or cost centre is not one of this company's`, { line: index + 1 }));
    }
    const account = accounts.get(line.accountId);
    if (!account) throw new Refusal(400, refusal('budget_line_account_other', `Line ${index + 1}: the account is not one of this company's`, { line: index + 1 }));
    if (!BUDGET_ACCOUNT_TYPES.includes(account.account_type)) {
      throw new Refusal(400, refusal('budget_line_account_type', `Line ${index + 1}: account ${account.code} is not a revenue or expense account`, { line: index + 1, account: account.code }));
    }
    if (line.periodId && !periods.has(line.periodId)) {
      throw new Refusal(400, refusal('budget_line_period_other', `Line ${index + 1}: the period is not one of the budget's fiscal year`, { line: index + 1 }));
    }
  }
}

async function insertLines(db: Queryable, budgetId: string, lines: BudgetLineInput[]) {
  for (const line of lines) {
    await db.query('INSERT INTO budget_line (budget_id, account_id, period_id, amount, department_id, cost_center_id) VALUES ($1, $2, $3, $4, $5, $6)',
      [budgetId, line.accountId, line.periodId ?? null, line.amount, line.departmentId ?? null, line.costCenterId ?? null]);
  }
}

const HEADER = `SELECT b.id, b.name, b.version, b.status, b.fiscal_year, b.fiscal_calendar_id, fc.name AS fiscal_year_name,
                       fc.start_date::text AS start_date, fc.end_date::text AS end_date,
                       b.created_by, b.created_at, b.last_edited_by, b.edited_by_all, b.last_edited_at, b.approved_by, b.approved_at,
                       (SELECT count(*)::int FROM budget_line l WHERE l.budget_id = b.id) AS line_count,
                       (SELECT COALESCE(SUM(l.amount), 0)::text FROM budget_line l JOIN account a ON a.id = l.account_id
                         WHERE l.budget_id = b.id AND a.account_type = 'REVENUE') AS revenue,
                       (SELECT COALESCE(SUM(l.amount), 0)::text FROM budget_line l JOIN account a ON a.id = l.account_id
                         WHERE l.budget_id = b.id AND a.account_type = 'EXPENSE') AS expenses
                FROM budget b LEFT JOIN fiscal_calendar fc ON fc.id = b.fiscal_calendar_id`;

const money = (m: MoneyInput) => Money.toString(m);

/** A row of HEADER. */
type HeaderRow = {
  id: string; name: string; version: number; status: string; fiscal_year: number; fiscal_calendar_id: string | null; fiscal_year_name: string | null;
  start_date: string | null; end_date: string | null; line_count: number; revenue: string; expenses: string;
  created_by: string; created_at: string; last_edited_by: string | null; edited_by_all: string[]; last_edited_at: string | null;
  approved_by: string | null; approved_at: string | null;
};

function header(row: HeaderRow) {
  return {
    id: row.id, name: row.name, version: row.version, status: row.status,
    fiscalYearId: row.fiscal_calendar_id, fiscalYear: row.fiscal_year, fiscalYearName: row.fiscal_year_name,
    startDate: row.start_date, endDate: row.end_date, lineCount: row.line_count,
    revenue: money(row.revenue), expenses: money(row.expenses),
    createdBy: row.created_by, createdAt: row.created_at, lastEditedBy: row.last_edited_by, editedByIds: row.edited_by_all, lastEditedAt: row.last_edited_at,
    approvedBy: row.approved_by, approvedAt: row.approved_at,
  };
}

/** A line's department and cost centre, each with its code and names (null when the line has none). */
type DimensionRow = {
  department_id?: string | null; department_code?: string | null; department_name?: string | null; department_name_ar?: string | null;
  cost_center_id?: string | null; cost_center_code?: string | null; cost_center_name?: string | null; cost_center_name_ar?: string | null;
};

function dimensionsOf(l: DimensionRow) {
  return {
    departmentId: l.department_id ?? null, departmentCode: l.department_code ?? null, departmentName: l.department_name ?? null, departmentNameAr: l.department_name_ar ?? null,
    costCenterId: l.cost_center_id ?? null, costCenterCode: l.cost_center_code ?? null, costCenterName: l.cost_center_name ?? null, costCenterNameAr: l.cost_center_name_ar ?? null,
  };
}

async function loadBudget(db: Queryable, entityId: string, budgetId: string) {
  const row = (await db.query(`${HEADER} WHERE b.id = $1 AND b.legal_entity_id = $2`, [budgetId, entityId])).rows[0];
  if (!row) return null;
  const lines = (await db.query(
    `SELECT l.id, l.account_id, a.code, a.name_en, a.name_ar, a.account_type, l.period_id, p.period_number, p.name AS period_name,
            l.amount::text AS amount, l.department_id, d.code AS department_code, d.name AS department_name, d.name_ar AS department_name_ar,
            l.cost_center_id, cc.code AS cost_center_code, cc.name AS cost_center_name, cc.name_ar AS cost_center_name_ar
     FROM budget_line l JOIN account a ON a.id = l.account_id LEFT JOIN period p ON p.id = l.period_id
     LEFT JOIN department d ON d.id = l.department_id LEFT JOIN cost_center cc ON cc.id = l.cost_center_id
     WHERE l.budget_id = $1 ORDER BY a.code, d.code NULLS FIRST, cc.code NULLS FIRST, p.period_number NULLS FIRST`,
    [budgetId]
  )).rows;
  return {
    ...header(row),
    lines: lines.map((l) => ({
      id: l.id, accountId: l.account_id, accountCode: l.code, accountName: l.name_en, accountNameAr: l.name_ar,
      accountType: l.account_type, periodId: l.period_id, periodNumber: l.period_number, periodName: l.period_name, amount: money(l.amount),
      ...dimensionsOf(l),
    })),
  };
}

/** The budget against posted actuals, per account, as of a date within (or after) its fiscal year. */
export async function budgetVsActual(db: Queryable, entityId: string, budgetId: string, asOfDate: string | null) {
  const budget = await loadBudget(db, entityId, budgetId);
  if (!budget) return null;
  if (!budget.fiscalYearId) throw new Refusal(422, refusal('budget_no_fiscal_year', 'This budget is not tied to a fiscal year; recreate it for one'));
  const endDate = budget.endDate!; // it has a fiscal year
  const asOf = !asOfDate || asOfDate > endDate ? endDate : asOfDate;
  const periods = (await db.query(
    'SELECT id, start_date::text AS start_date FROM period WHERE fiscal_calendar_id = $1 ORDER BY start_date', [budget.fiscalYearId]
  )).rows.map((p) => ({ id: p.id as string, startDate: p.start_date as string }));
  const accountIds = [...new Set(budget.lines.map((l) => l.accountId))];
  // Posted amounts by account, department and centre; each budget row takes those its dimensions match.
  const posted = (await db.query(
    `SELECT l.account_id, l.department_id, l.cost_center_id, SUM(l.debit_func - l.credit_func)::text AS net
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.source <> 'YEAR_END_CLOSE'
       AND h.accounting_date BETWEEN $2::date AND $3::date AND l.account_id = ANY($4::uuid[])
     GROUP BY l.account_id, l.department_id, l.cost_center_id`,
    [entityId, budget.startDate, asOf, accountIds]
  )).rows as Array<{ account_id: string; department_id: string | null; cost_center_id: string | null; net: string }>;
  const actualOf = (line: (typeof budget.lines)[number]) => Money.sum(posted
    .filter((p) => p.account_id === line.accountId
      && (!line.departmentId || p.department_id === line.departmentId)
      && (!line.costCenterId || p.cost_center_id === line.costCenterId))
    .map((p) => p.net));

  const byTarget = new Map<string, typeof budget.lines>();
  for (const line of budget.lines) byTarget.set(targetOf(line), [...(byTarget.get(targetOf(line)) ?? []), line]);
  const rows = [...byTarget.values()].map((lines) => {
    const first = lines[0]!;
    const net = actualOf(first);
    const actual = first.accountType === 'REVENUE' ? Money.neg(net) : net;
    const toDate = budgetToDate(lines.map((l) => ({ accountId: l.accountId, periodId: l.periodId, amount: l.amount })), periods, asOf);
    const variance = Money.sub(actual, toDate);
    return {
      accountId: first.accountId, accountCode: first.accountCode, accountName: first.accountName, accountNameAr: first.accountNameAr,
      accountType: first.accountType, ...dimensionsOf({
        department_id: first.departmentId, department_code: first.departmentCode, department_name: first.departmentName, department_name_ar: first.departmentNameAr,
        cost_center_id: first.costCenterId, cost_center_code: first.costCenterCode, cost_center_name: first.costCenterName, cost_center_name_ar: first.costCenterNameAr,
      }),
      budget: money(Money.sum(lines.map((l) => l.amount))), budgetToDate: money(toDate), actual: money(actual),
      variance: money(variance), favourable: favourable(first.accountType, variance),
    };
  });
  const total = (type: string, field: 'budget' | 'budgetToDate' | 'actual') =>
    money(Money.sum(rows.filter((r) => r.accountType === type).map((r) => r[field])));
  const summary = (type: string) => {
    const budgetToDate = total(type, 'budgetToDate');
    const actual = total(type, 'actual');
    return { budget: total(type, 'budget'), budgetToDate, actual, variance: money(Money.sub(actual, budgetToDate)) };
  };
  const revenue = summary('REVENUE');
  const expenses = summary('EXPENSE');
  return {
    budget: { id: budget.id, name: budget.name, version: budget.version, status: budget.status, fiscalYearName: budget.fiscalYearName },
    asOfDate: asOf,
    periodsStarted: periods.filter((p) => p.startDate <= asOf).length,
    periods: periods.length,
    lines: rows,
    revenue,
    expenses,
    result: {
      budget: money(Money.sub(revenue.budget, expenses.budget)),
      budgetToDate: money(Money.sub(revenue.budgetToDate, expenses.budgetToDate)),
      actual: money(Money.sub(revenue.actual, expenses.actual)),
      variance: money(Money.sub(revenue.variance, expenses.variance)),
    },
  };
}

/**
 * The budget against posted actuals period by period over its fiscal year: for each account
 * (and department and centre) and each period, the budget, the actual dated in the period
 * and the variance, with revenue, expense and result totals per period.
 */
export async function budgetVsActualByPeriod(db: Queryable, entityId: string, budgetId: string) {
  const budget = await loadBudget(db, entityId, budgetId);
  if (!budget) return null;
  if (!budget.fiscalYearId) throw new Refusal(422, refusal('budget_no_fiscal_year', 'This budget is not tied to a fiscal year; recreate it for one'));
  const periods = (await db.query(
    `SELECT id, period_number, name, start_date::text AS start_date, end_date::text AS end_date FROM period WHERE fiscal_calendar_id = $1 ORDER BY start_date`,
    [budget.fiscalYearId]
  )).rows as Array<{ id: string; period_number: number; name: string | null; start_date: string; end_date: string }>;
  const accountIds = [...new Set(budget.lines.map((l) => l.accountId))];
  // Posted amounts by account, department, centre and the period whose dates hold the entry.
  const posted = (await db.query(
    `SELECT l.account_id, l.department_id, l.cost_center_id, p.id AS period_id, SUM(l.debit_func - l.credit_func)::text AS net
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     JOIN period p ON p.fiscal_calendar_id = $4 AND h.accounting_date BETWEEN p.start_date AND p.end_date
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.source <> 'YEAR_END_CLOSE'
       AND h.accounting_date BETWEEN $2::date AND $3::date AND l.account_id = ANY($5::uuid[])
     GROUP BY l.account_id, l.department_id, l.cost_center_id, p.id`,
    [entityId, budget.startDate, budget.endDate, budget.fiscalYearId, accountIds]
  )).rows as Array<{ account_id: string; department_id: string | null; cost_center_id: string | null; period_id: string; net: string }>;
  const periodRows = periods.map((p) => ({ id: p.id, startDate: p.start_date }));

  const byTarget = new Map<string, typeof budget.lines>();
  for (const line of budget.lines) byTarget.set(targetOf(line), [...(byTarget.get(targetOf(line)) ?? []), line]);
  const rows = [...byTarget.values()].map((lines) => {
    const first = lines[0]!;
    const budgets = budgetByPeriod(lines.map((l) => ({ accountId: l.accountId, periodId: l.periodId, amount: l.amount })), periodRows);
    const cells = periods.map((p, index) => {
      const net = Money.sum(posted
        .filter((x) => x.period_id === p.id && x.account_id === first.accountId
          && (!first.departmentId || x.department_id === first.departmentId)
          && (!first.costCenterId || x.cost_center_id === first.costCenterId))
        .map((x) => x.net));
      const actual = first.accountType === 'REVENUE' ? Money.neg(net) : net;
      return { budget: budgets[index]!, actual, variance: Money.sub(actual, budgets[index]!) };
    });
    return { first, cells };
  });
  const cellOut = (c: { budget: MoneyInput; actual: MoneyInput; variance: MoneyInput }) => ({ budget: money(c.budget), actual: money(c.actual), variance: money(c.variance) });
  const totalOf = (type: string) => periods.map((_, index) => {
    const of = (field: 'budget' | 'actual') => Money.sum(rows.filter((r) => r.first.accountType === type).map((r) => r.cells[index]![field]));
    const budgetTotal = of('budget');
    const actual = of('actual');
    return { budget: budgetTotal, actual, variance: Money.sub(actual, budgetTotal) };
  });
  const revenue = totalOf('REVENUE');
  const expenses = totalOf('EXPENSE');
  return {
    budget: { id: budget.id, name: budget.name, version: budget.version, status: budget.status, fiscalYearName: budget.fiscalYearName },
    periods: periods.map((p) => ({ id: p.id, periodNumber: p.period_number, name: p.name, startDate: p.start_date, endDate: p.end_date })),
    lines: rows.map(({ first, cells }) => ({
      accountId: first.accountId, accountCode: first.accountCode, accountName: first.accountName, accountNameAr: first.accountNameAr,
      accountType: first.accountType, ...dimensionsOf({
        department_id: first.departmentId, department_code: first.departmentCode, department_name: first.departmentName, department_name_ar: first.departmentNameAr,
        cost_center_id: first.costCenterId, cost_center_code: first.costCenterCode, cost_center_name: first.costCenterName, cost_center_name_ar: first.costCenterNameAr,
      }),
      periods: cells.map(cellOut),
    })),
    revenue: revenue.map(cellOut),
    expenses: expenses.map(cellOut),
    result: revenue.map((r, index) => cellOut({
      budget: Money.sub(r.budget, expenses[index]!.budget), actual: Money.sub(r.actual, expenses[index]!.actual), variance: Money.sub(r.variance, expenses[index]!.variance),
    })),
  };
}

export async function budgetRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  const refusing = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      // Refusals answer 400, 403, 404, 409 or 422, all declared below.
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body);
      if ((error as { code?: string }).code === '23505') return reply.code(409).send(refusal('budget_name_used', 'A budget with that name and version already exists for the year'));
      throw error;
    }
  };

  fastify.get<{ Params: EntityParams }>(
    '/entities/:entityId/budgets',
    { schema: { response: { 200: BudgetListOut } }, preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request) => {
      const rows = (await pg.query(`${HEADER} WHERE b.legal_entity_id = $1 ORDER BY b.fiscal_year DESC, b.name, b.version`, [request.params.entityId])).rows;
      return { budgets: rows.map(header) };
    }
  );

  fastify.get<{ Params: BudgetParams }>(
    '/entities/:entityId/budgets/:budgetId',
    { schema: { response: { 200: BudgetOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request, reply) => {
      const budget = await loadBudget(pg, request.params.entityId, request.params.budgetId);
      return budget ?? reply.code(404).send(refusal('budget_not_found', 'Budget not found'));
    }
  );

  fastify.post<{ Params: EntityParams }>(
    '/entities/:entityId/budgets',
    { schema: { body: BudgetSchema, response: { 201: BudgetOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request, reply) => {
      const body = (request.body as z.output<typeof BudgetSchema>);
      const { entityId } = request.params;
      const { tenantId, userId } = userOf(request);
      return refusing(reply, async () => {
        const year = await fiscalYear(pg, entityId, body.fiscalYearId);
        if (!year) throw new Refusal(400, refusal('fiscal_year_other', "The fiscal year is not one of this company's"));
        await checkLines(pg, entityId, year.id, body.lines);
        const id = await fastify.pg.transaction(async (client: Queryable) => {
          const created = (await client.query(
            `INSERT INTO budget (tenant_id, legal_entity_id, name, fiscal_year, fiscal_calendar_id, version, status, is_active, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, 'DRAFT', true, $7) RETURNING id`,
            [tenantId, entityId, body.name, year.year, year.id, body.version, userId]
          )).rows[0].id as string;
          await insertLines(client, created, body.lines);
          return created;
        });
        reply.code(201).send(await loadBudget(pg, entityId, id));
      });
    }
  );

  // Replace a draft's lines; the editor then can't approve it either.
  const linesBody = z.object({ lines: LinesSchema });
  fastify.put<{ Params: BudgetParams }>(
    '/entities/:entityId/budgets/:budgetId/lines',
    { schema: { body: linesBody, response: { 200: BudgetOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request, reply) => {
      const { lines } = (request.body as z.output<typeof linesBody>);
      const { entityId, budgetId } = request.params;
      const { userId } = userOf(request);
      return refusing(reply, async () => {
        await fastify.pg.transaction(async (client: Queryable) => {
          const budget = (await client.query(
            'SELECT status, fiscal_calendar_id FROM budget WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [budgetId, entityId]
          )).rows[0];
          if (!budget) throw new Refusal(404, refusal('budget_not_found', 'Budget not found'));
          if (budget.status !== 'DRAFT') throw new Refusal(409, refusal('budget_approved_locked', 'An approved budget is not changed; prepare a new version'));
          if (!budget.fiscal_calendar_id) throw new Refusal(422, refusal('budget_no_fiscal_year', 'This budget is not tied to a fiscal year; recreate it for one'));
          await checkLines(client, entityId, budget.fiscal_calendar_id, lines);
          await client.query('DELETE FROM budget_line WHERE budget_id = $1', [budgetId]);
          await insertLines(client, budgetId, lines);
          await client.query('UPDATE budget SET last_edited_by = $2, last_edited_at = NOW(), updated_at = NOW() WHERE id = $1', [budgetId, userId]);
        });
        return loadBudget(pg, entityId, budgetId);
      });
    }
  );

  fastify.post<{ Params: BudgetParams }>(
    '/entities/:entityId/budgets/:budgetId/approve',
    { schema: { response: { 200: BudgetOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.approve')] },
    async (request, reply) => {
      const { entityId, budgetId } = request.params;
      const { userId } = userOf(request);
      return refusing(reply, async () => {
        await fastify.pg.transaction(async (client: Queryable) => {
          const budget = (await client.query(
            'SELECT status, created_by, last_edited_by, edited_by_all, (SELECT count(*)::int FROM budget_line WHERE budget_id = $1) AS lines FROM budget WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
            [budgetId, entityId]
          )).rows[0];
          if (!budget) throw new Refusal(404, refusal('budget_not_found', 'Budget not found'));
          if (budget.status !== 'DRAFT') throw new Refusal(409, refusal('budget_already_approved', 'The budget is already approved'));
          if (budget.lines === 0) throw new Refusal(422, refusal('budget_empty', 'A budget with no lines is not approved'));
          if (budget.created_by === userId || budget.last_edited_by === userId || budget.edited_by_all.includes(userId)) {
            throw new Refusal(403, refusal('sod_own_budget', 'You prepared or edited this budget, so someone else must approve it'));
          }
          await client.query(
            `UPDATE budget SET status = 'APPROVED', approved_by = $2, approved_at = NOW(), updated_at = NOW() WHERE id = $1`, [budgetId, userId]
          );
        });
        return loadBudget(pg, entityId, budgetId);
      });
    }
  );

  // Lines to start a budget from: another budget's, or a fiscal year's posted actuals; nothing is saved.
  fastify.get<{ Params: EntityParams }>(
    '/entities/:entityId/budget-proposal',
    { schema: { querystring: ProposalQuery, response: { 200: BudgetProposalOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request, reply) => {
      // Checked against ProposalQuery on the way in; read as it came out.
      const query = request.query as z.output<typeof ProposalQuery>;
      const { entityId } = request.params;
      return refusing(reply, async () => {
        const year = await fiscalYear(pg, entityId, query.fiscalYearId);
        if (!year) throw new Refusal(400, refusal('fiscal_year_other', "The fiscal year is not one of this company's"));
        const periods = (await pg.query('SELECT id, period_number FROM period WHERE fiscal_calendar_id = $1', [year.id]))
          .rows.map((p) => ({ id: p.id as string, periodNumber: p.period_number as number }));
        let source: ProposalSource[];
        if (query.fromBudgetId) {
          const from = await loadBudget(pg, entityId, query.fromBudgetId);
          if (!from) throw new Refusal(404, refusal('budget_not_found', 'Budget not found'));
          source = from.lines.map((l) => ({ accountId: l.accountId, periodNumber: l.periodNumber ?? null, amount: l.amount, departmentId: l.departmentId, costCenterId: l.costCenterId }));
        } else {
          const from = await fiscalYear(pg, entityId, query.fromFiscalYearId!);
          if (!from) throw new Refusal(400, refusal('fiscal_year_other', "The fiscal year is not one of this company's"));
          // Revenue and expense accounts still open for budgeting, each read positive as the comparison reads it.
          source = (await pg.query(
            `SELECT l.account_id, ${query.byPeriod ? 'p.period_number' : 'NULL::int AS period_number'},
                    SUM(CASE WHEN a.account_type = 'REVENUE' THEN l.credit_func - l.debit_func ELSE l.debit_func - l.credit_func END)::text AS amount
             FROM journal_line l JOIN journal_header h ON h.id = l.journal_id JOIN account a ON a.id = l.account_id
             LEFT JOIN period p ON p.id = h.period_id
             WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.source <> 'YEAR_END_CLOSE'
               AND h.accounting_date BETWEEN $2::date AND $3::date
               AND a.account_type IN ('REVENUE', 'EXPENSE') AND a.is_active
             GROUP BY l.account_id, a.code${query.byPeriod ? ', p.period_number' : ''}
             ORDER BY a.code${query.byPeriod ? ', p.period_number' : ''}`,
            [entityId, from.start_date, from.end_date]
          )).rows.map((r) => ({ accountId: r.account_id as string, periodNumber: (r.period_number as number | null) ?? null, amount: r.amount as string }));
        }
        return proposeBudgetLines(source, periods, query.changePercent);
      });
    }
  );

  const byPeriodQuery = z.object({ budgetId: z.string().uuid() });
  fastify.get<{ Params: EntityParams }>(
    '/entities/:entityId/budget-vs-actual/by-period',
    { schema: { querystring: byPeriodQuery, response: { 200: BudgetByPeriodOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request, reply) => {
      const query = parseRequest(byPeriodQuery, request.query ?? {}, 'query');
      return refusing(reply, async () => {
        const report = await budgetVsActualByPeriod(pg, request.params.entityId, query.budgetId);
        return report ?? reply.code(404).send(refusal('budget_not_found', 'Budget not found'));
      });
    }
  );

  const budgetVsActualQuery = z.object({ budgetId: z.string().uuid(), asOfDate: dateSchema.optional() });
  fastify.get<{ Params: EntityParams; Querystring: { budgetId?: string; asOfDate?: string } }>(
    '/entities/:entityId/budget-vs-actual',
    { schema: { querystring: budgetVsActualQuery, response: { 200: BudgetVsActualOut, ...BudgetRefused } }, preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request, reply) => {
      const query = parseRequest(budgetVsActualQuery, request.query ?? {}, 'query');
      return refusing(reply, async () => {
        const report = await budgetVsActual(pg, request.params.entityId, query.budgetId, query.asOfDate ?? null);
        return report ?? reply.code(404).send(refusal('budget_not_found', 'Budget not found'));
      });
    }
  );
}
