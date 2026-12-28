import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Each project's profit for a window of dates, from the ledger, in the
 * company's currency: what posted journals tagged with the project took to
 * income accounts and to expense accounts in the window, and the difference.
 * Invoices, credit notes, imports and manual journals all count, since each
 * carries its line's project onto the journal line.
 *
 * Beside it, the project's budget and what is left of it after every cost
 * posted up to the window's last day (from the project's start, not only the
 * window). The management cost records on the project (project_cost) do not
 * post, so they are not counted here.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type ProjectProfitRow = {
  projectId: string; code: string; name: string; nameAr: string | null; status: string;
  income: string; costs: string; profit: string;
  budget: string; costsToDate: string; budgetLeft: string;
};
export type ProjectProfit = {
  fromDate: string; toDate: string; currency: string;
  projects: ProjectProfitRow[];
  totals: { income: string; costs: string; profit: string };
};

type Row = {
  id: string; code: string; name: string; name_ar: string | null; status: string; budget: string;
  income: string; costs: string; costs_to_date: string;
};

export async function buildProjectProfit(db: Queryable, entityId: string, fromDate: string, toDate: string): Promise<Omit<ProjectProfit, 'currency'>> {
  // $2 is the first day, $3 the last. Only posted journals count.
  const rows = (await db.query(
    `SELECT p.id, p.code, p.name, p.name_ar, p.status, COALESCE(p.budget_amount, 0)::text AS budget,
            COALESCE(SUM(CASE WHEN m.account_type = 'REVENUE' AND m.accounting_date >= $2::date THEN m.credit - m.debit END), 0)::text AS income,
            COALESCE(SUM(CASE WHEN m.account_type = 'EXPENSE' AND m.accounting_date >= $2::date THEN m.debit - m.credit END), 0)::text AS costs,
            COALESCE(SUM(CASE WHEN m.account_type = 'EXPENSE' THEN m.debit - m.credit END), 0)::text AS costs_to_date
       FROM project p
       LEFT JOIN (
         SELECT jl.project_id, a.account_type, jh.accounting_date, jl.debit_func AS debit, jl.credit_func AS credit
           FROM journal_line jl
           JOIN journal_header jh ON jh.id = jl.journal_id
           JOIN account a ON a.id = jl.account_id
          WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
            AND jl.project_id IS NOT NULL AND a.account_type IN ('REVENUE', 'EXPENSE')
       ) m ON m.project_id = p.id
      WHERE p.legal_entity_id = $1
      GROUP BY p.id
      ORDER BY p.status, p.code`,
    [entityId, fromDate, toDate]
  )).rows as Row[];

  let income = Money.ZERO;
  let costs = Money.ZERO;
  const projects = rows.map((r): ProjectProfitRow => {
    income = Money.add(income, r.income);
    costs = Money.add(costs, r.costs);
    return {
      projectId: r.id, code: r.code, name: r.name, nameAr: r.name_ar, status: r.status,
      income: Money.toString(r.income), costs: Money.toString(r.costs), profit: Money.toString(Money.sub(r.income, r.costs)),
      budget: Money.toString(r.budget), costsToDate: Money.toString(r.costs_to_date), budgetLeft: Money.toString(Money.sub(r.budget, r.costs_to_date)),
    };
  });
  return {
    fromDate, toDate, projects,
    totals: { income: Money.toString(income), costs: Money.toString(costs), profit: Money.toString(Money.sub(income, costs)) },
  };
}

/** The most lines one project's drill-down returns; the count says how many there are. */
export const PROJECT_LINES_MAX = 1000;

export type ProjectLine = {
  journalId: string; journalNumber: string; source: string; accountingDate: string; lineNumber: number;
  accountCode: string; accountNameEn: string; accountNameAr: string | null; accountType: 'REVENUE' | 'EXPENSE';
  description: string | null; debit: string; credit: string;
};

type LineRow = {
  journal_id: string; journal_number: string; source: string; accounting_date: string; line_number: number;
  code: string; name_en: string; name_ar: string | null; account_type: 'REVENUE' | 'EXPENSE'; description: string | null; debit: string; credit: string;
};

/** The posted income and expense lines tagged with the project in the window: what its profit is made of. */
export async function projectLines(db: Queryable, entityId: string, projectId: string, fromDate: string, toDate: string) {
  const where = `FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
      WHERE jh.legal_entity_id = $1 AND jl.project_id = $2 AND jh.posted_at IS NOT NULL
        AND jh.accounting_date BETWEEN $3::date AND $4::date AND a.account_type IN ('REVENUE', 'EXPENSE')`;
  const params = [entityId, projectId, fromDate, toDate];
  const count = (await db.query(`SELECT count(*)::int AS n ${where}`, params)).rows[0] as { n: number };
  const rows = (await db.query(
    `SELECT jh.id AS journal_id, jh.journal_number, jh.source, jh.accounting_date::text AS accounting_date, jl.line_number,
            a.code, a.name_en, a.name_ar, a.account_type, COALESCE(jl.description, jh.description) AS description,
            jl.debit_func::text AS debit, jl.credit_func::text AS credit
       ${where}
      ORDER BY jh.accounting_date, jh.journal_number, jl.line_number
      LIMIT ${PROJECT_LINES_MAX}`,
    params
  )).rows as LineRow[];
  return {
    count: count.n,
    lines: rows.map((r): ProjectLine => ({
      journalId: r.journal_id, journalNumber: r.journal_number, source: r.source, accountingDate: r.accounting_date,
      lineNumber: r.line_number, accountCode: r.code, accountNameEn: r.name_en, accountNameAr: r.name_ar ?? null,
      accountType: r.account_type, description: r.description ?? null,
      debit: Money.toString(r.debit), credit: Money.toString(r.credit),
    })),
  };
}

const dateSchema = isoDate;

const RowSchema = z.object({
  projectId: z.string(), code: z.string(), name: z.string(), nameAr: z.string().nullable(), status: z.string(),
  income: z.string(), costs: z.string(), profit: z.string(), budget: z.string(), costsToDate: z.string(), budgetLeft: z.string(),
});
const ProfitSchema = z.object({
  fromDate: z.string(), toDate: z.string(), currency: z.string(),
  projects: z.array(RowSchema),
  totals: z.object({ income: z.string(), costs: z.string(), profit: z.string() }),
});

const LinesSchema = z.object({
  fromDate: z.string(), toDate: z.string(), currency: z.string(),
  project: z.object({ projectId: z.string(), code: z.string(), name: z.string(), nameAr: z.string().nullable() }),
  count: z.number().int(), max: z.number().int(),
  lines: z.array(z.object({
    journalId: z.string(), journalNumber: z.string(), source: z.string(), accountingDate: z.string(), lineNumber: z.number().int(),
    accountCode: z.string(), accountNameEn: z.string(), accountNameAr: z.string().nullable(), accountType: z.enum(['REVENUE', 'EXPENSE']),
    description: z.string().nullable(), debit: z.string(), credit: z.string(),
  })),
});

export async function projectProfitRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // What one project's profit is made of: its posted income and expense lines in the window.
  fastify.get('/entities/:entityId/project-profit/:projectId/lines', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), projectId: z.string().uuid() }),
      querystring: z.object({ fromDate: dateSchema, toDate: dateSchema }),
      response: { 200: LinesSchema, 400: RefusalSchema, 404: RefusalSchema },
      tags: ['Projects'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('projects.project.read')],
  }, async (request, reply) => {
    const { entityId, projectId } = request.params;
    const { fromDate, toDate } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const project = (await fastify.pg.query('SELECT id, code, name, name_ar FROM project WHERE id = $1 AND legal_entity_id = $2', [projectId, entityId])).rows[0];
    if (!project) return reply.code(404).send(refusal('project_not_found', 'Project not found'));
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({
      fromDate, toDate, currency, max: PROJECT_LINES_MAX,
      project: { projectId: project.id, code: project.code, name: project.name, nameAr: project.name_ar ?? null },
      ...(await projectLines(fastify.pg, entityId, projectId, fromDate, toDate)),
    });
  });

  fastify.get('/entities/:entityId/project-profit', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({ fromDate: dateSchema, toDate: dateSchema }),
      response: { 200: ProfitSchema, 400: RefusalSchema },
      tags: ['Projects'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('projects.project.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fromDate, toDate } = request.query;
    if (fromDate > toDate) return reply.code(400).send(refusal('dates_reversed', 'The end date must not be before the start date'));
    const currency = String((await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0].base_currency).trim();
    return reply.send({ ...(await buildProjectProfit(fastify.pg, entityId, fromDate, toDate)), currency });
  });
}
