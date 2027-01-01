import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Buffer } from 'node:buffer';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { hideAudited } from '../../services/field-access.js';

// Events are written by the database (migration 20261207110100) and by
// services/audit.ts. These routes only read them, mounted at /api/v1/audit.
// z.guid() rather than z.uuid(): seeded ids such as aaaaaaaa-...-0001 aren't
// RFC 4122 UUIDs.

const AuditQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.guid().optional(),
  actorId: z.guid().optional(),
  action: z.string().max(100).optional(),
  subjectType: z.string().max(100).optional(),
  subjectId: z.guid().optional(),
  result: z.enum(['SUCCESS', 'FAILURE', 'DENIED']).optional(),
  fromDate: z.string().datetime({ offset: true }).optional(),
  toDate: z.string().datetime({ offset: true }).optional(),
  correlationId: z.guid().optional(),
  /** Row changes by kind (insert, update, delete) or sign-in and security events (auth). */
  actionKind: z.enum(['insert', 'update', 'delete', 'auth']).optional(),
  /** With subjectId: also the files attached to or removed from that record (their own events name it as owner). */
  withFiles: z.enum(['true']).optional(),
});

const AuditSummarySchema = z.object({
  id: z.guid(),
  sequence: z.number(),
  timestamp: z.string(),
  correlationId: z.guid().nullable(),
  actorType: z.string(),
  actorId: z.guid().nullable(),
  actorIp: z.string().nullable(),
  action: z.string(),
  subjectType: z.string(),
  subjectId: z.guid().nullable(),
  tenantId: z.guid(),
  legalEntityId: z.guid().nullable(),
  result: z.string(),
  errorCode: z.string().nullable(),
  /** The person who acted, when they are a member of this tenant. */
  actorEmail: z.string().nullable(),
  actorName: z.string().nullable(),
  /** A file's event: the file's name. */
  fileName: z.string().nullable().optional(),
});

const AuditDetailSchema = AuditSummarySchema.extend({
  actorUserAgent: z.string().nullable(),
  beforeState: z.record(z.string(), z.unknown()).nullable(),
  afterState: z.record(z.string(), z.unknown()).nullable(),
  metadata: z.record(z.string(), z.unknown()),
  previousHash: z.string().nullable(),
  rowHash: z.string(),
});

/** The acting user, seen through RLS: only members of this tenant are named. */
const ACTOR_JOIN = 'LEFT JOIN "user" u ON u.id = e.actor_id';

const hex = (value: Buffer | null) => (value ? value.toString('hex') : null);

/** An audit_event row with its actor (ACTOR_JOIN). */
type EventRow = {
  id: string; seq: string | number; timestamp: string; correlation_id: string | null; actor_type: string; actor_id: string | null;
  actor_ip: string | null; action: string; subject_type: string; subject_id: string | null; tenant_id: string; legal_entity_id: string | null;
  result: string; error_code: string | null; actor_email?: string | null; actor_profile?: { firstName?: string; lastName?: string } | null;
  actor_user_agent: string | null; before_state: Record<string, unknown> | null; after_state: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null; previous_hash: Buffer | null; row_hash: Buffer | null;
  file_name?: string | null;
};

function toSummary(e: EventRow) {
  return {
    id: e.id,
    sequence: Number(e.seq),
    timestamp: e.timestamp,
    correlationId: e.correlation_id,
    actorType: e.actor_type,
    actorId: e.actor_id,
    actorIp: e.actor_ip,
    action: e.action,
    subjectType: e.subject_type,
    subjectId: e.subject_id,
    tenantId: e.tenant_id,
    legalEntityId: e.legal_entity_id,
    result: e.result,
    errorCode: e.error_code,
    actorEmail: e.actor_email ?? null,
    actorName: [e.actor_profile?.firstName, e.actor_profile?.lastName].filter(Boolean).join(' ') || null,
    ...(e.file_name ? { fileName: e.file_name } : {}),
  };
}

/** An event in full; what the reader may not see is left out of its states (services/field-access.ts). */
function toDetail(request: FastifyRequest, e: EventRow) {
  return {
    ...toSummary(e),
    actorUserAgent: e.actor_user_agent,
    beforeState: hideAudited(request, e.subject_type, e.before_state),
    afterState: hideAudited(request, e.subject_type, e.after_state),
    metadata: e.metadata ?? {},
    previousHash: hex(e.previous_hash),
    rowHash: hex(e.row_hash) ?? '',
  };
}

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const plain = typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Text a spreadsheet would run as a formula is written after an apostrophe (numbers stay numbers).
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(plain) && !/^-?\d+(\.\d+)?$/.test(plain) ? `'${plain}` : plain;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function auditRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // List audit events, newest first. cursor = id of the last event of the previous page.
  fastify.get('/', {
    schema: {
      querystring: AuditQuerySchema,
      response: {
        200: z.object({ events: z.array(AuditSummarySchema), nextCursor: z.guid().nullable() }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.read')],
  }, async (request) => {
    const q = request.query as z.infer<typeof AuditQuerySchema>;
    const params: unknown[] = [request.tenantContext!.tenantId];
    let where = 'tenant_id = $1';
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where += ` AND ${clause.replace('?', `$${params.length}`)}`;
    };

    if (q.actorId) add('actor_id = ?', q.actorId);
    if (q.action) add('action = ?', q.action);
    if (q.withFiles && q.subjectId) {
      // The record's own events, and those of files whose owner it is.
      params.push(q.subjectId);
      const id = `$${params.length}`;
      let own = `subject_id = ${id}`;
      if (q.subjectType) { params.push(q.subjectType); own += ` AND subject_type = $${params.length}`; }
      where += ` AND ((${own}) OR (subject_type = 'attachment' AND COALESCE(after_state, before_state)->>'owner_id' = ${id}::text))`;
    } else {
      if (q.subjectType) add('subject_type = ?', q.subjectType);
      if (q.subjectId) add('subject_id = ?', q.subjectId);
    }
    if (q.result) add('result = ?', q.result);
    if (q.fromDate) add('timestamp >= ?', q.fromDate);
    if (q.toDate) add('timestamp <= ?', q.toDate);
    if (q.correlationId) add('correlation_id = ?', q.correlationId);
    if (q.actionKind === 'auth') add("action LIKE ?", 'auth.%');
    else if (q.actionKind) add("action LIKE ?", `%.${q.actionKind}`);
    if (q.cursor) add('seq < (SELECT seq FROM audit_event WHERE id = ?)', q.cursor);

    params.push(q.limit + 1);
    const result = await fastify.pg.query(
      `SELECT e.id, e.seq, e.timestamp, e.correlation_id, e.actor_type, e.actor_id, host(e.actor_ip) AS actor_ip,
              e.action, e.subject_type, e.subject_id, e.tenant_id, e.legal_entity_id, e.result, e.error_code,
              u.email AS actor_email, u.profile AS actor_profile,
              CASE WHEN e.subject_type = 'attachment' THEN COALESCE(e.after_state, e.before_state)->>'file_name' END AS file_name
       FROM (SELECT * FROM audit_event WHERE ${where} ORDER BY seq DESC LIMIT $${params.length}) e
       ${ACTOR_JOIN}
       ORDER BY e.seq DESC`,
      params
    );
    const events = result.rows.slice(0, q.limit);
    const nextCursor = result.rows.length > q.limit ? events[events.length - 1].id : null;
    return { events: events.map(toSummary), nextCursor };
  });

  // Verify the tenant's hash chain.
  fastify.get('/verify', {
    schema: {
      response: {
        200: z.object({ valid: z.boolean(), checked: z.number(), firstInvalidId: z.guid().nullable() }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.read')],
  }, async (request) => {
    const result = await fastify.pg.query(
      'SELECT checked, first_invalid_id FROM verify_audit_chain($1)',
      [request.tenantContext!.tenantId]
    );
    const row = result.rows[0];
    return { valid: row.first_invalid_id === null, checked: Number(row.checked), firstInvalidId: row.first_invalid_id };
  });

  // Export audit events (for compliance).
  fastify.get('/export', {
    schema: {
      querystring: z.object({
        fromDate: z.string().datetime({ offset: true }),
        toDate: z.string().datetime({ offset: true }),
        format: z.enum(['csv', 'json']).default('csv'),
      }),
      response: {
        200: z.object({ data: z.string(), filename: z.string() }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.export')],
  }, async (request) => {
    const { fromDate, toDate, format } = request.query;
    const result = await fastify.pg.query(
      `SELECT e.*, host(e.actor_ip) AS actor_ip, u.email AS actor_email, u.profile AS actor_profile FROM audit_event e ${ACTOR_JOIN}
       WHERE e.tenant_id = $1 AND e.timestamp >= $2 AND e.timestamp <= $3
       ORDER BY e.seq ASC`,
      [request.tenantContext!.tenantId, fromDate, toDate]
    );
    const events = result.rows.map((e) => toDetail(request, e));

    let data: string;
    if (format === 'csv') {
      const columns = Object.keys(AuditDetailSchema.shape) as (keyof ReturnType<typeof toDetail>)[];
      data = [columns.join(','), ...events.map((e) => columns.map((c) => csvCell(e[c])).join(','))].join('\n');
    } else {
      data = JSON.stringify(events, null, 2);
    }

    const stamp = (value: string) => value.replace(/[^0-9A-Za-z-]/g, '');
    return { data, filename: `audit-export-${stamp(fromDate)}-to-${stamp(toDate)}.${format}` };
  });

  // Get one audit event with its states and hashes.
  fastify.get('/:id', {
    schema: {
      params: z.object({ id: z.guid() }),
      response: {
        200: AuditDetailSchema,
        404: RefusalSchema,
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.read')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(
      `SELECT e.*, host(e.actor_ip) AS actor_ip, u.email AS actor_email, u.profile AS actor_profile
       FROM audit_event e ${ACTOR_JOIN} WHERE e.id = $1 AND e.tenant_id = $2`,
      [request.params.id, request.tenantContext!.tenantId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('audit_event_not_found', 'Audit event not found'));
      return;
    }
    return toDetail(request, result.rows[0]);
  });
}
