import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Explicit audit events for actions that change no tenant-scoped row, mainly
 * authentication. Data changes are audited by database triggers instead (see
 * migration 20261207110100); don't duplicate them here.
 *
 * An authentication event concerns a user, not a tenant, so it is recorded in
 * every tenant the user is a member of, or only in `tenantId` when given.
 * Hashing and chaining are done by the database.
 */
export type AuthAuditAction =
  | 'auth.login'
  | 'auth.logout'
  | 'auth.refresh'
  | 'auth.password_change'
  | 'auth.password_reset'
  | 'auth.password_reset_requested'
  | 'auth.password_reset_by_link'
  | 'auth.invitation_sent'
  | 'auth.email_confirmation_requested'
  | 'auth.email_confirmed'
  | 'auth.mfa_change'
  | 'auth.switch_tenant'
  | 'auth.session_end';

export interface AuthAuditEvent {
  action: AuthAuditAction;
  /** The user the event is about. */
  userId: string;
  /** Who acted, when not that user (an administrator resetting their password). */
  actorId?: string;
  result: 'SUCCESS' | 'FAILURE' | 'DENIED';
  errorCode?: string;
  tenantId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAuthEvent(
  fastify: FastifyInstance,
  request: FastifyRequest,
  event: AuthAuditEvent
): Promise<void> {
  const userAgent = request.headers['user-agent'];
  await fastify.pg.system.query(
    `INSERT INTO audit_event (
       correlation_id, actor_type, actor_id, actor_ip, actor_user_agent,
       action, subject_type, subject_id, tenant_id, result, error_code, metadata)
     SELECT $1, 'USER', COALESCE($10::uuid, $2::uuid), $3::inet, $4, $5, 'user', $2, m.tenant_id, $6, $7, $8::jsonb
     FROM membership m
     WHERE m.user_id = $2 AND ($9::uuid IS NULL OR m.tenant_id = $9::uuid)`,
    [
      request.id,
      event.userId,
      isIP(request.ip) ? request.ip : null,
      typeof userAgent === 'string' ? userAgent.slice(0, 500) : null,
      event.action,
      event.result,
      event.errorCode ?? null,
      JSON.stringify(event.metadata ?? {}),
      event.tenantId ?? null,
      event.actorId ?? null,
    ]
  );
}
