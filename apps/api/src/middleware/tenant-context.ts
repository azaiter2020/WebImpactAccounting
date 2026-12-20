import { RequestAnswered } from './answered.js';
import { FastifyRequest, FastifyReply } from 'fastify';
import { UUID } from '@impact-erp/domain';
import { setDbTenantContext } from '../plugins/database.js';
import { grantColumns, type Grants } from '../services/grants.js';
import { setCurrentGrants } from './auth.js';
import { refusal, type Refusal as RefusalBody } from '../utils/refusal.js';

export interface TenantContext {
  tenantId: UUID;
  entityId: UUID | null;
  userId: UUID;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantContext?: TenantContext;
    user?: { userId: UUID; tenantId: UUID; entityId: UUID | null; roles: string[]; permissions: string[]; email: string; mfaVerified: boolean; passwordChangeRequired?: boolean; sessionId?: string; modulesOff?: string[] };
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
    reply.code(401).send(refusal('auth_missing', 'Authentication required'));
    throw new RequestAnswered('Unauthorized');
  }

  if (!user.tenantId) {
    reply.code(403).send(refusal('tenant_required', 'Tenant context required'));
    throw new RequestAnswered('Tenant context required');
  }

  request.tenantContext = { tenantId: user.tenantId, entityId: user.entityId ?? null, userId: user.userId };
  // Scope this request's database session to the tenant (enforced by RLS).
  setDbTenantContext(user.tenantId, user.entityId ?? null);

  // Access tokens live 15 minutes: check on every request that the user still has
  // access, so a removal, suspension or password reset takes effect at once, and use
  // the roles and permissions they hold now rather than the token's copy.
  if (!accessChecked.has(request)) {
    await checkAccess(request, reply, request.server.pg, user);
  }
}

/**
 * The same per-request check for routes outside a tenant scope (the platform routes):
 * the user must still have access to the tenant their token is for, and request.user
 * gets the roles and permissions they hold there now. It does not scope the request's
 * database session to the tenant, so it runs on the owner connection with explicit ids.
 * Must run after authenticateToken.
 */
export async function requireCurrentAccess(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = (request as any).user;
  if (!user?.tenantId) {
    reply.code(401).send(refusal('auth_missing', 'Authentication required'));
    throw new RequestAnswered('Unauthorized');
  }
  if (!accessChecked.has(request)) await checkAccess(request, reply, request.server.pg.system, user);
}

async function checkAccess(
  request: FastifyRequest, reply: FastifyReply, db: Queryable,
  user: { userId: string; tenantId: string; passwordChangeRequired?: boolean; sessionId?: string }
): Promise<void> {
  const access = await currentAccess(db, user.userId, user.tenantId, user.passwordChangeRequired === true, user.sessionId ?? null);
  if ('problem' in access) {
    reply.code(401).send({ ...access.problem, sessionEnded: true });
    throw new RequestAnswered('Session ended');
  }
  setCurrentGrants(request, access);
  accessChecked.add(request);
}

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** Requests whose access was already checked (requireTenantContext can run twice per request). */
const accessChecked = new WeakSet<FastifyRequest>();

/**
 * The roles and permissions the user holds now, or why this token no longer gives access.
 * The same rules as when tokens are issued (resolveSessionClaims): an ACTIVE, unexpired membership of an ACTIVE tenant
 * and an ACTIVE user. A password reset after the token was issued also ends it (the
 * reset sets password_change_required; a token issued since then carries pwd_change).
 * A token for a signed-in device (sid) stops working once that session ends: signed out,
 * ended from another device, a password change or reset.
 * Runs on the request's tenant-scoped connection (RLS keeps it to this tenant), or for
 * platform routes on the owner connection, scoped by the explicit tenant id.
 */
async function currentAccess(
  db: Queryable, userId: string, tenantId: string, tokenRequiresChange: boolean, sessionId: string | null
): Promise<Grants | { problem: RefusalBody }> {
  const result = await db.query(
    `SELECT ${grantColumns('$1', '$2')},
       u.status AS user_status, u.password_change_required,
       m.status AS membership_status, (m.expires_at IS NULL OR m.expires_at > NOW()) AS membership_current,
       t.status AS tenant_status,
       ($3::uuid IS NULL OR EXISTS (
         SELECT 1 FROM user_session s
          WHERE s.id = $3::uuid AND s.user_id = u.id AND s.ended_at IS NULL AND s.expires_at > now())) AS session_live
     FROM "user" u
     LEFT JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2
     LEFT JOIN tenant t ON t.id = m.tenant_id
     WHERE u.id = $1`,
    [userId, tenantId, sessionId]
  );
  const row = result.rows[0];
  if (!row || row.membership_status !== 'ACTIVE' || !row.membership_current || row.tenant_status !== 'ACTIVE') {
    return { problem: refusal('access_removed', 'You no longer have access to this company') };
  }
  if (row.user_status !== 'ACTIVE') return { problem: refusal('user_account_inactive', 'Your account is not active') };
  if (row.password_change_required && !tokenRequiresChange) return { problem: refusal('password_reset_sign_in', 'Your password was reset: sign in again') };
  if (!row.session_live) return { problem: refusal('device_signed_out', 'You were signed out on this device') };
  return { roles: row.roles, permissions: row.permissions, modulesOff: row.modules_off };
}

/** @deprecated alias kept for existing imports; use requireTenantContext. */
export const setTenantContext = requireTenantContext;

/**
 * Changes an INACTIVE company still takes: saving a report run (a frozen copy of a
 * statement) changes nothing in its books, and a company being wound down needs them.
 */
const ALLOWED_WHEN_INACTIVE = new Set([
  '/api/v1/entities/:entityId/reports/:statement/runs',
  '/api/v1/entities/:entityId/reports/statement-layouts/:code/runs',
  '/api/v1/entities/:entityId/statement-runs/:runId/reproduce',
]);

/** Whether the request changes something (anything but GET, HEAD and OPTIONS). */
const changes = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/**
 * Tenant context plus, when the route has an :entityId param, a check that the
 * legal entity belongs to the caller's tenant. Sets tenantContext.entityId to it.
 * An INACTIVE company is read-only: changes are refused with 409 (reactivate it with
 * PATCH /entities/:id, which is not under this check). The database also refuses
 * postings in it (trigger check_journal_entity_active, SQLSTATE JEI01).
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
    reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
    throw new RequestAnswered('Entity not found');
  }

  const result = await request.server.pg.query(
    'SELECT name, status FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [entityId, ctx.tenantId]
  );
  if (result.rows.length === 0) {
    reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
    throw new RequestAnswered('Entity not found');
  }
  const entity = result.rows[0] as { name: string; status: string };
  if (entity.status !== 'ACTIVE' && changes(request.method) && !ALLOWED_WHEN_INACTIVE.has(request.routeOptions.url ?? '')) {
    reply.code(409).send(refusal('entity_inactive_changes', `The company ${entity.name} is inactive: reactivate it to make changes`, { company: entity.name }));
    throw new RequestAnswered('Entity inactive');
  }
  ctx.entityId = entityId as UUID;
  setDbTenantContext(ctx.tenantId, entityId);
}
