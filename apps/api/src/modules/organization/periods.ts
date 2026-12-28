import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { constraintRefusal } from './calendar-conflicts.js';
import { RefusalSchema, refusal as coded, refusalOf } from '../../utils/refusal.js';
import { loadChecklist } from './close-checklist.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Accounting periods and their lifecycle (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7):
 *
 *   FUTURE --open--> OPEN --soft-close--> SOFT_CLOSE --close--> CLOSED --lock--> LOCKED
 *                     |------------------close------------------^
 *   SOFT_CLOSE / CLOSED / LOCKED --reopen request + approvals--> OPEN / OPEN / CLOSED
 *   (reopen-requests.ts)
 *
 * Journals post only in OPEN and SOFT_CLOSE. A period with journals that are not
 * posted (draft, rejected, submitted, approved) closes only with force: those
 * journals could never be posted afterwards. Closing also needs the close
 * checklist (close-checklist.ts) complete; reopening clears its sign-offs.
 *
 * Locking (year-end, §7.4) goes in date order: every earlier period of the
 * entity must be locked first. A period with a pending reopen request is not
 * locked until the request is resolved. The database (migration 20261208160000)
 * also refuses locking anything but a CLOSED period, and unlocking except
 * through an approved reopen request.
 */

const dateSchema = isoDate;
const EntityIdParamsSchema = z.object({ entityId: z.string().uuid() });
const PeriodParamsSchema = z.object({ id: z.string().uuid() });

const CreatePeriodSchema = z.object({
  fiscalCalendarId: z.string().uuid(),
  periodNumber: z.number().int().min(1).max(13),
  name: z.string().max(100).optional(),
  startDate: dateSchema,
  endDate: dateSchema,
});

const ClosePeriodSchema = z.object({ force: z.boolean().default(false) });

const PendingJournalsSchema = z.object({ draft: z.number(), submitted: z.number(), approved: z.number() });

export const PeriodSchema = z.object({
  id: z.string().uuid(),
  periodNumber: z.number(),
  name: z.string().nullable(),
  startDate: z.string(),
  endDate: z.string(),
  state: z.string(),
  fiscalYear: z.number(),
  calendarName: z.string(),
  closedAt: z.string().nullable(),
  lockedAt: z.string().nullable(),
  reopenedAt: z.string().nullable(),
  reopenReason: z.string().nullable(),
  pendingJournals: PendingJournalsSchema,
});

export const PERIOD_SELECT = `
  SELECT p.id, p.period_number, p.name, p.start_date, p.end_date, p.state, p.closed_at, p.locked_at, p.reopened_at, p.reopen_reason,
    fc.year AS fiscal_year, fc.name AS calendar_name,
    count(j.id) FILTER (WHERE j.status IN ('DRAFT', 'REJECTED'))::int AS draft,
    count(j.id) FILTER (WHERE j.status = 'SUBMITTED')::int AS submitted,
    count(j.id) FILTER (WHERE j.status = 'APPROVED')::int AS approved
  FROM period p
  JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
  LEFT JOIN journal_header j ON j.period_id = p.id`;
export const PERIOD_GROUP = 'GROUP BY p.id, fc.year, fc.name';

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

/** A row of PERIOD_SELECT. */
export type PeriodRow = {
  id: string; period_number: number; name: string | null; start_date: string; end_date: string; state: string;
  closed_at: Date | string | null; locked_at: Date | string | null; reopened_at: Date | string | null; reopen_reason: string | null;
  fiscal_year: number; calendar_name: string; draft: number; submitted: number; approved: number;
};

export function toPeriod(row: PeriodRow): z.infer<typeof PeriodSchema> {
  return {
    id: row.id,
    periodNumber: row.period_number,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    state: row.state,
    fiscalYear: row.fiscal_year,
    calendarName: row.calendar_name,
    closedAt: iso(row.closed_at),
    lockedAt: iso(row.locked_at),
    reopenedAt: iso(row.reopened_at),
    reopenReason: row.reopen_reason,
    pendingJournals: { draft: row.draft, submitted: row.submitted, approved: row.approved },
  };
}

type Transition =
  | { kind: 'done'; period: z.infer<typeof PeriodSchema> }
  | { kind: 'not-found' }
  | { kind: 'wrong-state'; state: string }
  | { kind: 'refused'; body: { error: string } & Record<string, unknown> };

/**
 * Moves a period from one of `from` to a new state, under a row lock.
 * `update` runs the UPDATE; `guard` may refuse first (409 with the body it returns).
 */
async function transition(
  fastify: FastifyInstance,
  id: string,
  from: string[],
  update: (client: PoolClient) => Promise<unknown>,
  guard?: (period: z.infer<typeof PeriodSchema>, client: PoolClient) => Promise<({ error: string } & Record<string, unknown>) | null>
): Promise<Transition> {
  return fastify.pg.transaction(async (client) => {
    const locked = await client.query('SELECT state FROM period WHERE id = $1 FOR UPDATE', [id]);
    if (locked.rows.length === 0) return { kind: 'not-found' };
    if (!from.includes(locked.rows[0].state)) return { kind: 'wrong-state', state: locked.rows[0].state };
    const load = async () => toPeriod((await client.query(`${PERIOD_SELECT} WHERE p.id = $1 ${PERIOD_GROUP}`, [id])).rows[0]);
    const refusal = guard ? await guard(await load(), client) : null;
    if (refusal) return { kind: 'refused', body: refusal };
    await update(client);
    return { kind: 'done', period: await load() };
  });
}

function unposted(period: z.infer<typeof PeriodSchema>): number {
  const { draft, submitted, approved } = period.pendingJournals;
  return draft + submitted + approved;
}

function answer(reply: FastifyReply, outcome: Transition, action: string) {
  if (outcome.kind === 'not-found') return reply.code(404).send(coded('period_not_found', 'Period not found'));
  if (outcome.kind === 'wrong-state') return reply.code(409).send(coded('period_wrong_state', `Cannot ${action} a period that is ${outcome.state}`, { state: outcome.state }));
  if (outcome.kind === 'refused') return reply.code(409).send(outcome.body);
  return reply.send(outcome.period);
}

const transitionSchema = (body?: z.ZodTypeAny) => ({
  params: PeriodParamsSchema,
  ...(body ? { body } : {}),
  response: { 200: PeriodSchema },
  tags: ['Periods'],
  security: [{ bearerAuth: [] }],
});

/** Registered by organizationRoutes (its hook authenticates and sets the tenant). */
export async function periodRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.post('/entities/:entityId/periods', {
    schema: {
      params: EntityIdParamsSchema,
      body: CreatePeriodSchema,
      response: {
        201: z.object({ id: z.string().uuid(), periodNumber: z.number(), startDate: z.string(), endDate: z.string(), state: z.string() }),
        400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema,
      },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fiscalCalendarId, periodNumber, name, startDate, endDate } = request.body;
    if (endDate < startDate) return reply.code(400).send(coded('dates_reversed', 'endDate must not be before startDate'));
    try {
      const outcome = await fastify.pg.transaction(async (client) => {
        // Lock the fiscal year: periods are added to it one at a time.
        const year = await client.query(
          'SELECT name, start_date, end_date FROM fiscal_calendar WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
          [fiscalCalendarId, entityId]
        );
        if (year.rows.length === 0) return { status: 404 as const, error: 'Fiscal calendar not found for this entity', code: 'fiscal_year_not_found' };
        const fy = year.rows[0];
        if (startDate < fy.start_date || endDate > fy.end_date) {
          return { status: 409 as const, ...coded('period_outside_year', `The period must lie within ${fy.name} (${fy.start_date} to ${fy.end_date})`, { year: fy.name, from: fy.start_date, to: fy.end_date }) };
        }
        const clash = await client.query(
          `SELECT period_number, start_date, end_date FROM period
           WHERE fiscal_calendar_id = $1 AND (period_number = $2 OR daterange(start_date, end_date, '[]') && daterange($3::date, $4::date, '[]'))
           ORDER BY start_date LIMIT 1`,
          [fiscalCalendarId, periodNumber, startDate, endDate]
        );
        if (clash.rows.length > 0) {
          const c = clash.rows[0];
          return {
            status: 409 as const,
            ...(c.period_number === periodNumber
              ? coded('period_number_exists', `Period ${periodNumber} already exists in ${fy.name}`, { number: periodNumber, year: fy.name })
              : coded('period_overlaps', `The period overlaps period ${c.period_number} (${c.start_date} to ${c.end_date})`, { number: c.period_number, from: c.start_date, to: c.end_date })),
          };
        }
        const inserted = await client.query(
          `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state)
           VALUES ($1, $2, $3, $4, $5, 'FUTURE')
           RETURNING id, period_number, start_date, end_date, state`,
          [fiscalCalendarId, periodNumber, name || null, startDate, endDate]
        );
        return { status: 201 as const, period: inserted.rows[0] };
      });
      if (outcome.status === 404) return reply.code(404).send(refusalOf(outcome));
      if (outcome.status === 409) return reply.code(409).send(refusalOf(outcome));
      const period = outcome.period;
      return reply.code(201).send({
        id: period.id, periodNumber: period.period_number, startDate: period.start_date, endDate: period.end_date, state: period.state,
      });
    } catch (error) {
      const conflict = constraintRefusal(error);
      if (conflict) return reply.code(409).send(conflict);
      throw error;
    }
  });

  // Every period of the entity, oldest first, with the journals not yet posted in each.
  fastify.get('/entities/:entityId/periods', {
    schema: {
      params: EntityIdParamsSchema,
      response: { 200: z.object({ periods: z.array(PeriodSchema) }) },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request) => {
    const result = await fastify.pg.query(
      `${PERIOD_SELECT} WHERE fc.legal_entity_id = $1 ${PERIOD_GROUP} ORDER BY p.start_date, p.period_number`,
      [request.params.entityId]
    );
    return { periods: result.rows.map(toPeriod) };
  });

  fastify.post('/periods/:id/open', {
    schema: transitionSchema(),
    preHandler: [requirePermission('organization.period.manage')],
  }, async (request, reply) => {
    const outcome = await transition(fastify, request.params.id, ['FUTURE'], (client) => client.query(
      `UPDATE period SET state = 'OPEN', opened_at = now(), opened_by = $2 WHERE id = $1`,
      [request.params.id, (request.tenantContext as { userId: string }).userId]
    ));
    return answer(reply, outcome, 'open');
  });

  fastify.post('/periods/:id/soft-close', {
    schema: transitionSchema(),
    preHandler: [requirePermission('organization.period.close')],
  }, async (request, reply) => {
    const outcome = await transition(fastify, request.params.id, ['OPEN'], (client) => client.query(
      `UPDATE period SET state = 'SOFT_CLOSE' WHERE id = $1`, [request.params.id]
    ));
    return answer(reply, outcome, 'soft-close');
  });

  fastify.post('/periods/:id/close', {
    schema: transitionSchema(ClosePeriodSchema),
    preHandler: [requirePermission('organization.period.close')],
  }, async (request, reply) => {
    const force = (request.body as z.infer<typeof ClosePeriodSchema> | undefined)?.force ?? false;
    const outcome = await transition(
      fastify, request.params.id, ['OPEN', 'SOFT_CLOSE'],
      (client) => client.query(
        `UPDATE period SET state = 'CLOSED', closed_at = now(), closed_by = $2 WHERE id = $1`,
        [request.params.id, (request.tenantContext as { userId: string }).userId]
      ),
      async (period, client) => {
        // Step 10 of the close checklist is this close: steps 1-9 must be complete first.
        const checklist = await loadChecklist(client, period.id);
        const remaining = checklist!.steps.filter((s) => s.status === 'PENDING');
        if (remaining.length > 0) {
          return {
            ...coded('checklist_incomplete', `The close checklist is not complete: ${remaining.length} step(s) remaining (${remaining.map((s) => s.title).join(', ')})`, { count: remaining.length }),
            remainingSteps: remaining.map((s) => s.code),
          };
        }
        if (!force && unposted(period) > 0) {
          return {
            ...coded('period_unposted_journals', `${unposted(period)} journal(s) in this period are not posted. Post or cancel them, or close with force.`, { count: unposted(period) }),
            pendingJournals: period.pendingJournals,
          };
        }
        return null;
      }
    );
    return answer(reply, outcome, 'close');
  });

  fastify.post('/periods/:id/lock', {
    schema: transitionSchema(),
    preHandler: [requirePermission('organization.period.lock')],
  }, async (request, reply) => {
    const outcome = await transition(
      fastify, request.params.id, ['CLOSED'],
      (client) => client.query(
        `UPDATE period SET state = 'LOCKED', locked_at = now(), locked_by = $2 WHERE id = $1`,
        [request.params.id, (request.tenantContext as { userId: string }).userId]
      ),
      async (period, client) => {
        const earlier = await client.query(
          `SELECT e.id, e.name, e.period_number, e.state, ec.year
           FROM period p
           JOIN fiscal_calendar pc ON pc.id = p.fiscal_calendar_id
           JOIN fiscal_calendar ec ON ec.legal_entity_id = pc.legal_entity_id
           JOIN period e ON e.fiscal_calendar_id = ec.id AND e.start_date < p.start_date AND e.state <> 'LOCKED'
           WHERE p.id = $1
           ORDER BY e.start_date`,
          [period.id]
        );
        if (earlier.rows.length > 0) {
          const first = earlier.rows[0];
          const others = earlier.rows.length - 1;
          return {
            ...coded('periods_lock_order', `Periods lock in order: lock ${first.name ?? `period ${first.period_number}`} ${first.year} (now ${first.state})` +
              `${others > 0 ? ` and ${others} other earlier period(s)` : ''} first`, { period: `${first.name ?? `period ${first.period_number}`} ${first.year}`, state: first.state, others }),
            unlockedEarlierPeriods: earlier.rows.map((r) => r.id),
          };
        }
        const pending = await client.query(
          `SELECT id FROM period_reopen_request WHERE period_id = $1 AND status = 'PENDING'`, [period.id]
        );
        if (pending.rows.length > 0) {
          return { ...coded('period_reopen_pending', 'A reopen request for this period is pending; approve, reject or cancel it first'), reopenRequestId: pending.rows[0].id };
        }
        return null;
      }
    );
    return answer(reply, outcome, 'lock');
  });
}
