import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { SignJWT } from 'jose';
import { rateLimitKey, rateLimitMax, trustProxySetting } from './rate-limit-key.js';

const KEY = 'rate-limit-test-key-0123456789-0123456789';
const keys = { current: KEY };
const options = { issuer: 'impact-erp', audience: 'impact-erp-api' };

const sign = (sub: string, extra: Record<string, unknown> = {}, key = KEY) =>
  new SignJWT({ sub, ...extra })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setExpirationTime('15m')
    .sign(new TextEncoder().encode(key));

describe('rate limit key', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = Fastify();
    await app.register(rateLimit, { max: rateLimitMax({ RATE_LIMIT_MAX: 3, RATE_LIMIT_USER_MAX: 5 }), timeWindow: 60_000, keyGenerator: (request) => rateLimitKey(request, keys, options) });
    app.get('/x', async () => ({ ok: true }));
    await app.ready();
  });
  afterAll(() => app.close());

  const hit = (token?: string) => app.inject({ method: 'GET', url: '/x', headers: token ? { authorization: `Bearer ${token}` } : {} });
  const statuses = async (n: number, token?: string) => {
    const out: number[] = [];
    for (let i = 0; i < n; i += 1) out.push((await hit(token)).statusCode);
    return out;
  };

  it('gives each signed-in user an allowance of their own, from the same address', async () => {
    const a = await sign('user-a');
    const b = await sign('user-b');
    expect(await statuses(6, a)).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await statuses(3, b)).toEqual([200, 200, 200]);
    // Calls without a token have the address's smaller allowance, untouched by the users'.
    expect(await statuses(4)).toEqual([200, 200, 200, 429]);
  });

  it('never gives a signed-in user less than an address', () => {
    expect(rateLimitMax({ RATE_LIMIT_MAX: 1000, RATE_LIMIT_USER_MAX: 600 })(null, 'user:a')).toBe(1000);
  });

  it('counts a forged, foreign or refresh token against the address', async () => {
    const request = (authorization: string) => ({ headers: { authorization }, ip: '203.0.113.7' }) as never;
    expect(await rateLimitKey(request(`Bearer ${await sign('user-c')}`), keys, options)).toBe('user:user-c');
    expect(await rateLimitKey(request(`Bearer ${await sign('user-c', {}, 'someone-elses-key-0123456789-0123')}`), keys, options)).toBe('ip:203.0.113.7');
    expect(await rateLimitKey(request(`Bearer ${await sign('user-c', { type: 'refresh' })}`), keys, options)).toBe('ip:203.0.113.7');
    expect(await rateLimitKey(request('Bearer not-a-token'), keys, options)).toBe('ip:203.0.113.7');
    expect(await rateLimitKey(request('Basic abc'), keys, options)).toBe('ip:203.0.113.7');
  });
});

describe('renewing the access token', () => {
  const refresh = (token: string, over: object = {}) => ({
    method: 'POST', url: '/api/v1/refresh', ip: '203.0.113.7',
    headers: { 'x-token-transport': 'cookie', cookie: `impact_refresh=${token}` }, ...over,
  }) as never;

  it('counts against the session, so other callers from the same address cannot use it up', async () => {
    const token = await sign('user-a', { type: 'refresh', sid: 'session-1' });
    expect(await rateLimitKey(refresh(token), keys, options)).toBe('session:session-1');
  });

  it('counts a forged cookie, an access token in the cookie and any other address by address', async () => {
    const forged = await sign('user-a', { type: 'refresh', sid: 'session-1' }, 'someone-elses-key-0123456789-0123');
    const access = await sign('user-a', { sid: 'session-1' });
    const token = await sign('user-a', { type: 'refresh', sid: 'session-1' });
    expect(await rateLimitKey(refresh(forged), keys, options)).toBe('ip:203.0.113.7');
    expect(await rateLimitKey(refresh(access), keys, options)).toBe('ip:203.0.113.7');
    expect(await rateLimitKey(refresh(token, { url: '/api/v1/login' }), keys, options)).toBe('ip:203.0.113.7');
  });
});

describe('TRUST_PROXY', () => {
  it('is off unless set, a hop count, or a list of addresses', () => {
    expect(trustProxySetting(undefined)).toBe(false);
    expect(trustProxySetting(' ')).toBe(false);
    const oneHop = trustProxySetting('1') as (address: string, hop: number) => boolean;
    expect([oneHop('127.0.0.1', 0), oneHop('10.0.0.1', 1)]).toEqual([true, false]);
    expect(trustProxySetting('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });
});
