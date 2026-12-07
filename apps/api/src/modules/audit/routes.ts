import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticateToken, requirePermission } from '../../middleware/auth.js';
import { requireTenantContext, requireEntityContext } from '../../middleware/tenant-context.js';

const AuditQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
  actorId: z.string().uuid().optional(),
  action: z.string().max(100).optional(),
  subjectType: z.string().max(100).optional(),
  subjectId: z.string().uuid().optional(),
  result: z.enum(['SUCCESS', 'FAILURE', 'DENIED']).optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  correlationId: z.string().uuid().optional(),
});

export async function auditRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // List audit events
  fastify.get('/', {
    schema: {
      querystring: AuditQuerySchema,
      response: {
        200: z.object({
          events: z.array(z.object({
            id: z.string().uuid(),
            timestamp: z.string(),
            correlationId: z.string().uuid().nullable(),
            actorType: z.string(),
            actorId: z.string().uuid().nullable(),
            actorIp: z.string().nullable(),
            action: z.string(),
            subjectType: z.string(),
            subjectId: z.string().uuid().nullable(),
            tenantId: z.string().uuid(),
            legalEntityId: z.string().uuid().nullable(),
            result: z.string(),
            errorCode: z.string().nullable(),
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.read')],
  }, async (request, reply) => {
    const { limit, cursor, actorId, action, subjectType, subjectId, result: resultFilter, fromDate, toDate, correlationId } = request.query;
    const tenantId = request.tenantContext!.tenantId;

    let query = `
      SELECT id, timestamp, correlation_id, actor_type, actor_id, actor_ip, action,
             subject_type, subject_id, tenant_id, legal_entity_id, result, error_code
      FROM audit_event
      WHERE tenant_id = $1
    `;
    const params: unknown[] = [tenantId];

    if (actorId) {
      params.push(actorId);
      query += ` AND actor_id = $${params.length}`;
    }
    if (action) {
      params.push(action);
      query += ` AND action = $${params.length}`;
    }
    if (subjectType) {
      params.push(subjectType);
      query += ` AND subject_type = $${params.length}`;
    }
    if (subjectId) {
      params.push(subjectId);
      query += ` AND subject_id = $${params.length}`;
    }
    if (resultFilter) {
      params.push(resultFilter);
      query += ` AND result = $${params.length}`;
    }
    if (fromDate) {
      params.push(fromDate);
      query += ` AND timestamp >= $${params.length}`;
    }
    if (toDate) {
      params.push(toDate);
      query += ` AND timestamp <= $${params.length}`;
    }
    if (correlationId) {
      params.push(correlationId);
      query += ` AND correlation_id = $${params.length}`;
    }

    if (cursor) {
      params.push(cursor);
      query += ` AND id > $${params.length}`;
    }

    query += ` ORDER BY timestamp DESC LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const events = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? events[events.length - 1].id : null;

    reply.send({
      events: events.map(e => ({
        id: e.id,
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
      })),
      nextCursor,
    });
  });

  // Get audit event detail
  fastify.get<{
    Params: z.ZodSchema<{ id: string }>;
  }>('/:id', {
    schema: {
      params: z.object({ id: z.string().uuid() }),
      response: {
        200: z.object({
          id: z.string().uuid(),
          timestamp: z.string(),
          correlationId: z.string().uuid().nullable(),
          actorType: z.string(),
          actorId: z.string().uuid().nullable(),
          actorIp: z.string().nullable(),
          actorUserAgent: z.string().nullable(),
          action: z.string(),
          subjectType: z.string(),
          subjectId: z.string().uuid().nullable(),
          tenantId: z.string().uuid(),
          legalEntityId: z.string().uuid().nullable(),
          beforeState: z.record(z.string(), z.unknown()).nullable(),
          afterState: z.record(z.string(), z.unknown()).nullable(),
          result: z.string(),
          errorCode: z.string().nullable(),
          metadata: z.record(z.string(), z.unknown()),
          previousHash: z.string().nullable(),
          rowHash: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.read')],
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(
      'SELECT * FROM audit_event WHERE id = $1 AND tenant_id = $2',
      [id, request.tenantContext!.tenantId]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Audit event not found' });
      return;
    }

    const event = result.rows[0];
    reply.send({
      id: event.id,
      timestamp: event.timestamp,
      correlationId: event.correlation_id,
      actorType: event.actor_type,
      actorId: event.actor_id,
      actorIp: event.actor_ip,
      actorUserAgent: event.actor_user_agent,
      action: event.action,
      subjectType: event.subject_type,
      subjectId: event.subject_id,
      tenantId: event.tenant_id,
      legalEntityId: event.legal_entity_id,
      beforeState: event.before_state,
      afterState: event.after_state,
      result: event.result,
      errorCode: event.error_code,
      metadata: event.metadata,
      previousHash: event.previous_hash ? event.previous_hash.toString('hex') : null,
      rowHash: event.row_hash.toString('hex'),
    });
  });

  // Export audit events (for compliance)
  fastify.get('/export', {
    schema: {
      querystring: z.object({
        fromDate: z.string().datetime(),
        toDate: z.string().datetime(),
        format: z.enum(['csv', 'json']).default('csv'),
      }),
      response: {
        200: z.object({
          data: z.string(),
          filename: z.string(),
        }),
      },
      tags: ['Audit'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('audit.export')],
  }, async (request, reply) => {
    const { fromDate, toDate, format } = request.query;
    const tenantId = request.tenantContext!.tenantId;

    const result = await fastify.pg.query(
      `SELECT * FROM audit_event
       WHERE tenant_id = $1 AND timestamp >= $2 AND timestamp <= $3
       ORDER BY timestamp ASC`,
      [tenantId, fromDate, toDate]
    );

    let data: string;
    if (format === 'csv') {
      const headers = ['id', 'timestamp', 'correlation_id', 'actor_type', 'actor_id', 'actor_ip', 'action', 'subject_type', 'subject_id', 'tenant_id', 'legal_entity_id', 'result', 'error_code'];
      const rows = result.rows.map(row => headers.map(h => JSON.stringify(row[h] || '')).join(','));
      data = [headers.join(','), ...rows].join('\n');
    } else {
      data = JSON.stringify(result.rows, null, 2);
    }

    const filename = `audit-export-${fromDate}-to-${toDate}.${format === 'csv' ? 'csv' : 'json'}`;
    reply.send({ data, filename });
  });
}