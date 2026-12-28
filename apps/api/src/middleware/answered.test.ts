import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { RequestAnswered } from './answered.js';
import { authenticateToken, requirePermission } from './auth.js';
import { getEnv } from '../config/index.js';
import { integrationEnabled } from '../test/fixtures.js';

/**
 * The access checks answer a request (401, 403) and then throw to stop it. Nothing may answer it
 * again, even while an async onSend hook holds the write back: reply.sent is then still false, and
 * once a second answer replaced the 403 with a 401.
 */
describe.skipIf(!integrationEnabled)('a request the access checks have answered', () => {
  let app: FastifyInstance;
  let secondAnswers = 0;

  const token = async (claims: Record<string, unknown>) => {
    const env = getEnv();
    return new SignJWT({ tenant_id: '00000000-0000-4000-8000-000000000001', roles: [], email: 'a@test.invalid', mfa_verified: false, ...claims })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('00000000-0000-4000-8000-000000000002')
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(env.JWT_SECRET));
  };
  const get = (url: string, bearer?: string) =>
    app.inject({ method: 'GET', url, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

  beforeAll(async () => {
    app = Fastify();
    // Holds every answer back a moment, as an async hook does.
    app.addHook('onSend', async (_request, _reply, payload) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return payload;
    });
    // As app.ts: an answered request is left alone; anything else would be a second answer.
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof RequestAnswered) return;
      secondAnswers += 1;
      reply.code(500).send({ error: 'second answer' });
    });
    app.get('/signed-in', { preHandler: [async (request, reply) => { await authenticateToken(request, reply); }] }, async () => ({ ok: true }));
    app.get('/needs-permission', { preHandler: [requirePermission('test.thing.read')] }, async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('keeps a missing or bad token at 401', async () => {
    const none = await get('/signed-in');
    expect([none.statusCode, none.json()]).toEqual([401, { error: 'Missing or invalid Authorization header', code: 'auth_missing' }]);
    const bad = await get('/signed-in', 'not-a-token');
    expect([bad.statusCode, bad.json()]).toEqual([401, { error: 'Invalid or expired token', code: 'token_invalid' }]);
  });

  it('keeps "choose a new password first" at 403', async () => {
    const res = await get('/signed-in', await token({ permissions: [], pwd_change: true }));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Your password was reset: choose a new password first', code: 'password_change_required', passwordChangeRequired: true });
  });

  it('keeps a missing permission at 403, and lets the right one through', async () => {
    const refused = await get('/needs-permission', await token({ permissions: ['other.thing.read'] }));
    expect([refused.statusCode, refused.json()]).toEqual([403, { error: 'Insufficient permissions', code: 'permission_denied' }]);
    const allowed = await get('/needs-permission', await token({ permissions: ['test.thing.read'] }));
    expect([allowed.statusCode, allowed.json()]).toEqual([200, { ok: true }]);
  });

  it('never answered a request twice', () => {
    expect(secondAnswers).toBe(0);
  });
});
