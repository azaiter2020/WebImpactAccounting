import { clearRefreshCookie, durationSeconds, readRefreshCookie, refreshCookie, wantsCookieTransport } from './refresh-cookie.js';
import { z } from 'zod';
import { authenticateToken, requirePermission } from '../../middleware/auth.js';
import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { getEnv } from '../../config/index.js';
import { refusal, RefusalSchema, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { recordAuthEvent } from '../../services/audit.js';
import { grantColumns } from '../../services/grants.js';
import {
  generateTotpSecret,
  totpStep,
  buildOtpauthUrl,
  generateRecoveryCodes,
  hashRecoveryCode,
} from '../../utils/totp.js';
import { openTotpSecret, sealTotpSecret } from './totp-secrets.js';
import { EXTERNAL_AUDITOR_ROLE, EXTERNAL_AUDITOR_ROLE_ID, externalAuditorRoutes, isExternalAuditor } from './external-auditors.js';
import { sodRuleRoutes } from './sod-rules.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { PoolClient, QueryResult } from 'pg';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { finishRegistration, loginOptions, registrationOptions, verifyLogin, webauthnMethods } from './webauthn.js';
import { passwordResetLinkRoutes, sendInvitation } from './password-reset-link.js';
import { appUrl } from '../../services/email.js';
import { GUESSABLE_MESSAGE, guessablePassword } from '../../utils/password-strength.js';
import { tokenKeys, verifyApiToken } from '../../utils/jwt-keys.js';
import { emailConfirmationPublicRoutes, emailConfirmationRoutes } from './email-confirmation.js';
import { checkRefreshToken, deviceFamily, deviceOf, endSessions, rotateSession, sessionRoutes, sessionTokenHash, startSession } from './sessions.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).optional(),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  firstNameAr: z.string().max(100).optional(),
  lastNameAr: z.string().max(100).optional(),
  language: z.string().default('en-US'),
  timezone: z.string().default('Asia/Beirut'),
  // guid, not uuid: seeded system role ids aren't RFC 9562-valid UUIDs.
  roles: z.array(z.guid()).optional(),
});

const UpdateUserSchema = z.object({
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  firstNameAr: z.string().max(100).optional().nullable(),
  lastNameAr: z.string().max(100).optional().nullable(),
  language: z.string().optional(),
  timezone: z.string().optional(),
  status: z.enum(['ACTIVE', 'LOCKED', 'SUSPENDED']).optional(),
  // guid, not uuid: seeded system role ids aren't RFC 9562-valid UUIDs.
  roles: z.array(z.guid()).optional(),
});

const UpdateMeSchema = UpdateUserSchema.omit({ status: true, roles: true });

const UserParamsSchema = z.object({
  id: z.guid(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
  // Which tenant to sign in to. Defaults to the user's oldest active membership.
  // guid, not uuid: seeded and older ids aren't RFC 9562-valid UUIDs.
  tenantId: z.guid().optional(),
  mfaCode: z.string().optional(),
  mfaRecoveryCode: z.string().optional(),
  /** A security key's answer to the webauthnOptions the "MFA required" reply gave (WebAuthn AuthenticationResponseJSON). */
  webauthnResponse: z.record(z.string(), z.unknown()).optional(),
});

const WebAuthnOptionsSchema = z.object({ password: z.string() });
const WebAuthnRegisterSchema = z.object({
  /** The browser's answer to navigator.credentials.create() (WebAuthn RegistrationResponseJSON). */
  response: z.record(z.string(), z.unknown()),
  name: z.string().trim().min(1).max(60),
});
const WebAuthnKeyParams = z.object({ keyId: z.string().min(1).max(1400) });

const MfaSetupSchema = z.object({
  type: z.enum(['totp', 'webauthn']),
  /** The password again: a stolen session alone can't put in its own authenticator. */
  password: z.string().optional(),
});
/** Turning a second factor off asks for the password again. */
const PasswordAgainSchema = z.object({ password: z.string() });

const MfaVerifySchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string().min(12),
});

// The token in the body, or (with X-Token-Transport: cookie) none: it comes from the cookie.
const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

const UserQuerySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.guid().optional(),
  status: z.enum(['ACTIVE', 'LOCKED', 'SUSPENDED', 'PENDING_VERIFICATION']).optional(),
  email: z.string().email().optional(),
});

const ErrorSchema = RefusalSchema;

const PLATFORM_OPERATOR = 'platform_operator';
/** Membership status of someone removed from the company (DELETE /users/:id). */
const REMOVED = 'REMOVED';
const MAX_FAILED_ATTEMPTS = 5;
/** Security keys one user can register. */
const MAX_WEBAUTHN_KEYS = 10;

/** One entry of user.mfa_methods as stored (TOTP or a security key). */
type StoredMfaMethod = {
  type?: unknown; id?: unknown; name?: unknown; confirmed?: unknown;
  confirmedAt?: unknown; createdAt?: unknown; lastUsedAt?: unknown;
};
const textOrNull = (v: unknown) => (typeof v === 'string' ? v : null);

/** SQL fragment: the user's role names in tenant $<tenantParam>, as a text[]. */
const userRolesSql = (tenantParam: number) => `COALESCE((
  SELECT array_agg(DISTINCT r.name ORDER BY r.name)
  FROM role_assignment ra JOIN role r ON r.id = ra.role_id
  WHERE ra.user_id = u.id AND ra.tenant_id = $${tenantParam}
    AND (ra.expires_at IS NULL OR ra.expires_at > NOW())
), '{}') AS roles`;

const USER_COLUMNS = 'u.id, u.email, u.email_verified, u.status, u.mfa_enabled, u.profile, u.created_at';

function toIso(value: unknown): string {
  return new Date(value as string | Date).toISOString();
}

/** Names, language and timezone live in the profile JSONB column. */
function profileFields(profile: unknown) {
  const p = (profile || {}) as {
    firstName?: string; lastName?: string; firstNameAr?: string | null; lastNameAr?: string | null; language?: string; timezone?: string;
  };
  return {
    firstName: p.firstName ?? '',
    lastName: p.lastName ?? '',
    firstNameAr: p.firstNameAr ?? null,
    lastNameAr: p.lastNameAr ?? null,
    language: p.language || 'en-US',
    timezone: p.timezone || 'Asia/Beirut',
  };
}

/** Builds the JSONB patch for profile fields present in an update body. */
function profilePatch(updates: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of ['firstName', 'lastName', 'firstNameAr', 'lastNameAr', 'language', 'timezone']) {
    if (updates[key] !== undefined) patch[key] = updates[key];
  }
  return patch;
}

/** Something to query: the pool (RLS or system) or a transaction client. */
type Db = { query: (text: string, params?: unknown[]) => Promise<QueryResult> };
/** A second factor in user.mfa_methods (an authenticator app here; keys are in webauthn.ts). */
type MfaMethod = { type: string; confirmed?: boolean; secret: string; [key: string]: unknown };

interface SessionClaims {
  tenantId: string;
  roles: string[];
  permissions: string[];
}

/**
 * Resolves the tenant, role names and permissions to put in an access token.
 * Returns null when the user has no active membership in an active tenant
 * (or not in the requested one).
 *
 * Only tenant-wide grants are included: role assignments with scope TENANT or
 * GLOBAL, and role permissions with scope GLOBAL or TENANT. Narrower (e.g.
 * entity-scoped) grants can't be expressed in a flat permission list, so they
 * are left out rather than widened to the whole tenant.
 */
async function resolveSessionClaims(pg: Db, userId: string, requestedTenantId?: string): Promise<SessionClaims | null> {
  const membership = await pg.query(
    `SELECT m.tenant_id
     FROM membership m JOIN tenant t ON t.id = m.tenant_id
     WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND t.status = 'ACTIVE'
       AND (m.expires_at IS NULL OR m.expires_at > NOW())
       AND ($2::uuid IS NULL OR m.tenant_id = $2::uuid)
     ORDER BY m.created_at
     LIMIT 1`,
    [userId, requestedTenantId ?? null]
  );
  if (membership.rows.length === 0) return null;
  const tenantId: string = membership.rows[0].tenant_id;

  const grants = await pg.query(`SELECT ${grantColumns('$1', '$2')}`, [userId, tenantId]);
  return { tenantId, roles: grants.rows[0].roles, permissions: grants.rows[0].permissions };
}

type Tokens = { accessToken: string; refreshToken: string };
type SystemDb = FastifyInstance['pg']['system'];
type Device = { userAgent: string | null; ip: string | null };

/** Where an account counts beyond one company: the other companies it is active in, and platform access. */
async function accountReach(pg: SystemDb, userId: string, tenantId: string): Promise<{ otherTenants: number; platformOperator: boolean }> {
  const { rows } = await pg.query(
    `SELECT
       (SELECT count(*)::int FROM membership WHERE user_id = $1 AND tenant_id <> $2 AND status = 'ACTIVE') AS other_tenants,
       EXISTS (SELECT 1 FROM role_assignment ra JOIN role r ON r.id = ra.role_id
               WHERE ra.user_id = $1 AND r.name = '${PLATFORM_OPERATOR}' AND r.tenant_id IS NULL) AS platform_operator`,
    [userId, tenantId]
  );
  return { otherTenants: rows[0].other_tenants, platformOperator: rows[0].platform_operator };
}

/**
 * Tokens for a session (sessions.ts): `start` signs a device in (a new session); `id`
 * continues one (refresh, company switch), and returns null when that session has ended
 * or, with `expectedHash`, another refresh got there first.
 */
async function issueTokens(pg: SystemDb, user: { id: string; email: string }, claims: SessionClaims, mfaVerified: boolean,
  session: { start: Device }): Promise<Tokens>;
async function issueTokens(pg: SystemDb, user: { id: string; email: string }, claims: SessionClaims, mfaVerified: boolean,
  session: { id: string; expectedHash?: string }): Promise<Tokens | null>;
async function issueTokens(
  pg: SystemDb,
  user: { id: string; email: string },
  claims: SessionClaims,
  mfaVerified: boolean,
  session: { start: Device } | { id: string; expectedHash?: string }
): Promise<Tokens | null> {
  const sessionId = 'id' in session ? session.id : crypto.randomUUID();
  // After an administrator's reset, the token works only to change the password (middleware/auth.ts).
  const flags = await pg.query('SELECT password_change_required FROM "user" WHERE id = $1', [user.id]);
  const accessToken = await generateAccessToken({
    sub: user.id,
    tenant_id: claims.tenantId,
    roles: claims.roles,
    permissions: claims.permissions,
    email: user.email,
    mfa_verified: mfaVerified,
    sid: sessionId,
    ...(flags.rows[0]?.password_change_required ? { pwd_change: true } : {}),
  });
  const refreshToken = await generateRefreshToken(user.id, claims.tenantId, mfaVerified, sessionId);
  const ttlSeconds = durationSeconds(getEnv().JWT_REFRESH_EXPIRY);
  const tokenHash = sessionTokenHash(refreshToken);
  if ('id' in session) {
    const rotated = await rotateSession(pg, {
      id: sessionId, userId: user.id, tenantId: claims.tenantId, tokenHash, ttlSeconds,
      ...(session.expectedHash ? { expectedHash: session.expectedHash } : {}),
    });
    if (!rotated) return null;
  } else {
    const started = await startSession(pg, { id: sessionId, userId: user.id, tenantId: claims.tenantId, mfaVerified, tokenHash, ttlSeconds, ...session.start });
    if (started.newDevice) await tellOfNewDevice(pg, user, claims.tenantId, session.start);
  }
  return { accessToken, refreshToken };
}

/** The email kind telling someone their account was signed in from a new kind of device. */
export const NEW_SIGN_IN_EMAIL = 'new_sign_in';

/**
 * Tells the person their account was just signed in from a kind of device it had not
 * used before (security verification AUTH-11): when, what, from which address, and what
 * to do if it was not them. Sent through the email outbox; nothing is refused.
 */
async function tellOfNewDevice(pg: SystemDb, user: { id: string; email: string }, tenantId: string, device: Device): Promise<void> {
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16);
  const app = appUrl();
  const body = [
    `Your account ${user.email} was signed in on ${when} (UTC) from ${deviceFamily(device.userAgent)}${device.ip ? `, address ${device.ip}` : ''}.`,
    'It is a kind of device this account had not signed in from before.',
    '',
    'If this was you, there is nothing to do.',
    `If it was not, change your password now (${app}/account/password) and sign out the other devices (${app}/account/security).`,
  ].join('\n');
  await pg.query(
    `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text) VALUES ($1, $2, $3, $4, $5, $6)`,
    [tenantId, user.id, NEW_SIGN_IN_EMAIL, user.email, 'New sign-in to your account', body]
  );
}

/**
 * Checks that every role id is assignable in this tenant: the tenant's own roles
 * or system roles. platform_operator can only be granted by a platform operator;
 * external_auditor only through /external-auditors (it needs an end date).
 */
async function validateAssignableRoles(pg: Db, roleIds: string[], tenantId: string, grantorRoles: string[]): Promise<RefusalBody | null> {
  if (roleIds.length === 0) return null;
  const result = await pg.query(
    'SELECT id, name FROM role WHERE id = ANY($1::uuid[]) AND (tenant_id = $2 OR tenant_id IS NULL)',
    [roleIds, tenantId]
  );
  if (result.rows.length !== new Set(roleIds).size) return refusal('role_unknown', 'Unknown role');
  if (result.rows.some((r: { name: string }) => r.name === PLATFORM_OPERATOR) && !grantorRoles.includes(PLATFORM_OPERATOR)) {
    return refusal('role_operator_only', 'Only platform operators can grant platform_operator');
  }
  if (result.rows.some((r: { name: string }) => r.name === EXTERNAL_AUDITOR_ROLE)) {
    return refusal('role_auditor_separate', 'Assign external auditors through /external-auditors');
  }
  return null;
}

/** Replaces the user's tenant-wide roles, except an external auditor assignment (managed by /external-auditors). */
async function replaceTenantRoles(client: PoolClient, userId: string, tenantId: string, roleIds: string[], grantedBy: string) {
  await client.query(
    `DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2 AND scope_type = 'TENANT' AND role_id <> $3`,
    [userId, tenantId, EXTERNAL_AUDITOR_ROLE_ID]
  );
  for (const roleId of new Set(roleIds)) {
    await client.query(
      `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by, granted_at)
       VALUES ($1, $2, $3, 'TENANT', $4, NOW())
       ON CONFLICT DO NOTHING`,
      [userId, tenantId, roleId, grantedBy]
    );
  }
}

/** Taking the administrator role from the company's only administrator: undoes the change. */
class OnlyAdministrator extends Error {}

/**
 * Whether the user is the company's only administrator: someone must be left to administer it.
 * Holds a lock until the transaction ends, so that two administrators cannot step down at once.
 */
async function isOnlyAdministrator(client: PoolClient, userId: string, tenantId: string): Promise<boolean> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('tenant_admins:' || $1))`, [tenantId]);
  const admins = await client.query(
    `SELECT DISTINCT ra.user_id FROM role_assignment ra
     JOIN role r ON r.id = ra.role_id AND r.name = 'tenant_admin' AND r.is_system AND r.tenant_id IS NULL
     JOIN membership m ON m.user_id = ra.user_id AND m.tenant_id = ra.tenant_id AND m.status = 'ACTIVE'
     WHERE ra.tenant_id = $1 AND (ra.expires_at IS NULL OR ra.expires_at > NOW())`,
    [tenantId]
  );
  return admins.rows.length === 1 && admins.rows[0].user_id === userId;
}

function canAssignRoles(user: { permissions: string[]; roles: string[] }): boolean {
  return user.permissions.includes('identity.role.assign') || user.roles.includes(PLATFORM_OPERATOR);
}

/**
 * The tokens to put in the body. With X-Token-Transport: cookie the refresh token goes in an
 * HttpOnly cookie instead (refresh-cookie.ts) and the body carries only the access token.
 */
function deliverTokens(
  request: { headers: Record<string, string | string[] | undefined> },
  reply: { header: (name: string, value: string) => unknown },
  tokens: { accessToken: string; refreshToken: string }
): { accessToken: string; refreshToken?: string } {
  if (!wantsCookieTransport(request.headers)) return tokens;
  const env = getEnv();
  reply.header('set-cookie', refreshCookie(tokens.refreshToken, durationSeconds(env.JWT_REFRESH_EXPIRY), env.NODE_ENV === 'production'));
  return { accessToken: tokens.accessToken };
}

export async function identityRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  /** Checked when there is no password to check, so that sign-in takes as long for an unknown address as for a known one. */
  const noPasswordHash = await argon2.hash(crypto.randomUUID());
  /** Whether the password is the user's own (asked again before second factors change). */
  const passwordMatches = async (userId: string, password: string | undefined) => {
    if (!password) return false;
    const hash = (await fastify.pg.system.query('SELECT password_hash FROM "user" WHERE id = $1', [userId])).rows[0]?.password_hash;
    return Boolean(hash) && (await argon2.verify(hash, password));
  };

  /**
   * Removes the second factors `drop` picks. With no confirmed factor left, MFA
   * goes off and the recovery codes with it. Null when nothing matched.
   */
  const dropFactors = async (request: FastifyRequest, userId: string, drop: (m: StoredMfaMethod) => boolean, change: string) => {
    const methods: StoredMfaMethod[] = (await fastify.pg.system.query('SELECT mfa_methods FROM "user" WHERE id = $1', [userId])).rows[0]?.mfa_methods ?? [];
    const kept = methods.filter((m) => !drop(m));
    if (kept.length === methods.length) return null;
    const enabled = kept.some((m) => m.confirmed);
    await fastify.pg.system.query(
      `UPDATE "user" SET mfa_methods = $1::jsonb, mfa_enabled = $2,
         recovery_codes = CASE WHEN $2 THEN recovery_codes ELSE '{}' END, updated_at = NOW()
       WHERE id = $3`,
      [JSON.stringify(kept), enabled, userId]
    );
    await recordAuthEvent(fastify, request, {
      action: 'auth.mfa_change', userId, result: 'SUCCESS', metadata: { change, mfaEnabled: enabled },
    });
    return { enabled };
  };

  // ==================== Public routes ====================
  // These run before a tenant is known, so they use the privileged connection
  // (fastify.pg.system) and must scope every query by user id explicitly.

  fastify.post('/login', {
    schema: {
      body: LoginSchema,
      response: {
        200: z.object({
          accessToken: z.string(),
          refreshToken: z.string().optional(),
          // guid, not uuid: seeded and older user and tenant ids aren't RFC 9562-valid UUIDs.
          user: z.object({
            id: z.guid(),
            email: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            mfaEnabled: z.boolean(),
            tenantId: z.guid(),
            roles: z.array(z.string()),
            /** The password was reset by an administrator: POST /me/password before anything else. */
            passwordChangeRequired: z.boolean(),
          }),
        }),
        401: RefusalSchema.extend({
          mfaRequired: z.boolean().optional(),
          /** The second factors the user has: 'totp', 'webauthn'. */
          methods: z.array(z.string()).optional(),
          /** For a user with a security key: what the browser passes to navigator.credentials.get(). */
          webauthnOptions: z.record(z.string(), z.unknown()).optional(),
        }),
        403: ErrorSchema,
      },
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const { email, password, tenantId, mfaCode, mfaRecoveryCode, webauthnResponse } = request.body;

    const result = await fastify.pg.system.query(
      'SELECT id, email, password_hash, mfa_enabled, mfa_methods, recovery_codes, status, profile, locked_until, password_change_required FROM "user" WHERE email = $1',
      [email.toLowerCase()]
    );

    // The same work and the same answer whether the address is unknown, the account is locked or the
    // password is wrong: otherwise the time taken, or the words, would say who has an account.
    const user = result.rows[0];
    const passwordRight = await argon2.verify(user?.password_hash ?? noPasswordHash, password);
    if (!user) {
      reply.code(401).send(refusal('invalid_credentials', 'Invalid credentials'));
      return;
    }

    const loginFailed = (errorCode: string, result: 'FAILURE' | 'DENIED' = 'FAILURE') =>
      recordAuthEvent(fastify, request, { action: 'auth.login', userId: user.id, result, errorCode });

    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      await loginFailed('ACCOUNT_LOCKED');
      reply.code(401).send(refusal('invalid_credentials', 'Invalid credentials'));
      return;
    }

    const recordFailure = () => fastify.pg.system.query(
      `UPDATE "user" SET failed_login_attempts = failed_login_attempts + 1,
         locked_until = CASE WHEN failed_login_attempts + 1 >= ${MAX_FAILED_ATTEMPTS} THEN NOW() + INTERVAL '30 minutes' ELSE locked_until END
       WHERE id = $1`,
      [user.id]
    );

    if (!user.password_hash || !passwordRight) {
      await recordFailure();
      await loginFailed('INVALID_PASSWORD');
      reply.code(401).send(refusal('invalid_credentials', 'Invalid credentials'));
      return;
    }

    // Checked only after the password, so the response doesn't reveal account state.
    if (user.status !== 'ACTIVE') {
      await loginFailed('ACCOUNT_INACTIVE');
      reply.code(401).send(refusal('user_account_inactive', 'Account not active'));
      return;
    }

    let mfaVerified = false;
    if (user.mfa_enabled) {
      if (mfaRecoveryCode) {
        const hashes: string[] = user.recovery_codes || [];
        const hash = hashRecoveryCode(mfaRecoveryCode);
        if (!hashes.includes(hash)) {
          await recordFailure();
          await loginFailed('INVALID_RECOVERY_CODE');
          reply.code(401).send(refusal('mfa_recovery_invalid', 'Invalid recovery code'));
          return;
        }
        await fastify.pg.system.query(
          'UPDATE "user" SET recovery_codes = array_remove(recovery_codes, $1) WHERE id = $2',
          [hash, user.id]
        );
      } else if (mfaCode) {
        const totpMethod = ((user.mfa_methods || []) as MfaMethod[]).find((m) => m.type === 'totp' && m.confirmed);
        const step = totpMethod ? totpStep(openTotpSecret(totpMethod.secret, user.id), mfaCode) : null;
        if (step === null) {
          await recordFailure();
          await loginFailed('INVALID_MFA_CODE');
          reply.code(401).send(refusal('mfa_code_invalid', 'Invalid MFA code'));
          return;
        }
        // Each code works once: of two sign-ins with it, only one moves the last step on.
        const taken = await fastify.pg.system.query(
          'UPDATE "user" SET totp_last_step = $1 WHERE id = $2 AND (totp_last_step IS NULL OR totp_last_step < $1)', [step, user.id]);
        if (taken.rowCount === 0) {
          await recordFailure();
          await loginFailed('MFA_CODE_REUSED');
          reply.code(401).send(refusal('mfa_code_used', 'That code was already used: wait for the next one'));
          return;
        }
      } else if (webauthnResponse) {
        const updated = await verifyLogin(fastify.pg.system, user.id, user.mfa_methods, webauthnResponse as unknown as AuthenticationResponseJSON);
        if (!updated) {
          await recordFailure();
          await loginFailed('INVALID_WEBAUTHN');
          reply.code(401).send(refusal('security_key_rejected', 'Security key not accepted'));
          return;
        }
        // The key's signature counter moves on, so a cloned key is noticed.
        await fastify.pg.system.query('UPDATE "user" SET mfa_methods = $1::jsonb WHERE id = $2', [JSON.stringify(updated), user.id]);
      } else {
        // The password checked out: say which second factors the user has, with a
        // fresh challenge for their security keys.
        const methods = [...new Set(((user.mfa_methods || []) as StoredMfaMethod[]).filter((m) => m.confirmed).map((m) => String(m.type)))];
        const webauthnOptions = await loginOptions(fastify.pg.system, user.id, user.mfa_methods);
        reply.code(401).send({
          ...refusal('mfa_required', 'MFA required'), mfaRequired: true, methods,
          ...(webauthnOptions ? { webauthnOptions: webauthnOptions as unknown as Record<string, unknown> } : {}),
        });
        return;
      }
      mfaVerified = true;
    }

    const claims = await resolveSessionClaims(fastify.pg.system, user.id, tenantId);
    if (!claims) {
      await loginFailed('NO_ACTIVE_MEMBERSHIP', 'DENIED');
      reply.code(403).send(tenantId
        ? refusal('no_membership_here', 'No active membership in this tenant')
        : refusal('no_membership', 'No active tenant membership'));
      return;
    }

    await fastify.pg.system.query(
      'UPDATE "user" SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1',
      [user.id]
    );

    const tokens = deliverTokens(request, reply, await issueTokens(fastify.pg.system, user, claims, mfaVerified, { start: deviceOf(request) }));
    await recordAuthEvent(fastify, request, {
      action: 'auth.login',
      userId: user.id,
      result: 'SUCCESS',
      tenantId: claims.tenantId,
      metadata: { mfaVerified, recoveryCodeUsed: Boolean(user.mfa_enabled && mfaRecoveryCode) },
    });
    const profile = profileFields(user.profile);

    reply.send({
      ...tokens,
      user: {
        id: user.id,
        email: user.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        mfaEnabled: user.mfa_enabled,
        tenantId: claims.tenantId,
        roles: claims.roles,
        passwordChangeRequired: user.password_change_required === true,
      },
    });
  });

  fastify.post('/refresh', {
    schema: {
      body: RefreshTokenSchema,
      response: {
        200: z.object({
          accessToken: z.string(),
          refreshToken: z.string().optional(),
        }),
        401: ErrorSchema,
        // Another refresh from the same browser got there first: try again with the new cookie.
        409: RefusalSchema.extend({ retry: z.boolean() }),
      },
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const env = getEnv();
    const cookieTransport = wantsCookieTransport(request.headers);
    const refreshToken = request.body?.refreshToken ?? (cookieTransport ? readRefreshCookie(request.headers.cookie) : null);
    // A refused cookie is removed, so the browser stops sending it.
    const refuse = (error: string, code = 'token_invalid') => {
      if (cookieTransport) reply.header('set-cookie', clearRefreshCookie(env.NODE_ENV === 'production'));
      reply.code(401).send(refusal(code, error));
    };
    if (!refreshToken) {
      refuse('Invalid refresh token');
      return;
    }

    let payload: { sub?: string; type?: string; tenant_id?: string; mfa_verified?: boolean; sid?: string };
    try {
      payload = await verifyApiToken(refreshToken, tokenKeys(env), { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    } catch {
      refuse('Invalid refresh token');
      return;
    }
    // Tokens issued before sessions (no sid) no longer refresh: sign in again.
    if (payload.type !== 'refresh' || !payload.sub || typeof payload.sid !== 'string' || !UUID_PATTERN.test(payload.sid)) {
      refuse('Invalid refresh token');
      return;
    }

    const result = await fastify.pg.system.query('SELECT id, email, status FROM "user" WHERE id = $1', [payload.sub]);
    const user = result.rows[0];
    if (!user || user.status !== 'ACTIVE') {
      refuse('Invalid refresh token');
      return;
    }
    const presented = sessionTokenHash(refreshToken);
    const raced = () => reply.code(409).send({ ...refusal('session_refresh_raced', 'Your session was just refreshed: try again'), retry: true });
    const check = await checkRefreshToken(fastify.pg.system, payload.sid, user.id, presented);
    if (check.outcome === 'raced') {
      raced();
      return;
    }
    if (check.outcome !== 'current') {
      // An ended session, or a replayed old token of a live one (possible theft: that session was just ended).
      await recordAuthEvent(fastify, request, {
        action: 'auth.refresh',
        userId: user.id,
        result: 'DENIED',
        errorCode: check.outcome === 'reused' ? 'REFRESH_TOKEN_REUSED' : 'SESSION_ENDED',
        tenantId: payload.tenant_id ?? null,
        metadata: { sessionId: payload.sid },
      });
      refuse('Invalid refresh token');
      return;
    }

    const claims = await resolveSessionClaims(fastify.pg.system, user.id, check.tenantId ?? payload.tenant_id);
    if (!claims) {
      refuse('No active tenant membership', 'no_membership');
      return;
    }

    const tokens = await issueTokens(fastify.pg.system, user, claims, check.mfaVerified,
      { id: payload.sid, expectedHash: presented });
    if (!tokens) {
      raced();
      return;
    }
    reply.send(deliverTokens(request, reply, tokens));
  });

  fastify.post('/logout', {
    schema: {
      response: {
        200: z.object({ message: z.string() }),
      },
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [authenticateToken],
  }, async (request, reply) => {
    const user = request.user!;
    // This device only: other signed-in devices carry on (Security › Signed-in devices ends them).
    if (user.sessionId) await endSessions(fastify.pg.system, user.userId, 'signed_out', { only: user.sessionId });
    await recordAuthEvent(fastify, request, {
      action: 'auth.logout', userId: user.userId, result: 'SUCCESS', tenantId: user.tenantId,
      ...(user.sessionId ? { metadata: { sessionId: user.sessionId } } : {}),
    });
    reply.header('set-cookie', clearRefreshCookie(getEnv().NODE_ENV === 'production'));
    reply.send({ message: 'Logged out successfully' });
  });

  // "Forgot your password?" by email (password-reset-link.ts): open to anyone.
  await passwordResetLinkRoutes(fastify);
  // Confirming an email address with the link sent to it (email-confirmation.ts).
  await emailConfirmationPublicRoutes(fastify);

  // ==================== Protected routes ====================
  // Registered in a child scope so the auth hook doesn't apply to the public routes above.
  await fastify.register(async (scope: FastifyInstance) => {
    const fastify = scope.withTypeProvider<ZodTypeProvider>();
    fastify.addHook('preHandler', async (request, reply) => {
      await fastify.authenticateToken(request, reply);
      await fastify.requireTenantContext(request, reply);
    });

    // Ask for a link that confirms the signed-in user's email address.
    await emailConfirmationRoutes(fastify);

    // Get current user profile
    fastify.get('/me', {
      schema: {
        response: {
          200: z.object({
            id: z.guid(),
            email: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            firstNameAr: z.string().nullable(),
            lastNameAr: z.string().nullable(),
            language: z.string(),
            timezone: z.string(),
            mfaEnabled: z.boolean(),
            status: z.string(),
            tenantId: z.guid(),
            roles: z.array(z.string()),
            /** The tenant-wide permissions held now ('module.action'), for showing only what the user may use. */
            permissions: z.array(z.string()),
            /** Modules switched off for the company (services/modules.ts): their screens are not offered. */
            modulesOff: z.array(z.string()),
            createdAt: z.string(),
            passwordChangeRequired: z.boolean(),
            /** Whether they have shown they read mail at this address (email-confirmation.ts). */
            emailVerified: z.boolean(),
          }),
          404: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const { userId, tenantId } = request.tenantContext!;
      const result = await fastify.pg.query(
        `SELECT ${USER_COLUMNS}, u.password_change_required, ${userRolesSql(2)} FROM "user" u WHERE u.id = $1`,
        [userId, tenantId]
      );

      if (result.rows.length === 0) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }

      const u = result.rows[0];
      reply.send({
        passwordChangeRequired: u.password_change_required === true,
        emailVerified: u.email_verified === true,
        id: u.id,
        email: u.email,
        ...profileFields(u.profile),
        mfaEnabled: u.mfa_enabled,
        status: u.status,
        tenantId,
        roles: u.roles,
        // Current grants (middleware/tenant-context.ts), not the token's copy.
        permissions: request.user!.permissions,
        modulesOff: request.user!.modulesOff ?? [],
        createdAt: toIso(u.created_at),
      });
    });

    // Update current user profile
    fastify.patch('/me', {
      schema: {
        body: UpdateMeSchema,
        response: {
          200: z.object({
            id: z.guid(),
            firstName: z.string(),
            lastName: z.string(),
            firstNameAr: z.string().nullable(),
            lastNameAr: z.string().nullable(),
            language: z.string(),
            timezone: z.string(),
          }),
          400: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const patch = profilePatch(request.body);
      if (Object.keys(patch).length === 0) {
        reply.code(400).send(refusal('no_fields_to_update', 'No valid fields to update'));
        return;
      }

      const result = await fastify.pg.query(
        `UPDATE "user" SET profile = COALESCE(profile, '{}'::jsonb) || $1::jsonb, updated_at = NOW()
         WHERE id = $2 RETURNING id, profile`,
        [JSON.stringify(patch), request.tenantContext!.userId]
      );

      const u = result.rows[0];
      const { firstName, lastName, firstNameAr, lastNameAr, language, timezone } = profileFields(u.profile);
      reply.send({ id: u.id, firstName, lastName, firstNameAr, lastNameAr, language, timezone });
    });

    // Change password
    fastify.post('/me/password', {
      schema: {
        body: ChangePasswordSchema,
        response: {
          200: z.object({ message: z.string() }),
          400: ErrorSchema,
          404: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const { currentPassword, newPassword } = request.body;
      const userId = request.tenantContext!.userId;

      const result = await fastify.pg.query(
        'SELECT password_hash, email FROM "user" WHERE id = $1',
        [userId]
      );

      if (result.rows.length === 0) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }

      const hash = result.rows[0].password_hash;
      if (!hash || !(await argon2.verify(hash, currentPassword))) {
        reply.code(400).send(refusal('password_current_wrong', 'Current password is incorrect'));
        return;
      }
      if (newPassword === currentPassword) {
        reply.code(400).send(refusal('password_unchanged', 'Choose a password different from the current one'));
        return;
      }
      const guessable = guessablePassword(newPassword, result.rows[0].email);
      if (guessable) {
        reply.code(400).send(refusal(guessable, GUESSABLE_MESSAGE[guessable]));
        return;
      }

      // End every session, so each device must sign in with the new password.
      // This also ends a reset: the user chose their own password.
      await fastify.pg.query(
        `UPDATE "user" SET password_hash = $1, password_change_required = false, updated_at = NOW()
         WHERE id = $2`,
        [await argon2.hash(newPassword), userId]
      );
      await endSessions(fastify.pg.system, userId, 'password_changed');
      await recordAuthEvent(fastify, request, { action: 'auth.password_change', userId, result: 'SUCCESS' });

      reply.send({ message: 'Password changed successfully' });
    });

    // Signed-in devices: list them, end one or all the others (sessions.ts).
    await sessionRoutes(fastify);

    // The companies (tenants) the user can sign in to: active, unexpired
    // memberships in active tenants. Login without a tenantId picks the oldest.
    fastify.get('/me/tenants', {
      schema: {
        response: {
          200: z.object({
            tenants: z.array(z.object({ id: z.guid(), name: z.string(), current: z.boolean() })),
          }),
        },
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const { userId, tenantId } = request.tenantContext!;
      // pg.system: the list spans tenants, so every row is scoped by the user's id instead.
      const result = await fastify.pg.system.query(
        `SELECT t.id, t.name
           FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE m.user_id = $1 AND m.status = 'ACTIVE' AND t.status = 'ACTIVE'
            AND (m.expires_at IS NULL OR m.expires_at > NOW())
          ORDER BY t.name, m.created_at`,
        [userId]
      );
      reply.send({ tenants: result.rows.map((t: { id: string; name: string }) => ({ id: t.id, name: t.name, current: t.id === tenantId })) });
    });

    // Switch to another company the user belongs to: new tokens for it (the
    // old refresh token stops working), as signing in to it would give, without
    // asking for the password again. MFA verification carries over.
    fastify.post('/me/tenant', {
      schema: {
        body: z.object({ tenantId: z.guid() }),
        response: {
          200: z.object({
            accessToken: z.string(),
            refreshToken: z.string().optional(),
            user: z.object({
              id: z.guid(),
              email: z.string(),
              firstName: z.string(),
              lastName: z.string(),
              mfaEnabled: z.boolean(),
              tenantId: z.guid(),
              roles: z.array(z.string()),
              passwordChangeRequired: z.boolean(),
            }),
          }),
          401: RefusalSchema.extend({ sessionEnded: z.boolean().optional() }),
          403: ErrorSchema,
        },
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const current = request.user!;
      const { tenantId } = request.body;
      const claims = await resolveSessionClaims(fastify.pg.system, current.userId, tenantId);
      if (!claims) {
        await recordAuthEvent(fastify, request, {
          action: 'auth.switch_tenant', userId: current.userId, result: 'DENIED', errorCode: 'NO_ACTIVE_MEMBERSHIP', tenantId: current.tenantId,
        });
        reply.code(403).send(refusal('not_company_member', 'You are not an active member of that company'));
        return;
      }
      const user = (await fastify.pg.system.query(
        'SELECT id, email, mfa_enabled, profile, password_change_required FROM "user" WHERE id = $1',
        [current.userId]
      )).rows[0];
      // The same session, now in the other company (a token without one starts a session).
      const issued = current.sessionId
        ? await issueTokens(fastify.pg.system, user, claims, current.mfaVerified === true, { id: current.sessionId })
        : await issueTokens(fastify.pg.system, user, claims, current.mfaVerified === true, { start: deviceOf(request) });
      if (!issued) {
        reply.code(401).send({ ...refusal('device_signed_out', 'You were signed out on this device'), sessionEnded: true });
        return;
      }
      const tokens = deliverTokens(request, reply, issued);
      await recordAuthEvent(fastify, request, {
        action: 'auth.switch_tenant', userId: user.id, result: 'SUCCESS', tenantId: claims.tenantId,
        metadata: { fromTenantId: current.tenantId },
      });
      const profile = profileFields(user.profile);
      reply.send({
        ...tokens,
        user: {
          id: user.id,
          email: user.email,
          firstName: profile.firstName,
          lastName: profile.lastName,
          mfaEnabled: user.mfa_enabled,
          tenantId: claims.tenantId,
          roles: claims.roles,
          passwordChangeRequired: user.password_change_required === true,
        },
      });
    });

    // MFA setup, step 1: create a pending TOTP secret. MFA is not enabled until
    // the user proves their authenticator works via POST /me/mfa/verify.
    fastify.post('/me/mfa', {
      schema: {
        body: MfaSetupSchema,
        response: {
          200: z.object({
            secret: z.string(),
            otpauthUrl: z.string(),
          }),
          400: ErrorSchema,
        },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const { type, password } = request.body;
      const user = request.user!;

      if (type === 'webauthn') {
        reply.code(400).send(refusal('security_key_add_first', 'Add a security key with POST /me/mfa/webauthn/options, then POST /me/mfa/webauthn'));
        return;
      }
      if (!(await passwordMatches(request.tenantContext!.userId, password))) {
        reply.code(400).send(refusal('password_wrong', 'Password is incorrect'));
        return;
      }

      const secret = generateTotpSecret();
      // Replace any unconfirmed TOTP method; keep a confirmed one until the new one is verified.
      await fastify.pg.query(
        `UPDATE "user" SET mfa_methods = COALESCE((
            SELECT jsonb_agg(m) FROM jsonb_array_elements(COALESCE(mfa_methods, '[]'::jsonb)) m
            WHERE NOT (m->>'type' = 'totp' AND COALESCE((m->>'confirmed')::boolean, false) = false)
          ), '[]'::jsonb) || $1::jsonb,
          updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify([{ type: 'totp', secret: sealTotpSecret(secret, user.userId), confirmed: false, createdAt: new Date().toISOString() }]), user.userId]
      );

      // The secret is returned only to the user; the client renders the QR code locally.
      reply.send({ secret, otpauthUrl: buildOtpauthUrl(secret, user.email || user.userId) });
    });

    // MFA setup, step 2: confirm the pending secret with a code, enable MFA and
    // return one-time recovery codes (stored only as hashes).
    fastify.post('/me/mfa/verify', {
      schema: {
        body: MfaVerifySchema,
        response: {
          200: z.object({ recoveryCodes: z.array(z.string()) }),
          400: ErrorSchema,
        },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const userId = request.tenantContext!.userId;
      const result = await fastify.pg.query('SELECT mfa_methods FROM "user" WHERE id = $1', [userId]);
      const methods: MfaMethod[] = result.rows[0]?.mfa_methods || [];
      const pending = [...methods].reverse().find((m) => m.type === 'totp' && !m.confirmed);

      const step = pending ? totpStep(openTotpSecret(pending.secret, userId), request.body.code) : null;
      if (step === null) {
        reply.code(400).send(refusal('mfa_setup_code_invalid', 'Invalid code or no pending MFA setup'));
        return;
      }

      const confirmed = { ...pending, confirmed: true, confirmedAt: new Date().toISOString() };
      const otherMethods = methods.filter((m) => m.type !== 'totp');
      // Codes come with the first factor; a new phone or a second factor keeps the ones already saved.
      const left = (await fastify.pg.system.query('SELECT cardinality(recovery_codes) AS n FROM "user" WHERE id = $1', [userId])).rows[0]?.n ?? 0;
      const recoveryCodes = left === 0 ? generateRecoveryCodes() : [];

      await fastify.pg.query(
        `UPDATE "user" SET mfa_enabled = true, mfa_methods = $1::jsonb, totp_last_step = $4,
           recovery_codes = CASE WHEN $2::text[] = '{}' THEN recovery_codes ELSE $2::text[] END, updated_at = NOW()
         WHERE id = $3`,
        [JSON.stringify([...otherMethods, confirmed]), recoveryCodes.map(hashRecoveryCode), userId, step]
      );
      await recordAuthEvent(fastify, request, {
        action: 'auth.mfa_change', userId, result: 'SUCCESS',
        metadata: { change: methods.some((m) => m.type === 'totp' && m.confirmed) ? 'totp_replaced' : 'totp_added' },
      });

      reply.send({ recoveryCodes });
    });

    // Turning two-step sign-in off altogether: the password again.
    fastify.delete('/me/mfa', {
      schema: {
        body: PasswordAgainSchema,
        response: {
          200: z.object({ message: z.string() }),
          400: ErrorSchema,
        },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      if (!(await passwordMatches(request.tenantContext!.userId, request.body.password))) {
        reply.code(400).send(refusal('password_wrong', 'Password is incorrect'));
        return;
      }
      await fastify.pg.query(
        `UPDATE "user" SET mfa_enabled = false, mfa_methods = '[]'::jsonb, recovery_codes = '{}', updated_at = NOW() WHERE id = $1`,
        [request.tenantContext!.userId]
      );
      await recordAuthEvent(fastify, request, {
        action: 'auth.mfa_change', userId: request.tenantContext!.userId, result: 'SUCCESS', metadata: { change: 'disabled' },
      });
      reply.send({ message: 'MFA disabled successfully' });
    });

    // The user's second factors, without their secrets: for the security settings.
    fastify.get('/me/mfa', {
      schema: {
        response: {
          200: z.object({
            enabled: z.boolean(),
            methods: z.array(z.object({
              type: z.string(), id: z.string().optional(), name: z.string().optional(),
              createdAt: z.string().nullable(), lastUsedAt: z.string().nullable(),
            })),
            recoveryCodesLeft: z.number().int(),
          }),
        },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request) => {
      const row = (await fastify.pg.system.query(
        'SELECT mfa_enabled, mfa_methods, recovery_codes FROM "user" WHERE id = $1', [request.tenantContext!.userId]
      )).rows[0];
      const methods = ((row?.mfa_methods ?? []) as StoredMfaMethod[]).filter((m) => m.confirmed).map((m) => ({
        type: String(m.type),
        ...(m.type === 'webauthn' ? { id: String(m.id), name: String(m.name ?? '') } : {}),
        createdAt: textOrNull(m.confirmedAt) ?? textOrNull(m.createdAt),
        lastUsedAt: textOrNull(m.lastUsedAt),
      }));
      return { enabled: row?.mfa_enabled === true, methods, recoveryCodesLeft: (row?.recovery_codes ?? []).length };
    });

    // Adding a security key, step 1: the password again (a stolen session alone
    // can't add a key), then the options for navigator.credentials.create().
    fastify.post('/me/mfa/webauthn/options', {
      schema: {
        body: WebAuthnOptionsSchema,
        response: { 200: z.record(z.string(), z.unknown()), 400: ErrorSchema },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const userId = request.tenantContext!.userId;
      const row = (await fastify.pg.system.query('SELECT email, password_hash, mfa_methods FROM "user" WHERE id = $1', [userId])).rows[0];
      if (!row?.password_hash || !(await argon2.verify(row.password_hash, request.body.password))) {
        reply.code(400).send(refusal('password_wrong', 'Password is incorrect'));
        return;
      }
      if (webauthnMethods(row.mfa_methods).length >= MAX_WEBAUTHN_KEYS) {
        reply.code(400).send(refusal('security_key_limit', `You can have at most ${MAX_WEBAUTHN_KEYS} security keys. Remove one first.`, { limit: MAX_WEBAUTHN_KEYS }));
        return;
      }
      const options = await registrationOptions(fastify.pg.system, { id: userId, email: row.email, methods: row.mfa_methods });
      return options as unknown as Record<string, unknown>;
    });

    // Adding a security key, step 2: the key's answer. Turns MFA on; the first
    // factor also brings one-time recovery codes (stored only as hashes).
    fastify.post('/me/mfa/webauthn', {
      schema: {
        body: WebAuthnRegisterSchema,
        response: {
          200: z.object({ key: z.object({ id: z.string(), name: z.string() }), recoveryCodes: z.array(z.string()) }),
          400: ErrorSchema,
        },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const userId = request.tenantContext!.userId;
      const key = await finishRegistration(
        fastify.pg.system, userId, request.body.response as unknown as RegistrationResponseJSON, request.body.name
      );
      if (!key) {
        reply.code(400).send(refusal('security_key_not_added', 'The security key could not be added. Start again.'));
        return;
      }
      const row = (await fastify.pg.system.query('SELECT mfa_methods, recovery_codes FROM "user" WHERE id = $1', [userId])).rows[0];
      const methods: StoredMfaMethod[] = row?.mfa_methods ?? [];
      if (webauthnMethods(methods).some((m) => m.id === key.id)) {
        reply.code(400).send(refusal('security_key_exists', 'That security key is already added'));
        return;
      }
      const recoveryCodes = (row?.recovery_codes ?? []).length === 0 ? generateRecoveryCodes() : [];
      await fastify.pg.system.query(
        `UPDATE "user" SET mfa_enabled = true, mfa_methods = $1::jsonb,
           recovery_codes = CASE WHEN $2::text[] = '{}' THEN recovery_codes ELSE $2::text[] END, updated_at = NOW()
         WHERE id = $3`,
        [JSON.stringify([...methods, key]), recoveryCodes.map(hashRecoveryCode), userId]
      );
      await recordAuthEvent(fastify, request, {
        action: 'auth.mfa_change', userId, result: 'SUCCESS', metadata: { change: 'webauthn_added', keyName: key.name },
      });
      reply.send({ key: { id: key.id, name: key.name }, recoveryCodes });
    });

    // Removing one security key. With no second factor left, MFA is off and the recovery codes go.
    // Removing one security key, with the password again.
    fastify.delete('/me/mfa/webauthn/:keyId', {
      schema: {
        params: WebAuthnKeyParams,
        body: PasswordAgainSchema,
        response: { 200: z.object({ enabled: z.boolean() }), 400: ErrorSchema, 404: ErrorSchema },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const userId = request.tenantContext!.userId;
      if (!(await passwordMatches(userId, request.body.password))) {
        reply.code(400).send(refusal('password_wrong', 'Password is incorrect'));
        return;
      }
      const result = await dropFactors(request, userId, (m) => m.type === 'webauthn' && m.id === request.params.keyId, 'webauthn_removed');
      if (!result) {
        reply.code(404).send(refusal('security_key_not_found', 'Security key not found'));
        return;
      }
      reply.send(result);
    });

    // Removing the authenticator app (and a set-up never finished), with the password again.
    fastify.delete('/me/mfa/totp', {
      schema: {
        body: PasswordAgainSchema,
        response: { 200: z.object({ enabled: z.boolean() }), 400: ErrorSchema, 404: ErrorSchema },
        tags: ['MFA'],
        security: [{ bearerAuth: [] }],
      },
    }, async (request, reply) => {
      const userId = request.tenantContext!.userId;
      if (!(await passwordMatches(userId, request.body.password))) {
        reply.code(400).send(refusal('password_wrong', 'Password is incorrect'));
        return;
      }
      const result = await dropFactors(request, userId, (m) => m.type === 'totp', 'totp_removed');
      if (!result) {
        reply.code(404).send(refusal('authenticator_not_set_up', 'No authenticator app is set up'));
        return;
      }
      reply.send(result);
    });

    // ==================== User management (tenant_admin+) ====================

    fastify.post('/users', {
      schema: {
        body: CreateUserSchema,
        response: {
          201: z.object({
            id: z.guid(),
            email: z.string(),
            status: z.string(),
            /** Added without a password: emailed a link to choose one. */
            invited: z.boolean(),
          }),
          400: ErrorSchema,
          403: ErrorSchema,
          /** The email belongs to someone removed from this company: re-add them with POST /users/:id/restore. */
          409: RefusalSchema.extend({ removedUserId: z.guid() }),
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.create')],
    }, async (request, reply) => {
      const { email, password, firstName, lastName, firstNameAr, lastNameAr, language, timezone, roles } = request.body;
      const { tenantId, userId: actorId } = request.tenantContext!;
      const actor = request.user!;

      if (roles && roles.length > 0) {
        if (!canAssignRoles(actor)) {
          reply.code(403).send(refusal('roles_not_assignable', 'Insufficient permissions to assign roles'));
          return;
        }
        const roleError = await validateAssignableRoles(fastify.pg, roles, tenantId, actor.roles);
        if (roleError) {
          reply.code(400).send(roleError);
          return;
        }
      }

      // The new user has no membership yet, so RLS would hide/forbid the row: create the
      // user, membership and roles with the system connection, scoped to tenantId explicitly.
      const existing = await fastify.pg.system.query(
        `SELECT u.id, m.status AS membership_status FROM "user" u
         LEFT JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2
         WHERE u.email = $1`,
        [email.toLowerCase(), tenantId]
      );
      if (existing.rows[0]?.membership_status === REMOVED) {
        reply.code(409).send({
          ...refusal('user_removed_readd', 'This person was removed from this company: re-add them instead of creating a new user'),
          removedUserId: existing.rows[0].id,
        });
        return;
      }
      if (existing.rows.length > 0) {
        reply.code(400).send(refusal('email_registered', 'Email already registered'));
        return;
      }

      const passwordHash = password ? await argon2.hash(password) : null;

      const created = await fastify.pg.system.transaction(async (client: PoolClient) => {
        const result = await client.query(
          `INSERT INTO "user" (email, email_verified, password_hash, profile, status, created_at, updated_at)
           VALUES ($1, false, $2, $3, 'ACTIVE', NOW(), NOW())
           RETURNING id, email, status`,
          [
            email.toLowerCase(),
            passwordHash,
            JSON.stringify({ firstName, lastName, firstNameAr, lastNameAr, language, timezone }),
          ]
        );
        const newUserId = result.rows[0].id;

        await client.query(
          `INSERT INTO membership (user_id, tenant_id, status, invited_by, accepted_at)
           VALUES ($1, $2, 'ACTIVE', $3, NOW())`,
          [newUserId, tenantId, actorId]
        );

        if (roles && roles.length > 0) {
          await replaceTenantRoles(client, newUserId, tenantId, roles, actorId);
        }
        return result.rows[0];
      });

      // Without a password they are emailed a link to choose one (sent at once).
      const invited = password ? false : await sendInvitation(fastify.pg.system, created.id, tenantId, actorId);
      if (invited) {
        await recordAuthEvent(fastify, request, { action: 'auth.invitation_sent', userId: created.id, actorId, tenantId, result: 'SUCCESS' });
        if (fastify.queue) await fastify.queue.send('email_delivery', {});
      }
      reply.code(201).send({ id: created.id, email: created.email, status: created.status, invited });
    });

    fastify.get('/users', {
      schema: {
        querystring: UserQuerySchema,
        response: {
          200: z.object({
            users: z.array(z.object({
              id: z.guid(),
              email: z.string(),
              firstName: z.string(),
              lastName: z.string(),
              status: z.string(),
              roles: z.array(z.string()),
              createdAt: z.string(),
              /** False until they choose a password (an invitation is pending). */
              passwordSet: z.boolean(),
              /** False until they show they read mail at the address. */
              emailVerified: z.boolean(),
            })),
            nextCursor: z.guid().nullable(),
          }),
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.read')],
    }, async (request, reply) => {
      const { limit, cursor, status, email } = request.query;
      const tenantId = request.tenantContext!.tenantId;

      let query = `
        SELECT ${USER_COLUMNS}, u.password_hash IS NOT NULL AS password_set, ${userRolesSql(1)}
        FROM "user" u
        JOIN membership m ON u.id = m.user_id AND m.status <> '${REMOVED}'
        WHERE m.tenant_id = $1
      `;
      const params: unknown[] = [tenantId];

      if (status) {
        params.push(status);
        query += ` AND u.status = $${params.length}`;
      }
      if (email) {
        params.push(email.toLowerCase());
        query += ` AND u.email = $${params.length}`;
      }
      if (cursor) {
        params.push(cursor);
        query += ` AND u.id > $${params.length}`;
      }

      params.push(limit + 1);
      query += ` ORDER BY u.id LIMIT $${params.length}`;

      const result = await fastify.pg.query(query, params);
      const users = result.rows.slice(0, limit);
      const nextCursor = result.rows.length > limit ? users[users.length - 1].id : null;

      reply.send({
        users: users.map((u) => {
          const p = profileFields(u.profile);
          return {
            id: u.id,
            email: u.email,
            firstName: p.firstName,
            lastName: p.lastName,
            status: u.status,
            roles: u.roles,
            createdAt: toIso(u.created_at),
            passwordSet: u.password_set,
            emailVerified: u.email_verified === true,
          };
        }),
        nextCursor,
      });
    });

    // People removed from this company (DELETE /users/:id), most recently removed first.
    fastify.get('/users/removed', {
      schema: {
        response: {
          200: z.object({
            users: z.array(z.object({
              id: z.guid(),
              email: z.string(),
              firstName: z.string(),
              lastName: z.string(),
              removedAt: z.string(),
            })),
          }),
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.read')],
    }, async (request, reply) => {
      const result = await fastify.pg.query(
        `SELECT u.id, u.email, u.profile, COALESCE(m.expires_at, m.updated_at) AS removed_at
         FROM "user" u JOIN membership m ON m.user_id = u.id
         WHERE m.tenant_id = $1 AND m.status = '${REMOVED}'
         ORDER BY removed_at DESC, u.email`,
        [request.tenantContext!.tenantId]
      );
      reply.send({
        users: result.rows.map((u) => {
          const { firstName, lastName } = profileFields(u.profile);
          return { id: u.id, email: u.email, firstName, lastName, removedAt: toIso(u.removed_at) };
        }),
      });
    });

    // Re-add someone removed from this company, with the roles given (none by default).
    // Their account and password are unchanged; nothing from before the removal comes back
    // (roles, an external auditor engagement and notifications stay deleted).
    fastify.post('/users/:id/restore', {
      schema: {
        params: UserParamsSchema,
        body: z.object({
          roles: z.array(z.guid()).default([]),
        }),
        response: {
          200: z.object({
            id: z.guid(),
            email: z.string(),
            status: z.string(),
            roles: z.array(z.string()),
          }),
          400: ErrorSchema,
          403: ErrorSchema,
          404: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.create')],
    }, async (request, reply) => {
      const { id } = request.params;
      const { roles } = request.body;
      const { tenantId, userId: actorId } = request.tenantContext!;
      const actor = request.user!;

      if (roles.length > 0) {
        if (!canAssignRoles(actor)) {
          reply.code(403).send(refusal('roles_not_assignable', 'Insufficient permissions to assign roles'));
          return;
        }
        const roleError = await validateAssignableRoles(fastify.pg, roles, tenantId, actor.roles);
        if (roleError) {
          reply.code(400).send(roleError);
          return;
        }
      }

      const restored = await fastify.pg.transaction(async (client: PoolClient) => {
        const membership = await client.query(
          `UPDATE membership SET status = 'ACTIVE', expires_at = NULL, invited_by = $3, invited_at = NOW(),
             accepted_at = NOW(), updated_at = NOW()
           WHERE user_id = $1 AND tenant_id = $2 AND status = '${REMOVED}'
           RETURNING id`,
          [id, tenantId, actorId]
        );
        if (membership.rows.length === 0) return null;
        if (roles.length > 0) await replaceTenantRoles(client, id, tenantId, roles, actorId);
        const row = await client.query(
          `SELECT ${USER_COLUMNS}, ${userRolesSql(2)} FROM "user" u WHERE u.id = $1`,
          [id, tenantId]
        );
        return row.rows[0];
      });

      if (!restored) {
        reply.code(404).send(refusal('removed_user_not_found', 'No removed user with this id in this company'));
        return;
      }
      reply.send({ id: restored.id, email: restored.email, status: restored.status, roles: restored.roles });
    });

    fastify.get('/users/:id', {
      schema: {
        params: UserParamsSchema,
        response: {
          200: z.object({
            id: z.guid(),
            email: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            firstNameAr: z.string().nullable(),
            lastNameAr: z.string().nullable(),
            language: z.string(),
            timezone: z.string(),
            status: z.string(),
            roles: z.array(z.string()),
            createdAt: z.string(),
          }),
          404: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.read')],
    }, async (request, reply) => {
      const { id } = request.params;
      const tenantId = request.tenantContext!.tenantId;

      const result = await fastify.pg.query(
        `SELECT ${USER_COLUMNS}, ${userRolesSql(2)}
         FROM "user" u
         JOIN membership m ON u.id = m.user_id AND m.status <> '${REMOVED}'
         WHERE u.id = $1 AND m.tenant_id = $2`,
        [id, tenantId]
      );

      if (result.rows.length === 0) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }

      const u = result.rows[0];
      reply.send({
        id: u.id,
        email: u.email,
        ...profileFields(u.profile),
        status: u.status,
        roles: u.roles,
        createdAt: toIso(u.created_at),
      });
    });

    fastify.patch('/users/:id', {
      schema: {
        params: UserParamsSchema,
        body: UpdateUserSchema,
        response: {
          200: z.object({
            id: z.guid(),
            firstName: z.string(),
            lastName: z.string(),
            firstNameAr: z.string().nullable(),
            lastNameAr: z.string().nullable(),
            language: z.string(),
            timezone: z.string(),
            status: z.string(),
            roles: z.array(z.string()),
          }),
          400: ErrorSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.update')],
    }, async (request, reply) => {
      const { id } = request.params;
      const updates = request.body;
      const { tenantId, userId: actorId } = request.tenantContext!;
      const actor = request.user!;

      const patch = profilePatch(updates);
      if (Object.keys(patch).length === 0 && updates.status === undefined && updates.roles === undefined) {
        reply.code(400).send(refusal('no_fields_to_update', 'No valid fields to update'));
        return;
      }

      if (updates.roles !== undefined) {
        if (!canAssignRoles(actor)) {
          reply.code(403).send(refusal('roles_not_assignable', 'Insufficient permissions to assign roles'));
          return;
        }
        const roleError = await validateAssignableRoles(fastify.pg, updates.roles, tenantId, actor.roles);
        if (roleError) {
          reply.code(400).send(roleError);
          return;
        }
        if (updates.roles.length > 0 && await isExternalAuditor(fastify.pg, tenantId, id)) {
          reply.code(409).send(refusal('auditor_holds_no_role', 'This user is an external auditor, who must hold no other role; end that assignment first'));
          return;
        }
      }

      // The status belongs to the account, not to the company: changing it reaches every company
      // the person works in, and platform access. One tenant's administrator must not (as for
      // the password reset below); they can remove the person from their own company instead.
      if (updates.status !== undefined) {
        const current = (await fastify.pg.query(
          `SELECT u.status FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2 AND m.status <> '${REMOVED}' WHERE u.id = $1`,
          [id, tenantId]
        )).rows[0];
        if (current && current.status !== updates.status) {
          const reach = await accountReach(fastify.pg.system, id, tenantId);
          if (reach.platformOperator) {
            reply.code(403).send(refusal('user_status_operator', 'A platform operator\'s account cannot be suspended, locked or reactivated by a tenant administrator'));
            return;
          }
          if (reach.otherTenants > 0) {
            reply.code(409).send(refusal('user_status_shared_user', 'This user also belongs to other companies, where the change would apply too; remove them from this company instead'));
            return;
          }
        }
      }

      const updated = await fastify.pg.transaction(async (client: PoolClient) => {
        const result = await client.query(
          `UPDATE "user" SET
             profile = COALESCE(profile, '{}'::jsonb) || $1::jsonb,
             status = COALESCE($2, status),
             updated_at = NOW()
           WHERE id = $3
             AND EXISTS (SELECT 1 FROM membership WHERE user_id = "user".id AND tenant_id = $4 AND status <> '${REMOVED}')
           RETURNING id`,
          [JSON.stringify(patch), updates.status ?? null, id, tenantId]
        );
        if (result.rows.length === 0) return null;

        if (updates.roles !== undefined) {
          const wasOnly = await isOnlyAdministrator(client, id, tenantId);
          await replaceTenantRoles(client, id, tenantId, updates.roles, actorId);
          // Thrown, so that nothing of the change is kept.
          if (wasOnly && !(await isOnlyAdministrator(client, id, tenantId))) throw new OnlyAdministrator();
        }

        const row = await client.query(
          `SELECT ${USER_COLUMNS}, ${userRolesSql(2)} FROM "user" u WHERE u.id = $1`,
          [id, tenantId]
        );
        return row.rows[0];
      }).catch((error: unknown) => {
        if (error instanceof OnlyAdministrator) return 'last_admin' as const;
        throw error;
      });

      if (updated === 'last_admin') {
        reply.code(409).send(refusal('remove_last_admin', 'This is the company\'s only administrator; make someone else an administrator first'));
        return;
      }
      if (!updated) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }

      const { firstName, lastName, firstNameAr, lastNameAr, language, timezone } = profileFields(updated.profile);
      reply.send({
        id: updated.id,
        firstName, lastName, firstNameAr, lastNameAr, language, timezone,
        status: updated.status,
        roles: updated.roles,
      });
    });

    // Reset another user's password to a temporary one (given, or generated and returned once).
    // Signs them out everywhere and clears a lockout; they must choose their own password
    // before the API answers anything else (middleware/auth.ts).
    fastify.post('/users/:id/password-reset', {
      schema: {
        params: UserParamsSchema,
        body: z.object({
          password: z.string().min(12, 'The temporary password must be at least 12 characters').max(200).optional(),
        }),
        response: {
          200: z.object({
            /** The generated password, shown this once; null when the administrator gave one. */
            temporaryPassword: z.string().nullable(),
            passwordChangeRequired: z.literal(true),
          }),
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.reset_password')],
    }, async (request, reply) => {
      const { id } = request.params;
      const { tenantId, userId: actorId } = request.tenantContext!;

      if (id === actorId) {
        reply.code(403).send(refusal('password_reset_own', 'Change your own password with POST /me/password'));
        return;
      }
      const target = await fastify.pg.query(
        `SELECT u.id FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2 AND m.status <> '${REMOVED}' WHERE u.id = $1`,
        [id, tenantId]
      );
      if (target.rows.length === 0) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }
      // The password works in every tenant the user belongs to, and for platform access:
      // one tenant's administrator must not take over those.
      const reach = await accountReach(fastify.pg.system, id, tenantId);
      if (reach.platformOperator) {
        reply.code(403).send(refusal('password_reset_operator', 'A platform operator\'s password cannot be reset by a tenant administrator'));
        return;
      }
      if (reach.otherTenants > 0) {
        reply.code(409).send(refusal('password_reset_shared_user', 'This user also belongs to other companies; they must reset their own password'));
        return;
      }

      const temporaryPassword = request.body.password ? null : randomBytes(18).toString('base64url');
      await fastify.pg.query(
        `UPDATE "user" SET password_hash = $2, password_change_required = true,
           failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
         WHERE id = $1`,
        [id, await argon2.hash(request.body.password ?? temporaryPassword!)]
      );
      await endSessions(fastify.pg.system, id, 'password_reset');
      await recordAuthEvent(fastify, request, {
        action: 'auth.password_reset', userId: id, actorId, tenantId, result: 'SUCCESS',
        metadata: { generated: temporaryPassword !== null },
      });
      reply.send({ temporaryPassword, passwordChangeRequired: true });
    });

    // Email the invitation again (a new link; the earlier one stops working) to a
    // member who has not chosen a password yet.
    fastify.post('/users/:id/invitation', {
      schema: {
        params: UserParamsSchema,
        response: {
          200: z.object({ sent: z.literal(true) }),
          404: ErrorSchema,
          409: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.create')],
    }, async (request, reply) => {
      const { id } = request.params;
      const { tenantId, userId: actorId } = request.tenantContext!;
      const target = await fastify.pg.query(
        `SELECT u.status, u.password_hash IS NOT NULL AS password_set FROM "user" u
         JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2 AND m.status = 'ACTIVE' WHERE u.id = $1`,
        [id, tenantId]
      );
      const user = target.rows[0];
      if (!user) {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
        return;
      }
      if (user.password_set) {
        reply.code(409).send(refusal('invitation_password_chosen', 'They have already chosen a password; they can use "Forgot your password?" on the sign-in page'));
        return;
      }
      if (user.status !== 'ACTIVE' || !(await sendInvitation(fastify.pg.system, id, tenantId, actorId))) {
        reply.code(409).send(refusal('user_inactive', 'This user is not active'));
        return;
      }
      await recordAuthEvent(fastify, request, { action: 'auth.invitation_sent', userId: id, actorId, tenantId, result: 'SUCCESS' });
      if (fastify.queue) await fastify.queue.send('email_delivery', {});
      reply.send({ sent: true });
    });

    // Remove a user from this company. The user record stays (journals, approvals and the
    // audit trail point to it) and so does the membership row, marked REMOVED, so the
    // history shows they were a member. Their roles here (an external auditor engagement
    // included) and their notifications here are deleted. They can no longer sign in to
    // or refresh into this company, and an access token already issued stops working at
    // once (middleware/tenant-context.ts). Their membership of other companies is untouched.
    fastify.delete('/users/:id', {
      schema: {
        params: UserParamsSchema,
        response: {
          204: z.null(),
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
        },
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.user.delete')],
    }, async (request, reply) => {
      const { id } = request.params;
      const { tenantId, userId: actorId } = request.tenantContext!;

      if (id === actorId) {
        reply.code(403).send(refusal('remove_self', 'You cannot remove yourself'));
        return;
      }

      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const target = await client.query(
          `SELECT m.id FROM membership m WHERE m.user_id = $1 AND m.tenant_id = $2 AND m.status <> '${REMOVED}' FOR UPDATE`,
          [id, tenantId]
        );
        if (target.rows.length === 0) return 'not_found' as const;

        const platform = await fastify.pg.system.query(
          `SELECT 1 FROM role_assignment ra JOIN role r ON r.id = ra.role_id
           WHERE ra.user_id = $1 AND r.name = '${PLATFORM_OPERATOR}' AND r.tenant_id IS NULL`,
          [id]
        );
        if (platform.rows.length > 0) return 'platform_operator' as const;

        if (await isOnlyAdministrator(client, id, tenantId)) return 'last_admin' as const;

        await client.query('DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2', [id, tenantId]);
        await client.query('DELETE FROM notification WHERE user_id = $1 AND tenant_id = $2', [id, tenantId]);
        await client.query(
          `UPDATE membership SET status = '${REMOVED}', expires_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [target.rows[0].id]
        );
        return 'removed' as const;
      });

      if (outcome === 'not_found') {
        reply.code(404).send(refusal('user_not_found', 'User not found'));
      } else if (outcome === 'platform_operator') {
        reply.code(403).send(refusal('remove_operator', 'A platform operator cannot be removed by a tenant administrator'));
      } else if (outcome === 'last_admin') {
        reply.code(409).send(refusal('remove_last_admin', 'This is the company\'s only administrator; make someone else an administrator first'));
      } else {
        reply.code(204).send(null);
      }
    });

    // ==================== Roles & permissions ====================

    await externalAuditorRoutes(fastify);
    await sodRuleRoutes(fastify);

    fastify.get('/roles', {
      schema: {
        response: {
          200: z.object({
            roles: z.array(z.object({
              id: z.guid(),
              name: z.string(),
              description: z.string().nullable(),
              isSystem: z.boolean(),
            })),
          }),
        },
        tags: ['Roles'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.role.read')],
    }, async (request, reply) => {
      const result = await fastify.pg.query(
        'SELECT id, name, description, is_system FROM role WHERE tenant_id = $1 OR tenant_id IS NULL ORDER BY is_system DESC, name',
        [request.tenantContext!.tenantId]
      );

      reply.send({
        roles: result.rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          isSystem: r.is_system,
        })),
      });
    });

    fastify.post('/roles', {
      schema: {
        body: z.object({
          name: z.string().min(1).max(100),
          description: z.string().optional(),
        }),
        response: {
          201: z.object({
            id: z.guid(),
            name: z.string(),
            description: z.string().nullable(),
          }),
        },
        tags: ['Roles'],
        security: [{ bearerAuth: [] }],
      },
      preHandler: [requirePermission('identity.role.create')],
    }, async (request, reply) => {
      const { name, description } = request.body;
      const tenantId = request.tenantContext!.tenantId;

      const result = await fastify.pg.query(
        'INSERT INTO role (tenant_id, name, description, is_system, created_at, updated_at) VALUES ($1, $2, $3, false, NOW(), NOW()) RETURNING id, name, description',
        [tenantId, name, description || null]
      );

      reply.code(201).send(result.rows[0]);
    });

    fastify.get('/permissions', {
      schema: {
        response: {
          200: z.object({
            permissions: z.array(z.object({
              id: z.guid(),
              module: z.string(),
              action: z.string(),
              description: z.string().nullable(),
            })),
          }),
        },
        tags: ['Permissions'],
        security: [{ bearerAuth: [] }],
      },
    }, async (_request, reply) => {
      const result = await fastify.pg.query('SELECT id, module, action, description FROM permission ORDER BY module, action');
      reply.send({
        permissions: result.rows.map((p) => ({
          id: p.id,
          module: p.module,
          action: p.action,
          description: p.description,
        })),
      });
    });
  });
}

// ==================== Token helpers ====================

async function generateAccessToken(payload: Record<string, unknown>): Promise<string> {
  const env = getEnv();
  return new SignJWT({ ...payload, type: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setExpirationTime(env.JWT_ACCESS_EXPIRY)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
}

async function generateRefreshToken(userId: string, tenantId: string, mfaVerified: boolean, sessionId: string): Promise<string> {
  const env = getEnv();
  return new SignJWT({ sub: userId, tenant_id: tenantId, mfa_verified: mfaVerified, sid: sessionId, type: 'refresh' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    // Unique per token, so two refreshes in the same second still yield different tokens.
    .setJti(crypto.randomUUID())
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setExpirationTime(env.JWT_REFRESH_EXPIRY)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
}
