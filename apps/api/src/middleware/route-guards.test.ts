import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { integrationEnabled, startApp } from '../test/fixtures.js';
import { routesWithoutPermission } from './auth.js';

/**
 * Deny by default (security verification AUTHZ-01): every route checks a permission
 * before its handler, except the ones below, each for a stated reason. A new route
 * without a permission check fails this test until it is guarded or added here.
 */
const PUBLIC = [
  // Signing in and recovering access: no account yet, or no token.
  'POST /api/v1/login', 'POST /api/v1/refresh', 'POST /api/v1/logout',
  'POST /api/v1/password/forgot', 'POST /api/v1/password/reset', 'POST /api/v1/email/confirm',
  // Probes, metrics (a scrape token of their own) and the API description.
  'GET /health', 'GET /health/ready', 'GET /health/startup', 'GET /metrics',
  'GET /docs', 'GET /docs/json', 'GET /docs/yaml', 'GET /docs/static/*', 'GET /docs/static/index.html', 'GET /docs/static/swagger-initializer.js',
];
/** A signed-in person's own account, devices, notifications and companies: a valid token is the whole check. */
const OWN_ACCOUNT = [
  'GET /api/v1/me', 'PATCH /api/v1/me', 'POST /api/v1/me/password', 'POST /api/v1/me/email-confirmation',
  'GET /api/v1/me/mfa', 'POST /api/v1/me/mfa', 'POST /api/v1/me/mfa/verify', 'DELETE /api/v1/me/mfa', 'DELETE /api/v1/me/mfa/totp',
  'POST /api/v1/me/mfa/webauthn', 'POST /api/v1/me/mfa/webauthn/options', 'DELETE /api/v1/me/mfa/webauthn/:keyId',
  'GET /api/v1/me/sessions', 'DELETE /api/v1/me/sessions/:id', 'POST /api/v1/me/sessions/end-others',
  'GET /api/v1/me/tenants', 'POST /api/v1/me/tenant',
  'GET /api/v1/notifications', 'POST /api/v1/notifications/:id/read', 'POST /api/v1/notifications/read-all',
  // The permission catalogue (names and descriptions, no tenant data), for the roles screen.
  'GET /api/v1/permissions',
];
/** Checked in the handler: the capacity the approver acts in decides which permission applies (organization/reopen-requests.ts). */
const CHECKED_IN_HANDLER = [
  'POST /api/v1/reopen-requests/:id/approve', 'POST /api/v1/reopen-requests/:id/reject', 'POST /api/v1/reopen-requests/:id/cancel',
];

describe.skipIf(!integrationEnabled)('route guards', () => {
  let app: FastifyInstance;
  beforeAll(async () => { app = await startApp(); });
  afterAll(async () => { await app?.close(); });

  it('checks a permission before every route but the listed ones', () => {
    expect(routesWithoutPermission()).toEqual([...PUBLIC, ...OWN_ACCOUNT, ...CHECKED_IN_HANDLER].sort());
  });

  // Without a token each is refused before its handler: 401, or 400 when the empty body fails validation first.
  it('still refuses every listed route that is not public without a token', async () => {
    for (const route of [...OWN_ACCOUNT, ...CHECKED_IN_HANDLER]) {
      const [method, path] = route.split(' ') as ['GET' | 'POST' | 'PATCH' | 'DELETE', string];
      const url = path.replace(':id', '00000000-0000-4000-a000-000000000000').replace(':keyId', 'key');
      const res = await app.inject({ method, url, ...(method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) });
      expect([400, 401], route).toContain(res.statusCode);
    }
  });
});
