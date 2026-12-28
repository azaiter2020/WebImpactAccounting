/**
 * Settings › Webhooks (integration.webhook.manage): subscriptions to business events,
 * their signing secret (shown once, when made or replaced), a test event, and the
 * recent deliveries with a way to try a failed one again. Delivery is in webhooks.ts.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { parseRequest } from '../../utils/request-validation.js';
import { RefusalSchema } from '../../utils/refusal.js';
import {
  TEST_EVENT, WEBHOOK_EVENTS, ENDPOINT_PROBLEMS, endpointProblemCode, httpTransport, newSigningSecret, sendTestEvent, type WebhookTransport,
} from './webhooks.js';

/** At most this many subscriptions per company. */
export const MAX_SUBSCRIPTIONS = 20;

const CreateSchema = z.object({
  endpointUrl: z.string().trim().min(1).max(2000),
  eventTypes: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  description: z.string().trim().max(200).optional(),
}).strict();

const UpdateSchema = z.object({
  endpointUrl: z.string().trim().min(1).max(2000).optional(),
  eventTypes: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional(),
  description: z.string().trim().max(200).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

const IdParams = z.object({ id: z.guid() });

type Row = {
  id: string; endpoint_url: string; event_types: string[]; description: string | null; is_active: boolean; status: string;
  disabled_reason: string | null; consecutive_failures: number; created_at: Date; updated_at: Date;
  last_status?: string | null; last_at?: Date | null; last_http_status?: number | null; last_error?: string | null;
};
const COLUMNS = `s.id, s.endpoint_url, s.event_types, s.description, s.is_active, s.status, s.disabled_reason,
  s.consecutive_failures, s.created_at, s.updated_at`;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const body = (s: Row) => ({
  id: s.id, endpointUrl: s.endpoint_url, eventTypes: s.event_types, description: s.description, isActive: s.is_active,
  disabledReason: s.disabled_reason, consecutiveFailures: s.consecutive_failures,
  createdAt: iso(s.created_at), updatedAt: iso(s.updated_at),
  lastDelivery: s.last_status ? { status: s.last_status, at: iso(s.last_at), httpStatus: s.last_http_status ?? null, error: s.last_error ?? null } : null,
});

/** What the routes answer. Loose: extra fields pass through. The signing secret is answered only when made. */
const WebhookRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;
const stamp = z.string().nullable();
const WebhookOut = z.object({
  id: z.string(), endpointUrl: z.string(), eventTypes: z.array(z.string()), description: z.string().nullable(), isActive: z.boolean(),
  disabledReason: z.string().nullable(), consecutiveFailures: z.number().int(), createdAt: stamp, updatedAt: stamp,
  lastDelivery: z.object({ status: z.string(), at: stamp, httpStatus: z.number().int().nullable(), error: z.string().nullable() }).loose().nullable(),
}).loose();
const WebhookSecretOut = WebhookOut.extend({ signingSecret: z.string() }).loose();
const WebhookListOut = z.object({ webhooks: z.array(WebhookOut), events: z.array(z.string()) });
const TestOut = z.object({ delivered: z.boolean(), httpStatus: z.number().int().nullable(), error: z.string().nullable() }).loose();
const DeliveriesOut = z.object({
  deliveries: z.array(z.object({
    id: z.string(), eventId: z.string().nullable(), eventType: z.string(), test: z.boolean(), status: z.string(), attempts: z.number().int(),
    httpStatus: z.number().int().nullable(), error: z.string().nullable(), responseMs: z.number().nullable(), nextAttemptAt: stamp, deliveredAt: stamp, createdAt: stamp,
  }).loose()),
});
const QueuedOut = z.object({ queued: z.boolean() });

type Req = FastifyRequest & { tenantContext: { tenantId: string; userId: string } };

export async function webhookRoutes(fastify: FastifyInstance, transport: () => WebhookTransport = () => httpTransport()): Promise<void> {
  const guard = { preHandler: [requirePermission('integration.webhook.manage')] };
  const one = async (id: string) => (await fastify.pg.query(`SELECT ${COLUMNS} FROM webhook_subscription s WHERE s.id = $1`, [id])).rows[0] as Row | undefined;

  fastify.get('/integrations/webhooks', { ...guard, schema: { response: { 200: WebhookListOut } } }, async (_request: FastifyRequest, reply: FastifyReply) => {
    const result = await fastify.pg.query(
      `SELECT ${COLUMNS}, d.status AS last_status, COALESCE(d.delivered_at, d.created_at) AS last_at,
              d.last_http_status, d.last_error
         FROM webhook_subscription s
         LEFT JOIN LATERAL (
           SELECT status, delivered_at, created_at, last_http_status, last_error FROM webhook_delivery
            WHERE subscription_id = s.id AND attempts > 0 ORDER BY created_at DESC LIMIT 1) d ON true
        ORDER BY s.created_at`
    );
    reply.send({ webhooks: result.rows.map(body), events: WEBHOOK_EVENTS });
  });

  fastify.post('/integrations/webhooks', { ...guard, schema: { body: CreateSchema, response: { 201: WebhookSecretOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const input = (request.body as z.output<typeof CreateSchema>);
    const { tenantId, userId } = (request as Req).tenantContext;
    const problem = endpointProblemCode(input.endpointUrl);
    if (problem) {
      reply.code(400).send({ error: ENDPOINT_PROBLEMS[problem], code: problem });
      return;
    }
    const count = (await fastify.pg.query('SELECT count(*)::int AS n FROM webhook_subscription')).rows[0].n as number;
    if (count >= MAX_SUBSCRIPTIONS) {
      reply.code(409).send({ error: `A company can have at most ${MAX_SUBSCRIPTIONS} webhooks`, code: 'webhook_limit', details: { limit: MAX_SUBSCRIPTIONS } });
      return;
    }
    const secret = newSigningSecret();
    const made = await fastify.pg.query(
      `INSERT INTO webhook_subscription (tenant_id, endpoint_url, event_types, description, signing_secret, status, is_active, created_by)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', true, $6)
       RETURNING ${COLUMNS.replace(/s\./g, '')}`,
      [tenantId, input.endpointUrl, [...new Set(input.eventTypes)], input.description || null, secret, userId]
    );
    // The secret is shown this once; afterwards it can only be replaced.
    reply.code(201).send({ ...body(made.rows[0]), signingSecret: secret });
  });

  fastify.patch('/integrations/webhooks/:id', { ...guard, schema: { body: UpdateSchema, response: { 200: WebhookOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = parseRequest(IdParams, request.params);
    const change = (request.body as z.output<typeof UpdateSchema>);
    const current = await one(id);
    if (!current) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    if (change.endpointUrl !== undefined) {
      const problem = endpointProblemCode(change.endpointUrl);
      if (problem) {
        reply.code(400).send({ error: ENDPOINT_PROBLEMS[problem], code: problem });
        return;
      }
    }
    const reactivated = change.isActive === true && !current.is_active;
    try {
      const updated = await fastify.pg.query(
        `UPDATE webhook_subscription s SET
            endpoint_url = COALESCE($2, endpoint_url),
            event_types = COALESCE($3, event_types),
            description = CASE WHEN $4 THEN $5 ELSE description END,
            is_active = COALESCE($6, is_active),
            status = CASE WHEN COALESCE($6, is_active) THEN 'ACTIVE' ELSE 'DISABLED' END,
            disabled_reason = CASE WHEN $7 THEN NULL WHEN $6 = false THEN 'Switched off by a person' ELSE disabled_reason END,
            consecutive_failures = CASE WHEN $7 THEN 0 ELSE consecutive_failures END,
            updated_at = now()
          WHERE s.id = $1
          RETURNING ${COLUMNS}`,
        [id, change.endpointUrl ?? null, change.eventTypes ? [...new Set(change.eventTypes)] : null,
          change.description !== undefined, change.description || null, change.isActive ?? null, reactivated]
      );
      reply.send(body(updated.rows[0]));
    } catch (error) {
      if ((error as { constraint?: string }).constraint === 'webhook_subscription_active_signed') {
        reply.code(409).send({ error: 'Make a signing secret for it first', code: 'webhook_no_secret' });
        return;
      }
      throw error;
    }
  });

  // A new signing secret, shown once; the old one stops working at once.
  fastify.post('/integrations/webhooks/:id/secret', { ...guard, schema: { response: { 200: WebhookSecretOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = parseRequest(IdParams, request.params);
    const secret = newSigningSecret();
    const updated = await fastify.pg.query(
      `UPDATE webhook_subscription s SET signing_secret = $2, updated_at = now(),
          disabled_reason = CASE WHEN NOT is_active AND signing_secret IS NULL THEN 'Switched off: switch it on when the receiver has the new secret' ELSE disabled_reason END
        WHERE s.id = $1 RETURNING ${COLUMNS}`,
      [id, secret]
    );
    if (updated.rows.length === 0) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    reply.send({ ...body(updated.rows[0]), signingSecret: secret });
  });

  fastify.delete('/integrations/webhooks/:id', guard, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = parseRequest(IdParams, request.params);
    const removed = await fastify.pg.query('DELETE FROM webhook_subscription WHERE id = $1 RETURNING id', [id]);
    if (removed.rows.length === 0) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    reply.code(204).send();
  });

  // Sends a test event now (even while switched off) and says how the endpoint answered.
  fastify.post('/integrations/webhooks/:id/test', { ...guard, schema: { response: { 200: TestOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = parseRequest(IdParams, request.params);
    const { tenantId, userId } = (request as Req).tenantContext;
    if (!(await one(id))) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    const outcome = await sendTestEvent(fastify.pg.system, transport(), tenantId, id, userId);
    if (!outcome) {
      reply.code(409).send({ error: 'Make a signing secret for it first', code: 'webhook_no_secret' });
      return;
    }
    reply.send({ delivered: outcome.status === 'DELIVERED', httpStatus: outcome.httpStatus, error: outcome.error });
  });

  fastify.get('/integrations/webhooks/:id/deliveries', { ...guard, schema: { response: { 200: DeliveriesOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = parseRequest(IdParams, request.params);
    if (!(await one(id))) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    const result = await fastify.pg.query(
      `SELECT id, event_type, status, attempts, last_http_status, last_error, response_ms, next_attempt_at, delivered_at, created_at,
              payload ->> 'id' AS event_id
         FROM webhook_delivery WHERE subscription_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [id]
    );
    reply.send({
      deliveries: result.rows.map((d: Record<string, unknown>) => ({
        id: d['id'], eventId: d['event_id'], eventType: d['event_type'], test: d['event_type'] === TEST_EVENT,
        status: d['status'], attempts: d['attempts'], httpStatus: d['last_http_status'], error: d['last_error'],
        responseMs: d['response_ms'], nextAttemptAt: d['status'] === 'PENDING' ? iso(d['next_attempt_at'] as Date) : null,
        deliveredAt: iso(d['delivered_at'] as Date | null), createdAt: iso(d['created_at'] as Date),
      })),
    });
  });

  // Tries a delivery that gave up (or was cancelled) again from the start, with the same body.
  fastify.post('/integrations/webhooks/:id/deliveries/:deliveryId/retry', { ...guard, schema: { response: { 200: QueuedOut, ...WebhookRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { id, deliveryId } = parseRequest(z.object({ id: z.guid(), deliveryId: z.guid() }), request.params);
    const current = await one(id);
    if (!current) {
      reply.code(404).send({ error: 'Webhook not found', code: 'webhook_not_found' });
      return;
    }
    if (!current.is_active) {
      reply.code(409).send({ error: 'Switch the webhook on first', code: 'webhook_off' });
      return;
    }
    const retried = await fastify.pg.query(
      `UPDATE webhook_delivery SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL, claimed_until = NULL
        WHERE id = $1 AND subscription_id = $2 AND status IN ('FAILED', 'CANCELLED') AND event_type <> $3
        RETURNING id`,
      [deliveryId, id, TEST_EVENT]
    );
    if (retried.rows.length === 0) {
      reply.code(409).send({ error: 'Only a delivery that failed or was cancelled can be tried again', code: 'delivery_not_retryable' });
      return;
    }
    if (fastify.queue) await fastify.queue.send('webhook_delivery', {});
    reply.send({ queued: true });
  });
}
