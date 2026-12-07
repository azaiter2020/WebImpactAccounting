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
    user?: { userId: UUID; tenantId: UUID; entityId: UUID | null; roles: string[]; permissions: string[]; email: string; mfaVerified: boolean };
  }
  interface FastifyInstance {
    authenticateToken: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    requireTenantContext: () => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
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