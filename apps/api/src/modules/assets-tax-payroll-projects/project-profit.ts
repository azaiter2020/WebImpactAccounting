import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';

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

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');

const RowSchema = z.object({
  projectId: z.string(), code: z.string(), name: z.string(), nameAr: z.string().nullable(), status: z.string(),
  income: z.string(), costs: z.string(), profit: z.string(), budget: z.string(), costsToDate: z.string(), budgetLeft: z.string(),
});
const ProfitSchema = z.object({
  fromDate: z.string(), toDate: z.string(), currency: z.string(),
  projects: z.array(RowSchema),
  totals: z.object({ income: z.string(), costs: z.string(), profit: z.string() }),
});

export async function projectProfitRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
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
