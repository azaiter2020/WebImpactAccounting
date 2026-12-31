import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { JournalDraftSchema, checkJournalDraft, type Pg } from './journal-drafts.js';
import { isoDate } from '../../utils/request-validation.js';
import {
  FREQUENCIES, firstOccurrence, makeNextJournal, normalise, upcoming, withdrawPaused, type RecurringRow,
} from './recurring-journals.js';
import { businessToday } from '../../utils/business-day.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

const READ = 'accounting.journal.read';
const MANAGE = 'accounting.recurring.manage';
const day = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ItemParams = EntityParams.extend({ id: z.guid() });

const TemplateSchema = JournalDraftSchema.omit({ accountingDate: true, documentDate: true, attachmentIds: true, reverseOn: true });

const ScheduleFields = {
  frequency: z.enum(FREQUENCIES),
  dayOfMonth: z.number().int().min(1).max(31),
};

const CreateSchema = z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(200),
  ...ScheduleFields,
  startDate: day,
  endDate: day.nullable().optional(),
  template: TemplateSchema,
});

const UpdateSchema = z.object({
  expectedVersion: z.number().int().positive(),
  name: z.string().trim().min(1).max(200).optional(),
  frequency: ScheduleFields.frequency.optional(),
  dayOfMonth: ScheduleFields.dayOfMonth.optional(),
  /** The next journal's date (on the schedule's day on or after it). */
  nextDate: day.optional(),
  endDate: day.nullable().optional(),
  template: TemplateSchema.optional(),
});

const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });

const ErrorJson = z.object({ error: z.string(), code: z.string().optional(), details: z.record(z.string(), z.unknown()).optional() });

const RecurringSchema = z.object({
  id: z.guid(), code: z.string(), name: z.string(), frequency: z.enum(FREQUENCIES), dayOfMonth: z.number().int(),
  startDate: z.string(), endDate: z.string().nullable(), nextDate: z.string().nullable(),
  status: z.enum(['ACTIVE', 'PAUSED', 'ENDED']), lastError: ErrorJson.nullable(),
  owner: z.object({ id: z.guid(), name: z.string() }), version: z.number().int(),
  template: z.record(z.string(), z.unknown()),
  /** The template's total debit (functional currency), for lists. */
  amount: z.string(),
  /** The next few dates due. */
  upcoming: z.array(z.string()),
  updatedAt: z.string(),
});

const OccurrenceSchema = z.object({
  id: z.guid(), date: z.string(), outcome: z.enum(['CREATED', 'FAILED']), error: ErrorJson.nullable(),
  journal: z.object({ id: z.guid(), number: z.string(), status: z.string() }).nullable(),
  madeBy: z.object({ id: z.guid(), name: z.string() }), createdAt: z.string(),
});

const DetailSchema = RecurringSchema.extend({ occurrences: z.array(OccurrenceSchema) });

const SELECT = `
  SELECT r.*, COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS owner_name
  FROM recurring_journal r JOIN "user" u ON u.id = r.owner_id`;

/** A row of SELECT. */
type TemplateRow = RecurringRow & { owner_name: string; updated_at: string };
/** One of a template's dates: the journal made, or why none was. */
type OccurrenceRow = {
  id: string; occurrence_date: string; outcome: z.infer<typeof OccurrenceSchema>['outcome']; error: z.infer<typeof OccurrenceSchema>['error'];
  created_at: string; made_by: string; made_by_name: string; journal_id: string | null; journal_number: string; journal_status: string;
};

function toRecurring(row: TemplateRow) {
  const r = normalise(row);
  const lines = (r.template.lines ?? []) as Array<{ debitFunc?: string }>;
  const cents = lines.reduce((sum, l) => sum + BigInt(Math.round(Number(l.debitFunc ?? 0) * 10000)), 0n);
  const amount = `${cents / 10000n}.${String(cents % 10000n).padStart(4, '0')}`;
  return {
    id: r.id, code: r.code, name: r.name, frequency: r.frequency, dayOfMonth: r.day_of_month,
    startDate: r.start_date, endDate: r.end_date, nextDate: r.next_date, status: r.status, lastError: r.last_error,
    owner: { id: r.owner_id, name: row.owner_name }, version: r.version, template: r.template as Record<string, unknown>, amount,
    upcoming: r.status === 'ACTIVE' || r.status === 'PAUSED' ? upcoming(r.next_date, r.frequency, r.day_of_month, r.end_date, 3) : [],
    updatedAt: row.updated_at,
  };
}

async function readOne(pg: Pg, entityId: string, id: string) {
  const found = await pg.query(`${SELECT} WHERE r.id = $1 AND r.legal_entity_id = $2`, [id, entityId]);
  return found.rows[0] ?? null;
}

async function detail(pg: Pg, row: TemplateRow) {
  const occurrences = await pg.query(
    `SELECT o.id, o.occurrence_date, o.outcome, o.error, o.created_at, o.made_by,
            COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS made_by_name,
            j.id AS journal_id, j.journal_number, j.status AS journal_status
     FROM recurring_journal_occurrence o
     JOIN "user" u ON u.id = o.made_by
     LEFT JOIN journal_header j ON j.id = o.journal_id
     WHERE o.recurring_journal_id = $1
     ORDER BY o.occurrence_date DESC, o.created_at DESC
     LIMIT 60`,
    [row.id]
  );
  return {
    ...toRecurring(row),
    occurrences: occurrences.rows.map((o: OccurrenceRow) => ({
      id: o.id, date: String(o.occurrence_date).slice(0, 10), outcome: o.outcome, error: o.error,
      journal: o.journal_id ? { id: o.journal_id, number: o.journal_number, status: o.journal_status } : null,
      madeBy: { id: o.made_by, name: o.made_by_name }, createdAt: o.created_at,
    })),
  };
}

/**
 * The template's lines checked as a journal on `date` (balance, accounts, currencies, records). The
 * period is checked only when `period` is asked for: a later date's period may not be opened yet.
 */
async function templateProblem(pg: Pg, entityId: string, template: z.infer<typeof TemplateSchema>, date: string, period = false) {
  const checked = await checkJournalDraft(pg, entityId, { ...template, accountingDate: date }, { period });
  return 'error' in checked ? checked : null;
}

export async function recurringJournalRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const pg = () => fastify.pg as unknown as Pg;
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

  fastify.get('/entities/:entityId/recurring-journals', {
    schema: {
      params: EntityParams,
      response: { 200: z.object({ recurringJournals: z.array(RecurringSchema) }) },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(READ)],
  }, async (request) => {
    const rows = await pg().query(`${SELECT} WHERE r.legal_entity_id = $1 ORDER BY r.code`, [request.params.entityId]);
    return { recurringJournals: rows.rows.map(toRecurring) };
  });

  fastify.get('/entities/:entityId/recurring-journals/:id', {
    schema: {
      params: ItemParams,
      response: { 200: DetailSchema, 404: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(READ)],
  }, async (request, reply) => {
    const row = await readOne(pg(), request.params.entityId, request.params.id);
    if (!row) return reply.code(404).send(refusal('recurring_not_found', 'Recurring journal not found'));
    return detail(pg(), row);
  });

  fastify.post('/entities/:entityId/recurring-journals', {
    schema: {
      params: EntityParams,
      body: CreateSchema,
      response: { 201: DetailSchema, 400: RefusalSchema, 409: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body as z.infer<typeof CreateSchema>;
    const { tenantId, userId } = user(request);
    const next = firstOccurrence(body.startDate, body.dayOfMonth);
    if (body.endDate && body.endDate < next) {
      return reply.code(400).send(refusal('recurring_no_dates', `No date on the schedule falls between ${body.startDate} and ${body.endDate}`,
        { from: body.startDate, to: body.endDate }));
    }
    const problem = await templateProblem(pg(), entityId, body.template, next);
    if (problem) return reply.code(400).send(problem);
    const taken = await pg().query('SELECT 1 FROM recurring_journal WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, body.code]);
    if (taken.rows.length > 0) return reply.code(409).send(refusal('recurring_code_taken', `A recurring journal ${body.code} already exists`, { code: body.code }));
    const created = await pg().transaction(async (client) => {
      const code = body.code || await takeSeriesNumber(client, entityId, 'RECURRING_JOURNAL', body.startDate);
      return code ? client.query(
      `INSERT INTO recurring_journal (tenant_id, legal_entity_id, code, name, frequency, day_of_month, start_date, end_date, next_date, template, owner_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING id`,
      [tenantId, entityId, code, body.name, body.frequency, body.dayOfMonth, body.startDate, body.endDate ?? null, next,
        JSON.stringify(body.template), userId]
      ) : null;
    });
    if (!created) return reply.code(400).send(refusal('recurring_code_needed', 'Give the recurring journal a code: its numbering series is stopped'));
    reply.code(201);
    return detail(pg(), await readOne(pg(), entityId, created.rows[0].id));
  });

  /** Changes a template that has not ended; whoever saves it becomes its owner (prepares its journals). */
  fastify.patch('/entities/:entityId/recurring-journals/:id', {
    schema: {
      params: ItemParams,
      body: UpdateSchema,
      response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const body = request.body as z.infer<typeof UpdateSchema>;
    const row = await readOne(pg(), entityId, id);
    if (!row) return reply.code(404).send(refusal('recurring_not_found', 'Recurring journal not found'));
    const t = normalise(row) as RecurringRow;
    if (t.version !== body.expectedVersion) {
      return reply.code(409).send(refusal('recurring_changed', 'The recurring journal has changed since you loaded it: reload it and try again',
        { expected: body.expectedVersion, current: t.version }));
    }
    if (t.status === 'ENDED') return reply.code(409).send(refusal('recurring_ended', 'The recurring journal has ended: make a new one'));
    const frequency = body.frequency ?? t.frequency;
    const dayOfMonth = body.dayOfMonth ?? t.day_of_month;
    const next = firstOccurrence(body.nextDate ?? t.next_date ?? t.start_date, dayOfMonth);
    const endDate = body.endDate === undefined ? t.end_date : body.endDate;
    if (endDate && endDate < next) {
      return reply.code(400).send(refusal('recurring_no_dates', `No date on the schedule falls between ${next} and ${endDate}`, { from: next, to: endDate }));
    }
    const template = body.template ?? t.template;
    const problem = await templateProblem(pg(), entityId, template, next);
    if (problem) return reply.code(400).send(problem);
    const saved = await pg().query(
      `UPDATE recurring_journal SET name = $3, frequency = $4, day_of_month = $5, next_date = $6, end_date = $7, template = $8,
         owner_id = $9, updated_at = now(), version = version + 1
       WHERE id = $1 AND version = $2 RETURNING id`,
      [id, body.expectedVersion, body.name ?? t.name, frequency, dayOfMonth, next, endDate, JSON.stringify(template), user(request).userId]
    );
    if (saved.rows.length === 0) return reply.code(409).send(refusal('recurring_changed', 'The recurring journal has changed since you loaded it: reload it and try again'));
    return detail(pg(), await readOne(pg(), entityId, id));
  });

  fastify.post('/entities/:entityId/recurring-journals/:id/pause', {
    schema: {
      params: ItemParams, body: VersionSchema,
      response: { 200: DetailSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const changed = await pg().query(
      `UPDATE recurring_journal SET status = 'PAUSED', updated_at = now(), version = version + 1
       WHERE id = $1 AND legal_entity_id = $2 AND version = $3 AND status = 'ACTIVE' RETURNING id`,
      [id, entityId, request.body.expectedVersion]
    );
    const row = await readOne(pg(), entityId, id);
    if (!row) return reply.code(404).send(refusal('recurring_not_found', 'Recurring journal not found'));
    if (changed.rows.length === 0) {
      return reply.code(409).send(row.status === 'ACTIVE'
        ? refusal('recurring_changed', 'The recurring journal has changed since you loaded it: reload it and try again')
        : refusal('recurring_not_active', 'Only an active recurring journal can be paused', { status: row.status }));
    }
    return detail(pg(), row);
  });

  /**
   * Resumes a paused template from its next date (or `nextDate`, skipping the ones before), after
   * checking that date's journal would pass. Whoever resumes it becomes its owner.
   */
  fastify.post('/entities/:entityId/recurring-journals/:id/resume', {
    schema: {
      params: ItemParams, body: VersionSchema.extend({ nextDate: day.optional() }),
      response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE), requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const row = await readOne(pg(), entityId, id);
    if (!row) return reply.code(404).send(refusal('recurring_not_found', 'Recurring journal not found'));
    const t = normalise(row) as RecurringRow;
    if (t.status !== 'PAUSED') return reply.code(409).send(refusal('recurring_not_paused', 'Only a paused recurring journal can be resumed', { status: t.status }));
    const next = firstOccurrence(request.body.nextDate ?? t.next_date!, t.day_of_month);
    if (t.end_date && next > t.end_date) {
      return reply.code(400).send(refusal('recurring_no_dates', `No date on the schedule falls between ${next} and ${t.end_date}`, { from: next, to: t.end_date }));
    }
    // A date already due is made at the next run: its period must be open now.
    const problem = await templateProblem(pg(), entityId, t.template, next, next <= businessToday());
    if (problem) return reply.code(400).send(problem);
    const changed = await pg().query(
      `UPDATE recurring_journal SET status = 'ACTIVE', next_date = $4, last_error = NULL, owner_id = $5, updated_at = now(), version = version + 1
       WHERE id = $1 AND legal_entity_id = $2 AND version = $3 AND status = 'PAUSED' RETURNING id`,
      [id, entityId, request.body.expectedVersion, next, user(request).userId]
    );
    if (changed.rows.length === 0) return reply.code(409).send(refusal('recurring_changed', 'The recurring journal has changed since you loaded it: reload it and try again'));
    await withdrawPaused(pg(), id);
    return detail(pg(), await readOne(pg(), entityId, id));
  });

  /** Makes the journal for the next date now (even before it is due), prepared by the caller. */
  fastify.post('/entities/:entityId/recurring-journals/:id/run', {
    schema: {
      params: ItemParams, body: VersionSchema,
      response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission(MANAGE), requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const row = await readOne(pg(), entityId, id);
    if (!row) return reply.code(404).send(refusal('recurring_not_found', 'Recurring journal not found'));
    const t = normalise(row) as RecurringRow;
    if (t.version !== request.body.expectedVersion) {
      return reply.code(409).send(refusal('recurring_changed', 'The recurring journal has changed since you loaded it: reload it and try again'));
    }
    if (t.status !== 'ACTIVE') return reply.code(409).send(refusal('recurring_not_active', 'Only an active recurring journal makes journals', { status: t.status }));
    const outcome = await makeNextJournal(pg(), t, user(request).userId, { pauseOnFailure: false });
    if (outcome?.outcome === 'failed') return reply.code(400).send(outcome.error);
    return detail(pg(), await readOne(pg(), entityId, id));
  });
}
