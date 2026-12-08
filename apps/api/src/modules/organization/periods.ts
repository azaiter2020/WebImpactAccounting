import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';

/**
 * Accounting periods and their lifecycle (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7):
 *
 *   FUTURE --open--> OPEN --soft-close--> SOFT_CLOSE --close--> CLOSED
 *                     |------------------close------------------^
 *   SOFT_CLOSE / CLOSED --reopen (reason)--> OPEN
 *
 * Journals post only in OPEN and SOFT_CLOSE. A period with journals that are not
 * posted (draft, rejected, submitted, approved) closes only with force: those
 * journals could never be posted afterwards. LOCKED (year-end) is never changed here.
 */

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');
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
const ReopenPeriodSchema = z.object({ reason: z.string().trim().min(1, 'A reason is required').max(1000) });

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
  reopenedAt: z.string().nullable(),
  reopenReason: z.string().nullable(),
  pendingJournals: PendingJournalsSchema,
});

const PERIOD_SELECT = `
  SELECT p.id, p.period_number, p.name, p.start_date, p.end_date, p.state, p.closed_at, p.reopened_at, p.reopen_reason,
    fc.year AS fiscal_year, fc.name AS calendar_name,
    count(j.id) FILTER (WHERE j.status IN ('DRAFT', 'REJECTED'))::int AS draft,
    count(j.id) FILTER (WHERE j.status = 'SUBMITTED')::int AS submitted,
    count(j.id) FILTER (WHERE j.status = 'APPROVED')::int AS approved
  FROM period p
  JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
  LEFT JOIN journal_header j ON j.period_id = p.id`;
const PERIOD_GROUP = 'GROUP BY p.id, fc.year, fc.name';

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

function toPeriod(row: any): z.infer<typeof PeriodSchema> {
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
    reopenedAt: iso(row.reopened_at),
    reopenReason: row.reopen_reason,
    pendingJournals: { draft: row.draft, submitted: row.submitted, approved: row.approved },
  };
}

type Transition =
  | { kind: 'done'; period: z.infer<typeof PeriodSchema> }
  | { kind: 'not-found' }
  | { kind: 'wrong-state'; state: string }
  | { kind: 'pending'; period: z.infer<typeof PeriodSchema> };

/**
 * Moves a period from one of `from` to a new state, under a row lock.
 * `update` gets the locked period and runs the UPDATE; `guard` may refuse first.
 */
async function transition(
  fastify: any,
  id: string,
  from: string[],
  update: (client: any) => Promise<void>,
  guard?: (period: z.infer<typeof PeriodSchema>) => boolean
): Promise<Transition> {
  return fastify.pg.transaction(async (client: any) => {
    const locked = await client.query('SELECT state FROM period WHERE id = $1 FOR UPDATE', [id]);
    if (locked.rows.length === 0) return { kind: 'not-found' };
    if (!from.includes(locked.rows[0].state)) return { kind: 'wrong-state', state: locked.rows[0].state };
    const load = async () => toPeriod((await client.query(`${PERIOD_SELECT} WHERE p.id = $1 ${PERIOD_GROUP}`, [id])).rows[0]);
    if (guard && !guard(await load())) return { kind: 'pending', period: await load() };
    await update(client);
    return { kind: 'done', period: await load() };
  });
}

function unposted(period: z.infer<typeof PeriodSchema>): number {
  const { draft, submitted, approved } = period.pendingJournals;
  return draft + submitted + approved;
}

function answer(reply: any, outcome: Transition, action: string) {
  if (outcome.kind === 'not-found') return reply.code(404).send({ error: 'Period not found' });
  if (outcome.kind === 'wrong-state') return reply.code(409).send({ error: `Cannot ${action} a period that is ${outcome.state}` });
  if (outcome.kind === 'pending') {
    return reply.code(409).send({
      error: `${unposted(outcome.period)} journal(s) in this period are not posted. Post or cancel them, or close with force.`,
      pendingJournals: outcome.period.pendingJournals,
    });
  }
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
export async function periodRoutes(fastify: any) {
  fastify.post('/entities/:entityId/periods', {
    schema: {
      params: EntityIdParamsSchema,
      body: CreatePeriodSchema,
      response: {
        201: z.object({ id: z.string().uuid(), periodNumber: z.number(), startDate: z.string(), endDate: z.string(), state: z.string() }),
      },
      tags: ['Periods'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.manage')],
  }, async (request: any, reply: any) => {
    const { entityId } = request.params;
    const { fiscalCalendarId, periodNumber, name, startDate, endDate } = request.body;
    const result = await fastify.pg.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, name, start_date, end_date, state, created_at)
       SELECT fc.id, $2, $3, $4, $5, 'FUTURE', NOW()
       FROM fiscal_calendar fc
       WHERE fc.id = $1 AND fc.legal_entity_id = $6
       RETURNING id, period_number, start_date, end_date, state`,
      [fiscalCalendarId, periodNumber, name || null, startDate, endDate, entityId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Fiscal calendar not found for this entity' });
      return;
    }
    const period = result.rows[0];
    reply.code(201).send({
      id: period.id, periodNumber: period.period_number, startDate: period.start_date, endDate: period.end_date, state: period.state,
    });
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
  }, async (request: any) => {
    const result = await fastify.pg.query(
      `${PERIOD_SELECT} WHERE fc.legal_entity_id = $1 ${PERIOD_GROUP} ORDER BY p.start_date, p.period_number`,
      [request.params.entityId]
    );
    return { periods: result.rows.map(toPeriod) };
  });

  fastify.post('/periods/:id/open', {
    schema: transitionSchema(),
    preHandler: [requirePermission('organization.period.manage')],
  }, async (request: any, reply: any) => {
    const outcome = await transition(fastify, request.params.id, ['FUTURE'], (client) => client.query(
      `UPDATE period SET state = 'OPEN', opened_at = now(), opened_by = $2 WHERE id = $1`,
      [request.params.id, request.tenantContext.userId]
    ));
    return answer(reply, outcome, 'open');
  });

  fastify.post('/periods/:id/soft-close', {
    schema: transitionSchema(),
    preHandler: [requirePermission('organization.period.close')],
  }, async (request: any, reply: any) => {
    const outcome = await transition(fastify, request.params.id, ['OPEN'], (client) => client.query(
      `UPDATE period SET state = 'SOFT_CLOSE' WHERE id = $1`, [request.params.id]
    ));
    return answer(reply, outcome, 'soft-close');
  });

  fastify.post('/periods/:id/close', {
    schema: transitionSchema(ClosePeriodSchema),
    preHandler: [requirePermission('organization.period.close')],
  }, async (request: any, reply: any) => {
    const force: boolean = request.body?.force ?? false;
    const outcome = await transition(
      fastify, request.params.id, ['OPEN', 'SOFT_CLOSE'],
      (client) => client.query(
        `UPDATE period SET state = 'CLOSED', closed_at = now(), closed_by = $2 WHERE id = $1`,
        [request.params.id, request.tenantContext.userId]
      ),
      (period) => force || unposted(period) === 0
    );
    return answer(reply, outcome, 'close');
  });

  fastify.post('/periods/:id/reopen', {
    schema: transitionSchema(ReopenPeriodSchema),
    preHandler: [requirePermission('organization.period.reopen')],
  }, async (request: any, reply: any) => {
    const outcome = await transition(fastify, request.params.id, ['SOFT_CLOSE', 'CLOSED'], (client) => client.query(
      `UPDATE period SET state = 'OPEN', closed_at = NULL, closed_by = NULL,
         reopened_at = now(), reopened_by = $2, reopen_reason = $3
       WHERE id = $1`,
      [request.params.id, request.tenantContext.userId, request.body.reason]
    ));
    return answer(reply, outcome, 'reopen');
  });
}
