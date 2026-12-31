import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { FREQUENCIES, firstOccurrence, upcoming } from '../accounting/recurring-journals.js';
import { invoiceTotals, type InvoiceKind } from './invoice-drafts.js';
import { isoDate } from '../../utils/request-validation.js';
import {
  InvoiceTemplateSchemas, makeNextInvoice, normalise, occurrenceNumber, templateProblem, withdrawPaused, type RecurringInvoiceRow,
} from './recurring-invoices.js';
import { takeSeriesNumber } from './document-series.js';

/** Per kind: the path, the permissions, and the party and invoice tables. */
const KINDS = {
  ar: {
    path: 'recurring-invoices', read: 'ar.invoice.read', manage: 'ar.recurring.manage', prepare: 'ar.invoice.create',
    party: 'customer', partyColumn: 'customer_id', invoice: 'ar_invoice', tag: 'Accounts Receivable',
  },
  ap: {
    path: 'recurring-supplier-invoices', read: 'ap.invoice.read', manage: 'ap.recurring.manage', prepare: 'ap.invoice.create',
    party: 'supplier', partyColumn: 'supplier_id', invoice: 'ap_invoice', tag: 'Accounts Payable',
  },
} as const;

const day = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ItemParams = EntityParams.extend({ id: z.guid() });

const ScheduleFields = {
  frequency: z.enum(FREQUENCIES),
  dayOfMonth: z.number().int().min(1).max(31),
  dueDays: z.number().int().min(0).max(3650),
};

const createSchema = (kind: InvoiceKind) => z.object({
  /** Empty: the next code of the company's series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(200),
  partyId: z.guid(),
  ...ScheduleFields,
  startDate: day,
  endDate: day.nullable().optional(),
  template: InvoiceTemplateSchemas[kind],
});

const updateSchema = (kind: InvoiceKind) => z.object({
  expectedVersion: z.number().int().positive(),
  name: z.string().trim().min(1).max(200).optional(),
  partyId: z.guid().optional(),
  frequency: ScheduleFields.frequency.optional(),
  dayOfMonth: ScheduleFields.dayOfMonth.optional(),
  dueDays: ScheduleFields.dueDays.optional(),
  /** The next invoice's date (on the schedule's day on or after it). */
  nextDate: day.optional(),
  endDate: day.nullable().optional(),
  template: InvoiceTemplateSchemas[kind].optional(),
});

const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });

const ErrorJson = z.object({ error: z.string(), code: z.string().optional(), details: z.record(z.string(), z.unknown()).optional() });

const RecurringSchema = z.object({
  id: z.guid(), kind: z.enum(['ar', 'ap']), code: z.string(), name: z.string(),
  /** The customer (ar) or supplier (ap). */
  party: z.object({ id: z.guid(), code: z.string(), name: z.string() }),
  frequency: z.enum(FREQUENCIES), dayOfMonth: z.number().int(), dueDays: z.number().int(),
  startDate: z.string(), endDate: z.string().nullable(), nextDate: z.string().nullable(),
  status: z.enum(['ACTIVE', 'PAUSED', 'ENDED']), lastError: ErrorJson.nullable(),
  owner: z.object({ id: z.guid(), name: z.string() }), version: z.number().int(),
  template: z.record(z.string(), z.unknown()),
  currency: z.string(),
  /** Each invoice's total, tax included (in the template's currency). */
  total: z.string(),
  /** The next few dates due. */
  upcoming: z.array(z.string()),
  /** The number the next invoice will have. */
  nextNumber: z.string().nullable(),
  updatedAt: z.string(),
});

const OccurrenceSchema = z.object({
  id: z.guid(), date: z.string(), outcome: z.enum(['CREATED', 'FAILED']), error: ErrorJson.nullable(),
  invoice: z.object({ id: z.guid(), number: z.string(), status: z.string().nullable() }).nullable(),
  madeBy: z.object({ id: z.guid(), name: z.string() }), createdAt: z.string(),
});

const DetailSchema = RecurringSchema.extend({ occurrences: z.array(OccurrenceSchema) });

const stamp = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

type Pg = FastifyInstance['pg'];
type RouteBody = z.infer<typeof RefusalSchema>;

/** A row of SELECT (the party is the customer or the supplier). */
type TemplateRow = RecurringInvoiceRow & { party_code: string; party_name: string; owner_name: string; updated_at: string };
/** One of a template's dates: the invoice made, or why none was. */
type OccurrenceRow = {
  id: string; occurrence_date: string; outcome: z.infer<typeof OccurrenceSchema>['outcome']; error: z.infer<typeof OccurrenceSchema>['error'];
  created_at: string; made_by: string; made_by_name: string; invoice_id: string | null; invoice_number: string; invoice_status: string | null;
};

function toRecurring(row: TemplateRow) {
  const r = normalise(row);
  const { total } = invoiceTotals(r.template.lines ?? []);
  return {
    id: r.id, kind: r.kind === 'AP' ? 'ap' as const : 'ar' as const, code: r.code, name: r.name,
    party: { id: (r.customer_id ?? r.supplier_id)!, code: row.party_code, name: row.party_name },
    frequency: r.frequency, dayOfMonth: r.day_of_month, dueDays: r.due_days,
    startDate: r.start_date, endDate: r.end_date, nextDate: r.next_date, status: r.status, lastError: r.last_error,
    owner: { id: r.owner_id, name: row.owner_name }, version: r.version, template: r.template as Record<string, unknown>,
    currency: r.template.currency, total: Money.toString(total),
    upcoming: r.status === 'ACTIVE' || r.status === 'PAUSED' ? upcoming(r.next_date, r.frequency, r.day_of_month, r.end_date, 3) : [],
    nextNumber: r.next_date ? occurrenceNumber(r.code, r.next_date) : null,
    updatedAt: stamp(row.updated_at),
  };
}

const CHANGED = () => refusal('recurring_invoice_changed', 'The recurring invoice has changed since you loaded it: reload it and try again');
const NOT_FOUND = () => refusal('recurring_invoice_not_found', 'Recurring invoice not found');
const noDates = (from: string, to: string) => refusal('recurring_no_dates', `No date on the schedule falls between ${from} and ${to}`, { from, to });

/** Recurring customer invoices (/recurring-invoices) and supplier invoices (/recurring-supplier-invoices). */
export async function recurringInvoiceRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

  for (const kind of ['ar', 'ap'] as const) {
    const k = KINDS[kind];
    const KIND = kind.toUpperCase() as 'AR' | 'AP';
    const tags = [k.tag];
    const CreateSchema = createSchema(kind);
    const UpdateSchema = updateSchema(kind);
    const base = `/entities/:entityId/${k.path}`;
    const SELECT = `
      SELECT r.*, p.code AS party_code, p.name AS party_name,
             COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS owner_name
      FROM recurring_invoice r JOIN "user" u ON u.id = r.owner_id JOIN ${k.party} p ON p.id = r.${k.partyColumn}`;

    const readOne = async (pg: Pg, entityId: string, id: string) =>
      (await pg.query(`${SELECT} WHERE r.id = $1 AND r.legal_entity_id = $2 AND r.kind = '${KIND}'`, [id, entityId])).rows[0] ?? null;

    const detail = async (pg: Pg, row: TemplateRow) => {
      const occurrences = await pg.query(
        `SELECT o.id, o.occurrence_date::text AS occurrence_date, o.outcome, o.error, o.created_at, o.made_by, o.invoice_id, o.invoice_number,
                COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS made_by_name,
                i.status AS invoice_status
         FROM recurring_invoice_occurrence o
         JOIN "user" u ON u.id = o.made_by
         LEFT JOIN ${k.invoice} i ON i.id = o.invoice_id
         WHERE o.recurring_invoice_id = $1
         ORDER BY o.occurrence_date DESC, o.created_at DESC
         LIMIT 60`,
        [row.id]
      );
      return {
        ...toRecurring(row),
        occurrences: occurrences.rows.map((o: OccurrenceRow) => ({
          id: o.id, date: o.occurrence_date, outcome: o.outcome, error: o.error,
          // A draft deleted since keeps its number; its status is then unknown.
          invoice: o.invoice_id ? { id: o.invoice_id, number: o.invoice_number, status: o.invoice_status ?? null } : null,
          madeBy: { id: o.made_by, name: o.made_by_name }, createdAt: stamp(o.created_at),
        })),
      };
    };

    /** The template's party columns for the shape checked and saved. */
    const shapeOf = (code: string, partyId: string, dueDays: number, template: RecurringInvoiceRow['template']) => ({
      kind: KIND, code, customer_id: kind === 'ar' ? partyId : null, supplier_id: kind === 'ap' ? partyId : null, due_days: dueDays, template,
    });

    fastify.get(base, {
      schema: {
        params: EntityParams,
        response: { 200: z.object({ recurringInvoices: z.array(RecurringSchema) }) },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.read)],
    }, async (request) => {
      const rows = await fastify.pg.query(`${SELECT} WHERE r.legal_entity_id = $1 AND r.kind = '${KIND}' ORDER BY r.code`, [request.params.entityId]);
      return { recurringInvoices: rows.rows.map(toRecurring) };
    });

    fastify.get(`${base}/:id`, {
      schema: {
        params: ItemParams,
        response: { 200: DetailSchema, 404: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.read)],
    }, async (request, reply) => {
      const row = await readOne(fastify.pg, request.params.entityId, request.params.id);
      if (!row) return reply.code(404).send(NOT_FOUND());
      return detail(fastify.pg, row);
    });

    /** A new template; its first invoice must pass the checks of one typed in. Whoever saves it owns it. */
    fastify.post(base, {
      schema: {
        params: EntityParams,
        body: CreateSchema,
        response: { 201: DetailSchema, 400: RefusalSchema, 409: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.manage)],
    }, async (request, reply) => {
      const { entityId } = request.params;
      const body = request.body;
      const { tenantId, userId } = user(request);
      const next = firstOccurrence(body.startDate, body.dayOfMonth);
      if (body.endDate && body.endDate < next) return reply.code(400).send(noDates(body.startDate, body.endDate));
      const shape = shapeOf(body.code || 'NEW', body.partyId, body.dueDays, body.template);
      const problem = await templateProblem(fastify, tenantId, entityId, shape, next);
      if (problem) return reply.code(problem.status as 400).send(problem.body as RouteBody);
      const taken = await fastify.pg.query('SELECT 1 FROM recurring_invoice WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, body.code]);
      if (taken.rows.length > 0) {
        return reply.code(409).send(refusal('recurring_invoice_code_taken', `A recurring invoice ${body.code} already exists`, { code: body.code }));
      }
      const created = await fastify.pg.transaction(async (client) => {
        const code = body.code || await takeSeriesNumber(client, entityId, 'RECURRING_INVOICE', body.startDate);
        return code ? client.query(
        `INSERT INTO recurring_invoice (tenant_id, legal_entity_id, kind, code, name, customer_id, supplier_id, frequency, day_of_month, due_days,
           start_date, end_date, next_date, template, owner_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15) RETURNING id`,
        [tenantId, entityId, KIND, code, body.name, shape.customer_id, shape.supplier_id, body.frequency, body.dayOfMonth, body.dueDays,
          body.startDate, body.endDate ?? null, next, JSON.stringify(body.template), userId]
        ) : null;
      });
      if (!created) return reply.code(400).send(refusal('recurring_invoice_code_needed', 'Give the recurring invoice a code: its numbering series is stopped'));
      reply.code(201);
      return detail(fastify.pg, await readOne(fastify.pg, entityId, created.rows[0].id));
    });

    /** Changes a template that has not ended; whoever saves it becomes its owner (prepares its invoices). */
    fastify.patch(`${base}/:id`, {
      schema: {
        params: ItemParams,
        body: UpdateSchema,
        response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.manage)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const body = request.body;
      const row = await readOne(fastify.pg, entityId, id);
      if (!row) return reply.code(404).send(NOT_FOUND());
      const t = normalise(row);
      if (t.version !== body.expectedVersion) {
        return reply.code(409).send(refusal('recurring_invoice_changed', 'The recurring invoice has changed since you loaded it: reload it and try again',
          { expected: body.expectedVersion, current: t.version }));
      }
      if (t.status === 'ENDED') return reply.code(409).send(refusal('recurring_invoice_ended', 'The recurring invoice has ended: make a new one'));
      const frequency = body.frequency ?? t.frequency;
      const dayOfMonth = body.dayOfMonth ?? t.day_of_month;
      const next = firstOccurrence(body.nextDate ?? t.next_date ?? t.start_date, dayOfMonth);
      const endDate = body.endDate === undefined ? t.end_date : body.endDate;
      if (endDate && endDate < next) return reply.code(400).send(noDates(next, endDate));
      const shape = shapeOf(t.code, body.partyId ?? (t.customer_id ?? t.supplier_id)!, body.dueDays ?? t.due_days, body.template ?? t.template);
      const problem = await templateProblem(fastify, user(request).tenantId, entityId, shape, next);
      if (problem) return reply.code(problem.status as 400).send(problem.body as RouteBody);
      const saved = await fastify.pg.query(
        `UPDATE recurring_invoice SET name = $3, customer_id = $4, supplier_id = $5, frequency = $6, day_of_month = $7, due_days = $8,
           next_date = $9, end_date = $10, template = $11, owner_id = $12, updated_at = now(), version = version + 1
         WHERE id = $1 AND version = $2 RETURNING id`,
        [id, body.expectedVersion, body.name ?? t.name, shape.customer_id, shape.supplier_id, frequency, dayOfMonth, shape.due_days, next, endDate,
          JSON.stringify(shape.template), user(request).userId]
      );
      if (saved.rows.length === 0) return reply.code(409).send(CHANGED());
      return detail(fastify.pg, await readOne(fastify.pg, entityId, id));
    });

    fastify.post(`${base}/:id/pause`, {
      schema: {
        params: ItemParams, body: VersionSchema,
        response: { 200: DetailSchema, 404: RefusalSchema, 409: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.manage)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const changed = await fastify.pg.query(
        `UPDATE recurring_invoice SET status = 'PAUSED', updated_at = now(), version = version + 1
         WHERE id = $1 AND legal_entity_id = $2 AND kind = '${KIND}' AND version = $3 AND status = 'ACTIVE' RETURNING id`,
        [id, entityId, request.body.expectedVersion]
      );
      const row = await readOne(fastify.pg, entityId, id);
      if (!row) return reply.code(404).send(NOT_FOUND());
      if (changed.rows.length === 0) {
        return reply.code(409).send(row.status === 'ACTIVE'
          ? CHANGED()
          : refusal('recurring_invoice_not_active', 'Only an active recurring invoice can be paused', { status: row.status }));
      }
      return detail(fastify.pg, row);
    });

    /**
     * Resumes a paused template from its next date (or `nextDate`, skipping the ones before), after
     * checking that date's invoice would pass. Whoever resumes it becomes its owner.
     */
    fastify.post(`${base}/:id/resume`, {
      schema: {
        params: ItemParams, body: VersionSchema.extend({ nextDate: day.optional() }),
        response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.manage), requirePermission(k.prepare)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const row = await readOne(fastify.pg, entityId, id);
      if (!row) return reply.code(404).send(NOT_FOUND());
      const t = normalise(row);
      if (t.status !== 'PAUSED') {
        return reply.code(409).send(refusal('recurring_invoice_not_paused', 'Only a paused recurring invoice can be resumed', { status: t.status }));
      }
      const next = firstOccurrence(request.body.nextDate ?? t.next_date!, t.day_of_month);
      if (t.end_date && next > t.end_date) return reply.code(400).send(noDates(next, t.end_date));
      const problem = await templateProblem(fastify, user(request).tenantId, entityId, t, next);
      if (problem) return reply.code(problem.status as 400).send(problem.body as RouteBody);
      const changed = await fastify.pg.query(
        `UPDATE recurring_invoice SET status = 'ACTIVE', next_date = $4, last_error = NULL, owner_id = $5, updated_at = now(), version = version + 1
         WHERE id = $1 AND legal_entity_id = $2 AND version = $3 AND status = 'PAUSED' RETURNING id`,
        [id, entityId, request.body.expectedVersion, next, user(request).userId]
      );
      if (changed.rows.length === 0) return reply.code(409).send(CHANGED());
      await withdrawPaused(fastify, id);
      return detail(fastify.pg, await readOne(fastify.pg, entityId, id));
    });

    /** Makes the invoice for the next date now (even before it is due), prepared by the caller. */
    fastify.post(`${base}/:id/run`, {
      schema: {
        params: ItemParams, body: VersionSchema,
        response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
        tags, security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(k.manage), requirePermission(k.prepare)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const row = await readOne(fastify.pg, entityId, id);
      if (!row) return reply.code(404).send(NOT_FOUND());
      const t = normalise(row);
      if (t.version !== request.body.expectedVersion) return reply.code(409).send(CHANGED());
      if (t.status !== 'ACTIVE') {
        return reply.code(409).send(refusal('recurring_invoice_not_active', 'Only an active recurring invoice makes invoices', { status: t.status }));
      }
      const outcome = await makeNextInvoice(fastify, t, user(request).userId, { pauseOnFailure: false });
      if (outcome?.outcome === 'failed') {
        return reply.code(outcome.error.code === 'invoice_number_used' ? 409 : 400).send(outcome.error as RouteBody);
      }
      return detail(fastify.pg, await readOne(fastify.pg, entityId, id));
    });
  }
}
