/**
 * The company's sent emails (the email_message outbox), for an administrator:
 * what went, what is waiting and what failed, and sending a failed one again.
 *
 * Only what is needed to follow an email up is shown: who it was for, its
 * subject, kind, status, attempts and the last error. Never the text, which for
 * some kinds holds a link to set a password or confirm an address.
 *
 * A failed email can be sent again unless its text or attachment is gone: the
 * links of SECRET_EMAIL_KINDS are blanked when they fail (the person asks for a
 * new one), and a failed email's attachments are dropped (a scheduled report is
 * run again instead).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { SECRET_EMAIL_KINDS } from '../../services/email.js';

export const READ_PERMISSION = 'notification.email.read';
export const RETRY_PERMISSION = 'notification.email.retry';

/** Kinds that cannot be sent again once failed (the text or attachment is gone). */
export const NOT_RETRIABLE_KINDS = [...SECRET_EMAIL_KINDS, 'report_schedule_run'];

const Status = z.enum(['PENDING', 'SENT', 'FAILED', 'CANCELLED']);

const ListQuery = z.object({
  status: Status.optional(),
  kind: z.string().max(50).optional(),
  /** Matches the address or the subject, any case. */
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  /** Paging: emails created before this one (its id), newest first. */
  before: z.guid().optional(),
});

const EmailMessageSchema = z.object({
  id: z.guid(),
  kind: z.string(),
  to: z.string(),
  subject: z.string(),
  status: Status,
  attempts: z.number(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  /** Whoever the email was queued for or by (the sender of a document, the person invited). */
  user: z.object({ id: z.guid(), name: z.string() }),
  /** Whether it can be sent again now (FAILED, and its text and attachments are still there). */
  retriable: z.boolean(),
});

type Row = {
  id: string; kind: string; to_address: string; subject: string; status: z.infer<typeof Status>; attempts: number;
  last_error: string | null; created_at: Date; sent_at: Date | null; next_attempt_at: Date; user_id: string; user_name: string | null;
};

const SELECT = `
  SELECT m.id, m.kind, m.to_address, m.subject, m.status, m.attempts, m.last_error, m.created_at, m.sent_at, m.next_attempt_at, m.user_id,
         COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS user_name
  FROM email_message m
  JOIN "user" u ON u.id = m.user_id`;

const iso = (value: Date | null) => (value === null ? null : new Date(value).toISOString());

const out = (r: Row): z.infer<typeof EmailMessageSchema> => ({
  id: r.id,
  kind: r.kind,
  to: r.to_address,
  subject: r.subject,
  status: r.status,
  attempts: r.attempts,
  lastError: r.last_error,
  createdAt: new Date(r.created_at).toISOString(),
  sentAt: iso(r.sent_at),
  nextAttemptAt: r.status === 'PENDING' ? iso(r.next_attempt_at) : null,
  user: { id: r.user_id, name: r.user_name ?? '' },
  retriable: r.status === 'FAILED' && !NOT_RETRIABLE_KINDS.includes(r.kind),
});

export async function emailOutboxRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Notifications'];
  const security = [{ bearerAuth: [] }];
  const tenantOf = (request: FastifyRequest) => (request.tenantContext as { tenantId: string }).tenantId;

  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  /** The company's emails, newest first, with how many there are of each status. */
  fastify.get('/email-messages', {
    schema: {
      querystring: ListQuery,
      response: {
        200: z.object({
          emails: z.array(EmailMessageSchema),
          counts: z.object({ PENDING: z.number(), SENT: z.number(), FAILED: z.number(), CANCELLED: z.number() }),
          kinds: z.array(z.string()),
          more: z.boolean(),
        }),
      },
      tags, security,
    },
    preHandler: [requirePermission(READ_PERMISSION)],
  }, async (request) => {
    const tenantId = tenantOf(request);
    const { status, kind, q, limit, before } = request.query;
    const rows = (await fastify.pg.query(
      `${SELECT}
       WHERE m.tenant_id = $1
         AND ($2::text IS NULL OR m.status = $2)
         AND ($3::text IS NULL OR m.kind = $3)
         AND ($4::text IS NULL OR m.to_address ILIKE '%' || $4 || '%' OR m.subject ILIKE '%' || $4 || '%')
         AND ($5::uuid IS NULL OR (m.created_at, m.id) < (SELECT created_at, id FROM email_message WHERE id = $5 AND tenant_id = $1))
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $6`,
      [tenantId, status ?? null, kind ?? null, q ? q.replace(/[\\%_]/g, (c) => `\\${c}`) : null, before ?? null, limit + 1]
    )).rows as Row[];
    const counts = { PENDING: 0, SENT: 0, FAILED: 0, CANCELLED: 0 };
    for (const c of (await fastify.pg.query(
      'SELECT status, count(*)::int AS n FROM email_message WHERE tenant_id = $1 GROUP BY status', [tenantId]
    )).rows as Array<{ status: keyof typeof counts; n: number }>) counts[c.status] = c.n;
    const kinds = (await fastify.pg.query(
      'SELECT DISTINCT kind FROM email_message WHERE tenant_id = $1 ORDER BY kind', [tenantId]
    )).rows.map((r: { kind: string }) => r.kind);
    return { emails: rows.slice(0, limit).map(out), counts, kinds, more: rows.length > limit };
  });

  /** Sends a failed email again: it goes back in the queue with its attempts counted from nought. */
  fastify.post('/email-messages/:id/retry', {
    schema: {
      params: z.object({ id: z.guid() }),
      response: { 200: EmailMessageSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags, security,
    },
    preHandler: [requirePermission(RETRY_PERMISSION)],
  }, async (request, reply) => {
    const tenantId = tenantOf(request);
    const { id } = request.params;
    const outcome = await fastify.pg.transaction(async () => {
      const email = (await fastify.pg.query(
        'SELECT status, kind, to_address FROM email_message WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [id, tenantId]
      )).rows[0] as { status: string; kind: string; to_address: string } | undefined;
      if (!email) return { status: 404 as const, body: refusal('email_not_found', 'No such email') };
      if (email.status !== 'FAILED') {
        return { status: 409 as const, body: refusal('email_retry_not_failed', `Only a failed email can be sent again; this one is ${email.status}`, { status: email.status }) };
      }
      if (NOT_RETRIABLE_KINDS.includes(email.kind)) {
        return {
          status: 409 as const,
          body: refusal('email_retry_gone', 'This email cannot be sent again because its link or attachment was removed when it failed: ask for a new one instead', { kind: email.kind }),
        };
      }
      await fastify.pg.query(
        `UPDATE email_message SET status = 'PENDING', attempts = 0, last_error = NULL, next_attempt_at = now(), updated_at = now() WHERE id = $1`, [id]
      );
      return null;
    });
    if (outcome) return reply.code(outcome.status).send(outcome.body);
    if (fastify.queue) await fastify.queue.send('email_delivery', {});
    const row = (await fastify.pg.query(`${SELECT} WHERE m.id = $1`, [id])).rows[0] as Row;
    return out(row);
  });
}
