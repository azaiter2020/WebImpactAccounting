import { FastifyRequest, FastifyReply } from 'fastify';
import { UUID } from '@impact-erp/domain';
import { setDbTenantContext } from '../plugins/database.js';

export interface TenantContext {
  tenantId: UUID;
  entityId: UUID | null;
  userId: UUID;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantContext?: TenantContext;
    user?: { userId: UUID; tenantId: UUID; entityId: UUID | null; roles: string[]; permissions: string[]; email: string; mfaVerified: boolean; passwordChangeRequired?: boolean };
  }
  interface FastifyInstance {
    authenticateToken: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    requireTenantContext: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/**
 * Sets request.tenantContext from the authenticated user's token.
 * Must run after authenticateToken. Rejects tokens that carry no tenant.
 */
export async function requireTenantContext(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const user = (request as any).user;

  if (!user) {
    reply.code(401).send({ error: 'Authentication required' });
    throw new Error('Unauthorized');
  }

  if (!user.tenantId) {
    reply.code(403).send({ error: 'Tenant context required' });
    throw new Error('Tenant context required');
  }

  request.tenantContext = { tenantId: user.tenantId, entityId: user.entityId ?? null, userId: user.userId };
  // Scope this request's database session to the tenant (enforced by RLS).
  setDbTenantContext(user.tenantId, user.entityId ?? null);

  // Access tokens live 15 minutes: check on every request that the user still has
  // access, so a removal, suspension or password reset takes effect at once.
  if (!accessChecked.has(request)) {
    const problem = await accessProblem(request, user.userId, user.tenantId, user.passwordChangeRequired === true);
    if (problem) {
      reply.code(401).send({ error: problem, sessionEnded: true });
      throw new Error('Session ended');
    }
    accessChecked.add(request);
  }
}

/** Requests whose access was already checked (requireTenantContext can run twice per request). */
const accessChecked = new WeakSet<FastifyRequest>();

/**
 * Why this token no longer gives access, or null. The same rules as when tokens are
 * issued (resolveSessionClaims): an ACTIVE, unexpired membership of an ACTIVE tenant
 * and an ACTIVE user. A password reset after the token was issued also ends it (the
 * reset sets password_change_required; a token issued since then carries pwd_change).
 * Runs on the request's tenant-scoped connection, so RLS keeps it to this tenant.
 */
async function accessProblem(request: FastifyRequest, userId: string, tenantId: string, tokenRequiresChange: boolean): Promise<string | null> {
  const result = await request.server.pg.query(
    `SELECT u.status AS user_status, u.password_change_required,
       m.status AS membership_status, (m.expires_at IS NULL OR m.expires_at > NOW()) AS membership_current,
       t.status AS tenant_status
     FROM "user" u
     LEFT JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2
     LEFT JOIN tenant t ON t.id = m.tenant_id
     WHERE u.id = $1`,
    [userId, tenantId]
  );
  const row = result.rows[0];
  if (!row || row.membership_status !== 'ACTIVE' || !row.membership_current || row.tenant_status !== 'ACTIVE') {
    return 'You no longer have access to this company';
  }
  if (row.user_status !== 'ACTIVE') return 'Your account is not active';
  if (row.password_change_required && !tokenRequiresChange) return 'Your password was reset: sign in again';
  return null;
}

/** @deprecated alias kept for existing imports; use requireTenantContext. */
export const setTenantContext = requireTenantContext;

/**
 * Tenant context plus, when the route has an :entityId param, a check that the
 * legal entity belongs to the caller's tenant. Sets tenantContext.entityId to it.
 */
export async function requireEntityContext(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (!request.tenantContext) {
    await requireTenantContext(request, reply);
  }
  const ctx = request.tenantContext!;

  const entityId = (request.params as Record<string, string> | undefined)?.['entityId'];
  if (!entityId) return;

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entityId)) {
    reply.code(404).send({ error: 'Legal entity not found' });
    throw new Error('Entity not found');
  }

  const result = await request.server.pg.query(
    'SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [entityId, ctx.tenantId]
  );
  if (result.rows.length === 0) {
    reply.code(404).send({ error: 'Legal entity not found' });
    throw new Error('Entity not found');
  }
  ctx.entityId = entityId as UUID;
  setDbTenantContext(ctx.tenantId, entityId);
}
