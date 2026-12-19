import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';

/**
 * Budgets: one of the company's fiscal years, lines on revenue and expense accounts
 * for the whole year (no period) or for one period, prepared as a DRAFT and approved
 * by someone else; and the budget against actual as of a date.
 *
 * Actuals are posted journals (as the reports read them: a reversed journal stays
 * and its reversal offsets it) dated in the fiscal year up to the date, the
 * year-end close left out. Both sides read positive: revenue as credit less debit,
 * expenses as debit less credit.
 */

export const BUDGET_ACCOUNT_TYPES: readonly string[] = ['REVENUE', 'EXPENSE'];

export type BudgetLineInput = { accountId: string; periodId?: string | null | undefined; amount: number | string };

/** Why the lines can't be a budget: an account twice for a period, or both for the year and for a period. */
export function budgetLinesProblem(lines: BudgetLineInput[]): RefusalBody | null {
  const seen = new Set<string>();
  const annual = new Set<string>();
  const periodic = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const key = `${line.accountId}/${line.periodId ?? 'year'}`;
    if (seen.has(key)) {
      return line.periodId
        ? refusal('budget_line_period_twice', `Line ${index + 1}: the account is already budgeted for that period`, { line: index + 1 })
        : refusal('budget_line_year_twice', `Line ${index + 1}: the account is already budgeted for the year`, { line: index + 1 });
    }
    seen.add(key);
    (line.periodId ? periodic : annual).add(line.accountId);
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

/** Better than budget: revenue above it, expenses below it (or on it). */
export function favourable(accountType: string, variance: MoneyInput): boolean {
  return accountType === 'REVENUE' ? !Money.isNegative(variance) : !Money.isPositive(variance);
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LinesSchema = z.array(z.object({
  accountId: z.string().uuid(),
  periodId: z.string().uuid().nullable().optional(),
  amount: decimal('nonnegative'),
})).max(5000);

const BudgetSchema = z.object({
  name: z.string().trim().min(1).max(255),
  fiscalYearId: z.string().uuid(),
  version: z.string().trim().min(1).max(50).default('1'),
  lines: LinesSchema.default([]),
});

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };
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
  for (const [index, line] of lines.entries()) {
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
    await db.query('INSERT INTO budget_line (budget_id, account_id, period_id, amount) VALUES ($1, $2, $3, $4)',
      [budgetId, line.accountId, line.periodId ?? null, line.amount]);
  }
}

const HEADER = `SELECT b.id, b.name, b.version, b.status, b.fiscal_year, b.fiscal_calendar_id, fc.name AS fiscal_year_name,
                       fc.start_date::text AS start_date, fc.end_date::text AS end_date,
                       b.created_by, b.created_at, b.last_edited_by, b.last_edited_at, b.approved_by, b.approved_at,
                       (SELECT count(*)::int FROM budget_line l WHERE l.budget_id = b.id) AS line_count,
                       (SELECT COALESCE(SUM(l.amount), 0)::text FROM budget_line l JOIN account a ON a.id = l.account_id
                         WHERE l.budget_id = b.id AND a.account_type = 'REVENUE') AS revenue,
                       (SELECT COALESCE(SUM(l.amount), 0)::text FROM budget_line l JOIN account a ON a.id = l.account_id
                         WHERE l.budget_id = b.id AND a.account_type = 'EXPENSE') AS expenses
                FROM budget b LEFT JOIN fiscal_calendar fc ON fc.id = b.fiscal_calendar_id`;

const money = (m: MoneyInput) => Money.toString(m);

function header(row: any) {
  return {
    id: row.id, name: row.name, version: row.version, status: row.status,
    fiscalYearId: row.fiscal_calendar_id, fiscalYear: row.fiscal_year, fiscalYearName: row.fiscal_year_name,
    startDate: row.start_date, endDate: row.end_date, lineCount: row.line_count,
    revenue: money(row.revenue), expenses: money(row.expenses),
    createdBy: row.created_by, createdAt: row.created_at, lastEditedBy: row.last_edited_by, lastEditedAt: row.last_edited_at,
    approvedBy: row.approved_by, approvedAt: row.approved_at,
  };
}

async function loadBudget(db: Queryable, entityId: string, budgetId: string) {
  const row = (await db.query(`${HEADER} WHERE b.id = $1 AND b.legal_entity_id = $2`, [budgetId, entityId])).rows[0];
  if (!row) return null;
  const lines = (await db.query(
    `SELECT l.id, l.account_id, a.code, a.name_en, a.name_ar, a.account_type, l.period_id, p.period_number, p.name AS period_name,
            l.amount::text AS amount
     FROM budget_line l JOIN account a ON a.id = l.account_id LEFT JOIN period p ON p.id = l.period_id
     WHERE l.budget_id = $1 ORDER BY a.code, p.period_number NULLS FIRST`,
    [budgetId]
  )).rows;
  return {
    ...header(row),
    lines: lines.map((l) => ({
      id: l.id, accountId: l.account_id, accountCode: l.code, accountName: l.name_en, accountNameAr: l.name_ar,
      accountType: l.account_type, periodId: l.period_id, periodNumber: l.period_number, periodName: l.period_name, amount: money(l.amount),
    })),
  };
}

/** The budget against posted actuals, per account, as of a date within (or after) its fiscal year. */
export async function budgetVsActual(db: Queryable, entityId: string, budgetId: string, asOfDate: string | null) {
  const budget = await loadBudget(db, entityId, budgetId);
  if (!budget) return null;
  if (!budget.fiscalYearId) throw new Refusal(422, refusal('budget_no_fiscal_year', 'This budget is not tied to a fiscal year; recreate it for one'));
  const asOf = !asOfDate || asOfDate > budget.endDate ? budget.endDate : asOfDate;
  const periods = (await db.query(
    'SELECT id, start_date::text AS start_date FROM period WHERE fiscal_calendar_id = $1 ORDER BY start_date', [budget.fiscalYearId]
  )).rows.map((p) => ({ id: p.id as string, startDate: p.start_date as string }));
  const accountIds = [...new Set(budget.lines.map((l) => l.accountId))];
  const actuals = new Map((await db.query(
    `SELECT l.account_id, SUM(l.debit_func - l.credit_func)::text AS net
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.source <> 'YEAR_END_CLOSE'
       AND h.accounting_date BETWEEN $2::date AND $3::date AND l.account_id = ANY($4::uuid[])
     GROUP BY l.account_id`,
    [entityId, budget.startDate, asOf, accountIds]
  )).rows.map((r) => [r.account_id as string, r.net as string]));

  const byAccount = new Map<string, typeof budget.lines>();
  for (const line of budget.lines) byAccount.set(line.accountId, [...(byAccount.get(line.accountId) ?? []), line]);
  const rows = [...byAccount.values()].map((lines) => {
    const first = lines[0]!;
    const net = Money.orZero(actuals.get(first.accountId));
    const actual = first.accountType === 'REVENUE' ? Money.neg(net) : net;
    const toDate = budgetToDate(lines.map((l) => ({ accountId: l.accountId, periodId: l.periodId, amount: l.amount })), periods, asOf);
    const variance = Money.sub(actual, toDate);
    return {
      accountId: first.accountId, accountCode: first.accountCode, accountName: first.accountName, accountNameAr: first.accountNameAr,
      accountType: first.accountType,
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

export async function budgetRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  const refusing = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      if ((error as { code?: string }).code === '23505') return reply.code(409).send(refusal('budget_name_used', 'A budget with that name and version already exists for the year'));
      throw error;
    }
  };

  fastify.get<{ Params: EntityParams }>(
    '/entities/:entityId/budgets',
    { preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request) => {
      const rows = (await pg.query(`${HEADER} WHERE b.legal_entity_id = $1 ORDER BY b.fiscal_year DESC, b.name, b.version`, [request.params.entityId])).rows;
      return { budgets: rows.map(header) };
    }
  );

  fastify.get<{ Params: BudgetParams }>(
    '/entities/:entityId/budgets/:budgetId',
    { preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request, reply) => {
      const budget = await loadBudget(pg, request.params.entityId, request.params.budgetId);
      return budget ?? reply.code(404).send(refusal('budget_not_found', 'Budget not found'));
    }
  );

  fastify.post<{ Params: EntityParams }>(
    '/entities/:entityId/budgets',
    { preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request, reply) => {
      const body = parseRequest(BudgetSchema, request.body);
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
  fastify.put<{ Params: BudgetParams }>(
    '/entities/:entityId/budgets/:budgetId/lines',
    { preHandler: [requireEntityContext, requirePermission('budget.manage')] },
    async (request, reply) => {
      const { lines } = parseRequest(z.object({ lines: LinesSchema }), request.body);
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
    { preHandler: [requireEntityContext, requirePermission('budget.approve')] },
    async (request, reply) => {
      const { entityId, budgetId } = request.params;
      const { userId } = userOf(request);
      return refusing(reply, async () => {
        await fastify.pg.transaction(async (client: Queryable) => {
          const budget = (await client.query(
            'SELECT status, created_by, last_edited_by, (SELECT count(*)::int FROM budget_line WHERE budget_id = $1) AS lines FROM budget WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
            [budgetId, entityId]
          )).rows[0];
          if (!budget) throw new Refusal(404, refusal('budget_not_found', 'Budget not found'));
          if (budget.status !== 'DRAFT') throw new Refusal(409, refusal('budget_already_approved', 'The budget is already approved'));
          if (budget.lines === 0) throw new Refusal(422, refusal('budget_empty', 'A budget with no lines is not approved'));
          if (budget.created_by === userId || budget.last_edited_by === userId) {
            throw new Refusal(403, refusal('sod_own_budget', 'You prepared or last edited this budget, so someone else must approve it'));
          }
          await client.query(
            `UPDATE budget SET status = 'APPROVED', approved_by = $2, approved_at = NOW(), updated_at = NOW() WHERE id = $1`, [budgetId, userId]
          );
        });
        return loadBudget(pg, entityId, budgetId);
      });
    }
  );

  fastify.get<{ Params: EntityParams; Querystring: { budgetId?: string; asOfDate?: string } }>(
    '/entities/:entityId/budget-vs-actual',
    { preHandler: [requireEntityContext, requirePermission('budget.read')] },
    async (request, reply) => {
      const query = parseRequest(z.object({ budgetId: z.string().uuid(), asOfDate: dateSchema.optional() }), request.query ?? {}, 'query');
      return refusing(reply, async () => {
        const report = await budgetVsActual(pg, request.params.entityId, query.budgetId, query.asOfDate ?? null);
        return report ?? reply.code(404).send(refusal('budget_not_found', 'Budget not found'));
      });
    }
  );
}
