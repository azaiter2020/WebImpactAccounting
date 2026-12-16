import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { clearRefreshCookie, durationSeconds, readRefreshCookie, refreshCookie, wantsCookieTransport } from './refresh-cookie.js';
import { PASSWORD, TestData, integrationEnabled, startApp, type TestTenant } from '../../test/fixtures.js';

describe('the refresh cookie', () => {
  it('is HttpOnly, SameSite=Strict, for the API only, and Secure when asked', () => {
    expect(refreshCookie('a.b.c', 604800, false)).toBe('impact_refresh=a.b.c; Path=/api/v1; Max-Age=604800; HttpOnly; SameSite=Strict');
    expect(refreshCookie('x', 60, true)).toMatch(/; Secure$/);
    expect(clearRefreshCookie(false)).toBe('impact_refresh=; Path=/api/v1; Max-Age=0; HttpOnly; SameSite=Strict');
  });

  it('is read back from a Cookie header', () => {
    expect(readRefreshCookie('a=1; impact_refresh=t%2Bok; b=2')).toBe('t+ok');
    expect(readRefreshCookie('impact_refresh=')).toBeNull();
    expect(readRefreshCookie('other=1')).toBeNull();
    expect(readRefreshCookie(undefined)).toBeNull();
    expect(readRefreshCookie('impact_refresh=%E0%A4%A')).toBeNull();
  });

  it('is used only when the client asks', () => {
    expect(wantsCookieTransport({ 'x-token-transport': 'cookie' })).toBe(true);
    expect(wantsCookieTransport({ 'x-token-transport': ' Cookie ' })).toBe(true);
    expect(wantsCookieTransport({ 'x-token-transport': 'body' })).toBe(false);
    expect(wantsCookieTransport({})).toBe(false);
  });

  it('lasts as long as the refresh token', () => {
    expect(durationSeconds('7d')).toBe(604800);
    expect(durationSeconds('12h')).toBe(43200);
    expect(durationSeconds('30m')).toBe(1800);
    expect(durationSeconds('nonsense')).toBe(604800);
  });
});

describe.skipIf(!integrationEnabled)('signing in with the refresh token in a cookie', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let email: string;

  const COOKIE_MODE = { 'x-token-transport': 'cookie' };
  const post = (url: string, options: { body?: object; headers?: Record<string, string> } = {}) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, headers: options.headers ?? {}, ...(options.body ? { payload: options.body } : {}) });
  const setCookie = (res: { headers: Record<string, unknown> }) => String(res.headers['set-cookie'] ?? '');
  const tokenIn = (res: { headers: Record<string, unknown> }) => /impact_refresh=([^;]*)/.exec(setCookie(res))?.[1] ?? '';

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('rc');
    U = await data.tenant('rc-second');
    const user = await data.user('rc-user', { tenant: T, role: 'ap_clerk' });
    email = user.email;
    await data.owner.query(
      `INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')`, [user.id, U.tenantId]
    );
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('keeps the refresh token out of the body, in an HttpOnly cookie', async () => {
    const res = await post('/login', { body: { email, password: PASSWORD }, headers: COOKIE_MODE });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.accessToken).toEqual(expect.any(String));
    expect(body).not.toHaveProperty('refreshToken');
    expect(setCookie(res)).toMatch(/^impact_refresh=[^;]+; Path=\/api\/v1; Max-Age=\d+; HttpOnly; SameSite=Strict$/);
  });

  it('refreshes from the cookie, rotating it, and refuses the old one', async () => {
    const first = tokenIn(await post('/login', { body: { email, password: PASSWORD }, headers: COOKIE_MODE }));
    const refreshed = await post('/refresh', { body: {}, headers: { ...COOKIE_MODE, cookie: `impact_refresh=${first}` } });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json()).not.toHaveProperty('refreshToken');
    const second = tokenIn(refreshed);
    expect(second).not.toBe('');
    expect(second).not.toBe(first);

    // Straight after, the superseded cookie is a tab that raced the refresh: try again, and
    // leave the browser's new cookie alone.
    const raced = await post('/refresh', { body: {}, headers: { ...COOKIE_MODE, cookie: `impact_refresh=${first}` } });
    expect(raced.statusCode).toBe(409);
    expect(raced.headers['set-cookie']).toBeUndefined();

    // Later it is refused, and removed.
    await data.owner.query("UPDATE user_session SET rotated_at = now() - interval '1 minute' WHERE refresh_token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [second]);
    const reused = await post('/refresh', { body: {}, headers: { ...COOKIE_MODE, cookie: `impact_refresh=${first}` } });
    expect(reused.statusCode).toBe(401);
    expect(setCookie(reused)).toMatch(/^impact_refresh=; .*Max-Age=0/);
  });

  it('uses the cookie only with the header, so another site cannot refresh with it', async () => {
    const token = tokenIn(await post('/login', { body: { email, password: PASSWORD }, headers: COOKIE_MODE }));
    const res = await post('/refresh', { body: {}, headers: { cookie: `impact_refresh=${token}` } });
    expect(res.statusCode).toBe(401);
    expect((await post('/refresh', { body: {}, headers: COOKIE_MODE })).statusCode).toBe(401);
  });

  it('keeps it in the cookie when switching company, and clears it on sign-out', async () => {
    const signIn = await post('/login', { body: { email, password: PASSWORD, tenantId: T.tenantId }, headers: COOKIE_MODE });
    const switched = await post('/me/tenant', {
      body: { tenantId: U.tenantId }, headers: { ...COOKIE_MODE, authorization: `Bearer ${signIn.json().accessToken}` },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).not.toHaveProperty('refreshToken');
    expect(switched.json().user.tenantId).toBe(U.tenantId);
    const token = tokenIn(switched);

    const out = await post('/logout', { headers: { authorization: `Bearer ${switched.json().accessToken}` } });
    expect(out.statusCode).toBe(200);
    expect(setCookie(out)).toMatch(/^impact_refresh=; .*Max-Age=0/);
    expect((await post('/refresh', { body: {}, headers: { ...COOKIE_MODE, cookie: `impact_refresh=${token}` } })).statusCode).toBe(401);
  });

  it('still gives API clients the refresh token in the body, and sets no cookie', async () => {
    const res = await post('/login', { body: { email, password: PASSWORD } });
    expect(res.json().refreshToken).toEqual(expect.any(String));
    expect(setCookie(res)).toBe('');
    const refreshed = await post('/refresh', { body: { refreshToken: res.json().refreshToken } });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().refreshToken).toEqual(expect.any(String));
  });
});
