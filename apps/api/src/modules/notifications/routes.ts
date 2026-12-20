import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { refusal } from '../../utils/refusal.js';
import { z } from 'zod';

/** The signed-in user's own in-app notifications. No permission is needed to read one's own. */

const NotificationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.string(),
  data: z.record(z.string(), z.unknown()),
  legalEntityId: z.string().nullable(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const ListQuerySchema = z.object({
  unread: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const IdParamsSchema = z.object({ id: z.guid() });

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

export async function notificationRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // Newest first. unreadCount counts all unread, whatever the filter and limit.
  fastify.get('/notifications', {
    schema: {
      querystring: ListQuerySchema,
      response: { 200: z.object({ notifications: z.array(NotificationSchema), unreadCount: z.number() }) },
      tags: ['Notifications'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request) => {
    const { tenantId, userId } = request.tenantContext!;
    const { unread, limit } = request.query;
    const rows = await fastify.pg.query(
      `SELECT id, kind, title, body, data, legal_entity_id, read_at, created_at, updated_at
       FROM notification
       WHERE tenant_id = $1 AND user_id = $2 AND ($3::boolean IS NULL OR (read_at IS NULL) = $3::boolean)
       ORDER BY updated_at DESC, id
       LIMIT $4`,
      [tenantId, userId, unread === undefined ? null : unread === 'true', limit]
    );
    const count = await fastify.pg.query(
      'SELECT count(*)::int AS n FROM notification WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL',
      [tenantId, userId]
    );
    return {
      notifications: rows.rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        data: n.data,
        legalEntityId: n.legal_entity_id,
        readAt: iso(n.read_at),
        createdAt: new Date(n.created_at).toISOString(),
        updatedAt: new Date(n.updated_at).toISOString(),
      })),
      unreadCount: count.rows[0].n,
    };
  });

  fastify.post('/notifications/:id/read', {
    schema: { params: IdParamsSchema, tags: ['Notifications'], security: [{ bearerAuth: [] }] },
  }, async (request, reply) => {
    const { tenantId, userId } = request.tenantContext!;
    const result = await fastify.pg.query(
      `UPDATE notification SET read_at = COALESCE(read_at, now())
       WHERE id = $1 AND tenant_id = $2 AND user_id = $3 RETURNING id`,
      [request.params.id, tenantId, userId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('notification_not_found', 'Notification not found'));
      return;
    }
    reply.code(204).send();
  });

  fastify.post('/notifications/read-all', {
    schema: {
      response: { 200: z.object({ updated: z.number() }) },
      tags: ['Notifications'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request) => {
    const { tenantId, userId } = request.tenantContext!;
    const result = await fastify.pg.query(
      'UPDATE notification SET read_at = now() WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL',
      [tenantId, userId]
    );
    return { updated: result.rowCount ?? 0 };
  });
}
