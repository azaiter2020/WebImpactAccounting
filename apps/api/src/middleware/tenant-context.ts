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
    user?: { userId: UUID; tenantId: UUID; entityId: UUID | null; roles: string[]; permissions: string[]; email: string; mfaVerified: boolean };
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

  // Membership is checked when tokens are issued (login/refresh); access tokens
  // are short-lived, so it is not re-checked on every request.
  request.tenantContext = { tenantId: user.tenantId, entityId: user.entityId ?? null, userId: user.userId };
  // Scope this request's database session to the tenant (enforced by RLS).
  setDbTenantContext(user.tenantId, user.entityId ?? null);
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
