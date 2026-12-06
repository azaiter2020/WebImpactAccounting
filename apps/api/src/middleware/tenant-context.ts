import { FastifyRequest, FastifyReply } from 'fastify';
import { UUID } from '@impact-erp/domain';

export interface TenantContext {
  tenantId: UUID;
  entityId: UUID | null;
  userId: UUID;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantContext?: TenantContext;
  }
}

export async function setTenantContext(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const user = (request as any).user;

  if (!user) {
    reply.code(401).send({ error: 'Authentication required' });
    throw new Error('Unauthorized');
  }

  const tenantId = user.tenantId;
  const entityId = user.entityId;
  const userId = user.userId;

  // Validate tenant membership
  // This would check against membership table in real implementation
  // For now, we trust the JWT

  // Set tenant context for RLS
  const pg = (request as any).server.pg;
  if (pg && pg.pool) {
    await pg.pool.query('SET LOCAL app.current_tenant_id = $1', [tenantId]);
    if (entityId) {
      await pg.pool.query('SET LOCAL app.current_entity_id = $1', [entityId]);
    }
    await pg.pool.query('SET LOCAL app.current_user_id = $1', [user.userId]);
  }

  const context: TenantContext = { tenantId, entityId, userId };
  request.tenantContext = context;
  (request as any).tenantContext = context;
}

export function requireTenantContext() {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await setTenantContext(request, reply);
  };
}

export function requireEntityContext() {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await setTenantContext(request, reply);
    if (!request.tenantContext?.entityId) {
      reply.code(403).send({ error: 'Legal entity context required' });
      throw new Error('Entity context required');
    }
  };
}