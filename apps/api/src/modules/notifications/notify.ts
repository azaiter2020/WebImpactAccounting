import type { FastifyInstance } from 'fastify';
import type { Queryable } from '../../plugins/queryable.js';
/** Writing in-app notifications (table notification) from other modules. */

/** Active members of the tenant who hold any of the permissions through a tenant-wide grant. */
export async function usersWithPermission(fastify: FastifyInstance, tenantId: string, permissions: string[]): Promise<string[]> {
  if (permissions.length === 0) return [];
  const result = await fastify.pg.system.query(
    `SELECT DISTINCT u.id
     FROM "user" u
     JOIN membership m ON m.user_id = u.id AND m.tenant_id = $1 AND m.status = 'ACTIVE'
       AND (m.expires_at IS NULL OR m.expires_at > now())
     JOIN role_assignment ra ON ra.user_id = u.id AND ra.tenant_id = $1 AND ra.scope_type IN ('TENANT', 'GLOBAL')
       AND (ra.expires_at IS NULL OR ra.expires_at > now())
     JOIN role_permission rp ON rp.role_id = ra.role_id AND rp.scope_type IN ('GLOBAL', 'TENANT')
       AND (rp.expires_at IS NULL OR rp.expires_at > now())
     JOIN permission p ON p.id = rp.permission_id AND p.module || '.' || p.action = ANY($2::text[])
     WHERE u.status = 'ACTIVE'
     ORDER BY u.id`,
    [tenantId, permissions]
  );
  return result.rows.map((r: { id: string }) => r.id);
}

export interface NotificationInput {
  tenantId: string;
  entityId: string | null;
  userIds: string[];
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  dedupeKey: string;
}

/**
 * Notifies each user once per dedupe key: a user who already has it gets it
 * updated and unread again. `db` is fastify.pg or a transaction client (tenant set).
 */
export async function notify(db: Queryable, input: NotificationInput): Promise<void> {
  if (input.userIds.length === 0) return;
  await db.query(
    `INSERT INTO notification (tenant_id, user_id, legal_entity_id, kind, title, body, data, dedupe_key)
     SELECT $1, u, $2, $3, $4, $5, $6, $7 FROM unnest($8::uuid[]) AS u
     ON CONFLICT (tenant_id, user_id, dedupe_key) DO UPDATE SET
       kind = EXCLUDED.kind, title = EXCLUDED.title, body = EXCLUDED.body, data = EXCLUDED.data,
       updated_at = now(), read_at = NULL`,
    [input.tenantId, input.entityId, input.kind, input.title, input.body, JSON.stringify(input.data), input.dedupeKey, input.userIds]
  );
}

/** Removes a notification from everyone, or from everyone but `keep`. */
export async function withdraw(db: Queryable, dedupeKey: string, keep: string[] = []): Promise<void> {
  await db.query('DELETE FROM notification WHERE dedupe_key = $1 AND NOT (user_id = ANY($2::uuid[]))', [dedupeKey, keep]);
}
