import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { PoolClient, QueryResult } from 'pg';
import { z } from 'zod';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { requirePermission } from '../../middleware/auth.js';
import { refusal, refusalOf, type RefusalDetails } from '../../utils/refusal.js';
import { notify, usersWithPermission, withdraw } from '../notifications/notify.js';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<QueryResult> };

/**
 * Reopening a period with approvals (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7.3).
 *
 *   SOFT_CLOSE -> OPEN    controller
 *   CLOSED     -> OPEN    finance director + controller
 *   LOCKED     -> CLOSED  CFO + external auditor, with evidence
 *
 * A user with organization.period.reopen asks, with a reason. Each required
 * capacity is approved by a different user holding its permission, never the
 * requester; the last approval reopens the period (as the requester, with the
 * request's reason) and, when it opens, clears its close checklist. Any of the
 * approvers may reject instead; the requester may cancel. A period has at most
 * one pending request. Approvers and the requester are notified in the app.
 */

export const CAPACITIES = {
  CONTROLLER: { label: 'controller', permission: 'organization.period.reopen_approve_controller' },
  FINANCE_DIRECTOR: { label: 'finance director', permission: 'organization.period.reopen_approve_finance_director' },
  CFO: { label: 'CFO', permission: 'organization.period.reopen_approve_cfo' },
  EXTERNAL_AUDITOR: { label: 'external auditor', permission: 'organization.period.reopen_approve_external_auditor' },
} as const;

export type Capacity = keyof typeof CAPACITIES;

export const REOPEN_RULES: Record<string, { to: string; approvals: Capacity[]; evidence: boolean }> = {
  SOFT_CLOSE: { to: 'OPEN', approvals: ['CONTROLLER'], evidence: false },
  CLOSED: { to: 'OPEN', approvals: ['FINANCE_DIRECTOR', 'CONTROLLER'], evidence: false },
  LOCKED: { to: 'CLOSED', approvals: ['CFO', 'EXTERNAL_AUDITOR'], evidence: true },
};

const CAPACITY_CODES = Object.keys(CAPACITIES) as [Capacity, ...Capacity[]];

const UserRefSchema = z.object({ id: z.string(), email: z.string().nullable() });
const RequestSchema = z.object({
  id: z.string(),
  periodId: z.string(),
  periodName: z.string(),
  fiscalYear: z.number(),
  legalEntityId: z.string(),
  fromState: z.string(),
  toState: z.string(),
  reason: z.string(),
  evidence: z.string().nullable(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']),
  requiredCapacities: z.array(z.enum(CAPACITY_CODES)),
  outstandingCapacities: z.array(z.enum(CAPACITY_CODES)),
  approvals: z.array(z.object({ capacity: z.enum(CAPACITY_CODES), approver: UserRefSchema, note: z.string().nullable(), approvedAt: z.string() })),
  requestedBy: UserRefSchema,
  requestedAt: z.string(),
  resolvedBy: UserRefSchema.nullable(),
  resolvedAt: z.string().nullable(),
  resolutionNote: z.string().nullable(),
});
type ReopenRequest = z.infer<typeof RequestSchema>;

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

/** Capacities still to approve, in the order the rule lists them. */
export function outstanding(required: Capacity[], approved: Capacity[]): Capacity[] {
  return required.filter((c) => !approved.includes(c));
}

/**
 * The capacity a user approves in: the one asked for, or else the only outstanding
 * capacity they hold. Returns an error message when there is none or it is ambiguous.
 */
export function chooseCapacity(
  open: Capacity[],
  held: Capacity[],
  asked?: Capacity
): { capacity: Capacity } | { error: string; status: number; code?: string; details?: RefusalDetails } {
  if (asked) {
    if (!open.includes(asked)) return { status: 409, ...refusal('reopen_capacity_not_needed', `This request does not need ${CAPACITIES[asked].label} approval now`, { capacity: asked }) };
    if (!held.includes(asked)) return { status: 403, ...refusal('reopen_capacity_not_held', `You cannot approve as ${CAPACITIES[asked].label}`, { capacity: asked }) };
    return { capacity: asked };
  }
  const possible = open.filter((c) => held.includes(c));
  if (possible.length === 0) return { status: 403, ...refusal('reopen_no_capacity', 'You cannot give any of the approvals this request still needs') };
  if (possible.length > 1) {
    return { status: 400, ...refusal('reopen_capacity_choose', `Say which approval you give: ${possible.map((c) => `${c} (${CAPACITIES[c].label})`).join(' or ')}`) };
  }
  return { capacity: possible[0]! };
}

const REQUEST_SELECT = `
  SELECT r.*, p.period_number, p.name AS period_name, fc.year AS fiscal_year,
    ru.email AS requested_by_email, xu.email AS resolved_by_email,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object('capacity', a.capacity, 'approverId', a.approver_id, 'email', au.email,
        'note', a.note, 'approvedAt', a.approved_at) ORDER BY a.approved_at)
      FROM period_reopen_approval a LEFT JOIN "user" au ON au.id = a.approver_id
      WHERE a.request_id = r.id), '[]') AS approvals
  FROM period_reopen_request r
  JOIN period p ON p.id = r.period_id
  JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
  LEFT JOIN "user" ru ON ru.id = r.requested_by
  LEFT JOIN "user" xu ON xu.id = r.resolved_by`;

/** A row of REQUEST_SELECT. */
type RequestRow = {
  id: string; period_id: string; period_name: string | null; period_number: number; fiscal_year: number; legal_entity_id: string;
  from_state: string; to_state: string; reason: string; evidence: string | null; status: ReopenRequest['status'];
  required_capacities: Capacity[]; requested_by: string; requested_by_email: string | null; requested_at: Date | string;
  resolved_by: string | null; resolved_by_email: string | null; resolved_at: Date | string | null; resolution_note: string | null;
  approvals: Array<{ capacity: Capacity; approverId: string; email: string | null; note: string | null; approvedAt: string }>;
};

function toRequest(row: RequestRow): ReopenRequest {
  const approvals = row.approvals.map((a) => ({
    capacity: a.capacity,
    approver: { id: a.approverId, email: a.email ?? null },
    note: a.note ?? null,
    approvedAt: iso(a.approvedAt)!,
  }));
  const required = row.required_capacities;
  return {
    id: row.id,
    periodId: row.period_id,
    periodName: row.period_name || `Period ${row.period_number}`,
    fiscalYear: row.fiscal_year,
    legalEntityId: row.legal_entity_id,
    fromState: row.from_state,
    toState: row.to_state,
    reason: row.reason,
    evidence: row.evidence,
    status: row.status,
    requiredCapacities: required,
    outstandingCapacities: row.status === 'PENDING' ? outstanding(required, approvals.map((a) => a.capacity)) : [],
    approvals,
    requestedBy: { id: row.requested_by, email: row.requested_by_email },
    requestedAt: iso(row.requested_at)!,
    resolvedBy: row.resolved_by ? { id: row.resolved_by, email: row.resolved_by_email } : null,
    resolvedAt: iso(row.resolved_at),
    resolutionNote: row.resolution_note,
  };
}

async function loadRequest(db: Queryable, id: string): Promise<ReopenRequest | null> {
  const result = await db.query(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  return result.rows.length ? toRequest(result.rows[0]) : null;
}

/** Which of the capacities' permissions the user holds right now, per the database. */
async function permissionsHeldNow(fastify: FastifyInstance, tenantId: string, userId: string, capacities: Capacity[]): Promise<string[]> {
  const held: string[] = [];
  for (const capacity of capacities) {
    const permission = CAPACITIES[capacity].permission;
    if ((await usersWithPermission(fastify, tenantId, [permission])).includes(userId)) held.push(permission);
  }
  return held;
}

const heldCapacities = (permissions: string[]) => CAPACITY_CODES.filter((c) => permissions.includes(CAPACITIES[c].permission));
const labels = (capacities: Capacity[]) => capacities.map((c) => CAPACITIES[c].label).join(' and ');
const requestKey = (id: string) => `reopen-request:${id}`;

/** Tells whoever can still approve (but did not ask) that the request waits for them; withdraws it from the rest. */
async function notifyApprovers(fastify: FastifyInstance, db: Queryable, tenantId: string, request: ReopenRequest): Promise<void> {
  const open = request.outstandingCapacities;
  const already = new Set([request.requestedBy.id, ...request.approvals.map((a) => a.approver.id)]);
  const users = (await usersWithPermission(fastify, tenantId, open.map((c) => CAPACITIES[c].permission))).filter((u) => !already.has(u));
  await withdraw(db, requestKey(request.id), users);
  await notify(db, {
    tenantId, entityId: request.legalEntityId, userIds: users,
    kind: 'period_reopen_request',
    title: `Approve reopening ${request.periodName} ${request.fiscalYear}`,
    body: `${request.requestedBy.email ?? 'A user'} asks to move ${request.periodName} ${request.fiscalYear} from ${request.fromState} to ${request.toState}: `
      + `${request.reason} Still needed: ${labels(open)} approval.`,
    // The facts the reader's screen words the notice from.
    data: {
      requestId: request.id, periodId: request.periodId, periodName: request.periodName, fiscalYear: request.fiscalYear,
      requestedBy: request.requestedBy.email ?? null, fromState: request.fromState, toState: request.toState, reason: request.reason, outstanding: open,
    },
    dedupeKey: requestKey(request.id),
  });
}

/** Ends the approvers' notifications and tells the requester the outcome (unless they cancelled). */
async function notifyOutcome(db: Queryable, tenantId: string, request: ReopenRequest): Promise<void> {
  await withdraw(db, requestKey(request.id));
  if (request.status === 'CANCELLED' && request.resolvedBy?.id === request.requestedBy.id) return;
  const outcome = request.status === 'APPROVED'
    ? `was approved: ${request.periodName} ${request.fiscalYear} is now ${request.toState}.`
    : request.status === 'REJECTED'
      ? `was rejected by ${request.resolvedBy?.email ?? 'an approver'}: ${request.resolutionNote}`
      : `was cancelled: ${request.resolutionNote}`;
  await notify(db, {
    tenantId, entityId: request.legalEntityId, userIds: [request.requestedBy.id],
    kind: 'period_reopen_decision',
    title: `Reopening ${request.periodName} ${request.fiscalYear}: ${request.status.toLowerCase()}`,
    body: `Your request to reopen ${request.periodName} ${request.fiscalYear} ${outcome}`,
    data: {
      requestId: request.id, periodId: request.periodId, periodName: request.periodName, fiscalYear: request.fiscalYear,
      status: request.status, toState: request.toState, resolvedBy: request.resolvedBy?.email ?? null, note: request.resolutionNote ?? null,
    },
    dedupeKey: `reopen-decision:${request.id}`,
  });
}

const PeriodParamsSchema = z.object({ id: z.string().uuid() });
const EntityParamsSchema = z.object({ entityId: z.string().uuid() });
const CreateSchema = z.object({
  reason: z.string().trim().min(1, 'A reason is required').max(2000),
  evidence: z.string().trim().max(4000).optional(),
});
const ApproveSchema = z.object({ capacity: z.enum(CAPACITY_CODES).optional(), note: z.string().trim().max(2000).optional() });
const RejectSchema = z.object({ note: z.string().trim().min(1, 'Say why the request is rejected').max(2000) });
const ListQuerySchema = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional() });
const security = [{ bearerAuth: [] }];
/** The signed-in user and tenant (set by the hook that registers these routes). */
const actor = (request: { tenantContext?: unknown }) => request.tenantContext as { tenantId: string; userId: string };

type Outcome = { status: number; error?: string; code?: string; details?: RefusalDetails; request?: ReopenRequest };

/** Registered by organizationRoutes (its hook authenticates and sets the tenant). */
export async function reopenRequestRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const send = (reply: FastifyReply, outcome: Outcome) =>
    outcome.error ? reply.code(outcome.status).send(refusalOf(outcome)) : reply.code(outcome.status).send(outcome.request);

  fastify.post('/periods/:id/reopen-requests', {
    schema: { params: PeriodParamsSchema, body: CreateSchema, response: { 201: RequestSchema }, tags: ['Periods'], security },
    preHandler: [requirePermission('organization.period.reopen')],
  }, async (request, reply) => {
    const { tenantId, userId } = actor(request);
    const { reason, evidence } = request.body;
    const outcome: Outcome = await fastify.pg.transaction(async (client) => {
      const period = await client.query(
        `SELECT p.state, fc.legal_entity_id FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
         WHERE p.id = $1 FOR UPDATE OF p`,
        [request.params.id]
      );
      if (period.rows.length === 0) return { status: 404, ...refusal('period_not_found', 'Period not found') };
      const { state, legal_entity_id: entityId } = period.rows[0];
      const rule = REOPEN_RULES[state];
      if (!rule) return { status: 409, ...refusal('period_not_reopenable', `A ${state} period cannot be reopened`, { state }) };
      if (rule.evidence && !evidence) return { status: 400, ...refusal('reopen_evidence_needed', 'Unlocking a locked period needs evidence') };
      const pending = await client.query(`SELECT id FROM period_reopen_request WHERE period_id = $1 AND status = 'PENDING'`, [request.params.id]);
      if (pending.rows.length > 0) return { status: 409, ...refusal('reopen_already_pending', 'This period already has a pending reopen request') };
      const id = (await client.query(
        `INSERT INTO period_reopen_request
           (tenant_id, legal_entity_id, period_id, from_state, to_state, reason, evidence, required_capacities, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [tenantId, entityId, request.params.id, state, rule.to, reason, evidence || null, rule.approvals, userId]
      )).rows[0].id;
      const created = (await loadRequest(client, id))!;
      await notifyApprovers(fastify, client, tenantId, created);
      return { status: 201, request: created };
    });
    return send(reply, outcome);
  });

  fastify.get('/periods/:id/reopen-requests', {
    schema: { params: PeriodParamsSchema, response: { 200: z.object({ requests: z.array(RequestSchema) }) }, tags: ['Periods'], security },
    preHandler: [requirePermission('organization.period.read')],
  }, async (request) => {
    const result = await fastify.pg.query(`${REQUEST_SELECT} WHERE r.period_id = $1 ORDER BY r.requested_at DESC`, [request.params.id]);
    return { requests: result.rows.map(toRequest) };
  });

  fastify.get('/entities/:entityId/reopen-requests', {
    schema: {
      params: EntityParamsSchema, querystring: ListQuerySchema,
      response: { 200: z.object({ requests: z.array(RequestSchema) }) }, tags: ['Periods'], security,
    },
    preHandler: [requireEntityContext, requirePermission('organization.period.read')],
  }, async (request) => {
    const result = await fastify.pg.query(
      `${REQUEST_SELECT} WHERE r.legal_entity_id = $1 AND ($2::text IS NULL OR r.status = $2) ORDER BY r.requested_at DESC`,
      [request.params.entityId, request.query.status ?? null]
    );
    return { requests: result.rows.map(toRequest) };
  });

  // Locks the request (and its period), checks it is pending and still applies, then runs `work`.
  async function onPending(id: string, tenantId: string, work: (client: PoolClient, req: ReopenRequest) => Promise<Outcome>): Promise<Outcome> {
    return fastify.pg.transaction(async (client) => {
      const row = await client.query('SELECT period_id FROM period_reopen_request WHERE id = $1', [id]);
      if (row.rows.length === 0) return { status: 404, ...refusal('reopen_request_not_found', 'Reopen request not found') };
      const period = await client.query('SELECT state FROM period WHERE id = $1 FOR UPDATE', [row.rows[0].period_id]);
      await client.query('SELECT 1 FROM period_reopen_request WHERE id = $1 FOR UPDATE', [id]);
      const req = (await loadRequest(client, id))!;
      if (req.status !== 'PENDING') return { status: 409, ...refusal('reopen_request_done', `The reopen request is already ${req.status.toLowerCase()}`, { reopenStatus: req.status }) };
      if (period.rows[0].state !== req.fromState) {
        // The period moved on (closed again, or reopened another way): the request no longer applies.
        await client.query(
          `UPDATE period_reopen_request SET status = 'CANCELLED', resolved_at = now(), resolution_note = $2 WHERE id = $1`,
          [id, `The period is now ${period.rows[0].state}`]
        );
        await notifyOutcome(client, tenantId, (await loadRequest(client, id))!);
        return { status: 409, ...refusal('reopen_request_lapsed', `The period is now ${period.rows[0].state}; the request no longer applies and was cancelled`, { state: period.rows[0].state }) };
      }
      return work(client, req);
    });
  }

  fastify.post('/reopen-requests/:id/approve', {
    schema: { params: PeriodParamsSchema, body: ApproveSchema, response: { 200: RequestSchema }, tags: ['Periods'], security },
  }, async (request, reply) => {
    const { tenantId, userId } = actor(request);
    // The token's permissions, narrowed to grants still in force (an external
    // auditor's engagement may have ended or been withdrawn since sign-in).
    const current = await permissionsHeldNow(fastify, tenantId, userId, heldCapacities(request.user?.permissions ?? []));
    const held = heldCapacities(current);
    const outcome = await onPending(request.params.id, tenantId, async (client, req) => {
      if (req.requestedBy.id === userId) return { status: 403, ...refusal('sod_own_reopen', 'Segregation of duties: you cannot approve your own reopen request') };
      if (req.approvals.some((a) => a.approver.id === userId)) return { status: 409, ...refusal('reopen_already_approved', 'You have already approved this request') };
      const chosen = chooseCapacity(req.outstandingCapacities, held, request.body.capacity);
      if ('error' in chosen) return { status: chosen.status, ...refusalOf(chosen) };
      await client.query(
        `INSERT INTO period_reopen_approval (tenant_id, request_id, capacity, approver_id, note) VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, req.id, chosen.capacity, userId, request.body.note || null]
      );
      if (outstanding(req.outstandingCapacities, [chosen.capacity]).length > 0) {
        const updated = (await loadRequest(client, req.id))!;
        await notifyApprovers(fastify, client, tenantId, updated);
        return { status: 200, request: updated };
      }
      // Last approval: reopen, as the requester asked.
      await client.query(
        `UPDATE period SET state = $2::text, reopened_at = now(), reopened_by = $3, reopen_reason = $4,
           closed_at = CASE WHEN $2::text = 'OPEN' THEN NULL ELSE closed_at END,
           closed_by = CASE WHEN $2::text = 'OPEN' THEN NULL ELSE closed_by END,
           locked_at = NULL, locked_by = NULL
         WHERE id = $1`,
        [req.periodId, req.toState, req.requestedBy.id, req.reason]
      );
      // What made the period ready to close may no longer hold: its checklist starts again.
      if (req.toState === 'OPEN') await client.query('DELETE FROM period_close_task WHERE period_id = $1', [req.periodId]);
      await client.query(
        `UPDATE period_reopen_request SET status = 'APPROVED', resolved_by = $2, resolved_at = now() WHERE id = $1`, [req.id, userId]
      );
      const done = (await loadRequest(client, req.id))!;
      await notifyOutcome(client, tenantId, done);
      return { status: 200, request: done };
    });
    return send(reply, outcome);
  });

  fastify.post('/reopen-requests/:id/reject', {
    schema: { params: PeriodParamsSchema, body: RejectSchema, response: { 200: RequestSchema }, tags: ['Periods'], security },
  }, async (request, reply) => {
    const { tenantId, userId } = actor(request);
    // The token's permissions, narrowed to grants still in force (an external
    // auditor's engagement may have ended or been withdrawn since sign-in).
    const current = await permissionsHeldNow(fastify, tenantId, userId, heldCapacities(request.user?.permissions ?? []));
    const held = heldCapacities(current);
    const outcome = await onPending(request.params.id, tenantId, async (client, req) => {
      if (req.requestedBy.id === userId) return { status: 403, ...refusal('reopen_reject_own', 'Cancel your own request instead of rejecting it') };
      if (!req.requiredCapacities.some((c) => held.includes(c))) return { status: 403, ...refusal('reopen_reject_not_approver', 'Only an approver of this request can reject it') };
      await client.query(
        `UPDATE period_reopen_request SET status = 'REJECTED', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`,
        [req.id, userId, request.body.note]
      );
      const done = (await loadRequest(client, req.id))!;
      await notifyOutcome(client, tenantId, done);
      return { status: 200, request: done };
    });
    return send(reply, outcome);
  });

  fastify.post('/reopen-requests/:id/cancel', {
    schema: { params: PeriodParamsSchema, response: { 200: RequestSchema }, tags: ['Periods'], security },
  }, async (request, reply) => {
    const { tenantId, userId } = actor(request);
    const outcome = await onPending(request.params.id, tenantId, async (client, req) => {
      if (req.requestedBy.id !== userId) return { status: 403, ...refusal('reopen_cancel_not_owner', 'Only the user who asked can cancel a reopen request') };
      await client.query(
        `UPDATE period_reopen_request SET status = 'CANCELLED', resolved_by = $2, resolved_at = now(), resolution_note = 'Cancelled by the requester'
         WHERE id = $1`,
        [req.id, userId]
      );
      const done = (await loadRequest(client, req.id))!;
      await notifyOutcome(client, tenantId, done);
      return { status: 200, request: done };
    });
    return send(reply, outcome);
  });
}
