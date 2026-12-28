import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { QueryResult } from 'pg';
import { z } from 'zod';
import { defaultFiscalYearEnd, fiscalYearDatesProblem, isIsoDate, monthlyPeriods } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { constraintRefusal } from './calendar-conflicts.js';
import { RefusalSchema, refusal, refusalOf, type Refusal as RefusalBody } from '../../utils/refusal.js';

/** The fiscal year dates problem (domain words) with its code. */
function datesRefusal(problem: string): RefusalBody {
  const months = /at most (\d+) months/.exec(problem);
  return months ? refusal('fiscal_year_too_long', problem, { months: Number(months[1]) }) : refusal('dates_reversed', problem);
}
import { PERIOD_GROUP, PERIOD_SELECT, PeriodSchema, toPeriod } from './periods.js';

/**
 * Fiscal years (table fiscal_calendar) of a legal entity.
 *
 * Creating one generates its periods: one per month from its start (MONTHLY,
 * the default), or none (NONE) to add them one by one with
 * POST /entities/:entityId/periods. New periods are FUTURE; open them with
 * POST /periods/:id/open. An entity's fiscal years may not overlap, and a
 * fiscal year is at most 13 months long (so at most 13 monthly periods).
 * A fiscal year can be deleted only while none of its periods has been opened
 * and no journal is dated in it.
 *
 * Locking a fiscal year (§7.4) locks all its periods at once, or none: every
 * period must be closed (or already locked), every earlier period of the entity
 * locked, no reopen request pending, and the year-end close done (revenue and
 * expense accounts at zero for the year), since a locked year can no longer be
 * closed to retained earnings.
 */

const dateSchema = z.string().refine(isIsoDate, 'Invalid date (expected YYYY-MM-DD)');

const EntityParamsSchema = z.object({ entityId: z.string().uuid() });
const FiscalYearParamsSchema = z.object({ entityId: z.string().uuid(), fiscalYearId: z.string().uuid() });

const CreateFiscalYearSchema = z.object({
  year: z.number().int().min(1900).max(2999),
  name: z.string().trim().min(1).max(100).optional(),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  periods: z.enum(['MONTHLY', 'NONE']).default('MONTHLY'),
});

const FiscalYearSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  year: z.number(),
  startDate: z.string(),
  endDate: z.string(),
  isActive: z.boolean(),
  periodCount: z.number(),
  periodStates: z.record(z.string(), z.number()),
});
const FiscalYearDetailSchema = FiscalYearSchema.extend({ periods: z.array(PeriodSchema) });
/** A refused lock names what stands in the way. */
const LockRefusalSchema = RefusalSchema.extend({
  notClosedPeriods: z.array(z.string()).optional(),
  unlockedEarlierPeriods: z.array(z.string()).optional(),
  reopenRequestIds: z.array(z.string()).optional(),
  unclosedAccounts: z.number().optional(),
});

const YEAR_SELECT = `
  SELECT fc.id, fc.name, fc.year, fc.start_date, fc.end_date, fc.is_active,
    (SELECT count(*)::int FROM period WHERE fiscal_calendar_id = fc.id) AS period_count,
    COALESCE((SELECT jsonb_object_agg(state, n) FROM (
      SELECT state, count(*)::int AS n FROM period WHERE fiscal_calendar_id = fc.id GROUP BY state) s), '{}') AS period_states
  FROM fiscal_calendar fc`;

type FiscalYearRow = {
  id: string; name: string; year: number; start_date: string; end_date: string; is_active: boolean;
  period_count: number; period_states: Record<string, number>;
};
type Queryable = { query: (text: string, params?: unknown[]) => Promise<QueryResult> };

function toFiscalYear(row: FiscalYearRow): z.infer<typeof FiscalYearSchema> {
  return {
    id: row.id,
    name: row.name,
    year: row.year,
    startDate: row.start_date,
    endDate: row.end_date,
    isActive: row.is_active,
    periodCount: row.period_count,
    periodStates: row.period_states,
  };
}

async function loadFiscalYear(db: Queryable, entityId: string, id: string): Promise<z.infer<typeof FiscalYearDetailSchema> | null> {
  const year = await db.query(`${YEAR_SELECT} WHERE fc.id = $1 AND fc.legal_entity_id = $2`, [id, entityId]);
  if (year.rows.length === 0) return null;
  const periods = await db.query(`${PERIOD_SELECT} WHERE p.fiscal_calendar_id = $1 ${PERIOD_GROUP} ORDER BY p.start_date`, [id]);
  return { ...toFiscalYear(year.rows[0]), periods: periods.rows.map(toPeriod) };
}

/** Registered by organizationRoutes (its hook authenticates and sets the tenant). */
export async function fiscalYearRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/entities/:entityId/fiscal-years', {
    schema: {
      params: EntityParamsSchema,
      response: { 200: z.object({ fiscalYears: z.array(FiscalYearSchema) }) },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request) => {
    const result = await fastify.pg.query(
      `${YEAR_SELECT} WHERE fc.legal_entity_id = $1 ORDER BY fc.start_date DESC`,
      [request.params.entityId]
    );
    return { fiscalYears: result.rows.map(toFiscalYear) };
  });

  fastify.get('/entities/:entityId/fiscal-years/:fiscalYearId', {
    schema: {
      params: FiscalYearParamsSchema,
      response: { 200: FiscalYearDetailSchema, 404: RefusalSchema },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request, reply) => {
    const year = await loadFiscalYear(fastify.pg, request.params.entityId, request.params.fiscalYearId);
    if (!year) return reply.code(404).send(refusal('fiscal_year_not_found', 'Fiscal year not found'));
    return year;
  });

  fastify.post('/entities/:entityId/fiscal-years', {
    schema: {
      params: EntityParamsSchema,
      body: CreateFiscalYearSchema,
      response: { 201: FiscalYearDetailSchema, 400: RefusalSchema, 409: RefusalSchema },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { year, periods } = request.body;
    const startDate: string = request.body.startDate ?? `${year}-01-01`;
    const endDate: string = request.body.endDate ?? defaultFiscalYearEnd(startDate);
    const name: string = request.body.name ?? `FY${year}`;
    const problem = fiscalYearDatesProblem(startDate, endDate);
    if (problem) return reply.code(400).send(datesRefusal(problem));

    try {
      const created = await fastify.pg.transaction(async (client) => {
        // Serialise fiscal-year changes of the entity so the checks below stay true until commit.
        await client.query('SELECT 1 FROM legal_entity WHERE id = $1 FOR UPDATE', [entityId]);
        const clash = await client.query(
          `SELECT name, year, start_date, end_date FROM fiscal_calendar
           WHERE legal_entity_id = $1 AND (year = $2 OR daterange(start_date, end_date, '[]') && daterange($3::date, $4::date, '[]'))
           ORDER BY start_date LIMIT 1`,
          [entityId, year, startDate, endDate]
        );
        if (clash.rows.length > 0) {
          const c = clash.rows[0];
          return {
            conflict: c.year === year
              ? refusal('fiscal_year_exists_for', `This entity already has a fiscal year for ${year} (${c.name})`, { year, name: c.name })
              : refusal('fiscal_year_overlaps', `The fiscal year overlaps ${c.name} (${c.start_date} to ${c.end_date})`, { name: c.name, from: c.start_date, to: c.end_date }),
          };
        }
        const id = (await client.query(
          `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [entityId, name, year, startDate, endDate]
        )).rows[0].id;
        if (periods === 'MONTHLY') {
          const planned = monthlyPeriods(startDate, endDate);
          await client.query(
            `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
             SELECT $1, n, name, s, e, 'FUTURE' FROM unnest($2::int[], $3::text[], $4::date[], $5::date[]) AS t(n, name, s, e)`,
            [id, planned.map((p) => p.periodNumber), planned.map((p) => p.name), planned.map((p) => p.startDate), planned.map((p) => p.endDate)]
          );
        }
        return { year: await loadFiscalYear(client, entityId, id) };
      });
      if ('conflict' in created) return reply.code(409).send(created.conflict);
      return reply.code(201).send(created.year!);
    } catch (error) {
      const conflict = constraintRefusal(error);
      if (conflict) return reply.code(409).send(conflict);
      throw error;
    }
  });

  fastify.delete('/entities/:entityId/fiscal-years/:fiscalYearId', {
    schema: { params: FiscalYearParamsSchema, tags: ['Periods'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request, reply) => {
    const { entityId, fiscalYearId } = request.params;
    try {
      const outcome = await fastify.pg.transaction(async (client) => {
        const found = await client.query(
          'SELECT 1 FROM fiscal_calendar WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [fiscalYearId, entityId]
        );
        if (found.rows.length === 0) return { status: 404, error: 'Fiscal year not found', code: 'fiscal_year_not_found' };
        // Lock the periods so none is opened while this runs.
        await client.query('SELECT id FROM period WHERE fiscal_calendar_id = $1 FOR UPDATE', [fiscalYearId]);
        const used = await client.query(
          `SELECT (SELECT count(*)::int FROM period WHERE fiscal_calendar_id = $1 AND state <> 'FUTURE') AS opened,
             (SELECT count(*)::int FROM journal_header j JOIN period p ON p.id = j.period_id WHERE p.fiscal_calendar_id = $1) AS journals`,
          [fiscalYearId]
        );
        const { opened, journals } = used.rows[0];
        if (opened > 0) return { status: 409, ...refusal('fiscal_year_periods_opened', `${opened} period(s) of this fiscal year have been opened; it can no longer be deleted`, { count: opened }) };
        if (journals > 0) return { status: 409, ...refusal('fiscal_year_has_journals', `${journals} journal(s) are dated in this fiscal year; it can no longer be deleted`, { count: journals }) };
        await client.query('DELETE FROM fiscal_calendar WHERE id = $1', [fiscalYearId]);
        return { status: 204 };
      });
      if (outcome.status !== 204) return reply.code(outcome.status).send(refusalOf(outcome));
      return reply.code(204).send();
    } catch (error) {
      const conflict = constraintRefusal(error);
      if (conflict) return reply.code(409).send(conflict);
      throw error;
    }
  });

  fastify.post('/entities/:entityId/fiscal-years/:fiscalYearId/lock', {
    schema: {
      params: FiscalYearParamsSchema,
      response: { 200: FiscalYearDetailSchema, 404: RefusalSchema, 409: LockRefusalSchema },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.lock')],
  }, async (request, reply) => {
    const { entityId, fiscalYearId } = request.params;
    const outcome = await fastify.pg.transaction(async (client) => {
      const found = await client.query(
        `SELECT name, year, start_date::text AS start_date, end_date::text AS end_date
         FROM fiscal_calendar WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
        [fiscalYearId, entityId]
      );
      if (found.rows.length === 0) return { status: 404 as const, body: refusal('fiscal_year_not_found', 'Fiscal year not found') };
      const fy = found.rows[0];
      const periods = (await client.query(
        `SELECT id, name, period_number, state FROM period WHERE fiscal_calendar_id = $1 ORDER BY start_date FOR UPDATE`,
        [fiscalYearId]
      )).rows;
      const label = (p) => p.name ?? `period ${p.period_number}`;

      if (periods.length === 0) return { status: 409 as const, body: refusal('fiscal_year_no_periods', `${fy.name} has no periods to lock`, { year: fy.name }) };
      const toLock = periods.filter((p) => p.state === 'CLOSED');
      if (periods.every((p) => p.state === 'LOCKED')) return { status: 409 as const, body: refusal('fiscal_year_locked', `${fy.name} is already locked`, { year: fy.name }) };

      const notClosed = periods.filter((p) => p.state !== 'CLOSED' && p.state !== 'LOCKED');
      if (notClosed.length > 0) {
        return {
          status: 409 as const,
          body: {
            ...refusal('fiscal_year_periods_not_closed', `Close every period of ${fy.name} first: ${notClosed.map((p) => `${label(p)} (${p.state})`).join(', ')}`,
              { year: fy.name, periods: notClosed.map(label).join(', ') }),
            notClosedPeriods: notClosed.map((p) => p.id),
          },
        };
      }

      const earlier = (await client.query(
        `SELECT p.id, p.name, p.period_number, p.state, fc.year
         FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
         WHERE fc.legal_entity_id = $1 AND p.start_date < $2::date AND p.state <> 'LOCKED'
         ORDER BY p.start_date`,
        [entityId, fy.start_date]
      )).rows;
      if (earlier.length > 0) {
        const first = earlier[0];
        const others = earlier.length - 1;
        return {
          status: 409 as const,
          body: {
            ...refusal('periods_lock_order', `Periods lock in order: lock ${label(first)} ${first.year} (now ${first.state})` +
              `${others > 0 ? ` and ${others} other earlier period(s)` : ''} first`, { period: `${label(first)} ${first.year}`, state: first.state, others }),
            unlockedEarlierPeriods: earlier.map((p) => p.id),
          },
        };
      }

      const pending = (await client.query(
        `SELECT id FROM period_reopen_request WHERE period_id = ANY($1::uuid[]) AND status = 'PENDING'`,
        [periods.map((p) => p.id)]
      )).rows;
      if (pending.length > 0) {
        return {
          status: 409 as const,
          body: {
            ...refusal('fiscal_year_reopen_pending', `${pending.length} reopen request(s) for periods of ${fy.name} are pending; approve, reject or cancel them first`, { year: fy.name, count: pending.length }),
            reopenRequestIds: pending.map((r) => r.id),
          },
        };
      }

      // The year-end close takes revenue and expenses to retained earnings; it needs the last period open.
      const unclosed = (await client.query(
        `SELECT count(*)::int AS n FROM (
           SELECT a.id FROM journal_line jl
           JOIN journal_header jh ON jh.id = jl.journal_id
           JOIN account a ON a.id = jl.account_id
           WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL
             AND jh.accounting_date BETWEEN $2::date AND $3::date
             AND a.account_type IN ('REVENUE', 'EXPENSE')
           GROUP BY a.id
           HAVING SUM(jl.debit_func) <> SUM(jl.credit_func)) open_accounts`,
        [entityId, fy.start_date, fy.end_date]
      )).rows[0].n;
      if (unclosed > 0) {
        return {
          status: 409 as const,
          body: {
            ...refusal('fiscal_year_not_closed_out', `${fy.name} has not been closed to retained earnings: ${unclosed} revenue or expense account(s) still have a balance. ` +
              'Reopen its last period and run the year-end close first.', { year: fy.name, count: unclosed }),
            unclosedAccounts: unclosed,
          },
        };
      }

      await client.query(
        `UPDATE period SET state = 'LOCKED', locked_at = now(), locked_by = $2 WHERE id = ANY($1::uuid[])`,
        [toLock.map((p) => p.id), (request.tenantContext as { userId: string }).userId]
      );
      return { status: 200 as const, body: await loadFiscalYear(client, entityId, fiscalYearId) };
    });
    if (outcome.status === 200) return outcome.body!;
    if (outcome.status === 404) return reply.code(404).send(outcome.body);
    return reply.code(409).send(outcome.body);
  });
}
