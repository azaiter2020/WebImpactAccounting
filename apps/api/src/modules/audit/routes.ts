import type { FastifyInstance } from 'fastify';
import type { Buffer } from 'node:buffer';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';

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
});

const AuditDetailSchema = AuditSummarySchema.extend({
  actorUserAgent: z.string().nullable(),
  beforeState: z.record(z.string(), z.unknown()).nullable(),
  afterState: z.record(z.string(), z.unknown()).nullable(),
  metadata: z.record(z.string(), z.unknown()),
  previousHash: z.string().nullable(),
  rowHash: z.string(),
});

const hex = (value: Buffer | null) => (value ? value.toString('hex') : null);

function toSummary(e: any) {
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
  };
}

function toDetail(e: any) {
  return {
    ...toSummary(e),
    actorUserAgent: e.actor_user_agent,
    beforeState: e.before_state,
    afterState: e.after_state,
    metadata: e.metadata ?? {},
    previousHash: hex(e.previous_hash),
    rowHash: hex(e.row_hash) ?? '',
  };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function auditRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', async (request: any, reply: any) => {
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
  }, async (request: any) => {
    const q = request.query as z.infer<typeof AuditQuerySchema>;
    const params: unknown[] = [request.tenantContext!.tenantId];
    let where = 'tenant_id = $1';
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where += ` AND ${clause.replace('?', `$${params.length}`)}`;
    };

    if (q.actorId) add('actor_id = ?', q.actorId);
    if (q.action) add('action = ?', q.action);
    if (q.subjectType) add('subject_type = ?', q.subjectType);
    if (q.subjectId) add('subject_id = ?', q.subjectId);
    if (q.result) add('result = ?', q.result);
    if (q.fromDate) add('timestamp >= ?', q.fromDate);
    if (q.toDate) add('timestamp <= ?', q.toDate);
    if (q.correlationId) add('correlation_id = ?', q.correlationId);
    if (q.cursor) add('seq < (SELECT seq FROM audit_event WHERE id = ?)', q.cursor);

    params.push(q.limit + 1);
    const result = await fastify.pg.query(
      `SELECT id, seq, timestamp, correlation_id, actor_type, actor_id, host(actor_ip) AS actor_ip,
              action, subject_type, subject_id, tenant_id, legal_entity_id, result, error_code
       FROM audit_event WHERE ${where} ORDER BY seq DESC LIMIT $${params.length}`,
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
  }, async (request: any) => {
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
  }, async (request: any) => {
    const { fromDate, toDate, format } = request.query;
    const result = await fastify.pg.query(
      `SELECT *, host(actor_ip) AS actor_ip FROM audit_event
       WHERE tenant_id = $1 AND timestamp >= $2 AND timestamp <= $3
       ORDER BY seq ASC`,
      [request.tenantContext!.tenantId, fromDate, toDate]
    );
    const events = result.rows.map(toDetail);

    let data: string;
    if (format === 'csv') {
      const columns = Object.keys(AuditDetailSchema.shape) as (keyof ReturnType<typeof toDetail>)[];
      data = [columns.join(','), ...events.map((e: any) => columns.map((c) => csvCell(e[c])).join(','))].join('\n');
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
  }, async (request: any, reply: any) => {
    const result = await fastify.pg.query(
      'SELECT *, host(actor_ip) AS actor_ip FROM audit_event WHERE id = $1 AND tenant_id = $2',
      [request.params.id, request.tenantContext!.tenantId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('audit_event_not_found', 'Audit event not found'));
      return;
    }
    return toDetail(result.rows[0]);
  });
}
