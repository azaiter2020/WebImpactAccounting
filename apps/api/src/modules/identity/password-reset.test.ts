import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD, TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { allowedWhilePasswordChangeRequired } from '../../middleware/auth.js';

describe('routes open while a password change is required', () => {
  it('are /me, /me/password and /logout', () => {
    expect(allowedWhilePasswordChangeRequired('GET', '/api/v1/me')).toBe(true);
    expect(allowedWhilePasswordChangeRequired('POST', '/api/v1/me/password')).toBe(true);
    expect(allowedWhilePasswordChangeRequired('POST', '/api/v1/logout')).toBe(true);
    expect(allowedWhilePasswordChangeRequired('PATCH', '/api/v1/me')).toBe(false);
    expect(allowedWhilePasswordChangeRequired('GET', '/api/v1/users')).toBe(false);
    expect(allowedWhilePasswordChangeRequired('GET', undefined)).toBe(false);
  });
});

describe.skipIf(!integrationEnabled)('password reset', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let U: TestTenant;
  let admin: { id: string; token: string };
  const signIn = (email: string, password: string) => call(app, 'POST', '/login', { body: { email, password } });
  const reset = (id: string, body: object = {}, token = admin.token) => call(app, 'POST', `/users/${id}/password-reset`, { token, body });

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('pwreset');
    U = await data.tenant('pwreset-other');
    const a = await data.user('pwreset-admin', { tenant: T, role: 'tenant_admin' });
    admin = { id: a.id, token: (await login(app, a.email)).accessToken };
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('gives a generated temporary password that only lets the user choose a new one', async () => {
    const user = await data.user('pwreset-clerk', { tenant: T, role: 'ap_clerk' });
    const before = await login(app, user.email);

    const res = await reset(user.id);
    expect(res.status).toBe(200);
    expect(res.body.passwordChangeRequired).toBe(true);
    const temporary: string = res.body.temporaryPassword;
    expect(temporary).toMatch(/^[A-Za-z0-9_-]{24}$/);

    expect((await signIn(user.email, PASSWORD)).status).toBe(401);
    expect((await call(app, 'POST', '/refresh', { body: { refreshToken: before.refreshToken } })).status).toBe(401);

    const first = await signIn(user.email, temporary);
    expect(first.status).toBe(200);
    expect(first.body.user.passwordChangeRequired).toBe(true);
    const token = first.body.accessToken;
    const blocked = await call(app, 'GET', `/entities/${T.entityId}/periods`, { token });
    expect(blocked.status).toBe(403);
    expect(blocked.body).toEqual({ error: 'Your password was reset: choose a new password first', code: 'password_change_required', passwordChangeRequired: true });
    // Refreshing keeps the restriction.
    const refreshed = await call(app, 'POST', '/refresh', { body: { refreshToken: first.body.refreshToken } });
    expect((await call(app, 'GET', `/entities/${T.entityId}/periods`, { token: refreshed.body.accessToken })).status).toBe(403);
    expect((await call(app, 'GET', '/me', { token })).body.passwordChangeRequired).toBe(true);

    expect((await call(app, 'POST', '/me/password', { token, body: { currentPassword: temporary, newPassword: temporary } })).body.error)
      .toBe('Choose a password different from the current one');
    expect((await call(app, 'POST', '/me/password', { token, body: { currentPassword: temporary, newPassword: '1234567890123' } })).body.code).toBe('password_pattern');
    expect((await call(app, 'POST', '/me/password', { token, body: { currentPassword: temporary, newPassword: `${user.email.split('@')[0]}!X` } })).body.code).toBe('password_from_email');
    expect((await call(app, 'POST', '/me/password', { token, body: { currentPassword: temporary, newPassword: 'My-own-password-42' } })).status).toBe(200);

    const after = await signIn(user.email, 'My-own-password-42');
    expect(after.body.user.passwordChangeRequired).toBe(false);
    expect((await call(app, 'GET', `/entities/${T.entityId}/periods`, { token: after.body.accessToken })).status).toBe(200);
  });

  it('takes the administrator\'s password, unlocks the account and is audited', async () => {
    const user = await data.user('pwreset-locked', { tenant: T, role: 'cashier' });
    await data.owner.query(`UPDATE "user" SET failed_login_attempts = 5, locked_until = now() + interval '1 hour' WHERE id = $1`, [user.id]);
    const res = await reset(user.id, { password: 'Temporary-pass-77' });
    expect(res.body).toEqual({ temporaryPassword: null, passwordChangeRequired: true });
    expect((await signIn(user.email, 'Temporary-pass-77')).status).toBe(200);

    const audit = await data.owner.query(
      `SELECT actor_id, subject_id, tenant_id, result, metadata FROM audit_event WHERE action = 'auth.password_reset' AND subject_id = $1`, [user.id]
    );
    expect(audit.rows).toEqual([{ actor_id: admin.id, subject_id: user.id, tenant_id: T.tenantId, result: 'SUCCESS', metadata: { generated: false } }]);
    expect((await reset(user.id, { password: 'short' })).status).toBe(400);
  });

  it('refuses your own password, strangers, users of other companies and platform operators', async () => {
    expect((await reset(admin.id)).body.error).toBe('Change your own password with POST /me/password');
    const stranger = await data.user('pwreset-stranger', { tenant: U, role: 'ap_clerk' });
    expect((await reset(stranger.id)).status).toBe(404);
    expect((await reset(randomUUID())).status).toBe(404);

    const shared = await data.user('pwreset-shared', { tenant: T, role: 'ap_clerk' });
    await data.owner.query(`INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')`, [shared.id, U.tenantId]);
    expect((await reset(shared.id)).status).toBe(409);

    const operator = await data.user('pwreset-operator', { tenant: T, role: 'platform_operator' });
    expect((await reset(operator.id)).status).toBe(403);
    expect((await signIn(operator.email, PASSWORD)).status).toBe(200);
  });

  it('needs the reset permission', async () => {
    const director = await data.user('pwreset-director', { tenant: T, role: 'finance_director' });
    const target = await data.user('pwreset-target', { tenant: T, role: 'ap_clerk' });
    const token = (await login(app, director.email)).accessToken;
    expect((await reset(target.id, {}, token)).status).toBe(403);
    expect((await signIn(target.email, PASSWORD)).status).toBe(200);
  });
});
