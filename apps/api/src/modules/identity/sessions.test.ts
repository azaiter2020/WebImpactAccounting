import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Buffer } from 'node:buffer';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, deliverTenantEmails, decodeJwt, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { MAX_SESSIONS } from './sessions.js';

// Signed-in devices (sessions.ts): each sign-in is its own session, listed and ended by its owner.
describe.skipIf(!integrationEnabled)('signed-in devices', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  const periods = (token: string) => call(app, 'GET', `/entities/${T.entityId}/periods`, { token });
  const sid = (token: string) => decodeJwt(token)['sid'] as string;
  const reason = async (id: string) =>
    (await data.owner.query('SELECT ended_reason FROM user_session WHERE id = $1', [id])).rows[0]?.ended_reason ?? null;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('sessions');
    const a = await data.user('sessions-admin', { tenant: T, role: 'tenant_admin' });
    admin = (await login(app, a.email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('answers alike, in words and in time, for an unknown address, a wrong password and a locked account', async () => {
    const user = await data.user('sessions-guess', { tenant: T, role: 'finance_director' });
    const attempt = async (email: string, password: string) => {
      const from = Date.now();
      const answer = await call(app, 'POST', '/login', { body: { email, password } });
      return { status: answer.status, body: answer.body, ms: Date.now() - from };
    };
    const known = [];
    const unknown = [];
    for (let i = 0; i < 3; i += 1) {
      known.push(await attempt(user.email, 'not the password'));
      unknown.push(await attempt('nobody-has-this@test.invalid', 'not the password'));
    }
    const refused = { status: 401, body: { error: 'Invalid credentials', code: 'invalid_credentials' } };
    for (const answer of [...known, ...unknown]) expect(answer).toMatchObject(refused);
    // It was over thirty times quicker before a password was checked for unknown addresses too.
    const fastest = (list: Array<{ ms: number }>) => Math.min(...list.map((a) => a.ms));
    expect(fastest(unknown)).toBeGreaterThan(fastest(known) * 0.3);

    // Locked: the right password is refused in the same words, so the lock cannot be used to test guesses.
    await data.owner.query(`UPDATE "user" SET locked_until = now() + interval '30 minutes' WHERE id = $1`, [user.id]);
    expect(await attempt(user.email, PASSWORD)).toMatchObject(refused);
    await data.owner.query('UPDATE "user" SET locked_until = NULL, failed_login_attempts = 0 WHERE id = $1', [user.id]);
    expect((await attempt(user.email, PASSWORD)).status).toBe(200);
  });

  it('refuses a token it did not sign without asking any other server', async () => {
    const outside = vi.spyOn(globalThis, 'fetch');
    try {
      expect((await periods(`${admin.slice(0, -4)}AAAA`)).status).toBe(401);
      expect((await periods('not-a-token')).status).toBe(401);
      expect(outside).not.toHaveBeenCalled();
    } finally {
      outside.mockRestore();
    }
  });

  it('keeps each device signed in, and lists them with this one marked', async () => {
    const user = await data.user('sessions-two', { tenant: T, role: 'finance_director' });
    const laptop = await login(app, user.email);
    const phone = await login(app, user.email);
    expect(sid(laptop.accessToken)).toBe(sid(laptop.refreshToken));
    expect(sid(laptop.accessToken)).not.toBe(sid(phone.accessToken));

    // Signing in on the phone did not sign the laptop out.
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: laptop.refreshToken } })).status).toBe(200);
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: phone.refreshToken } })).status).toBe(200);

    const listed = await call(app, 'GET', '/me/sessions', { token: phone.accessToken });
    expect(listed.status).toBe(200);
    expect(listed.body.sessions).toHaveLength(2);
    const mine = listed.body.sessions.find((s: { current: boolean }) => s.current);
    expect(mine.id).toBe(sid(phone.accessToken));
    expect(mine.companyName).toMatch(/^test-sessions-/);
    // Neither token nor its hash leaves the server.
    expect(JSON.stringify(listed.body)).not.toMatch(/hash|token/i);
  });

  it('ends another device at once: its access token and its refresh token stop working', async () => {
    const user = await data.user('sessions-end-one', { tenant: T, role: 'finance_director' });
    const laptop = await login(app, user.email);
    const phone = await login(app, user.email);
    const ended = await call(app, 'DELETE', `/me/sessions/${sid(laptop.accessToken)}`, { token: phone.accessToken });
    expect(ended.status).toBe(200);

    const refused = await periods(laptop.accessToken);
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({ error: 'You were signed out on this device', code: 'device_signed_out', sessionEnded: true });
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: laptop.refreshToken } })).status).toBe(401);
    expect((await periods(phone.accessToken)).status).toBe(200);
    expect(await reason(sid(laptop.accessToken))).toBe('ended_by_user');

    // Already ended, unknown, or someone else's: not found.
    expect((await call(app, 'DELETE', `/me/sessions/${sid(laptop.accessToken)}`, { token: phone.accessToken })).status).toBe(404);
    expect((await call(app, 'DELETE', `/me/sessions/${sid(admin)}`, { token: phone.accessToken })).status).toBe(404);
    expect((await periods(admin)).status).toBe(200);

    const audited = (await data.owner.query(
      `SELECT metadata FROM audit_event WHERE subject_id = $1 AND action = 'auth.session_end' AND tenant_id = $2`, [user.id, T.tenantId]
    )).rows;
    expect(audited.map((r) => r.metadata.sessionIds)).toEqual([[sid(laptop.accessToken)]]);
  });

  it('signs out every other device, keeping this one', async () => {
    const user = await data.user('sessions-others', { tenant: T, role: 'finance_director' });
    const devices = [await login(app, user.email), await login(app, user.email), await login(app, user.email)];
    const here = devices[2]!;
    const res = await call(app, 'POST', '/me/sessions/end-others', { token: here.accessToken });
    expect(res.body).toEqual({ ended: 2 });
    expect((await periods(devices[0]!.accessToken)).status).toBe(401);
    expect((await periods(devices[1]!.accessToken)).status).toBe(401);
    expect((await periods(here.accessToken)).status).toBe(200);
    expect((await call(app, 'GET', '/me/sessions', { token: here.accessToken })).body.sessions).toHaveLength(1);
    expect((await call(app, 'POST', '/me/sessions/end-others', { token: here.accessToken })).body).toEqual({ ended: 0 });
  });

  it('signs out only this device on sign-out', async () => {
    const user = await data.user('sessions-logout', { tenant: T, role: 'finance_director' });
    const laptop = await login(app, user.email);
    const phone = await login(app, user.email);
    expect((await call(app, 'POST', '/logout', { token: phone.accessToken })).status).toBe(200);
    expect((await periods(phone.accessToken)).status).toBe(401);
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: phone.refreshToken } })).status).toBe(401);
    expect(await reason(sid(phone.accessToken))).toBe('signed_out');
    expect((await periods(laptop.accessToken)).status).toBe(200);
  });

  it('tells the person when their account is signed in from a kind of device it had not used', async () => {
    const user = await data.user('sessions-newdevice', { tenant: T, role: 'finance_director' });
    const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0';
    const EDGE_NEWER = EDGE.replace(/120\.0/g, '131.0');
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const signIn = async (agent: string) => (await app.inject({ method: 'POST', url: '/api/v1/login', headers: { 'user-agent': agent }, payload: { email: user.email, password: PASSWORD } })).statusCode;
    const told = async () => (await data.owner.query(
      `SELECT to_address, subject, body_text FROM email_message WHERE user_id = $1 AND kind = 'new_sign_in' ORDER BY created_at`, [user.id])).rows;
    // The first sign-in ever, the same kind of device again, and a newer version of it: nothing to tell.
    expect(await signIn(EDGE)).toBe(200);
    expect(await signIn(EDGE)).toBe(200);
    expect(await signIn(EDGE_NEWER)).toBe(200);
    expect(await told()).toEqual([]);
    // A phone it had not used: one email to the person, saying what, and what to do if it was not them.
    expect(await signIn(IPHONE)).toBe(200);
    const [mail, ...more] = await told();
    expect(more).toEqual([]);
    expect(mail).toMatchObject({ to_address: user.email, subject: 'New sign-in to your account' });
    expect(mail.body_text).toContain('from Safari on iOS');
    expect(mail.body_text).toContain('/account/password');
    // Known from then on.
    expect(await signIn(IPHONE)).toBe(200);
    expect(await told()).toHaveLength(1);
    // It is sent, not cancelled for having no notification behind it.
    expect((await deliverTenantEmails(app, data.owner, T.tenantId)).sentTo).toContain(user.email);
  });

  it('signs out every device when the password is changed or reset by an administrator', async () => {
    const user = await data.user('sessions-password', { tenant: T, role: 'finance_director' });
    const laptop = await login(app, user.email);
    const phone = await login(app, user.email);
    const changed = await call(app, 'POST', '/me/password', {
      token: phone.accessToken, body: { currentPassword: PASSWORD, newPassword: 'Another-horse-lamp-58' },
    });
    expect(changed.status).toBe(200);
    expect(await reason(sid(laptop.accessToken))).toBe('password_changed');
    expect(await reason(sid(phone.accessToken))).toBe('password_changed');
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: laptop.refreshToken } })).status).toBe(401);

    const again = (await call(app, 'POST', '/login', { body: { email: user.email, password: 'Another-horse-lamp-58' } })).body;
    const reset = await call(app, 'POST', `/users/${user.id}/password-reset`, { token: admin, body: { password: 'Temporary-pass-77' } });
    expect(reset.status).toBe(200);
    expect(await reason(sid(again.accessToken))).toBe('password_reset');
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: again.refreshToken } })).status).toBe(401);
  });

  it('ends a session whose old refresh token is replayed, and records why', async () => {
    const user = await data.user('sessions-replay', { tenant: T, role: 'finance_director' });
    const stolen = await login(app, user.email);
    const owner = (await call(app, 'POST', '/refresh', { body: { refreshToken: stolen.refreshToken } })).body;
    await data.owner.query(`UPDATE user_session SET rotated_at = now() - interval '1 minute' WHERE id = $1`, [sid(stolen.refreshToken)]);

    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: stolen.refreshToken } })).status).toBe(401);
    expect(await reason(sid(stolen.refreshToken))).toBe('token_reused');
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: owner.refreshToken } })).status).toBe(401);
    expect((await periods(owner.accessToken)).status).toBe(401);
    const denied = (await data.owner.query(
      `SELECT error_code FROM audit_event WHERE subject_id = $1 AND action = 'auth.refresh' AND result = 'DENIED'`, [user.id]
    )).rows;
    expect(denied.map((r) => r.error_code)).toContain('REFRESH_TOKEN_REUSED');
  });

  it('refuses a refresh token issued before sessions (no sid)', async () => {
    const user = await data.user('sessions-legacy', { tenant: T, role: 'finance_director' });
    const { refreshToken } = await login(app, user.email);
    const [head, , signature] = refreshToken.split('.');
    const claims = decodeJwt(refreshToken);
    delete claims['sid'];
    // A changed payload breaks the signature too; either way it is refused.
    const forged = `${head}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: forged } })).status).toBe(401);
  });

  it(`keeps at most ${MAX_SESSIONS} devices signed in, ending the least recently used`, async () => {
    const user = await data.user('sessions-many', { tenant: T, role: 'finance_director' });
    const first = await login(app, user.email);
    for (let i = 1; i < MAX_SESSIONS; i++) await login(app, user.email);
    expect((await periods(first.accessToken)).status).toBe(200);
    const last = await login(app, user.email);
    expect(await reason(sid(first.accessToken))).toBe('too_many');
    expect((await call(app, 'GET', '/me/sessions', { token: last.accessToken })).body.sessions).toHaveLength(MAX_SESSIONS);
  });

  it('lets the tenant-scoped role see only whether a session is live, never its tokens', async () => {
    const can = async (column: string) => (await data.owner.query(
      `SELECT has_column_privilege('impact_erp_app', 'user_session', $1, 'SELECT') AS can`, [column]
    )).rows[0].can;
    expect(await can('ended_at')).toBe(true);
    expect(await can('refresh_token_hash')).toBe(false);
    expect(await can('previous_token_hash')).toBe(false);
    expect((await data.owner.query(
      `SELECT has_table_privilege('impact_erp_app', 'user_session', 'UPDATE') AS can`
    )).rows[0].can).toBe(false);
  });

  it('needs a signed-in user', async () => {
    expect((await call(app, 'GET', '/me/sessions')).status).toBe(401);
    expect((await call(app, 'POST', '/me/sessions/end-others')).status).toBe(401);
  });
});
