import { RequestAnswered } from './answered.js';
import { refusal } from '../utils/refusal.js';
import { tokenKeys, verifyApiToken } from '../utils/jwt-keys.js';
import { FastifyRequest, FastifyReply } from 'fastify';
import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';
import { getEnv } from '../config/index.js';
import { UUID } from '@impact-erp/domain';
import { setDbActor } from '../plugins/database.js';
import { moduleOfPermission } from '../services/modules.js';

interface UserContext {
  userId: UUID;
  tenantId: UUID;
  entityId: UUID | null;
  roles: string[];
  permissions: string[];
  /** Modules switched off for the tenant (services/modules.ts); known once the request's access is checked. */
  modulesOff?: string[];
  email: string;
  mfaVerified: boolean;
  /** An administrator reset the password: only PASSWORD_CHANGE_ROUTES answer until the user picks their own. */
  passwordChangeRequired: boolean;
  /** The signed-in device (identity/sessions.ts); absent from tokens issued outside a sign-in. */
  sessionId?: string;
}

/** What a user who must change their password may still call (route URL suffixes, by method). */
export const PASSWORD_CHANGE_ROUTES: ReadonlyArray<[method: string, suffix: string]> = [
  ['GET', '/me'],
  ['POST', '/me/password'],
  ['POST', '/logout'],
];

export function allowedWhilePasswordChangeRequired(method: string, url: string | undefined): boolean {
  return Boolean(url) && PASSWORD_CHANGE_ROUTES.some(([m, suffix]) => m === method && url!.endsWith(suffix));
}

interface JWTPayloadExtended extends JWTPayload {
  sub: string;
  tenant_id: string;
  entity_id?: string;
  roles: string[];
  permissions: string[];
  email: string;
  mfa_verified: boolean;
  pwd_change?: boolean;
  sid?: string;
}

/**
 * The roles and permissions the user holds now, read from the database for this
 * request (tenant-context.ts). They replace the token's copy, which can be up to 15
 * minutes old: a role taken away stops working at once, a role given works at once.
 */
type CurrentGrants = { roles: string[]; permissions: string[]; modulesOff?: string[] };
const currentGrants = new WeakMap<FastifyRequest, CurrentGrants>();

export function setCurrentGrants(request: FastifyRequest, grants: CurrentGrants): void {
  currentGrants.set(request, grants);
  const user = (request as any).user as UserContext | undefined;
  if (user) {
    user.roles = grants.roles;
    user.permissions = grants.permissions;
    user.modulesOff = grants.modulesOff ?? [];
  }
}

/**
 * Refuses a request for permissions the user lacks: a module switched off for the tenant
 * says so (module_switched_off), anything else is permission_denied.
 */
function refuseMissing(reply: FastifyReply, user: UserContext, permissions: string[]): never {
  const off = permissions.map(moduleOfPermission).find((m) => m !== null && (user.modulesOff ?? []).includes(m));
  if (off) {
    reply.code(403).send(refusal('module_switched_off', `The ${off} module is switched off for this company`, { module: off }));
  } else {
    reply.code(403).send(refusal('permission_denied', 'Insufficient permissions'));
  }
  throw new RequestAnswered('Forbidden');
}

let JWKS: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJWKS() {
  if (!JWKS) {
    const env = getEnv();
    const jwksUrl = `${env.CORS_ORIGIN}/.well-known/jwks.json`; // Adjust for your OIDC provider
    JWKS = createRemoteJWKSet(new URL(jwksUrl));
  }
  return JWKS;
}

export async function authenticateToken(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<UserContext> {
  const authHeader = request.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    reply.code(401).send(refusal('auth_missing', 'Missing or invalid Authorization header'));
    throw new RequestAnswered('Unauthorized');
  }

  const token = authHeader.slice(7);
  const env = getEnv();

  try {
    let payload: JWTPayloadExtended;

    // Try local JWT first
    try {
      const localPayload = await verifyApiToken(token, tokenKeys(env), { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
      payload = localPayload as JWTPayloadExtended;
    } catch {
      // Fallback to OIDC JWKS
      const jwks = getJWKS();
      const { payload: oidcPayload } = await jwtVerify(token, jwks, {
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      });
      payload = oidcPayload as JWTPayloadExtended;
    }

    // Refresh tokens are signed with the same key; they must not work as access tokens.
    if ((payload as JWTPayload & { type?: string }).type === 'refresh') {
      throw new Error('Refresh token used as access token');
    }

    const userContext: UserContext = {
      userId: payload.sub as UUID,
      tenantId: payload.tenant_id as UUID,
      entityId: payload.entity_id as UUID | null,
      roles: currentGrants.get(request)?.roles ?? payload.roles ?? [],
      permissions: currentGrants.get(request)?.permissions ?? payload.permissions ?? [],
      ...(currentGrants.get(request)?.modulesOff ? { modulesOff: currentGrants.get(request)!.modulesOff } : {}),
      email: payload.email,
      mfaVerified: payload.mfa_verified || false,
      passwordChangeRequired: payload.pwd_change === true,
      ...(typeof payload.sid === 'string' ? { sessionId: payload.sid } : {}),
    };

    if (userContext.passwordChangeRequired && !allowedWhilePasswordChangeRequired(request.method, request.routeOptions?.url)) {
      reply.code(403).send({ ...refusal('password_change_required', 'Your password was reset: choose a new password first'), passwordChangeRequired: true });
      throw new RequestAnswered('Password change required');
    }

    // Attach to request for downstream use
    (request as any).user = userContext;
    // Attribute this request's database writes to the user (audit trail).
    setDbActor(userContext.userId);

    return userContext;
  } catch (error) {
    // Already answered (password change required). Not reply.sent: an async onSend hook keeps it
    // false until the answer is written, and answering again would replace the 403 with a 401.
    if (error instanceof RequestAnswered || reply.sent) throw error;
    request.log.warn({ error }, 'Token verification failed');
    reply.code(401).send(refusal('token_invalid', 'Invalid or expired token'));
    throw new RequestAnswered('Unauthorized');
  }
}

export function requireAuth() {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticateToken(request, reply);
  };
}

const requiredPermissions = new Set<string>();
/** The checks made by requirePermission / requireAnyPermission, to tell a guarded route from one that is not. */
const permissionChecks = new WeakSet<object>();
/** Each route as it was registered, and whether a permission check runs before its handler. */
const registeredRoutes = new Map<string, boolean>();

/** Notes a route as the app registers it (an onRoute hook in app.ts). */
export function noteRoute(route: { method: string | string[]; url: string; preHandler?: unknown; onRequest?: unknown; preValidation?: unknown }): void {
  const hooks = [route.onRequest, route.preValidation, route.preHandler].flatMap((h) => (Array.isArray(h) ? h : h ? [h] : []));
  const guarded = hooks.some((h) => typeof h === 'function' && permissionChecks.has(h));
  for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
    if (method !== 'HEAD' && method !== 'OPTIONS') registeredRoutes.set(`${method} ${route.url}`, guarded);
  }
}

/** The routes registered without a permission check before their handler, as "METHOD /url". */
export function routesWithoutPermission(): string[] {
  return [...registeredRoutes].filter(([, guarded]) => !guarded).map(([route]) => route).sort();
}

/**
 * Every permission a route has asked for so far: routes ask when they are registered, so once the
 * app has started this is every permission the API can require, however the name was built.
 */
export function requiredPermissionNames(): string[] {
  return [...requiredPermissions].sort();
}

/**
 * Requires a permission from the user's roles. There is no role bypass:
 * platform operators hold only platform.* permissions and so have no access to
 * tenant or financial data (docs/phase-0/05_TENANCY_AND_SECURITY.md §4.4).
 */
export function requirePermission(permission: string) {
  requiredPermissions.add(permission);
  const check = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = await authenticateToken(request, reply);
    if (!user.permissions.includes(permission)) refuseMissing(reply, user, [permission]);
  };
  permissionChecks.add(check);
  return check;
}

/** Passes when the user holds at least one of the permissions. */
export function requireAnyPermission(...permissions: string[]) {
  for (const p of permissions) requiredPermissions.add(p);
  const check = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = await authenticateToken(request, reply);
    if (!permissions.some((p) => user.permissions.includes(p))) refuseMissing(reply, user, permissions);
  };
  permissionChecks.add(check);
  return check;
}

export function requireRole(role: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const user = await authenticateToken(request, reply);
    if (!user.roles.includes(role)) {
      reply.code(403).send(refusal('role_denied', 'Insufficient role'));
      throw new RequestAnswered('Forbidden');
    }
  };
}

export function optionalAuth(request: FastifyRequest, reply: FastifyReply) {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return;
  }
  (async () => {
    try {
      await authenticateToken(request, reply);
    } catch {
      // Ignore - optional auth
    }
  })().catch(() => {
    // Ignore errors in optional auth
  });
}