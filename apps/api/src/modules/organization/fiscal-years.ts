import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { constraintConflict } from './calendar-conflicts.js';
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
 */

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'Invalid date');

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

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fromDate = (d: Date) => d.toISOString().slice(0, 10);

/** The date n months after `date` (YYYY-MM-DD), on the same day of the month or the month's last day. */
export function addMonths(date: string, n: number): string {
  const d = toDate(date);
  const day = d.getUTCDate();
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return fromDate(first);
}

export function addDays(date: string, n: number): string {
  const d = toDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}

/** The default end of a fiscal year starting on `startDate`: twelve months later, less a day. */
export function defaultEndDate(startDate: string): string {
  return addDays(addMonths(startDate, 12), -1);
}

export interface PlannedPeriod {
  periodNumber: number;
  name: string | null;
  startDate: string;
  endDate: string;
}

/**
 * One period per month from startDate, the last one ending on endDate.
 * A period that is exactly a calendar month is named after it ("March 2026").
 */
export function monthlyPeriods(startDate: string, endDate: string): PlannedPeriod[] {
  const periods: PlannedPeriod[] = [];
  for (let i = 0; ; i++) {
    const start = addMonths(startDate, i);
    if (start > endDate) break;
    // Step from the fiscal year's start, not from the previous period, so a 31st start keeps its day.
    const nextStart = addMonths(startDate, i + 1);
    const end = addDays(nextStart, -1) < endDate ? addDays(nextStart, -1) : endDate;
    const s = toDate(start);
    const wholeMonth = s.getUTCDate() === 1 && addDays(end, 1).endsWith('-01') && end.slice(0, 7) === start.slice(0, 7);
    periods.push({
      periodNumber: i + 1,
      name: wholeMonth ? `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}` : null,
      startDate: start,
      endDate: end,
    });
  }
  return periods;
}

/** Why a fiscal year's dates are not acceptable, or null. */
export function fiscalYearDatesProblem(startDate: string, endDate: string): string | null {
  if (endDate < startDate) return 'endDate must not be before startDate';
  if (endDate > addDays(addMonths(startDate, 13), -1)) return 'A fiscal year is at most 13 months long';
  return null;
}

const YEAR_SELECT = `
  SELECT fc.id, fc.name, fc.year, fc.start_date, fc.end_date, fc.is_active,
    (SELECT count(*)::int FROM period WHERE fiscal_calendar_id = fc.id) AS period_count,
    COALESCE((SELECT jsonb_object_agg(state, n) FROM (
      SELECT state, count(*)::int AS n FROM period WHERE fiscal_calendar_id = fc.id GROUP BY state) s), '{}') AS period_states
  FROM fiscal_calendar fc`;

function toFiscalYear(row: any): z.infer<typeof FiscalYearSchema> {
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

async function loadFiscalYear(db: any, entityId: string, id: string): Promise<z.infer<typeof FiscalYearDetailSchema> | null> {
  const year = await db.query(`${YEAR_SELECT} WHERE fc.id = $1 AND fc.legal_entity_id = $2`, [id, entityId]);
  if (year.rows.length === 0) return null;
  const periods = await db.query(`${PERIOD_SELECT} WHERE p.fiscal_calendar_id = $1 ${PERIOD_GROUP} ORDER BY p.start_date`, [id]);
  return { ...toFiscalYear(year.rows[0]), periods: periods.rows.map(toPeriod) };
}

/** Registered by organizationRoutes (its hook authenticates and sets the tenant). */
export async function fiscalYearRoutes(fastify: any) {
  fastify.get('/entities/:entityId/fiscal-years', {
    schema: {
      params: EntityParamsSchema,
      response: { 200: z.object({ fiscalYears: z.array(FiscalYearSchema) }) },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request: any) => {
    const result = await fastify.pg.query(
      `${YEAR_SELECT} WHERE fc.legal_entity_id = $1 ORDER BY fc.start_date DESC`,
      [request.params.entityId]
    );
    return { fiscalYears: result.rows.map(toFiscalYear) };
  });

  fastify.get('/entities/:entityId/fiscal-years/:fiscalYearId', {
    schema: {
      params: FiscalYearParamsSchema,
      response: { 200: FiscalYearDetailSchema },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request: any, reply: any) => {
    const year = await loadFiscalYear(fastify.pg, request.params.entityId, request.params.fiscalYearId);
    if (!year) return reply.code(404).send({ error: 'Fiscal year not found' });
    return year;
  });

  fastify.post('/entities/:entityId/fiscal-years', {
    schema: {
      params: EntityParamsSchema,
      body: CreateFiscalYearSchema,
      response: { 201: FiscalYearDetailSchema },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request: any, reply: any) => {
    const { entityId } = request.params;
    const { year, periods } = request.body;
    const startDate: string = request.body.startDate ?? `${year}-01-01`;
    const endDate: string = request.body.endDate ?? defaultEndDate(startDate);
    const name: string = request.body.name ?? `FY${year}`;
    const problem = fiscalYearDatesProblem(startDate, endDate);
    if (problem) return reply.code(400).send({ error: problem });

    try {
      const created = await fastify.pg.transaction(async (client: any) => {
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
              ? `This entity already has a fiscal year for ${year} (${c.name})`
              : `The fiscal year overlaps ${c.name} (${c.start_date} to ${c.end_date})`,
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
      if ('conflict' in created) return reply.code(409).send({ error: created.conflict });
      return reply.code(201).send(created.year);
    } catch (error) {
      const conflict = constraintConflict(error);
      if (conflict) return reply.code(409).send({ error: conflict });
      throw error;
    }
  });

  fastify.delete('/entities/:entityId/fiscal-years/:fiscalYearId', {
    schema: { params: FiscalYearParamsSchema, tags: ['Periods'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request: any, reply: any) => {
    const { entityId, fiscalYearId } = request.params;
    try {
      const outcome = await fastify.pg.transaction(async (client: any) => {
        const found = await client.query(
          'SELECT 1 FROM fiscal_calendar WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [fiscalYearId, entityId]
        );
        if (found.rows.length === 0) return { status: 404, error: 'Fiscal year not found' };
        // Lock the periods so none is opened while this runs.
        await client.query('SELECT id FROM period WHERE fiscal_calendar_id = $1 FOR UPDATE', [fiscalYearId]);
        const used = await client.query(
          `SELECT (SELECT count(*)::int FROM period WHERE fiscal_calendar_id = $1 AND state <> 'FUTURE') AS opened,
             (SELECT count(*)::int FROM journal_header j JOIN period p ON p.id = j.period_id WHERE p.fiscal_calendar_id = $1) AS journals`,
          [fiscalYearId]
        );
        const { opened, journals } = used.rows[0];
        if (opened > 0) return { status: 409, error: `${opened} period(s) of this fiscal year have been opened; it can no longer be deleted` };
        if (journals > 0) return { status: 409, error: `${journals} journal(s) are dated in this fiscal year; it can no longer be deleted` };
        await client.query('DELETE FROM fiscal_calendar WHERE id = $1', [fiscalYearId]);
        return { status: 204 };
      });
      if (outcome.status !== 204) return reply.code(outcome.status).send({ error: outcome.error });
      return reply.code(204).send();
    } catch (error) {
      const conflict = constraintConflict(error);
      if (conflict) return reply.code(409).send({ error: conflict });
      throw error;
    }
  });
}
